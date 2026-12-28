import { DEFAULTS, SETTING_KEYS, normalizeSettings } from './core.js';

const GROUPS = {
  newTabPosition: [
    ['default', 'Chrome 默认'],
    ['first', '总是最前'],
    ['last', '总是最后'],
    ['left', '当前标签左侧'],
    ['right', '当前标签右侧'],
  ],
  closeActivation: [
    ['default', 'Chrome 默认'],
    ['first', '第一个'],
    ['last', '最后一个'],
    ['left', '左侧'],
    ['right', '右侧'],
    ['mru', '最近使用顺序'],
    ['opener', '打开它的标签页'],
  ],
  newTabActivation: [
    ['default', 'Chrome 默认'],
    ['background', '后台打开(不切换)'],
    ['foreground', '前台打开(立即激活)'],
  ],
};

const state = { ...DEFAULTS };
let timer = null;

function paint(key) {
  document.querySelectorAll(`.card[data-key="${key}"] .opt`).forEach((btn) => {
    btn.setAttribute('aria-checked', String(btn.dataset.value === state[key]));
  });
}

function flashSaved(ok = true) {
  const el = document.getElementById('save');
  el.textContent = ok ? '\u2713 已自动保存' : '保存失败，请重试';
  el.classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(() => el.classList.remove('show'), 1500);
}

for (const [key, items] of Object.entries(GROUPS)) {
  const box = document.querySelector(`.card[data-key="${key}"] .opts`);
  box.innerHTML = items
    .map(([value, name]) => `<button type="button" class="opt" data-value="${value}" aria-checked="false"><span class="dot"></span>${name}</button>`)
    .join('');
  box.addEventListener('click', async (e) => {
    const btn = e.target.closest('.opt');
    if (!btn || !SETTING_KEYS.includes(key)) return;
    const value = btn.dataset.value;
    state[key] = value;
    paint(key);
    try {
      await chrome.storage.local.set({ [key]: value });
      flashSaved(true);
    } catch {
      flashSaved(false);
    }
  });
  paint(key);
}

const init = async () => {
  const raw = await (chrome.storage?.local?.get(DEFAULTS) ?? Promise.resolve(DEFAULTS));
  Object.assign(state, normalizeSettings(raw));
  for (const key of Object.keys(GROUPS)) paint(key);
};
void init();
