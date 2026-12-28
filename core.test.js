import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULTS,
  normalizeSettings,
  resolveInsertIndex,
  resolveCloseActivationTarget,
  resolveNewTabActivation,
} from './core.js';

const tab = (id, index, extra = {}) => ({ id, index, pinned: false, ...extra });
const cfg = (overrides = {}) => ({ ...DEFAULTS, ...overrides });

test('normalizeSettings validates stored values', () => {
  assert.deepEqual(normalizeSettings({ newTabPosition: 'left', closeActivation: 'bogus' }),
    cfg({ newTabPosition: 'left' }));
});

test('insert position: first / last / default', () => {
  const tabs = [tab(1, 0), tab(9, 1), tab(2, 2), tab(3, 3)];
  assert.equal(resolveInsertIndex(tabs, 2, 'default', tabs[1]), null);
  assert.equal(resolveInsertIndex(tabs, 2, 'first', tabs[1]), 0);
  assert.equal(resolveInsertIndex(tabs, 2, 'last', tabs[1]), 3);
});

test('insert position: left / right of active tab', () => {
  // Chrome appended 9 at end; active=2 (preOrder [1,2,3], r=1)
  const appended = [tab(1, 0), tab(2, 1), tab(3, 2), tab(9, 3)];
  assert.equal(resolveInsertIndex(appended, 2, 'left', appended[3]), 1);
  assert.equal(resolveInsertIndex(appended, 2, 'right', appended[3]), 2);
});

test('insert position: head/tail degrade to first/last', () => {
  const appended = [tab(1, 0), tab(2, 1), tab(3, 2), tab(9, 3)];
  assert.equal(resolveInsertIndex(appended, 1, 'left', appended[3]), 0);
  assert.equal(resolveInsertIndex(appended, 3, 'right', appended[3]), 3);
});

test('insert position: pinned bounds respected', () => {
  const tabs = [tab(1, 0, { pinned: true }), tab(9, 1), tab(2, 2), tab(3, 3)];
  assert.equal(resolveInsertIndex(tabs, 2, 'first', tabs[1]), 1);
  assert.equal(resolveInsertIndex(tabs, 2, 'last', tabs[1]), 3);
});

const close = (remaining, removed, wasActive, overrides = {}, mruStack = [], openerMap = new Map()) =>
  resolveCloseActivationTarget({
    remainingTabs: remaining,
    removedTab: removed,
    wasActive,
    settings: cfg(overrides),
    mruStack,
    openerMap,
  });

test('close activation: positional rules and boundaries', () => {
  const remaining = [tab(1, 0), tab(3, 1)]; // removed tab 2 was at index 1 (slot left behind)
  assert.equal(close(remaining, tab(2, 1), true, { closeActivation: 'first' }), 1);
  assert.equal(close(remaining, tab(2, 1), true, { closeActivation: 'last' }), 3);
  assert.equal(close(remaining, tab(2, 1), true, { closeActivation: 'left' }), 1);
  assert.equal(close(remaining, tab(2, 1), true, { closeActivation: 'right' }), 3);
  assert.equal(close(remaining, tab(2, 1), true, { closeActivation: 'mru' }, [3, 1]), 3);
  assert.equal(close(remaining, tab(2, 1), true, { closeActivation: 'opener' }, [], new Map([[2, 3]])), 3);
  assert.equal(close(remaining, tab(2, 1), true), null);
});

test('close activation: boundary degrades', () => {
  assert.equal(close([tab(3, 0)], tab(2, 0), true, { closeActivation: 'left' }), 3);
  assert.equal(close([tab(1, 0), tab(2, 1)], tab(3, 2), true, { closeActivation: 'right' }), 2);
});

test('close activation: opener gone falls back to MRU then first', () => {
  const remaining = [tab(1, 0), tab(3, 1)];
  assert.equal(close(remaining, tab(2, 1), true, { closeActivation: 'opener' }, [3, 1]), 3);
  assert.equal(close(remaining, tab(2, 1), true, { closeActivation: 'opener' }, [], new Map([[2, 999]])), 1);
});

test('close activation: regression Tab3 -> Tab1 -> Tab2, close Tab2 -> Tab1', () => {
  const remaining = [tab(1, 0), tab(3, 1)];
  assert.equal(close(remaining, tab(2, 1), true, { closeActivation: 'mru' }, [1, 3]), 1);
  assert.equal(close(remaining, tab(2, 1), true, { closeActivation: 'left' }), 1);
});

test('close activation: background close never steals focus', () => {
  const remaining = [tab(1, 0), tab(3, 1)];
  assert.equal(close(remaining, tab(2, 1), false, { closeActivation: 'mru' }, [1, 3]), null);
});

test('new tab activation: background / foreground / default', () => {
  assert.deepEqual(
    resolveNewTabActivation({ tab: tab(9, 1, { active: true }), previousActiveId: 2, settings: cfg({ newTabActivation: 'background' }) }),
    { action: 'deactivate', targetId: 2 },
  );
  assert.deepEqual(
    resolveNewTabActivation({ tab: tab(9, 1, { active: false }), previousActiveId: 2, settings: cfg({ newTabActivation: 'foreground' }) }),
    { action: 'activate', targetId: 9 },
  );
  assert.equal(resolveNewTabActivation({ tab: tab(9, 1, { active: true }), previousActiveId: 2, settings: cfg() }), null);
});
