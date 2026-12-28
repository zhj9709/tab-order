import { DEFAULTS, SETTING_KEYS, normalizeSettings, resolveInsertIndex, resolveCloseActivationTarget, resolveNewTabActivation } from './core.js';
import { SAMPLE_LIMIT, triggerKind } from './probe.js';

// MV3: all listeners registered synchronously at top level so Chrome can wake
// the worker and deliver events with minimal delay.

const settingsPromise = chrome.storage.local.get(null).then((raw) => normalizeSettings(raw?.settings ?? raw));
let settings = { ...DEFAULTS };
let settingsReady = false;
settingsPromise.then((s) => { settings = s; settingsReady = true; });

const windows = new Map(); // windowId -> per-window cache
const MOVE_RETRY_MS = 50;

function withSettings(fn) {
  if (settingsReady) return fn(settings);
  return settingsPromise.then(fn);
}

function state(windowId) {
  let s = windows.get(windowId);
  if (!s) {
    s = {
      order: [],           // tab ids sorted by tab.index
      activeId: undefined, // last stable active id in this window
      mru: [],             // stable activations, most recent first
      openers: new Map(),  // childTabId -> openerTabId (live only)
      created: new Map(),  // tabId -> { at, trigger, baseId, createdActive }
      transientPostActive: null, // { id, at } Chrome 关闭后临时激活的后继
      lastStableActivation: null,// 最近一次用户/扩展稳定激活 { fromId, toId, at }
    };
    windows.set(windowId, s);
  }
  return s;
}

function syncOrder(windowId, tabs) {
  const s = state(windowId);
  const list = [...tabs].sort((a, b) => a.index - b.index);
  s.order = list.map((t) => t.id);
  const alive = new Set(s.order);
  for (const t of list) {
    if (t.openerTabId != null && alive.has(t.openerTabId)) s.openers.set(t.id, t.openerTabId);
  }
  for (const id of s.openers.keys()) if (!alive.has(id)) s.openers.delete(id);
  for (const [child, parent] of s.openers) if (!alive.has(parent) || parent === child) s.openers.delete(child);
  s.mru = s.mru.filter((id) => alive.has(id));
}

function cleanupOpenerRefs(s, tabId) {
  s.openers.delete(tabId);
  for (const [child, parent] of s.openers) if (parent === tabId) s.openers.delete(child);
}

function trackCreatedTab(windowId, tab) {
  const s = state(windowId);
  if (!s.order.includes(tab.id)) {
    const idx = Math.max(0, Math.min(tab.index ?? s.order.length, s.order.length));
    s.order.splice(idx, 0, tab.id);
  }
  if (tab.openerTabId != null) s.openers.set(tab.id, tab.openerTabId);
}

function pushMru(s, id, limit = 200) {
  if (id == null) return;
  s.mru = [id, ...s.mru.filter((x) => x !== id)].slice(0, limit);
}

// 创建 meta 只对「创建后短窗口内的首次激活」有意义：Chrome 把新标签设为 active
// 紧跟在 onCreated 之后（前台创建），后台创建的标签则永远不会走这一次激活。
// 超出窗口的激活一定是用户手动切换，绝不能被误当作新标签创建处理。
const CREATED_META_TTL_MS = 1000;

function takeCreatedMeta(s, tabId) {
  const meta = s.created.get(tabId);
  if (!meta) return null;
  s.created.delete(tabId);
  if (performance.now() - meta.at > CREATED_META_TTL_MS) return null;
  return meta;
}

// 创建 meta 只有前台创建才会被跟随的那一次 onActivated 消费；后台创建的标签
// 永远不会有这次激活。未消费的过期条目在每次创建时顺手清掉，避免 s.created 堆积。
function pruneCreatedMeta(s) {
  const now = performance.now();
  for (const [tabId, meta] of s.created) {
    if (now - meta.at > CREATED_META_TTL_MS) s.created.delete(tabId);
  }
}

