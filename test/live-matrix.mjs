// 真机（无头 Edge）全量功能检查：
//   A) 位置 5 值 × 5 种创建方式
//   B) 激活方式 3 态 × 前台/后台创建
//   C) 正交叠加：位置 5 值 × 激活方式 3 态 × 前台/后台创建（含 left/right × 后台打开）
//   D) 边界：后台创建 + 用户手动切过去不被弹回
//
// 夹具注意：建窗口/建基准标签时必须先把规则设成 default，否则夹具自身创建的
// 「T1/T2」标签也会被扩展按位置规则移动，导致「基准在 index 1」的前提被破坏，
// 出现与产品无关的偶发失败。建好窗口后再切到待测规则。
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

const DEFAULT_CFG = { newTabPosition: 'default', closeActivation: 'default', newTabActivation: 'default' };

async function setCfg(cfg) {
  await evalJs(`(async () => { await chrome.storage.local.set(${JSON.stringify(cfg)}); await ${wait(120)}; })()`);
}

// 全过程：默认规则下建窗口（3 个标签，基准在 index 1）→ 切到待测规则 → 激活基准
async function prepare(cfg) {
  await setCfg(DEFAULT_CFG);
  return await evalJs(`(async () => {
    const win = await chrome.windows.create({ url: 'data:text/html,<title>Base</title>', focused: true });
    const mk = async (i) => (await chrome.tabs.create({ windowId: win.id, index: i, url: 'data:text/html,<title>T' + i + '</title>', active: false })).id;
    await mk(1);
    await mk(2);
    await ${wait(80)};
    const list = (await chrome.tabs.query({ windowId: win.id })).sort((x,y)=>x.index-y.index);
    const baseId = list[1].id;
    await chrome.tabs.update(baseId, { active: true });
    await ${wait(120)};
    await chrome.storage.local.set(${JSON.stringify(cfg)});
    await ${wait(120)};
    const tabs = (await chrome.tabs.query({ windowId: win.id })).sort((x,y)=>x.index-y.index);
    const baseIdx = tabs.findIndex((t) => t.id === baseId);
    return { winId: win.id, ids: tabs.map((t) => t.id), baseId, baseIndex: baseIdx, preconditionOk: baseIdx === 1 && tabs.find((t) => t.active)?.id === baseId };
  })()`);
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
    const { winId, baseId, preconditionOk } = await prepare({ newTabPosition: pos, closeActivation: 'default', newTabActivation: 'default' });
    if (!preconditionOk) throw new Error('FIXTURE PRECONDITION FAILED: base tab is not at index 1 / not active');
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
    const { winId, baseId, preconditionOk } = await prepare({ newTabPosition: 'default', closeActivation: 'default', newTabActivation: state });
    if (!preconditionOk) throw new Error('FIXTURE PRECONDITION FAILED: base tab is not at index 1 / not active');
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
      const { winId, baseId, preconditionOk } = await prepare({ newTabPosition: pos, closeActivation: 'default', newTabActivation: state });
      if (!preconditionOk) throw new Error('FIXTURE PRECONDITION FAILED: base tab is not at index 1 / not active');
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
{
  const { winId, baseId, preconditionOk } = await prepare({ newTabPosition: 'default', closeActivation: 'default', newTabActivation: 'background' });
  if (!preconditionOk) throw new Error('FIXTURE PRECONDITION FAILED: base tab is not at index 1 / not active');
  const created = await runCreate(winId, baseId, { kind: 'create', active: false, opener: true });
  await evalJs(`(async () => { await chrome.tabs.update(${created.id}, { active: true }); await ${wait(250)}; })()`);
  const after = await evalJs(`(async () => { const tabs = await chrome.tabs.query({ windowId: ${winId} }); return tabs.find((x) => x.active)?.id; })()`);
  cases.push({ group: 'D', mode: '后台创建→手动切过去', pos: 'background', expected: created.id, got: after, ok: after === created.id });
  await evalJs(`chrome.windows.remove(${winId})`);
}

// E) AC-7②：opener 已关时回退最近使用顺序（真机）
{
  const { winId, baseId, preconditionOk } = await prepare({ newTabPosition: 'default', closeActivation: 'opener', newTabActivation: 'default' });
  if (!preconditionOk) throw new Error('FIXTURE PRECONDITION FAILED: base tab is not at index 1 / not active');
  const ev = await evalJs(`(async () => {
    const tabs = (await chrome.tabs.query({ windowId: ${winId} })).sort((a,b)=>a.index-b.index);
    const others = tabs.map(t => t.id).filter(id => id !== ${baseId});
    const leftId = others[0];
    // 建一个 opener=base 的子标签
    const child = await chrome.tabs.create({ windowId: ${winId}, url: 'data:text/html,<title>Child</title>', active: false, openerTabId: ${baseId} });
    await new Promise(r => setTimeout(r, 150));
    // 先点 leftId（MRU 顶），再点 child（MRU 顶）→ MRU = [child, leftId, base]
    await chrome.tabs.update(leftId, { active: true });
    await new Promise(r => setTimeout(r, 80));
    await chrome.tabs.update(child.id, { active: true });
    await new Promise(r => setTimeout(r, 80));
    // 关掉 opener（base，后台关闭，不抢焦点）
    await chrome.tabs.remove(${baseId});
    await new Promise(r => setTimeout(r, 150));
    // 关掉活动标签 child：opener 已关 → 期望回退 MRU 里第一个存活的 leftId
    const activeBefore = (await chrome.tabs.query({ windowId: ${winId} })).find(x => x.active)?.id;
    await chrome.tabs.remove(child.id);
    await new Promise(r => setTimeout(r, 250));
    const after = (await chrome.tabs.query({ windowId: ${winId} })).sort((a,b)=>a.index-b.index);
    return { childId: child.id, leftId, activeBefore, activeId: after.find(x => x.active)?.id, remaining: after.map(x => x.id) };
  })()`);
  cases.push({ group: 'E', mode: 'opener已关→MRU', pos: 'closeActivation=opener', expected: ev.leftId, got: ev.activeId, ok: ev.activeId === ev.leftId });
  await evalJs(`chrome.windows.remove(${winId})`);
}

const byGroup = {};
for (const c of cases) { byGroup[c.group] ??= { total: 0, fails: 0 }; byGroup[c.group].total++; if (!c.ok) byGroup[c.group].fails++; }
const fails = cases.filter((c) => !c.ok);
console.log(JSON.stringify({ total: cases.length, fails: fails.length, byGroup, failed: fails }, null, 2));
process.exit(fails.length ? 1 : 0);
