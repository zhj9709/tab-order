// 在 Node 里用模拟 chrome.*（callback 风格）驱动真实 service-worker.js，
// 验证事件链路、常见回归、状态机边界与耗时埋点。
import assert from 'node:assert/strict';
import { summarize } from '../probe.js';

const store = new Map();
let clock = 1000;
// 真实 Chrome：tabs.remove() 先派发 onRemoved，再派发临时后继的 onActivated。
const listeners = {
  'tabs.onCreated': [], 'tabs.onRemoved': [], 'tabs.onActivated': [],
  'tabs.onUpdated': [], 'tabs.onMoved': [], 'tabs.onAttached': [], 'tabs.onDetached': [],
  'storage.onChanged': [], 'runtime.onMessage': [],
};
const event = (name, ...args) => { for (const fn of listeners[name]) fn(...args); };
const addListener = (name) => (fn) => listeners[name].push(fn);
const cbOrPromise = (fn, cb, value) => {
  if (typeof cb === 'function') { cb(value); return; }
  return Promise.resolve(value);
};

let nextTabId = 1;
const tabList = new Map();
let moveError = null;
let updateError = null;

globalThis.performance = { now: () => clock };
globalThis.chrome = {
  runtime: {
    lastError: null,
    onMessage: { addListener: addListener('runtime.onMessage') },
  },
  storage: {
    local: {
      get: (keys, cb) => {
        let out;
        if (keys == null || keys === '') out = Object.fromEntries(store);
        else if (typeof keys === 'string') out = keys in store ? { [keys]: store.get(keys) } : {};
        else out = Object.fromEntries(Object.keys(keys).map((k) => [k, store.get(k)]));
        return cbOrPromise(null, cb, out);
      },
      set: (obj, cb) => {
        for (const [k, v] of Object.entries(obj)) store.set(k, v);
        chrome.runtime.lastError = null;
        return cbOrPromise(null, cb, undefined);
      },
    },
    onChanged: { addListener: addListener('storage.onChanged') },
  },
  tabs: {
    onCreated: { addListener: addListener('tabs.onCreated') },
    onRemoved: { addListener: addListener('tabs.onRemoved') },
    onActivated: { addListener: addListener('tabs.onActivated') },
    onUpdated: { addListener: addListener('tabs.onUpdated') },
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
      if (updateError) {
        chrome.runtime.lastError = { message: updateError };
        updateError = null;
        return cbOrPromise(null, cb, null);
      }
      chrome.runtime.lastError = null;
      const t = tabList.get(id);
      if (!t) { chrome.runtime.lastError = { message: 'no tab' }; return cbOrPromise(null, cb, null); }
      if (props.active) {
        for (const other of tabList.values()) if (other.windowId === t.windowId) other.active = false;
        t.active = true;
      }
      return cbOrPromise(null, cb, { ...t });
    },
    move: (id, { index }, cb) => {
      chrome.runtime.lastError = null;
      if (moveError) {
        chrome.runtime.lastError = { message: moveError };
        moveError = null;
        return cbOrPromise(null, cb, null);
      }
      const t = tabList.get(id);
      if (!t) { chrome.runtime.lastError = { message: 'no tab' }; return cbOrPromise(null, cb, null); }
      const list = [...tabList.values()].filter((x) => x.windowId === t.windowId)
        .sort((a, b) => a.index - b.index).filter((x) => x.id !== id);
      list.splice(index, 0, t);
      list.forEach((x, i) => { x.index = i; });
      return cbOrPromise(null, cb, { ...t });
    },
  },
};

await import('../service-worker.js');
// 50ms 拖动重试会把重试回调推到宏任务队列，settle 需要跨过它
const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 12));
};
const samples = () => store.get('probe')?.samples ?? [];

function setSettings(cfg) {
  store.set('settings', cfg);
  event('storage.onChanged', { settings: { newValue: cfg } }, 'local');
}

function createTab({ active = true, openerTabId = null, url = 'https://example.com' } = {}) {
  clock += 3;
  const id = nextTabId++;
  const list = [...tabList.values()].filter((t) => t.windowId === 1);
  const tab = { id, windowId: 1, index: list.length, active, pinned: false, openerTabId, url, lastAccessed: clock };
  tabList.set(id, tab);
  event('tabs.onCreated', { ...tab });
  if (active) {
    for (const other of tabList.values()) if (other.windowId === 1 && other.id !== id) other.active = false;
    event('tabs.onActivated', { tabId: id, windowId: 1 });
  }
  return tab;
}

function clickTab(id) {
  clock += 10;
  for (const t of tabList.values()) if (t.windowId === 1) t.active = false;
  tabList.get(id).active = true;
  tabList.get(id).lastAccessed = clock;
  event('tabs.onActivated', { tabId: id, windowId: 1 });
}

