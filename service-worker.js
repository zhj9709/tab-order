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
      created: new Map(),  // tabId -> { at, trigger }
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

function record(kind, trigger, phase, startedAt, rule) {
  const coldStart = phase === 'corrected' && isColdStart();
  if (coldStart) coldSampleCount++;
  samples.push({
    kind,
    trigger,
    phase, // corrected | no-op | error
    rule: rule ?? '-',
    coldStart,
    ms: Number((performance.now() - startedAt).toFixed(2)), // 相对耗时：回调入口 -> 纠正完成
    at: Date.now(),
  });
  if (samples.length > SAMPLE_LIMIT) samples = samples.slice(-SAMPLE_LIMIT);
  chrome.storage.local.set({ __prototypeMetrics: samples.slice(-500), probe: { samples, coldSampleCount } })
    .catch(() => {});
}

function moveIfNeeded(tabId, desiredIndex, startedAt, trigger, rule) {
  if (desiredIndex == null) {
    record('position', trigger, 'no-op', startedAt, rule);
    return;
  }
  const attempt = (triesLeft) => {
    chrome.tabs.move(tabId, { index: desiredIndex }, () => {
      const err = chrome.runtime.lastError;
      if (err && /dragging/i.test(err.message) && triesLeft > 0) {
        setTimeout(() => attempt(triesLeft - 1), MOVE_RETRY_MS);
        return;
      }
      record('position', trigger, err ? 'error' : 'corrected', startedAt, rule);
    });
  };
  attempt(3);
}

function activateIfNeeded(targetId, currentActiveId, kind, trigger, startedAt, rule, done) {
  if (targetId == null || targetId === currentActiveId) {
    record(kind, trigger, 'no-op', startedAt, rule);
    done?.(targetId ?? currentActiveId);
    return;
  }
  chrome.tabs.update(targetId, { active: true }, (tab) => {
    const err = chrome.runtime.lastError;
    record(kind, trigger, err || !tab ? 'error' : 'corrected', startedAt, rule);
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

chrome.tabs.onCreated.addListener((tab) => {
  const startedAt = performance.now();
  trackCreatedTab(tab.windowId, tab);
  const s = state(tab.windowId);
  s.created.set(tab.id, { at: startedAt, trigger: triggerKind(tab) });
});

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  const s = state(windowId);
  const meta = s.created.get(tabId);
  const previousActiveId = s.activeId;
  const isTransient = isTransientActivation(s, tabId);
  // 只记录稳定激活；Chrome 的临时后继不覆盖基准
  if (!isTransient) s.lastStableActivation = { fromId: previousActiveId, toId: tabId, at: performance.now() };

  if (meta) {
    s.created.delete(tabId);
    withSettings((cfg) => {
      const decision = resolveNewTabActivation({
        tab: { id: tabId, active: true },
        previousActiveId,
        settings: cfg,
      });
      if (decision) {
        const kind = decision.action === 'activate'
          ? 'new-activation-foreground'
          : 'new-activation-background';
        activateIfNeeded(decision.targetId, tabId, kind, meta.trigger, meta.at, cfg.newTabActivation);
      } else {
        record(cfg.newTabActivation === 'foreground' ? 'new-activation-foreground' : 'new-activation-background',
          meta.trigger, 'no-op', meta.at, cfg.newTabActivation);
      }
    });
  }

  if (!isTransient) pushMru(s, tabId);
  s.activeId = tabId;
});

chrome.tabs.onCreated.addListener((tab) => {
  const s = state(tab.windowId);
  const meta = s.created.get(tab.id) ?? { at: performance.now(), trigger: triggerKind(tab) };

  withSettings((cfg) => {
    const rule = cfg.newTabPosition;
    if (rule === 'default') {
      record('position', meta.trigger, 'no-op', meta.at, rule);
      return;
    }
    chrome.tabs.query({ windowId: tab.windowId }, (tabs) => {
      const created = tabs.find((t) => t.id === tab.id);
      if (!created) return;
      syncOrder(tab.windowId, tabs);
      const activeTab = tabs.find((t) => t.active && t.id !== tab.id)
        ?? tabs.find((t) => t.id === s.activeId);
      const desired = resolveInsertIndex(tabs, activeTab?.id, rule, created);
      moveIfNeeded(tab.id, desired, meta.at, meta.trigger, rule);
    });
  });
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
    record('close-activation', 'background-close', 'no-op', startedAt, 'background');
    return;
  }

  withSettings((cfg) => {
    const rule = cfg.closeActivation;
    if (rule === 'default') {
      record('close-activation', 'active-close', 'no-op', startedAt, rule);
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
