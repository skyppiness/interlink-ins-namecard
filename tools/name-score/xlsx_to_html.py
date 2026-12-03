"""Turn data/name-scores/INS-name-scores.xlsx into a page the owner can open in VS Code (Live Preview) or Chrome.

Writes next to the workbook:
  INS-name-scores.html        the page itself (static)
  INS-name-scores.data.js     every sheet as JSON: window.SCORES = {...}
  INS-name-scores.version.js  window.SCORES_VERSION = "...": the open page polls this and reloads the data when it changes

Run it again whenever the workbook changes. Any read error raises: an empty or stale page must never pass for a fresh one.
"""
import json
import os
import time
from pathlib import Path

from openpyxl import load_workbook

DIR = Path(__file__).resolve().parents[2] / "data" / "name-scores"
XLSX = DIR / "INS-name-scores.xlsx"


def write_atomic(path: Path, text: str) -> None:
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def main() -> None:
    mtime_ns = XLSX.stat().st_mtime_ns
    wb = load_workbook(XLSX, read_only=True)
    sheets = []
    for ws in wb.worksheets:
        rows = ws.iter_rows(values_only=True)
        header = next(rows, None)
        if header is None:
            raise ValueError(f"sheet {ws.title!r} in {XLSX} has no header row")
        body = [list(r) for r in rows if any(v is not None for v in r)]
        sheets.append({"title": ws.title, "columns": list(header), "rows": body})
    wb.close()
    if not sheets:
        raise ValueError(f"{XLSX} has no sheets")

    version_id = str(mtime_ns)
    shown = time.strftime("%H:%M %d/%m", time.localtime(mtime_ns / 1e9))
    data = {"versionId": version_id, "updated": shown, "sheets": sheets}
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    write_atomic(DIR / "INS-name-scores.data.js", "window.SCORES=" + payload + ";\n")
    write_atomic(DIR / "INS-name-scores.version.js", "window.SCORES_VERSION=" + json.dumps(version_id) + ";\n")
    page = DIR / "INS-name-scores.html"
    if not page.exists() or page.read_text(encoding="utf-8") != PAGE:
        write_atomic(page, PAGE)
    print(f"{shown}: " + ", ".join(f"{s['title']} {len(s['rows'])}" for s in sheets))


