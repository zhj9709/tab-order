// 真机 Chromium CDP 复现脚本（需先用 --remote-debugging-port 加载本扩展）。
// 用法: node test/live-repro.mjs [port] [extensionId] [rounds]
// 复现 Tab1→Tab2→Tab3，点 3→1→2，关 Tab2；直连扩展 SW WebSocket 采集真实激活时间线与探针样本。

const port = Number(process.argv[2] ?? 9339);
const extIdArg = process.argv[3];
const rounds = Math.max(1, Number(process.argv[4] ?? 1));
const base = `http://127.0.0.1:${port}`;

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  return new CDP(ws);
}

let liveCdp = null;
let sw = null;
for (let i = 0; i < 30; i++) {
  try {
    const list = await (await fetch(`${base}/json/list`)).json();
    sw = list.find((t) => t.type === 'service_worker'
      && (t.url.endsWith('/service_worker.js') || t.url.endsWith('/service-worker.js'))
      && (!extIdArg || t.url.includes(extIdArg)));
    if (sw) {
      const cdp = await connect(sw.webSocketDebuggerUrl);
      await cdp.send('Runtime.enable');
      await new Promise((r) => setTimeout(r, 200));
      const ok = await cdp.send('Runtime.evaluate', { expression: 'typeof chrome.storage', returnByValue: true });
      if (ok.result.value === 'object') {
        liveCdp = cdp;
        break;
      }
      cdp.ws.close();
      sw = null;
    }
  } catch {}
  await new Promise((r) => setTimeout(r, 400));
}
const cdp = liveCdp;
if (!cdp || !sw) throw new Error('Real extension service worker with chrome.storage not found');

const version = await (await fetch(`${base}/json/version`)).json();
console.log('Browser:', version.Browser, '| SW:', sw.url, '| rounds:', rounds);

const evalJs = async (expression) => {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
};

await evalJs(`
  (async () => {
    await chrome.storage.local.set({
      closeActivation: 'mru', newTabPosition: 'default', newTabActivation: 'default',
      __prototypeMetrics: [], probe: { samples: [], coldSampleCount: 0 },
    });
    globalThis.__timeline = [];
    chrome.tabs.onActivated.addListener((info) => globalThis.__timeline.push({
      t: Math.round(performance.now() * 100) / 100,
      tabId: info.tabId,
    }));
    return { ok: true };
  })()
`);

const results = [];
for (let round = 1; round <= rounds; round++) {
  // 按顺序开 Tab 1 → Tab 2 → Tab 3
  const ids = [];
  for (let i = 1; i <= 3; i++) {
    const id = await evalJs(`
      (async () => {
        const t = await chrome.tabs.create({ url: 'data:text/html,<title>Tab ${i}</title><h1>Tab ${i}</h1>', active: true });
        await new Promise((r) => setTimeout(r, 120));
        return t.id;
      })()
    `);
    ids.push(id);
  }

  // 按 3 → 1 → 2 点击激活（每个停留 120ms）
  for (const idx of [2, 0, 1]) {
    await evalJs(`
      (async () => {
        await chrome.tabs.update(${ids[idx]}, { active: true });
        await new Promise((r) => setTimeout(r, 120));
      })()
    `);
  }

  const after = await evalJs(`
    (async () => {
      globalThis.__timeline.length = 0;
      globalThis.__closeAt = performance.now();
      await chrome.tabs.remove(${ids[1]});
      await new Promise((r) => setTimeout(r, 250));
      const active = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
      const probe = await new Promise((res) => chrome.storage.local.get('__prototypeMetrics', (r) => res({ samples: r.__prototypeMetrics || [] })));
      const tl = globalThis.__timeline;
      return {
        activeId: active?.id,
        activeTitle: active?.title,
        expectedId: ${ids[0]},
        timeline: tl,
        closeAt: Math.round(globalThis.__closeAt * 100) / 100,
        flashToTab3Ms: tl.length >= 1 ? Math.round((tl[0].t - globalThis.__closeAt) * 100) / 100 : null,
        switchToTab1Ms: tl.length >= 2 ? Math.round((tl[1].t - globalThis.__closeAt) * 100) / 100 : null,
        samples: probe.samples,
      };
    })()
  `);

  const corrected = after.samples.filter((s) => s.phase === 'corrected');
  results.push({
    round,
    match: after.activeId === after.expectedId,
    activeTitle: after.activeTitle,
    flashToTab3Ms: after.flashToTab3Ms,
    switchToTab1Ms: after.switchToTab1Ms,
    visibleFlashMs: after.switchToTab1Ms != null && after.flashToTab3Ms != null
      ? Math.round((after.switchToTab1Ms - after.flashToTab3Ms) * 100) / 100 : null,
    correctedMs: corrected.at(-1)?.ms ?? null,
    coldStart: corrected.at(-1)?.coldStart ?? null,
    timeline: after.timeline,
  });
  // 清掉旧标签，只留 about:blank 基准
  await evalJs(`(async () => { const tabs = await chrome.tabs.query({}); for (const t of tabs) if (t.title !== 'about:blank' && !t.url.startsWith('chrome-extension://')) await chrome.tabs.remove(t.id); })()`);
}

const summary = {
  rounds: results.length,
  matchCount: results.filter((r) => r.match).length,
  visibleFlashMs: results.map((r) => r.visibleFlashMs).filter((x) => x != null),
  correctedMs: results.map((r) => r.correctedMs).filter((x) => x != null),
};
const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};
console.log('Per round:', JSON.stringify(results, null, 2));
console.log('Summary:', JSON.stringify({
  ...summary,
  visibleFlashP50: summary.visibleFlashMs.length ? pct(summary.visibleFlashMs, 0.5) : null,
  visibleFlashMax: summary.visibleFlashMs.length ? Math.max(...summary.visibleFlashMs) : null,
  correctedP50: summary.correctedMs.length ? pct(summary.correctedMs, 0.5) : null,
  correctedMax: summary.correctedMs.length ? Math.max(...summary.correctedMs) : null,
}, null, 2));

cdp.ws.close();
