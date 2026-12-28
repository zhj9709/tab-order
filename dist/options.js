
// 预览直接调用 core.js 的真实决策函数，避免 UI 与运行时两套逻辑各跑各的。
import {
  DEFAULTS, resolveInsertIndex, resolveCloseActivationTarget, resolveNewTabActivation,
} from './core.js';
import { SETTING_KEYS, normalizeSettings } from './core.js';

const GROUPS = [
  {
    key: 'newTabPosition', num: '01', title: '新标签页打开位置',
    desc: '新标签页的落点以「当前活动标签页」为基准。Ctrl+T、新建标签按钮等无来源标签页同样适用。',
    options: [
      ['default', 'Chrome 默认', '交给浏览器决定'],
      ['first', '总是最前', '插入到第一个标签之前'],
      ['last', '总是最后', '追加到标签栏末尾'],
      ['left', '当前标签左侧', '在首位时退化为最前'],
      ['right', '当前标签右侧', '在末位时退化为最后'],
    ],
  },
  {
    key: 'closeActivation', num: '02', title: '关闭后的激活目标',
    desc: '关闭当前活动标签页后切换到哪个标签页。仅在关闭活动标签时生效，后台标签被关闭不会抢走焦点。MV3 下浏览器会先自行切换，扩展随即按此规则纠正。',
    options: [
      ['default', 'Chrome 默认', '交给浏览器决定'],
      ['first', '第一个', '跳到标签栏最左'],
      ['last', '最后一个', '跳到标签栏最右'],
      ['left', '左侧', '无左邻居则取剩余第一个'],
      ['right', '右侧', '无右邻居则取剩余最后一个'],
      ['mru', '最近使用顺序', '回到上一个真正停留过的标签'],
      ['opener', '打开它的标签页', 'opener 已关时回退最近使用顺序'],
    ],
  },
  {
    key: 'newTabActivation', num: '03', title: '新标签页激活方式',
    desc: '新标签页是否立即获得焦点（链接、脚本 window.open、复制标签页等打开的新标签页）。',
    options: [
      ['default', 'Chrome 默认', '由打开方式决定'],
      ['background', '后台打开(不切换)', '位置规则照常生效，只不改 active'],
      ['foreground', '前台打开(立即激活)', '新标签创建后立刻切过去'],
    ],
  },
];

const labelOf = (v) => GROUPS.flatMap((g) => g.options).find(([x]) => x === v)?.[1] ?? v;
const state = { ...DEFAULTS, newTabPosition: 'right', closeActivation: 'mru' };
let focusGroup = 'newTabPosition';
let timer = null;

function flash() {
  const el = document.getElementById('save');
  el.classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(() => el.classList.remove('show'), 1500);
}

function renderBlocks() {
  const host = document.getElementById('blocks');
  host.innerHTML = '';
  for (const g of GROUPS) {
    const block = document.createElement('section');
    block.className = 'block';
    block.id = `block-${g.key}`;
    block.innerHTML = `
      <div class="section-head"><h3><span class="num">${g.num}</span>${g.title}</h3><span class="hint">单选 · 点击即生效</span></div>
      <p class="block-desc">${g.desc}</p>
      <div class="options" role="radiogroup" aria-label="${g.title}"></div>`;
    const box = block.querySelector('.options');
    for (const [value, name, note] of g.options) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'opt';
      b.setAttribute('aria-checked', String(state[g.key] === value));
      b.innerHTML = `<span class="radio"></span><span class="name">${name}</span><span class="note">${note}</span>`;
      b.addEventListener('click', () => {
        state[g.key] = value;
        focusGroup = g.key;
        chrome.storage.local.set({ [g.key]: value })
          .then(() => flash())
          .catch(() => {
            const el = document.getElementById('save');
            el.textContent = '保存失败，请重试';
            el.classList.add('show');
            clearTimeout(timer);
            timer = setTimeout(() => el.classList.remove('show'), 1500);
          });
        renderAll();
        flash();
      });
      box.appendChild(b);
    }
    host.appendChild(block);
  }
}

function makeTab(name, active, ghost, target, removed = false) {
  const el = document.createElement('div');
  el.className = 'tab' + (active ? ' active' : '') + (ghost ? ' ghost' : '') + (target ? ' target' : '');
  el.textContent = name;
  el.dataset.id = String(name.match(/\d+/)?.[0] ?? '');
  if (removed) { el.style.opacity = '.45'; el.style.textDecoration = 'line-through'; }
  return el;
}

