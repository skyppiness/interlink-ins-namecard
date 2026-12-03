// Headless Chrome driven over the DevTools pipe: no debugging port, no packages to install.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Keeps a Mac from going to sleep while this process runs (`caffeinate -i -w <pid>`, which ends when this process does). A laptop on battery sleeps a minute
 *  after the last keypress, whatever it is running, and a run frozen in the middle of a step is a run that waits for nothing. Other systems: nothing to do.
 *  onError is called with the error when caffeinate cannot be started (the run goes on, as it always did, and the caller can say so). */
export function keepAwake(onError = () => {}) {
  if (process.platform !== 'darwin') return null;
  const child = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
  child.on('error', onError);
  child.unref();
  return child;
}

/** The default time a wait lasts before it gives up, in milliseconds (a wait can name its own). */
export const WAIT_MS = 8000;

/** Starts Chrome with a throw-away profile and attaches to its first page.
 *  slow: every wait of the browser object lasts this many times as long before it gives up (1 = as written, and the default): a busy machine
 *  draws frames and runs timers late, so a run on one asks for more patience, never for a changed test. */
export async function launch({ width = 440, height = 900, slow = 1 } = {}) {
  if (typeof slow !== 'number' || !Number.isFinite(slow) || slow < 1) throw new Error(`launch: slow is a number of at least 1, got ${slow}`);
  const binary = CANDIDATES.find(p => existsSync(p));
  if (!binary) throw new Error(`Chrome not found. Looked in: ${CANDIDATES.join(', ')}. Set CHROME_PATH to its binary.`);
  const profile = mkdtempSync(path.join(tmpdir(), 'ins-smoke-'));
  const chrome = spawn(binary, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-component-update',
    '--disable-background-networking', '--hide-scrollbars', `--window-size=${width},${height}`, 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

  /* transport: JSON messages separated by \0, commands on fd 3, replies and events on fd 4 */
  const pending = new Map(), handlers = new Map();
  let seq = 0, chunks = [], exited = false;
  const exit = new Promise(resolve => chrome.once('exit', code => { exited = true; resolve(code); }));
  const on = (name, handler) => { if (!handlers.has(name)) handlers.set(name, new Set()); handlers.get(name).add(handler); };
  const once = name => new Promise(resolve => { const h = params => { handlers.get(name).delete(h); resolve(params); }; on(name, h); });
  const dispatch = message => {
    if (message.id === undefined) { for (const h of handlers.get(message.method) || []) h(message.params); return; }
    const waiting = pending.get(message.id);
    if (!waiting) return;                               // reply to a command nobody is waiting for any more (after close)
    pending.delete(message.id);
    if (message.error) waiting.reject(new Error(`${waiting.method}: ${message.error.message}`)); else waiting.resolve(message.result);
  };
  chrome.stdio[4].on('data', data => {
    let start = 0;
    for (let i = 0; i < data.length; i++) if (data[i] === 0) {
      chunks.push(data.subarray(start, i));
      const raw = Buffer.concat(chunks).toString('utf8');
      chunks = []; start = i + 1;
      dispatch(JSON.parse(raw));
    }
    if (start < data.length) chunks.push(data.subarray(start));
  });
  let pipeError = null;
  chrome.stdio[3].on('error', e => { pipeError = e; for (const w of pending.values()) w.reject(new Error(`pipe to Chrome failed: ${e.message}`)); pending.clear(); });
  const rawSend = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (exited) { reject(new Error(`${method}: Chrome has exited`)); return; }
    if (pipeError) { reject(new Error(`${method}: pipe to Chrome failed: ${pipeError.message}`)); return; }
    const id = ++seq, message = { id, method, params };
    if (sessionId) message.sessionId = sessionId;
    pending.set(id, { resolve, reject, method });
    chrome.stdio[3].write(JSON.stringify(message) + '\0');
  });

  const { targetInfos } = await rawSend('Target.getTargets');
  let targetId = targetInfos.find(t => t.type === 'page')?.targetId;
  if (!targetId) targetId = (await rawSend('Target.createTarget', { url: 'about:blank' })).targetId;
  const { sessionId } = await rawSend('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => rawSend(method, params, sessionId);
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });

  /** Evaluates an expression in the page and returns its value. A throw in the page is a throw here. */
  async function evaluate(expression, awaitPromise = false) {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (r.exceptionDetails) throw new Error('page evaluation failed: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text) + ' :: ' + expression.slice(0, 120));
    return r.result.value;
  }
  /** How long each wait took, in the order they were made: {label, ms, limit, timedOut}. A report of a run can say which waits came close to their limit. */
  const waits = [];
  /* A wait is timed with performance.now(), the monotonic clock, and not with Date.now(): on a Mac the monotonic clock stands still while the machine sleeps and
     the wall clock does not. A run that was put to sleep for 17 minutes (a laptop on battery sleeps after one minute without a keypress) used to fail with
     "timeout (25000ms) waiting for: match result" after 1,013,618 ms: the sleep counted as waiting. Nothing about how long a wait lasts is changed by this. */
  async function waitFor(expression, label, timeout = WAIT_MS) {
    const limit = timeout * slow, t0 = performance.now(), took = () => Math.round(performance.now() - t0);
    while (performance.now() - t0 < limit) { if (await evaluate(expression)) { waits.push({ label, ms: took(), limit, timedOut: false }); return; } await sleep(100); }
    waits.push({ label, ms: took(), limit, timedOut: true });
    throw new Error(`timeout (${limit}ms${slow === 1 ? '' : `, ${timeout}ms × ${slow}`}) waiting for: ${label}`);
  }
  async function screenshot(file) {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(file, Buffer.from(r.data, 'base64'));
  }
  /** Loads a URL (or reloads the current page when no URL is given) and waits for the load event. */
  async function load(url) {
    const loaded = once('Page.loadEventFired');
    if (url) await send('Page.navigate', { url }); else await send('Page.reload');
    await loaded;
  }
  async function close() {
    if (!exited) {
      const closing = rawSend('Browser.close');
      const outcome = await Promise.race([exit.then(() => 'exited'), closing.then(() => exit).then(() => 'exited'), sleep(4000).then(() => 'timeout')]
        .map(p => p.catch(e => `close failed: ${e.message}`)));
      if (outcome !== 'exited') { console.error(`Chrome did not exit after Browser.close (${outcome}): sending SIGKILL`); chrome.kill('SIGKILL'); await exit; }
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  return { send, on, once, evaluate, waitFor, waits, slow, screenshot, load, close, exit, binary };
}
