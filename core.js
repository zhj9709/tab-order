// 纯决策逻辑：不碰 chrome.*，便于 node --test 直接回归。

export const DEFAULTS = Object.freeze({
  newTabPosition: 'default',     // default | first | last | left | right
  closeActivation: 'default',    // default | first | last | left | right | mru | opener
  newTabActivation: 'default',   // default | background | foreground
});

export const SETTING_KEYS = Object.freeze(Object.keys(DEFAULTS));

const VALID_VALUES = {
  newTabPosition: ['default', 'first', 'last', 'left', 'right'],
  closeActivation: ['default', 'first', 'last', 'left', 'right', 'mru', 'opener'],
  newTabActivation: ['default', 'background', 'foreground'],
};

export function normalizeSettings(raw = {}) {
  const out = { ...DEFAULTS };
  for (const key of SETTING_KEYS) {
    if (typeof raw[key] === 'string' && VALID_VALUES[key].includes(raw[key])) {
      out[key] = raw[key];
    }
  }
  return out;
}

function sortedTabs(tabs) {
  return [...tabs].sort((a, b) => a.index - b.index);
}

/**
 * 新标签页插入位置。返回 null 表示不纠正。
 * tabs 包含待插入的新标签；activeTabId 是创建前的活动标签 id（不是新标签自己）。
 * 边界（designer 钉死）：当前标签左/右在首尾时退化为最前/最后，不静默失效。
 */
export function resolveInsertIndex(tabs, activeTabId, position, insertedTab = null) {
  if (position === 'default') return null;
  const list = sortedTabs(tabs);
  if (list.length < 2) return null;

  const pinnedCount = list.filter((t) => t.pinned).length;
  // pinned 只能在 pinned 段内移动；普通标签只能在 pinned 段之后移动
  const min = insertedTab?.pinned ? 0 : pinnedCount;
  const max = insertedTab?.pinned ? pinnedCount - 1 : list.length - 1;
  if (min > max) return null;

  const preOrder = insertedTab ? list.filter((t) => t.id !== insertedTab.id) : list;
  const base = activeTabId == null ? null : list.find((t) => t.id === activeTabId);
  const r = base == null ? -1 : preOrder.findIndex((t) => t.id === activeTabId);
  let index;
  switch (position) {
    case 'first': index = min; break;
    case 'last': index = max; break;
    // r === 0 (or reference lost) degrades to first, never silently fails.
    case 'left': index = r <= 0 ? min : base.index; break;
    // r === preOrder.length - 1 (or reference lost) degrades to last.
    case 'right': index = r < 0 || r >= preOrder.length - 1 ? max : base.index + 1; break;
    default: return null;
  }
  return Math.max(min, Math.min(max, index));
}

/**
 * 关闭活动标签后的激活目标。返回 tab id 或 null（null = 交给 Chrome 默认）。
 * wasActive=false 时永远返回 null：后台标签关闭不抢焦点。
 * removedTab.index 使用「关闭后的 index 槽位」（= 关闭前 index），见 service-worker.js。
 * 边界（designer 钉死）：
 *  - 左/右无邻居时退化为最前/最后剩余标签
 *  - opener 已关时回退到「最近使用顺序」，不直接掉回 Chrome 默认
 */
export function resolveCloseActivationTarget({
  remainingTabs,
  removedTab,
  wasActive,
  settings,
  mruStack = [],
  openerMap = new Map(),
}) {
  if (!wasActive || !removedTab) return null;
  const list = sortedTabs(remainingTabs);
  if (list.length === 0) return null;
  const mode = settings.closeActivation;
  if (mode === 'default') return null;

  const mruPick = () => {
    const byId = new Map(list.map((t) => [t.id, t]));
    for (const id of mruStack) {
      if (byId.has(id)) return id;
    }
    // MRU 栈缺项时按 lastAccessed 兜底，仍属于「最近使用顺序」
    return [...list].sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0].id;
  };

  switch (mode) {
    case 'first': return list[0].id;
    case 'last': return list[list.length - 1].id;
    case 'left': {
      if (removedTab.index == null) return list[0].id;
      const left = list.filter((t) => t.index < removedTab.index);
      return left.length ? left[left.length - 1].id : list[0].id;
    }
    case 'right': {
      if (removedTab.index == null) return list[list.length - 1].id;
      const right = list.filter((t) => t.index >= removedTab.index);
      return right.length ? right[0].id : list[list.length - 1].id;
    }
    case 'mru': return mruPick();
    case 'opener': {
      const openerId = openerMap.get(removedTab.id);
      if (openerId != null && list.some((t) => t.id === openerId)) return openerId;
      return mruPick();
    }
    default: return null;
  }
}

/**
 * 新标签激活方式：{action:'activate'|'deactivate', targetId} 或 null（不干预）。
 * 边界（designer 钉死）：「后台打开」与「新标签位置」叠加，位置照常生效，只不改 active。
 */
export function resolveNewTabActivation({ tab, previousActiveId, settings }) {
  if (settings.newTabActivation === 'foreground' && !tab.active) {
    return { action: 'activate', targetId: tab.id };
  }
  if (settings.newTabActivation === 'background' && tab.active) {
    if (previousActiveId != null && previousActiveId !== tab.id) {
      return { action: 'deactivate', targetId: previousActiveId };
    }
  }
  return null;
}
