// AC-6 采样：每类 ≥30 次，样本按 tabId / kind / trigger / rule / coldStart 分组。
// 真机（无头 Edge）CDP 驱动真实扩展 SW，输出分组 P50/P95/max 与异常值。
const port = Number(process.argv[2]);
const extId = process.argv[3];
const base = `http://127.0.0.1:${port}`;
const PER_CLASS = Number(process.argv[4] ?? 30);
const log = (...a) => process.stderr.write(`[ac6] ${a.join(' ')}\n`);

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function findSw() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`${base}/json/list`)).json();
      const sw = list.find((t) => t.type === 'service_worker' && t.url.includes('/service-worker.js') && (!extId || t.url.includes(extId)));
      if (sw) return sw;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('extension service worker not found');
}

const ws = new WebSocket((await findSw()).webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
const cdp = new CDP(ws);
await cdp.send('Runtime.enable');
const evalJs = async (expression, label = '') => {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`${label}: ${JSON.stringify(r.exceptionDetails).slice(0, 300)}`);
  return r.result.value;
};

const pct = (arr, q) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return Number(s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))].toFixed(2));
};

async function reset(settings) {
  await evalJs(`(async () => {
    await chrome.storage.local.set({ ...${JSON.stringify(settings)}, __prototypeMetrics: [], probe: { samples: [], coldSampleCount: 0 } });
    await new Promise((r) => setTimeout(r, 150));
  })()`, 'reset');
}

async function freshWindow() {
  return await evalJs(`(async () => {
    const win = await chrome.windows.create({ url: 'data:text/html,<title>Base</title>', focused: true });
    await chrome.tabs.create({ windowId: win.id, url: 'data:text/html,<title>A</title>', active: false });
    await chrome.tabs.create({ windowId: win.id, url: 'data:text/html,<title>B</title>', active: false });
    await new Promise((r) => setTimeout(r, 100));
    const tabs = (await chrome.tabs.query({ windowId: win.id })).sort((a, b) => a.index - b.index);
    await chrome.tabs.update(tabs[1].id, { active: true });
    await new Promise((r) => setTimeout(r, 100));
    return { winId: win.id, ids: tabs.map((t) => t.id) };
  })()`, 'freshWindow');
}

async function getSamples() {
  return await evalJs(`(async () => (await chrome.storage.local.get('__prototypeMetrics')).__prototypeMetrics ?? [])()`, 'getSamples');
}

// 1) position: 前台新建 N 次（newTabPosition='left'）
await reset({ newTabPosition: 'left', closeActivation: 'default', newTabActivation: 'default' });
{
  const { winId } = await freshWindow();
  for (let i = 0; i < PER_CLASS; i++) {
    await evalJs(`(async () => {
      await chrome.tabs.create({ windowId: ${winId}, url: 'data:text/html,<title>p' + ${i} + '</title>', active: true });
      await new Promise((r) => setTimeout(r, 120));
    })()`, 'pos ' + i);
    log('position', i + 1);
  }
  await evalJs(`chrome.windows.remove(${winId})`);
}

// 2) close-activation: mru 关活动标签 N 次（同一窗口内反复建标签→关闭）
await reset({ newTabPosition: 'default', closeActivation: 'mru', newTabActivation: 'default' });
{
  const { winId, ids } = await freshWindow();
  for (let i = 0; i < PER_CLASS; i++) {
    await evalJs(`(async () => {
      const tabs = (await chrome.tabs.query({ windowId: ${winId} })).sort((a, b) => a.index - b.index);
      await chrome.tabs.update(tabs[0].id, { active: true });
      await new Promise((r) => setTimeout(r, 60));
      await chrome.tabs.update(tabs[1].id, { active: true });
      await new Promise((r) => setTimeout(r, 60));
      await chrome.tabs.remove(tabs[1].id);
      await new Promise((r) => setTimeout(r, 150));
      const left = await chrome.tabs.query({ windowId: ${winId} });
      if (left.length < 2) await chrome.tabs.create({ windowId: ${winId}, url: 'data:text/html,<title>x</title>', active: false });
    })()`, 'close ' + i);
    log('close', i + 1);
  }
  await evalJs(`chrome.windows.remove(${winId})`);
}

// 3) new-activation-foreground: 后台创建 N 次
await reset({ newTabPosition: 'default', closeActivation: 'default', newTabActivation: 'foreground' });
{
  const { winId } = await freshWindow();
  for (let i = 0; i < PER_CLASS; i++) {
    await evalJs(`(async () => {
      await chrome.tabs.create({ windowId: ${winId}, url: 'data:text/html,<title>bg' + ${i} + '</title>', active: false });
      await new Promise((r) => setTimeout(r, 150));
    })()`, 'fg ' + i);
    log('foreground', i + 1);
  }
  await evalJs(`chrome.windows.remove(${winId})`);
}

// 4) new-activation-background: 前台创建 N 次
await reset({ newTabPosition: 'default', closeActivation: 'default', newTabActivation: 'background' });
{
  const { winId } = await freshWindow();
  for (let i = 0; i < PER_CLASS; i++) {
    await evalJs(`(async () => {
      await chrome.tabs.create({ windowId: ${winId}, url: 'data:text/html,<title>fg' + ${i} + '</title>', active: true });
      await new Promise((r) => setTimeout(r, 150));
    })()`, 'bg ' + i);
    log('background', i + 1);
  }
  await evalJs(`chrome.windows.remove(${winId})`);
}

const samples = await getSamples();
const groups = {};
for (const s of samples) {
  const key = `${s.kind}|${s.trigger}|${s.rule}|${s.phase}|${s.coldStart ? 'cold' : 'warm'}`;
  (groups[key] ??= []).push(s);
}
const summary = {};
let outlier = 0;
for (const [key, list] of Object.entries(groups)) {
  const ms = list.filter((s) => s.phase === 'corrected').map((s) => s.ms);
  summary[key] = { n: list.length, corrected: ms.length, p50: pct(ms, 0.5), p95: pct(ms, 0.95), max: pct(ms, 1), distinctTabIds: new Set(list.map((s) => s.tabId)).size };
  outlier += ms.filter((v) => v > 500).length;
}
console.log(JSON.stringify({
  total: samples.length,
  perClass: PER_CLASS,
  groups: summary,
  outliersOver500ms: outlier,
  sampleTabIdNull: samples.filter((s) => s.tabId == null).length,
}, null, 2));
process.exit(0);
