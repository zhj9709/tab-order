// 纠正耗时探针：相对耗时、冷/热启动分档、按触发与规则分组、no-op 单列。

export const SAMPLE_LIMIT = 1000;

export function percentile(values, q) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return Number(s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))].toFixed(2));
}

export function summarize(samples) {
  const byGroup = {};
  for (const s of samples) {
    const key = `${s.phase || 'corrected'}|${s.coldStart ? 'cold' : 'warm'}|${s.kind}|${s.trigger}|${s.rule ?? '-'}`;
    (byGroup[key] ??= []).push(s.ms);
  }
  const groups = Object.fromEntries(Object.entries(byGroup).map(([key, ms]) => [key, {
    n: ms.length,
    p50: percentile(ms, 0.5),
    p95: percentile(ms, 0.95),
    max: percentile(ms, 1),
  }]));
  const corrected = samples.filter((s) => s.phase === 'corrected');
  const warm = corrected.filter((s) => !s.coldStart).map((s) => s.ms);
  const cold = corrected.filter((s) => s.coldStart).map((s) => s.ms);
  return {
    total: samples.length,
    corrected: corrected.length,
    noop: samples.filter((s) => s.phase === 'no-op').length,
    errors: samples.filter((s) => s.phase === 'error').length,
    warm: { n: warm.length, p50: percentile(warm, 0.5), p95: percentile(warm, 0.95), max: percentile(warm, 1) },
    cold: { n: cold.length, p50: percentile(cold, 0.5), p95: percentile(cold, 0.95), max: percentile(cold, 1) },
    groups,
  };
}

export function triggerKind(tab) {
  if (tab.openerTabId !== undefined && tab.openerTabId !== null) return 'link-or-opener';
  if (tab.url === 'chrome://newtab/' || tab.pendingUrl === 'chrome://newtab/') return 'ctrl-t-or-plus';
  return 'no-opener';
}
