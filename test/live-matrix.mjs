// 真机（无头 Edge）全量功能检查：位置 5 值 × 创建方式，激活方式 3 态。
// 通过 CDP 驱动真实扩展的 service worker，验证 AC-4 / AC-5 修复后的最终 index 与 active。
const port = Number(process.argv[2]);
const extId = process.argv[3];
const base = `http://127.0.0.1:${port}`;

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

const ws = new WebSocket((await findSw()).webSocketDebuggerUrl);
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
await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
const cdp = new CDP(ws);
await cdp.send('Runtime.enable');
const evalJs = async (expression) => {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
};

const wait = (ms) => `await new Promise((r) => setTimeout(r, ${ms}));`;

async function makeWindow() {
  return await evalJs(`(async () => {
    const win = await chrome.windows.create({ url: 'data:text/html,<title>Base</title>', focused: true });
    const mk = async (i) => (await chrome.tabs.create({ windowId: win.id, index: i, url: 'data:text/html,<title>T' + i + '</title>', active: false })).id;
    const a = await mk(1);
    const b = await mk(2);
    await ${wait(60)};
    const list = await chrome.tabs.query({ windowId: win.id });
    await chrome.tabs.update(list.sort((x,y)=>x.index-y.index)[1].id, { active: true });
    await ${wait(80)};
    const tabs = (await chrome.tabs.query({ windowId: win.id })).sort((x,y)=>x.index-y.index);
    return { winId: win.id, ids: tabs.map((t) => t.id) };
  })()`);
}

async function setCfg(cfg) {
  await evalJs(`(async () => { await chrome.storage.local.set(${JSON.stringify(cfg)}); await ${wait(120)}; })()`);
}

async function createTab(winId, { active, openerTabId = null, atIndex = null }) {
  return await evalJs(`(async () => {
    const list = (await chrome.tabs.query({ windowId: ${winId} })).sort((a,b)=>a.index-b.index);
    const index = ${atIndex == null ? 'list.length' : atIndex};
    const props = { windowId: ${winId}, index, url: 'data:text/html,<title>New</title>', active: ${active} };
    ${openerTabId == null ? '' : 'props.openerTabId = ' + openerTabId + ';'}
    const t = await chrome.tabs.create(props);
    await ${wait(260)};
    const tabs = (await chrome.tabs.query({ windowId: ${winId} })).sort((a,b)=>a.index-b.index);
    return { id: t.id, index: tabs.find((x) => x.id === t.id).index, activeId: tabs.find((x) => x.active)?.id, order: tabs.map((x) => x.id) };
  })()`);
}

const cases = [];
const positions = ['default', 'first', 'last', 'left', 'right'];
const modes = [
  { name: '前台新建', active: true },
  { name: '后台新建', active: false, opener: true },
  { name: 'opener点击', active: true, opener: true },
];

for (const mode of modes) {
  for (const pos of positions) {
    await setCfg({ newTabPosition: pos, closeActivation: 'default', newTabActivation: 'default' });
    const { winId, ids } = await makeWindow();
    const baseId = ids[1]; // index 1
    const created = await createTab(winId, { active: mode.active, openerTabId: mode.opener ? baseId : null });
    const expected = pos === 'default' ? 3 : pos === 'first' ? 0 : pos === 'last' ? 3 : pos === 'left' ? 1 : 2;
    const okIndex = created.index === expected;
    const okActive = mode.active ? created.activeId === created.id : created.activeId === baseId;
    cases.push({ mode: mode.name, pos, expected, got: created.index, ok: okIndex && okActive, activeId: created.activeId });
    await evalJs(`chrome.windows.remove(${winId})`);
  }
}

for (const state of ['default', 'background', 'foreground']) {
  for (const activeCreate of [true, false]) {
    await setCfg({ newTabPosition: 'default', closeActivation: 'default', newTabActivation: state });
    const { winId, ids } = await makeWindow();
    const baseId = ids[1];
    const created = await createTab(winId, { active: activeCreate, openerTabId: baseId });
    const expectedActive = state === 'default' ? (activeCreate ? created.id : baseId)
      : state === 'background' ? baseId : created.id;
    cases.push({ mode: activeCreate ? '前台创建' : '后台创建', pos: 'activation=' + state, expected: expectedActive, got: created.activeId, ok: created.activeId === expectedActive });
    await evalJs(`chrome.windows.remove(${winId})`);
  }
}

// 边界：后台创建 + 用户手动切过去不被弹回
await setCfg({ newTabPosition: 'default', closeActivation: 'default', newTabActivation: 'background' });
{
  const { winId, ids } = await makeWindow();
  const created = await createTab(winId, { active: false, openerTabId: ids[1] });
  await evalJs(`(async () => { await chrome.tabs.update(${created.id}, { active: true }); await ${wait(250)}; })()`);
  const after = await evalJs(`(async () => { const tabs = await chrome.tabs.query({ windowId: ${winId} }); return tabs.find((x) => x.active)?.id; })()`);
  cases.push({ mode: '后台创建→手动切过去', pos: 'background', expected: created.id, got: after, ok: after === created.id });
  await evalJs(`chrome.windows.remove(${winId})`);
}

const fails = cases.filter((c) => !c.ok);
console.log(JSON.stringify({ total: cases.length, fails: fails.length, failed: fails }, null, 2));
process.exit(fails.length ? 1 : 0);
