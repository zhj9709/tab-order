import { DEFAULTS, SETTING_KEYS, normalizeSettings } from './core.js';

const GROUPS = [
  {
    key: 'newTabPosition',
    num: '01',
    title: '新标签页打开位置',
    desc: '新标签页的落点以「当前活动标签页」为基准。Ctrl+T、新建标签按钮等无来源标签页同样适用。',
    options: [
      ['default', 'Chrome 默认'],
      ['first', '总是最前'],
      ['last', '总是最后'],
      ['left', '当前标签左侧'],
      ['right', '当前标签右侧'],
    ],
  },
  {
    key: 'closeActivation',
    num: '02',
    title: '关闭后的激活目标',
    desc: '关闭当前活动标签页后切换到哪个标签页。仅在关闭活动标签时生效，后台标签被关闭不会抢走焦点。MV3 下浏览器会先自行切换，扩展随即按此规则纠正。',
    options: [
      ['default', 'Chrome 默认'],
      ['first', '第一个'],
      ['last', '最后一个'],
      ['left', '左侧'],
      ['right', '右侧'],
      ['mru', '最近使用顺序'],
      ['opener', '打开它的标签页'],
    ],
  },
  {
    key: 'newTabActivation',
    num: '03',
    title: '新标签页激活方式',
    desc: '新标签页是否立即获得焦点（链接、脚本 window.open、复制标签页等打开的新标签页）。',
    options: [
      ['default', 'Chrome 默认'],
      ['background', '后台打开(不切换)'],
      ['foreground', '前台打开(立即激活)'],
    ],
  },
];

const state = { ...DEFAULTS };
let timer = null;

function flashSaved(ok = true) {
  const el = document.getElementById('save');
  el.textContent = ok ? '\u2713 已保存' : '保存失败，请重试';
  el.classList.toggle('error', !ok);
  el.classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(() => el.classList.remove('show'), 1500);
}

function render() {
  for (const group of GROUPS) {
    const col = document.querySelector(`.col[data-key="${group.key}"]`);
    for (const btn of col.querySelectorAll('.opt')) {
      btn.setAttribute('aria-checked', String(btn.dataset.value === state[group.key]));
    }
  }
}

const host = document.getElementById('columns');
for (const group of GROUPS) {
  const col = document.createElement('section');
  col.className = 'col';
  col.dataset.key = group.key;
  const head = document.createElement('div');
  head.className = 'col-head';
  head.innerHTML = `<span class="num">${group.num}</span><h2>${group.title}</h2>`;
  const desc = document.createElement('p');
  desc.className = 'desc';
  desc.textContent = group.desc;
  const opts = document.createElement('div');
  opts.className = 'opts';
  opts.setAttribute('role', 'radiogroup');
  opts.setAttribute('aria-label', group.title);
  for (const [value, label] of group.options) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'opt';
    btn.dataset.value = value;
    btn.innerHTML = `<span class="dot"></span><span>${label}</span>`;
    btn.addEventListener('click', async () => {
      if (!SETTING_KEYS.includes(group.key)) return;
      state[group.key] = value;
      render();
      try {
        await chrome.storage.local.set({ [group.key]: value });
        flashSaved(true);
      } catch {
        flashSaved(false);
      }
    });
    opts.appendChild(btn);
  }
  col.append(head, desc, opts);
  host.appendChild(col);
}

const init = async () => {
  const raw = await (chrome.storage?.local?.get(DEFAULTS) ?? Promise.resolve(DEFAULTS));
  Object.assign(state, normalizeSettings(raw));
  render();
};
void init();