function preview() {
  const anchor = Number(document.getElementById('anchor').value);
  const g = focusGroup;
  const v = state[g];
  document.getElementById('previewTag').textContent = `PREVIEW · ${GROUPS.find((x) => x.key === g).title}`;
  const strip = document.getElementById('strip');
  const canvas = document.getElementById('canvasText');
  strip.innerHTML = '';
  let note = '';

  if (g === 'newTabPosition') {
    const tabs = [1, 2, 3, 99].map((id, index) => ({ id, index, pinned: false }));
    const activeId = [1, 2, 3][anchor];
    const insertedTab = tabs.find((t) => t.id === 99);
    const desired = resolveInsertIndex(tabs, activeId, v, insertedTab);
    if (desired == null) {
      [1, 2, 3].forEach((id, i) => strip.appendChild(makeTab(`Tab ${id}`, i === anchor, false, false)));
      note = '规则为 Chrome 默认，落点由浏览器决定';
    } else {
      const display = [1, 2, 3];
      display.splice(desired, 0, 99);
      const degraded = (v === 'left' && anchor === 0) || (v === 'right' && anchor === 2);
      display.forEach((id) => {
        if (id === 99) strip.appendChild(makeTab('新标签', false, true, false));
        else strip.appendChild(makeTab(`Tab ${id}`, id === activeId, false, false));
      });
      note = degraded
        ? `当前活动标签在${anchor === 0 ? '首位' : '末位'}，「${labelOf(v)}」退化为${desired === 0 ? '最前' : '最后'}，落点 index=${desired}`
        : `按「${labelOf(v)}」插入，落点 index=${desired}（core.resolveInsertIndex）`;
    }
  } else if (g === 'closeActivation') {
    const remaining = [1, 2, 3].map((id, index) => ({ id, index, pinned: false }));
    const removedId = 2;
    const removedIndex = remaining.findIndex((t) => t.id === removedId);
    const remainingTabs = remaining.filter((t) => t.id !== removedId).map((t, i) => ({ ...t, index: i }));
    const mruStack = anchor === 0 ? [1, 3] : anchor === 2 ? [3, 1] : [3, 1];
    const target = resolveCloseActivationTarget({
      remainingTabs,
      removedTab: { id: removedId, index: removedIndex },
      wasActive: true,
      settings: { closeActivation: v },
      mruStack,
      openerMap: new Map(),
    });
    [1, 2, 3].forEach((id) => strip.appendChild(makeTab(`Tab ${id}`, false, false, false, id === removedId)));
    const degraded = (v === 'left' && removedIndex === 0) || (v === 'right' && removedIndex === remaining.length - 1);
    if (target != null) {
      const el = [...strip.children].find((c) => c.dataset.id === String(target));
      if (el) el.classList.add('target');
    }
    note = target == null
      ? '规则为 Chrome 默认，关闭后由浏览器决定激活目标'
      : degraded
        ? `「${labelOf(v)}」无对应邻居，退化为 ${mruStack[0] === 1 ? 'Tab 1' : 'Tab 3'}（core.resolveCloseActivationTarget）`
        : `关活动标签后最终激活 ${labelOf(target)}（core.resolveCloseActivationTarget）`;
  } else {
    const tabs = [1, 2, 99].map((id, index) => ({ id, index, pinned: false }));
    const tab = tabs.find((t) => t.id === 99);
    const decision = resolveNewTabActivation({ tab, previousActiveId: 2, settings: { newTabActivation: v } });
    [1, 2, 99].forEach((id) => {
      const isNew = id === 99;
      const active = decision ? decision.targetId === id : isNew;
      strip.appendChild(makeTab(isNew ? '新标签' : `Tab ${id}`, active, isNew, decision?.action === 'activate' && isNew));
    });
    note = decision?.action === 'deactivate'
      ? '后台打开：位置照常生效，active 保持在原标签（core.resolveNewTabActivation）'
      : decision?.action === 'activate'
        ? '前台打开：新标签创建后立即激活（core.resolveNewTabActivation）'
        : '规则为 Chrome 默认，焦点由打开方式决定';
  }
  canvas.innerHTML = `<span><strong>结果：</strong>${note}</span>`;
}

function renderAll() {
  document.querySelectorAll('.nav-item').forEach((b) => {
    b.setAttribute('aria-current', String(b.dataset.group === focusGroup));
    b.querySelector('.val').textContent = labelOf(state[b.dataset.group]);
  });
  renderBlocks();
  preview();
}

document.getElementById('nav').addEventListener('click', (e) => {
  const btn = e.target.closest('.nav-item');
  if (!btn) return;
  focusGroup = btn.dataset.group;
  document.getElementById(`block-${focusGroup}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  renderAll();
});
document.getElementById('anchor').addEventListener('change', preview);

Object.assign(state, normalizeSettings(await chrome.storage.local.get(DEFAULTS)));
renderAll();