PAGE = r"""<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>INS name scores</title>
<style>
:root{--brand:#6B6AEA;--soft:#EEF0FF;--ink:#1d1d2b;--muted:#6b6b80;--line:#e6e6ef}
*{box-sizing:border-box}
body{margin:0;font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:#fafaff}
header{position:sticky;top:0;z-index:2;background:#fff;border-bottom:1px solid var(--line);padding:14px 20px 0}
h1{margin:0;font-size:18px}
.meta{color:var(--muted);font-size:12px;margin:2px 0 8px}
.bar{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.tabs{display:flex;gap:2px;flex-wrap:wrap}
.tab{border:0;border-bottom:2px solid transparent;background:none;padding:8px 12px;cursor:pointer;font:inherit;color:var(--muted)}
.tab[aria-selected=true]{color:var(--brand);border-color:var(--brand);font-weight:600}
.tab small{color:var(--muted);font-weight:400}
input[type=search]{margin:0 0 6px auto;padding:7px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;min-width:220px}
main{padding:12px 20px 40px}
table{border-collapse:collapse;width:100%;max-width:760px;background:#fff;border:1px solid var(--line)}
th,td{padding:6px 12px;text-align:left;border-bottom:1px solid var(--line)}
th{background:var(--soft);font-size:12px;font-weight:600;color:var(--muted)}
td.num{font-variant-numeric:tabular-nums;color:var(--muted)}
td.name{font-weight:600}
.g{display:inline-block;min-width:26px;padding:1px 6px;border-radius:6px;text-align:center;font-size:12px;font-weight:700;background:#F1F1F4;color:var(--muted)}
.g-S{background:#6B6AEA;color:#fff}.g-A{background:#8A89F1;color:#fff}.g-B{background:#B8BCFC;color:var(--ink)}.g-C{background:#E3E4FD;color:var(--ink)}
h2{margin:18px 0 6px;font-size:13px;color:var(--muted)}
.more{margin:12px 0;padding:8px 14px;border:1px solid var(--line);border-radius:8px;background:#fff;cursor:pointer;font:inherit}
.empty{color:var(--muted)}
.err{color:#b42318}
</style>
</head>
<body>
<header>
  <h1>INS name scores</h1>
  <div class="meta" id="meta">Đang tải…</div>
  <div class="bar"><nav class="tabs" id="tabs" role="tablist"></nav><input type="search" id="q" placeholder="Tìm tên, ví dụ link" autocomplete="off"></div>
</header>
<main id="out"></main>
<script>
const STEP = 500;
const state = { tab: 0, q: '', shown: STEP };
let data = null;
const $ = id => document.getElementById(id);
const fmt = n => n.toLocaleString('vi-VN');
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function cell(col, v) {
  if (col === 'Hạng') return `<td><span class="g g-${esc(v)}">${esc(v)}</span></td>`;
  if (col === 'Tên') return `<td class="name">${esc(v)}</td>`;
  return `<td class="num">${esc(v)}</td>`;
}
function table(sheet, rows) {
  const head = sheet.columns.map(c => `<th>${esc(c)}</th>`).join('');
  const body = rows.map(r => `<tr>${r.map((v, i) => cell(sheet.columns[i], v)).join('')}</tr>`).join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}
function render() {
  if (!data) return;
  const total = data.sheets.reduce((n, s) => n + s.rows.length, 0);
  $('meta').textContent = `Cập nhật ${data.updated} · ${fmt(total)} tên`;
  $('tabs').innerHTML = data.sheets.map((s, i) =>
    `<button class="tab" role="tab" aria-selected="${i === state.tab}" data-i="${i}">${esc(s.title)} <small>${fmt(s.rows.length)}</small></button>`).join('');
  const q = state.q.trim().toLowerCase();
  if (q) {
    let html = '';
    for (const s of data.sheets) {
      const ni = s.columns.indexOf('Tên');
      const name = r => String(r[ni]).toLowerCase();
      const hits = s.rows.filter(r => name(r).includes(q)).sort((a, b) => (name(b) === q) - (name(a) === q));
      if (hits.length) html += `<h2>${esc(s.title)} · ${fmt(hits.length)} tên khớp</h2>` + table(s, hits.slice(0, 50));
    }
    $('out').innerHTML = html || '<p class="empty">Không có tên nào khớp.</p>';
    return;
  }
  const s = data.sheets[state.tab] || data.sheets[0];
  const rows = s.rows.slice(0, state.shown);
  const rest = s.rows.length - rows.length;
  $('out').innerHTML = table(s, rows) + (rest > 0 ? `<button class="more" id="more">Xem thêm (còn ${fmt(rest)} tên)</button>` : '');
}
function load(src, done) {
  const el = document.createElement('script');
  el.src = `${src}?t=${Date.now()}`;
  el.onload = () => { el.remove(); done(); };
  el.onerror = () => { el.remove(); $('meta').innerHTML = `<span class="err">Không đọc được ${esc(src)}</span>`; };
  document.head.appendChild(el);
}
function loadData() { load('INS-name-scores.data.js', () => { data = window.SCORES; render(); }); }

$('tabs').addEventListener('click', e => {
  const b = e.target.closest('.tab'); if (!b) return;
  state.tab = Number(b.dataset.i); state.shown = STEP; state.q = ''; $('q').value = '';
  render(); window.scrollTo(0, 0);
});
$('out').addEventListener('click', e => { if (e.target.id === 'more') { state.shown += STEP; render(); } });
let timer;
$('q').addEventListener('input', e => { clearTimeout(timer); timer = setTimeout(() => { state.q = e.target.value; render(); }, 150); });
loadData();
setInterval(() => load('INS-name-scores.version.js', () => { if (data && window.SCORES_VERSION !== data.versionId) loadData(); }), 20000);
</script>
</body>
</html>
"""


if __name__ == "__main__":
    main()
