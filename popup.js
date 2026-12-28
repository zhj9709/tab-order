import { summarize } from './probe.js';

async function render() {
  const el = document.getElementById('summary');
  try {
    const { samples } = await chrome.runtime.sendMessage({ type: 'probe:get' });
    const s = summarize(samples ?? []);
    const fmt = (g) => g.n ? `n=${g.n} P50=${g.p50}ms P95=${g.p95}ms max=${g.max}ms` : 'n=0';
    el.textContent = [
      `纠正 ${s.corrected} · no-op ${s.noop} · 失败 ${s.errors}`,
      `热启动 ${fmt(s.warm)}`,
      `冷启动 ${fmt(s.cold)}`,
    ].join('\n');
  } catch (err) {
    el.textContent = `读取失败：${String(err)}`;
  }
}

document.getElementById('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
document.getElementById('refresh').addEventListener('click', render);
void render();