// --- Metrics probe --------------------------------------------------------

let coldSampleCount = 0;
let samples = [];
const samplePromise = chrome.storage.local.get('__prototypeMetrics').then((r) => {
  samples = Array.isArray(r.__prototypeMetrics) ? r.__prototypeMetrics : [];
  coldSampleCount = samples.filter((s) => s.coldStart).length;
}).catch(() => {});

// 冷启动：重载扩展后首个纠正样本（coldSampleCount 随样本持久化）
function isColdStart() {
  return coldSampleCount === 0;
}

function record(kind, trigger, phase, startedAt, rule, tabId) {
  const coldStart = phase === 'corrected' && isColdStart();
  if (coldStart) coldSampleCount++;
  samples.push({
    kind,
    trigger,
    phase, // corrected | no-op | error
    rule: rule ?? '-',
    tabId: tabId ?? null,
    coldStart,
    ms: Number((performance.now() - startedAt).toFixed(2)), // 相对耗时：回调入口 -> 纠正完成
    at: Date.now(),
  });
  if (samples.length > SAMPLE_LIMIT) samples = samples.slice(-SAMPLE_LIMIT);
  chrome.storage.local.set({ __prototypeMetrics: samples.slice(-500), probe: { samples, coldSampleCount } })
    .catch(() => {});
}

function moveIfNeeded(tabId, desiredIndex, startedAt, trigger, rule, done) {
  if (desiredIndex == null) {
    record('position', trigger, 'no-op', startedAt, rule, tabId);
    done?.();
    return;
  }
  const attempt = (triesLeft) => {
    chrome.tabs.move(tabId, { index: desiredIndex }, () => {
      const err = chrome.runtime.lastError;
      if (err && /dragging/i.test(err.message) && triesLeft > 0) {
        setTimeout(() => attempt(triesLeft - 1), MOVE_RETRY_MS);
        return;
      }
      record('position', trigger, err ? 'error' : 'corrected', startedAt, rule, tabId);
      done?.();
    });
  };
  attempt(3);
}

function activateIfNeeded(targetId, currentActiveId, kind, trigger, startedAt, rule, done) {
  if (targetId == null || targetId === currentActiveId) {
    record(kind, trigger, 'no-op', startedAt, rule, targetId);
    done?.(targetId ?? currentActiveId);
    return;
  }
  chrome.tabs.update(targetId, { active: true }, (tab) => {
    const err = chrome.runtime.lastError;
    record(kind, trigger, err || !tab ? 'error' : 'corrected', startedAt, rule, targetId);
    done?.((err || !tab) ? currentActiveId : targetId);
  });
}

// Chrome 关闭活动标签后会先临时激活一个后继标签（onActivated 先于 onRemoved）：
// 1) 显式标记 transientPostActive（onRemoved 计算目标时写入）
// 2) 兜底：最近一次 onActivated 的前任在 250ms 内被 onRemoved，则该次激活也是临时的
function isTransientActivation(s, tabId) {
  return !!(s.transientPostActive
    && s.transientPostActive.id === tabId
    && performance.now() - s.transientPostActive.at < 1000);
}

// --- 1 & 3. New tab creation ----------------------------------------------

// 「新标签页激活方式」中，创建当下就能确定、但 Chrome 不会给 onActivated 的那一半：
// 后台创建（Ctrl+点击链接 / 后台打开）的标签若设置为「前台打开」，必须由这里主动激活。
function applyCreatedActivation(tab, meta) {
  withSettings((cfg) => {
    const rule = cfg.newTabActivation;
    const kind = rule === 'foreground' ? 'new-activation-foreground' : 'new-activation-background';
    if (rule === 'foreground' && !meta.createdActive) {
      activateIfNeeded(tab.id, meta.baseId, kind, meta.trigger, meta.at, rule);
      return;
    }
    // 前台创建 + 后台打开：交给紧随其后的 onActivated 回退，这里不重复处理。
    if (rule === 'background' && meta.createdActive) return;
    record(kind, meta.trigger, 'no-op', meta.at, rule, tab.id);
  });
}

