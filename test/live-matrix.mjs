// 真机（无头 Edge）全量功能检查：
//   A) 位置 5 值 × 5 种创建方式
//   B) 激活方式 3 态 × 前台/后台创建
//   C) 正交叠加：位置 5 值 × 激活方式 3 态 × 前台/后台创建（含 left/right × 后台打开）
//   D) 边界：后台创建 + 用户手动切过去不被弹回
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
    await mk(1);
    await mk(2);
    await ${wait(60)};
    const list = (await chrome.tabs.query({ windowId: win.id })).sort((x,y)=>x.index-y.index);
    await chrome.tabs.update(list[1].id, { active: true });
    await ${wait(80)};
    const tabs = (await chrome.tabs.query({ windowId: win.id })).sort((x,y)=>x.index-y.index);
    return { winId: win.id, ids: tabs.map((t) => t.id) };
  })()`);
}

async function setCfg(cfg) {
  await evalJs(`(async () => { await chrome.storage.local.set(${JSON.stringify(cfg)}); await ${wait(120)}; })()`);
}

// 通用：在 winId 里执行一次创建动作，返回新标签的最终 index / active
async function runCreate(winId, baseId, mode) {
  return await evalJs(`(async () => {
    let created;
    if (${mode.kind === 'duplicate' ? 'true' : 'false'}) {
      created = await chrome.tabs.duplicate(${baseId});
    } else {
      const props = { windowId: ${winId}, url: ${mode.kind === 'ctrlT' ? "'chrome://newtab/'" : "'data:text/html,<title>New</title>'"}, active: ${mode.active} };
      ${mode.opener ? 'props.openerTabId = ' + baseId + ';' : ''}
      created = await chrome.tabs.create(props);
    }
    await ${wait(320)};
    const tabs = (await chrome.tabs.query({ windowId: ${winId} })).sort((a,b)=>a.index-b.index);
    const me = tabs.find((x) => x.id === created.id);
    return { id: created.id, index: me?.index, activeId: tabs.find((x) => x.active)?.id };
  })()`);
}

const cases = [];
const positions = ['default', 'first', 'last', 'left', 'right'];
const modes = [
  { name: '前台新建', kind: 'create', active: true, naturalDefault: 3 },
  { name: '后台新建', kind: 'create', active: false, opener: true, naturalDefault: 3 },
  { name: 'opener点击', kind: 'create', active: true, opener: true, naturalDefault: 3 },
  { name: '复制标签页', kind: 'duplicate', naturalDefault: 2 },
  { name: 'Ctrl+T/+', kind: 'ctrlT', active: true, naturalDefault: 3 },
];

// A) 位置 5 值 × 5 种创建方式
for (const mode of modes) {
  for (const pos of positions) {
    await setCfg({ newTabPosition: pos, closeActivation: 'default', newTabActivation: 'default' });
    const { winId, ids } = await makeWindow();
    const baseId = ids[1];
    const created = await runCreate(winId, baseId, mode);
    const expected = pos === 'default' ? mode.naturalDefault : pos === 'first' ? 0 : pos === 'last' ? 3 : pos === 'left' ? 1 : 2;
    const expectActive = mode.kind === 'create' && mode.active === false ? baseId : created.id;
    const okIndex = created.index === expected;
    const okActive = created.activeId === expectActive;
    cases.push({ group: 'A', mode: mode.name, pos, expected, got: created.index, ok: okIndex && okActive, activeId: created.activeId, expectActive });
    await evalJs(`chrome.windows.remove(${winId})`);
  }
}

// B) 激活方式 3 态 × 前台/后台创建
for (const state of ['default', 'background', 'foreground']) {
  for (const activeCreate of [true, false]) {
    await setCfg({ newTabPosition: 'default', closeActivation: 'default', newTabActivation: state });
    const { winId, ids } = await makeWindow();
    const baseId = ids[1];
    const created = await runCreate(winId, baseId, { kind: 'create', active: activeCreate, opener: true });
    const expectedActive = state === 'default' ? (activeCreate ? created.id : baseId)
      : state === 'background' ? baseId : created.id;
    cases.push({ group: 'B', mode: activeCreate ? '前台创建' : '后台创建', pos: 'activation=' + state, expected: expectedActive, got: created.activeId, ok: created.activeId === expectedActive });
    await evalJs(`chrome.windows.remove(${winId})`);
  }
}

// C) 正交叠加：位置 × 激活方式 × 创建前后台
for (const pos of positions) {
  for (const state of ['background', 'foreground']) {
    for (const activeCreate of [true, false]) {
      await setCfg({ newTabPosition: pos, closeActivation: 'default', newTabActivation: state });
      const { winId, ids } = await makeWindow();
      const baseId = ids[1];
      const created = await runCreate(winId, baseId, { kind: 'create', active: activeCreate, opener: true });
      const expectedIndex = pos === 'default' ? 3 : pos === 'first' ? 0 : pos === 'last' ? 3 : pos === 'left' ? 1 : 2;
      const expectedActive = state === 'background' ? baseId : created.id;
      const okIndex = created.index === expectedIndex;
      const okActive = created.activeId === expectedActive;
      cases.push({ group: 'C', mode: activeCreate ? '前台创建' : '后台创建', pos: `${pos}×${state}`, expected: expectedIndex, got: created.index, ok: okIndex && okActive, activeId: created.activeId, expectActive: expectedActive });
      await evalJs(`chrome.windows.remove(${winId})`);
    }
  }
}

// D) 边界：后台创建 + 用户手动切过去不被弹回
await setCfg({ newTabPosition: 'default', closeActivation: 'default', newTabActivation: 'background' });
{
  const { winId, ids } = await makeWindow();
  const created = await runCreate(winId, ids[1], { kind: 'create', active: false, opener: true });
  await evalJs(`(async () => { await chrome.tabs.update(${created.id}, { active: true }); await ${wait(250)}; })()`);
  const after = await evalJs(`(async () => { const tabs = await chrome.tabs.query({ windowId: ${winId} }); return tabs.find((x) => x.active)?.id; })()`);
  cases.push({ group: 'D', mode: '后台创建→手动切过去', pos: 'background', expected: created.id, got: after, ok: after === created.id });
  await evalJs(`chrome.windows.remove(${winId})`);
}

const byGroup = {};
for (const c of cases) { byGroup[c.group] ??= { total: 0, fails: 0 }; byGroup[c.group].total++; if (!c.ok) byGroup[c.group].fails++; }
const fails = cases.filter((c) => !c.ok);
console.log(JSON.stringify({ total: cases.length, fails: fails.length, byGroup, failed: fails }, null, 2));
process.exit(fails.length ? 1 : 0);
