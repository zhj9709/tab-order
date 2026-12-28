import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULTS, normalizeSettings,
  resolveInsertIndex, resolveCloseActivationTarget, resolveNewTabActivation,
} from '../core.js';

// tabs 列表均「包含待插入的新标签」（与 onCreated 后 tabs.query 的返回一致）
const tabs = (arr) => arr.map(([id, index, extra = {}]) => ({ id, index, active: false, pinned: false, ...extra }));
const settings = (over = {}) => ({ ...DEFAULTS, ...over });

// ===== 回归用例：Tab 1 → Tab 2 → Tab 3；点击 3 → 1 → 2；关闭 Tab 2 最终落 Tab 1 =====
test('回归：Tab 3→1→2 关 Tab 2，mru 命中 Tab 1', () => {
  // 点击顺序 3, 1, 2 => MRU 栈顶为 2，次为 1
  const mruStack = [2, 1, 3];
  const remaining = tabs([[1, 0], [3, 1]]);
  const target = resolveCloseActivationTarget({
    remainingTabs: remaining,
    removedTab: { id: 2, index: 1 },
    wasActive: true,
    settings: settings({ closeActivation: 'mru' }),
    mruStack,
  });
  assert.equal(target, 1);
});

test('回归：同一序列 closeActivation=right / left 的落点', () => {
  const remaining = tabs([[1, 0], [3, 1]]);
  assert.equal(resolveCloseActivationTarget({
    remainingTabs: remaining, removedTab: { id: 2, index: 1 }, wasActive: true,
    settings: settings({ closeActivation: 'right' }),
  }), 3);
  assert.equal(resolveCloseActivationTarget({
    remainingTabs: remaining, removedTab: { id: 2, index: 1 }, wasActive: true,
    settings: settings({ closeActivation: 'left' }),
  }), 1);
});

// ===== designer 钉死的边界 =====
test('边界：当前标签左/右在首尾退化为最前/最后，不静默失效', () => {
  // 3 个已有标签 + 1 个新标签在 index 3；active=10 在最前，active=30 在最后
  const list = tabs([[10, 0, { active: true }], [20, 1], [30, 2], [99, 3]]);
  assert.equal(resolveInsertIndex(list, 10, 'left', { pinned: false }), 0);
  assert.equal(resolveInsertIndex(list, 30, 'right', { pinned: false }), 3);
  assert.equal(resolveInsertIndex(list, 10, 'right', { pinned: false }), 1);
  assert.equal(resolveInsertIndex(list, 30, 'left', { pinned: false }), 2);
  assert.equal(resolveInsertIndex(list, 10, 'first', { pinned: false }), 0);
  assert.equal(resolveInsertIndex(list, 30, 'last', { pinned: false }), 3);
});

test('边界：新标签页位置为 default 时不干预', () => {
  assert.equal(resolveInsertIndex(tabs([[10, 0], [20, 1], [99, 2]]), 10, 'default'), null);
});

test('边界：pinned 标签的位置约束', () => {
  const list = tabs([
    [1, 0, { pinned: true }], [2, 1, { pinned: true }],
    [3, 2], [4, 3, { active: true }], [99, 4],
  ]);
  assert.equal(resolveInsertIndex(list, 4, 'first', { pinned: false }), 2);
  assert.equal(resolveInsertIndex(list, 4, 'last', { pinned: false }), 4);
  assert.equal(resolveInsertIndex(list, 2, 'left', { pinned: true }), 1);
  assert.equal(resolveInsertIndex(list, 1, 'left', { pinned: true }), 0);
});

test('边界：opener 已关时回退到 MRU，不直接掉回 Chrome 默认', () => {
  const remaining = tabs([[1, 0], [3, 1], [4, 2]]);
  assert.equal(resolveCloseActivationTarget({
    remainingTabs: remaining, removedTab: { id: 2, index: 1 }, wasActive: true,
    settings: settings({ closeActivation: 'opener' }),
    mruStack: [3, 4, 1],
    openerMap: new Map([[2, 999]]), // 999 已关闭
  }), 3);
});

test('边界：opener 存在时优先激活 opener', () => {
  const remaining = tabs([[1, 0], [3, 1], [4, 2]]);
  assert.equal(resolveCloseActivationTarget({
    remainingTabs: remaining, removedTab: { id: 2, index: 1 }, wasActive: true,
    settings: settings({ closeActivation: 'opener' }),
    mruStack: [3, 4, 1],
    openerMap: new Map([[2, 1]]),
  }), 1);
});

test('边界：后台关闭永不抢焦点', () => {
  assert.equal(resolveCloseActivationTarget({
    remainingTabs: tabs([[1, 0, { active: true }], [3, 1]]),
    removedTab: { id: 2, index: 1 },
    wasActive: false,
    settings: settings({ closeActivation: 'mru' }),
    mruStack: [1, 3],
  }), null);
});

test('边界：关闭时左/右无邻居退化为最前/最后剩余', () => {
  const remaining = tabs([[5, 0], [6, 1]]);
  assert.equal(resolveCloseActivationTarget({
    remainingTabs: remaining, removedTab: { id: 2, index: 0 }, wasActive: true,
    settings: settings({ closeActivation: 'left' }),
  }), 5);
  // 关最右标签：removedTab.index 超出剩余最大 index，右侧无邻居 => 最后剩余
  assert.equal(resolveCloseActivationTarget({
    remainingTabs: remaining, removedTab: { id: 2, index: 2 }, wasActive: true,
    settings: settings({ closeActivation: 'right' }),
  }), 6);
});

test('边界：后台打开与新标签位置叠加，只改 active 不改位置', () => {
  const decision = resolveNewTabActivation({
    tab: { id: 9, active: true }, previousActiveId: 4,
    settings: settings({ newTabPosition: 'first', newTabActivation: 'background' }),
  });
  assert.deepEqual(decision, { action: 'deactivate', targetId: 4 });
});

test('边界：前台打开把后台新标签激活', () => {
  assert.deepEqual(resolveNewTabActivation({
    tab: { id: 9, active: false }, previousActiveId: 4,
    settings: settings({ newTabActivation: 'foreground' }),
  }), { action: 'activate', targetId: 9 });
});

test('设置规范化与默认值', () => {
  assert.deepEqual(normalizeSettings({ closeActivation: 'bogus', newTabPosition: 'right' }),
    settings({ newTabPosition: 'right' }));
  assert.deepEqual(normalizeSettings(), DEFAULTS);
});