function reconcileNewTab(tab, meta) {
  withSettings((cfg) => {
    const rule = cfg.newTabPosition;
    if (rule === 'default') {
      record('position', meta.trigger, 'no-op', meta.at, rule, tab.id);
      applyCreatedActivation(tab, meta);
      return;
    }
    chrome.tabs.query({ windowId: tab.windowId }, (tabs) => {
      const created = tabs.find((t) => t.id === tab.id);
      if (!created) return;
      syncOrder(tab.windowId, tabs);
      // 基准必须是「创建前的活动标签」：前台创建时 Chrome 已把新标签设为 active，
      // 这里用 onCreated 时刻捕获的 meta.baseId，绝不能反查 tabs.query 的当前 active。
      const base = meta.baseId != null ? tabs.find((t) => t.id === meta.baseId) : null;
      const desired = resolveInsertIndex(tabs, base?.id ?? null, rule, created);
      moveIfNeeded(tab.id, desired, meta.at, meta.trigger, rule, () => applyCreatedActivation(created, meta));
    });
  });
}

chrome.tabs.onCreated.addListener((tab) => {
  const startedAt = performance.now();
  const s = state(tab.windowId);
  // onCreated 早于 Chrome 把新标签设为 active，此刻的 s.activeId 就是「创建前的活动标签」
  const baseId = s.activeId !== tab.id ? s.activeId : null;
  trackCreatedTab(tab.windowId, tab);
  const meta = { at: startedAt, trigger: triggerKind(tab), baseId, createdActive: !!tab.active };
  pruneCreatedMeta(s);
  s.created.set(tab.id, meta);
  reconcileNewTab(tab, meta);
});

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  const s = state(windowId);
  // 创建 meta 是一次性的、且只在创建后的短窗口内有效：后台创建的标签被用户日后
  // 手动切过来时也会走这里，必须已经消费掉或已过期，否则会被误判成
  // 「新标签前台捕获」而把用户弹回原标签。
  const meta = takeCreatedMeta(s, tabId);
  const previousActiveId = s.activeId;
  const isTransient = isTransientActivation(s, tabId);
  // 只记录稳定激活；Chrome 的临时后继不覆盖基准
  if (!isTransient) s.lastStableActivation = { fromId: previousActiveId, toId: tabId, at: performance.now() };

  if (meta && meta.createdActive && !isTransient) {
    withSettings((cfg) => {
      const rule = cfg.newTabActivation;
      if (rule !== 'background') return;
      const decision = resolveNewTabActivation({
        tab: { id: tabId, active: true },
        previousActiveId: meta.baseId ?? previousActiveId,
        settings: cfg,
      });
      if (decision) {
        activateIfNeeded(decision.targetId, tabId, 'new-activation-background', meta.trigger, meta.at, rule);
      } else {
        record('new-activation-background', meta.trigger, 'no-op', meta.at, rule, tabId);
      }
    });
  }

  if (!isTransient) pushMru(s, tabId);
  s.activeId = tabId;
});

// --- 2. Close active tab -> activation target ------------------------------

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.settings) {
    settings = normalizeSettings(changes.settings.newValue ?? {});
    settingsReady = true;
    return;
  }
  for (const key of SETTING_KEYS) {
    if (changes[key]) {
      settings[key] = changes[key].newValue;
      settingsReady = true;
    }
  }
});

