// 规则矩阵：位置 5 值 × 创建方式，激活方式 3 态 × 创建方式。
// 用 Node 模拟 chrome.* 驱动真实 service-worker.js，断言最终 index 与 active。
import assert from 'node:assert/strict';

const store = new Map();
let clock = 1000;
const listeners = {
  'tabs.onCreated': [], 'tabs.onRemoved': [], 'tabs.onActivated': [],
  'tabs.onMoved': [], 'tabs.onAttached': [], 'tabs.onDetached': [],
  'storage.onChanged': [], 'runtime.onMessage': [],
};
const event = (name, ...args) => { for (const fn of listeners[name]) fn(...args); };
const addListener = (name) => (fn) => listeners[name].push(fn);
const cbOrPromise = (fn, cb, value) => { if (typeof cb === 'function') { cb(value); return; } return Promise.resolve(value); };

let nextTabId = 1;
const tabList = new Map();
let nextWindowId = 100;

globalThis.performance = { now: () => clock };
globalThis.chrome = {
  runtime: { lastError: null, onMessage: { addListener: addListener('runtime.onMessage') } },
  storage: {
    local: {
      get: (keys, cb) => {
        let out;
        if (keys == null || keys === '') out = Object.fromEntries(store);
        else if (typeof keys === 'string') out = keys in store ? { [keys]: store.get(keys) } : {};
        else out = Object.fromEntries(Object.keys(keys).map((k) => [k, store.get(k)]));
        return cbOrPromise(null, cb, out);
      },
      set: (obj, cb) => { for (const [k, v] of Object.entries(obj)) store.set(k, v); chrome.runtime.lastError = null; return cbOrPromise(null, cb, undefined); },
    },
    onChanged: { addListener: addListener('storage.onChanged') },
  },
  tabs: {
    onCreated: { addListener: addListener('tabs.onCreated') },
    onRemoved: { addListener: addListener('tabs.onRemoved') },
    onActivated: { addListener: addListener('tabs.onActivated') },
    onMoved: { addListener: addListener('tabs.onMoved') },
    onAttached: { addListener: addListener('tabs.onAttached') },
    onDetached: { addListener: addListener('tabs.onDetached') },
    query: (q, cb) => {
      const list = [...tabList.values()]
        .filter((t) => (q.windowId == null || t.windowId === q.windowId) && (q.active == null || t.active === q.active))
        .sort((a, b) => a.index - b.index).map((t) => ({ ...t }));
      return cbOrPromise(null, cb, list);
    },
    update: (id, props, cb) => {
      chrome.runtime.lastError = null;
      const t = tabList.get(id);
      if (!t) { chrome.runtime.lastError = { message: 'no tab' }; return cbOrPromise(null, cb, null); }
      if (props.active) {
        for (const other of tabList.values()) if (other.windowId === t.windowId) other.active = false;
        t.active = true;
        t.lastAccessed = ++clock;
        event('tabs.onActivated', { tabId: id, windowId: t.windowId });
      }
      return cbOrPromise(null, cb, { ...t });
    },
    move: (id, { index }, cb) => {
      chrome.runtime.lastError = null;
      const t = tabList.get(id);
      if (!t) { chrome.runtime.lastError = { message: 'no tab' }; return cbOrPromise(null, cb, null); }
      const list = [...tabList.values()].filter((x) => x.windowId === t.windowId)
        .sort((a, b) => a.index - b.index).filter((x) => x.id !== id);
      const clamped = Math.max(0, Math.min(index, list.length));
      list.splice(clamped, 0, t);
      list.forEach((x, i) => { x.index = i; });
      return cbOrPromise(null, cb, { ...t });
    },
  },
};

await import('../service-worker.js');
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 8)); };
const setSettings = (cfg) => { store.set('settings', cfg); event('storage.onChanged', { settings: { newValue: cfg } }, 'local'); };

function order(winId) { return [...tabList.values()].filter((t) => t.windowId === winId).sort((a, b) => a.index - b.index).map((t) => t.id); }
function activeId(winId) { return [...tabList.values()].find((t) => t.windowId === winId && t.active)?.id; }

async function makeWindow() {
  const winId = nextWindowId++;
  const ids = [];
  for (let i = 0; i < 3; i++) {
    clock += 3;
    const id = nextTabId++;
    const tab = { id, windowId: winId, index: i, active: i === 1, pinned: false, openerTabId: null, url: 'https://example.com', lastAccessed: clock };
    tabList.set(id, tab);
    ids.push(id);
    if (tab.active) event('tabs.onActivated', { tabId: id, windowId: winId });
  }
  await settle();
  return { winId, ids }; // ids[1] 为活动标签（基准），index 1
}