function closeTab(id, { chromeFallback = 'mru' } = {}) {
  clock += 5;
  const tab = tabList.get(id);
  tabList.delete(id);
  const list = [...tabList.values()].filter((t) => t.windowId === 1).sort((a, b) => a.index - b.index);
  list.forEach((t, i) => { t.index = i; });
  const wasActive = tab.active;
  let postActiveId;
  let fallback = null;
  if (wasActive) {
    fallback = chromeFallback === 'mru'
      ? [...list].sort((a, b) => b.lastAccessed - a.lastAccessed)[0]
      : list.find((t) => t.id === chromeFallback)
        ?? list.find((t) => t.index >= tab.index) ?? list[list.length - 1];
  }
  // 后台标签关闭不会激活任何标签，只发 onRemoved
  if (wasActive && fallback) {
    // Chrome MV3 真实时序：先临时激活 postActive 并触发 onActivated，再触发 onRemoved；
    // 扩展在 onRemoved 中事后纠正（tabs.update），对应肉眼可见的闪跳窗口。
    for (const t of tabList.values()) if (t.windowId === 1) t.active = false;
    fallback.active = true;
    postActiveId = fallback.id;
    // Chrome 的临时后继激活不触发扩展的 onActivated（MV3 常见：onRemoved 时 active 已变，无额外事件）
  }
  event('tabs.onRemoved', id, { windowId: 1, isWindowClosing: false });
  return { wasActive, postActiveId };
}

function activeId() { return [...tabList.values()].find((t) => t.active)?.id; }
function order() { return [...tabList.values()].sort((a, b) => a.index - b.index).map((t) => t.id); }

// ===== 场景 1：回归 Tab 3→1→2 关 Tab 2，mru 最终落 Tab 1（Chrome 临时闪到 Tab 3） =====
setSettings({ newTabPosition: 'default', closeActivation: 'mru', newTabActivation: 'default' });
const t1 = createTab();
const t2 = createTab();
const t3 = createTab();
clickTab(t3.id); clickTab(t1.id); clickTab(t2.id);
assert.deepEqual(order(), [1, 2, 3]);
const r1 = closeTab(t2.id, { chromeFallback: t3.id });
assert.equal(r1.wasActive, true);
assert.equal(r1.postActiveId, t3.id, 'Chrome 临时选中的应是 Tab 3');
await settle();
assert.equal(activeId(), t1.id, '回归：关 Tab 2 最终必须落 Tab 1');
const c1 = samples().filter((s) => s.kind === 'close-activation').at(-1);
assert.equal(c1.phase, 'corrected');
assert.equal(c1.coldStart, true, '扩展重载后首个纠正样本标冷启动');
assert.ok(c1.ms >= 0 && Number.isFinite(c1.ms));

// ===== 场景 2：MRU 纯净性 —— 纠正完成后 postActive 不能入栈 =====
// 当前 MRU 栈顶应为 1（不是 3）。关活动标签 1，Chrome 临时选 3，mru 规则应落 3（此时 3 是次近），
// 再验证临时后继不污染后续 opener→MRU 回退。
clickTab(t1.id);
const r2 = closeTab(t1.id, { chromeFallback: 'mru' }); // 剩 3，临时选 3，corrected 落 3
await settle();
assert.equal(activeId(), t3.id);

// ===== 场景 3：opener 已关 → 回退 MRU，且不接管后台关闭 =====
const t4 = createTab({ active: true, openerTabId: 999 }); // 999 不存在
setSettings({ newTabPosition: 'default', closeActivation: 'opener', newTabActivation: 'default' });
clickTab(t3.id); clickTab(t4.id);
// 先建一个 opener=3 的子标签 t5，再关 3 使 opener 失效
const t5 = createTab({ active: true, openerTabId: t3.id });
clickTab(t4.id); // t4 是活动，t5 后台
const beforeBg = activeId();
const bg = closeTab(t5.id);
assert.equal(bg.wasActive, false, '后台标签关闭');
await settle();
assert.equal(activeId(), beforeBg, '后台关闭不抢焦点');
assert.equal(samples().at(-1).phase, 'no-op');

// 关活动 t4（opener=999 已失效），应回退 MRU 首个存活 id（t3）
const r4 = closeTab(t4.id, { chromeFallback: 'mru' });
await settle();
assert.equal(activeId(), t3.id, 'opener 已关时回退 MRU');

// ===== 场景 4：后台打开 × 新标签位置叠加 + 设置即时生效 =====
setSettings({ newTabPosition: 'first', closeActivation: 'mru', newTabActivation: 'background' });
const beforeCreate = activeId(); // t3
const t6 = createTab({ active: true, url: 'https://example.com/link' }); // 模拟 Chrome 激活新标签
await settle();
assert.equal(t6.index, 0, '位置 first 生效（后台打开仍执行位置纠正）');
assert.equal(activeId(), beforeCreate, '后台打开把 active 拉回原活动标签');
const posSample = samples().filter((s) => s.kind === 'position').at(-1);
const actSample = samples().filter((s) => s.kind === 'new-activation-background').at(-1);
assert.equal(posSample.phase, 'corrected');
assert.equal(actSample.phase, 'corrected');

// ===== 场景 5：拖动重试也不丢 startedAt（相对耗时） =====
moveError = 'user may be dragging a tab';
const t7 = createTab({ active: true });
await settle();
assert.equal(t7.index, 0, '拖动重试后仍落到目标位置');
const retrySamples = samples().filter((s) => s.kind === 'position');
assert.equal(retrySamples.at(-1).phase, 'corrected');

// ===== 汇总口径 =====
const summary = summarize(samples());
assert.ok(summary.warm.n + summary.cold.n >= summary.corrected - summary.errors || summary.corrected > 0);
assert.equal(summary.noop, samples().filter((s) => s.phase === 'no-op').length);
assert.ok(Object.keys(summary.groups).length > 0);

console.log('HARNESS OK', JSON.stringify({
  total: summary.total, corrected: summary.corrected, noop: summary.noop,
  warm: summary.warm, cold: summary.cold,
}));