chrome.tabs.onRemoved.addListener((tabId, info) => {
  if (info.isWindowClosing) return;
  const startedAt = performance.now();
  const s = state(info.windowId);
  // MV3 时序：Chrome 先临时激活 postActive（onActivated），再派发 onRemoved。
  // 若当前 active 与「最近一次稳定激活」不同，则它是 Chrome 临时选的后继；
  // 选中的前提是该后继是从被关 tabId 切过来的，避免后台关闭误判。
  const la = s.lastStableActivation;
  const postActiveId = (la && la.fromId === tabId && s.activeId !== la.toId)
    ? s.activeId : null;
  if (postActiveId != null) {
    s.mru = s.mru.filter((id) => id !== postActiveId);
    s.transientPostActive = { id: postActiveId, at: performance.now() };
  }
  const wasActive = s.activeId === tabId || postActiveId != null;
  const removedTab = { id: tabId, index: s.order.indexOf(tabId) };
  const openerId = s.openers.get(tabId);

  cleanupOpenerRefs(s, tabId);
  s.order = s.order.filter((id) => id !== tabId);
  s.mru = s.mru.filter((id) => id !== tabId);
  s.created.delete(tabId);

  if (!wasActive) {
    record('close-activation', 'background-close', 'no-op', startedAt, 'background', tabId);
    return;
  }

  withSettings((cfg) => {
    const rule = cfg.closeActivation;
    if (rule === 'default') {
      record('close-activation', 'active-close', 'no-op', startedAt, rule, tabId);
      return;
    }
    // 直接用内存里的 s.order 决策，避免 onRemoved 路径上多一次 tabs.query 异步往返。
    // removedTab.index 是关闭前的槽位，正好用来判断「左/右」邻居。
    const postActive = postActiveId;
    const remainingTabs = s.order.map((id, index) => ({ id, index, active: id === postActive }));
    const mruStack = s.mru.filter((id) => id !== postActive);
    const openerMap = openerId != null ? new Map([[tabId, openerId]]) : new Map();
    const target = resolveCloseActivationTarget({
      remainingTabs,
      removedTab,
      wasActive: true,
      settings: cfg,
      mruStack,
      openerMap,
    });
    activateIfNeeded(target, postActive, 'close-activation', 'active-close', startedAt, rule, (finalId) => {
      s.transientPostActive = null;
      pushMru(s, finalId); // 只写最终稳定激活目标
      s.activeId = finalId;
    });
  });
});

// --- Cache consistency -----------------------------------------------------

chrome.tabs.onMoved.addListener((tabId, info) => {
  chrome.tabs.query({ windowId: info.windowId }, (tabs) => syncOrder(info.windowId, tabs));
});
chrome.tabs.onAttached.addListener((tabId, info) => {
  chrome.tabs.query({ windowId: info.newWindowId }, (tabs) => syncOrder(info.newWindowId, tabs));
});
chrome.tabs.onDetached.addListener((tabId, info) => {
  const s = state(info.oldWindowId);
  cleanupOpenerRefs(s, tabId);
  s.order = s.order.filter((id) => id !== tabId);
  s.mru = s.mru.filter((id) => id !== tabId);
});

// Cold-start cache hydration: MRU from Tab.lastAccessed; no postActive pollution.
chrome.tabs.query({}).then((tabs) => {
  const byWindow = new Map();
  for (const t of tabs) {
    if (!byWindow.has(t.windowId)) byWindow.set(t.windowId, []);
    byWindow.get(t.windowId).push(t);
  }
  for (const [windowId, list] of byWindow) {
    syncOrder(windowId, list);
    const s = state(windowId);
    const active = list.find((t) => t.active);
    if (active) s.activeId = active.id;
    s.mru = [...list].sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0)).map((t) => t.id);
  }
}).catch(() => {});

// --- Probe read / clear ---------------------------------------------------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'probe:get') {
    Promise.all([settingsPromise, samplePromise]).then(() => {
      sendResponse({ samples, coldSampleCount });
    });
    return true;
  }
  if (msg?.type === 'probe:clear') {
    samples = [];
    coldSampleCount = 0;
    chrome.storage.local.set({ __prototypeMetrics: [], probe: { samples: [], coldSampleCount: 0 } })
      .then(() => sendResponse({ ok: true })).catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  return false;
});
