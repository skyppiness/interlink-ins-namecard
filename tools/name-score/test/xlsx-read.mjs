/* Test helper: read the sheets of an .xlsx file with Node only (an .xlsx is a zip of XML files).
 * Enough for the files openpyxl writes: stored or deflated entries, shared or inline strings. */
import fs from 'node:fs';
import zlib from 'node:zlib';

function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('xlsx-read: not a zip file (no end of central directory)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('xlsx-read: bad central directory entry');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    if (method === 0) files.set(name, raw);
    else if (method === 8) files.set(name, zlib.inflateRawSync(raw));
    else throw new Error(`xlsx-read: compression method ${method} in ${name}`);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const colIndex = letters => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/* -> [{name, rows: [[cell, ...], ...], xml}] in workbook order; numbers come back as numbers. */
export function readXlsx(file) {
  const files = unzip(fs.readFileSync(file));
  const text = name => { const b = files.get(name); if (!b) throw new Error(`xlsx-read: ${name} missing`); return b.toString('utf8'); };
  const shared = files.has('xl/sharedStrings.xml')
    ? [...text('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => unxml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('')))
    : [];
  const rels = new Map([...text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)].map(m => {
    const id = m[0].match(/Id="([^"]+)"/)[1], target = m[0].match(/Target="([^"]+)"/)[1];
    return [id, target.replace(/^\/?(xl\/)?/, 'xl/')];
  }));
  return [...text('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)].map(m => {
    const name = unxml(m[0].match(/name="([^"]+)"/)[1]);
    const rid = m[0].match(/r:id="([^"]+)"/)[1];
    const xml = text(rels.get(rid));
    const rows = [];
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const row = [];
      for (const c of r[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[2], body = c[3] ?? '';
        const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let val = null;
        if (/t="s"/.test(attrs)) val = shared[Number(v)];
        else if (/t="inlineStr"/.test(attrs)) val = unxml((body.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1] ?? '');
        else if (/t="str"/.test(attrs)) val = unxml(v ?? '');
        else if (v !== undefined) val = Number(v);
        row[colIndex(c[1])] = val;
      }
      rows.push(row);
    }
    return {name, rows, xml};
  });
}