async function createIn(winId, { active = true, openerTabId = null, atIndex = null } = {}) {
  clock += 3;
  const id = nextTabId++;
  const list = [...tabList.values()].filter((t) => t.windowId === winId).sort((a, b) => a.index - b.index);
  const index = atIndex == null ? list.length : atIndex;
  const tab = { id, windowId: winId, index, active, pinned: false, openerTabId, url: 'https://example.com/new', lastAccessed: clock };
  list.splice(index, 0, tab);
  list.forEach((x, i) => { x.index = i; });
  tabList.set(id, tab);
  event('tabs.onCreated', { ...tab });
  if (active) {
    for (const other of tabList.values()) if (other.windowId === winId) other.active = false;
    tab.active = true;
    event('tabs.onActivated', { tabId: id, windowId: winId });
  }
  return tab;
}

const results = [];
const positions = ['default', 'first', 'last', 'left', 'right'];
const modes = [
  { name: '前台新建(Ctrl+T)', active: true, atIndex: null },
  { name: '后台新建(链接)', active: false, atIndex: null, opener: true },
  { name: '_blank点击', active: true, atIndex: null, opener: true },
  { name: '复制标签页', active: true, atIndex: 2 }, // 复制 base(index1) → 插在 2
];

for (const mode of modes) {
  for (const pos of positions) {
    setSettings({ newTabPosition: pos, closeActivation: 'default', newTabActivation: 'default' });
    const { winId, ids } = await makeWindow();
    const created = await createIn(winId, { active: mode.active, atIndex: mode.atIndex, openerTabId: mode.opener ? ids[1] : null });
    await settle();
    const ord = order(winId);
    const idx = ord.indexOf(created.id);
    let expected;
    if (pos === 'default') expected = mode.atIndex == null ? 3 : mode.atIndex;
    else if (pos === 'first') expected = 0;
    else if (pos === 'last') expected = 3;
    else if (pos === 'left') expected = mode.atIndex == null ? 1 : 1; // base(index1) 的槽位
    else expected = 2; // right of base
    results.push({ mode: mode.name, pos, got: idx, expected });
    assert.equal(idx, expected, `${mode.name} / ${pos}: 期望 index ${expected}，实际 ${idx}`);
    if (mode.active) assert.equal(activeId(winId), created.id, `${mode.name} / ${pos}: 前台创建应保持新标签 active`);
    else assert.equal(activeId(winId), ids[1], `${mode.name} / ${pos}: 后台创建不应抢焦点`);
  }
}

// 激活方式 3 态 × 创建方式
const actStates = ['default', 'background', 'foreground'];
for (const state of actStates) {
  for (const activeCreate of [true, false]) {
    setSettings({ newTabPosition: 'default', closeActivation: 'default', newTabActivation: state });
    const { winId, ids } = await makeWindow();
    const base = ids[1];
    const created = await createIn(winId, { active: activeCreate, openerTabId: base });
    await settle();
    const expectActive = state === 'default' ? (activeCreate ? created.id : base)
      : state === 'background' ? base
      : created.id;
    const got = activeId(winId);
    results.push({ mode: activeCreate ? '前台创建' : '后台创建', pos: `activation=${state}`, got, expected: expectActive });
    assert.equal(got, expectActive, `激活方式 ${state} / ${activeCreate ? '前台' : '后台'}创建：期望 active ${expectActive}，实际 ${got}`);
  }
}

// 回归：后台创建（规则 background），用户稍后手动切过去不能被弹回
setSettings({ newTabPosition: 'default', closeActivation: 'default', newTabActivation: 'background' });
{
  const { winId, ids } = await makeWindow();
  const base = ids[1];
  const created = await createIn(winId, { active: false, openerTabId: base });
  await settle();
  assert.equal(activeId(winId), base, '后台创建后 active 仍在原标签');
  // 用户手动点击该后台标签
  for (const t of tabList.values()) if (t.windowId === winId) t.active = false;
  created.active = true;
  event('tabs.onActivated', { tabId: created.id, windowId: winId });
  await settle();
  assert.equal(activeId(winId), created.id, '用户手动切到后台创建的标签后必须留在该标签');
  console.log('REGRESSION OK: 后台创建的标签被手动激活后不再弹回');
}

// 汇总输出
const fails = results.filter((r) => r.got !== r.expected);
console.log(`MATRIX OK: ${results.length} 项断言全部通过`);
console.log(JSON.stringify({ cases: results.length, fails: fails.length }));
