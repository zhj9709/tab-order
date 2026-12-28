import { DEFAULTS, SETTING_KEYS, normalizeSettings } from './core.js';
import { summarize } from './probe.js';

const timers = new Map();
const state = { ...DEFAULTS };

function flashSaved(card, ok = true) {
  const el = card.querySelector('.save-state');
  if (!el) return;
  el.textContent = ok ? '✓ 已保存' : '保存失败，请重试';
  el.classList.toggle('error', !ok);
  el.classList.add('show');
  clearTimeout(timers.get(card));
  timers.set(card, setTimeout(() => el.classList.remove('show'), 1500)); // 固定槽位、1.5s 淡出、不抢焦点
}

function render() {
  for (const card of document.querySelectorAll('.card[data-key]')) {
    const value = state[card.dataset.key];
    for (const btn of card.querySelectorAll('button[data-value]')) {
      btn.setAttribute('aria-checked', String(btn.dataset.value === value));
    }
  }
}

function formatSummary(summary) {
  const fmt = (g) => g.n ? `n=${g.n} P50=${g.p50}ms P95=${g.p95}ms max=${g.max}ms` : 'n=0';
  const lines = [
    `总样本 ${summary.total} · 纠正 ${summary.corrected} · no-op ${summary.noop} · 失败 ${summary.errors}`,
    `热启动纠正：${fmt(summary.warm)}`,
    `冷启动纠正：${fmt(summary.cold)}`,
    '',
    '分组（phase|cold|kind|trigger|rule）:',
  ];
  for (const [key, g] of Object.entries(summary.groups).sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`  ${key}  ${fmt(g)}`);
  }
  return lines.join('\n');
}

async function refreshMetrics() {
  const output = document.getElementById('metrics-output');
  try {
    const { probe } = await chrome.runtime.sendMessage({ type: 'probe:get' });
    const samples = probe?.samples ?? [];
    output.textContent = samples.length ? formatSummary(summarize(samples)) : '暂无采样';
  } catch (err) {
    output.textContent = `读取失败：${String(err)}`;
  }
}

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-value]');
  if (btn) {
    const card = btn.closest('.card[data-key]');
    const key = card.dataset.key;
    if (!SETTING_KEYS.includes(key)) return;
    const value = btn.dataset.value;
    state[key] = value;
    render(); // 立即更新三组选中态，不丢失其它组
    try {
      await chrome.storage.local.set({ [key]: value });
      flashSaved(card, true);
    } catch {
      flashSaved(card, false);
    }
    return;
  }
  if (e.target.id === 'refresh-metrics') await refreshMetrics();
  if (e.target.id === 'clear-metrics') {
    await chrome.runtime.sendMessage({ type: 'probe:clear' });
    await refreshMetrics();
  }
});

Object.assign(state, normalizeSettings(await chrome.storage.local.get(DEFAULTS)));
render();
await refreshMetrics();
