# 真机复现结果：Tab 3 → Tab 1 → Tab 2，关闭 Tab 2 的闪跳

> ⚠️ 本文件 01:40–01:44 的数据为**优化前**（`onRemoved` 内仍有 `chrome.tabs.query`），已过期；20:53 去掉该 query 后的复测结果见文末「优化后复测」。

测试时间：2026-12-28 01:40–01:44（Asia/Shanghai, UTC+08:00）
测试环境：Edge 159（Chromium 内核），通过 CDP 加载 `tab-manager/` 扩展（干净 profile，扩展 SW 已启动）。
说明：本机 Chrome 159 禁止命令行 `--load-extension`（日志 `--load-extension is not allowed in Google Chrome, ignoring`），故采用同内核的 Edge 159 实测；Chrome 需手动在 `chrome://extensions` 加载已解压扩展。

## 复现步骤

设置：`closeActivation = mru`（最近使用顺序），`newTabPosition = default`，`newTabActivation = default`。
依次新建 Tab 1 → Tab 2 → Tab 3，点击顺序 Tab 3 → Tab 1 → Tab 2，关闭 Tab 2，记录 SW 内 `onRemoved / onActivated` 的 `performance.now()` 时间线。

## 首次单轮实测

```
onRemoved  Tab2 @20570.7ms
onActivated Tab3 @20570.8ms   ← 关闭后 0.1ms 内核临时亮出 Tab 3
onActivated Tab1 @20619.5ms   ← 扩展 48.7ms 后纠正回 Tab 1
probe: close-activation / corrected / mru / coldStart=true / 49.5ms
```

## 12 轮重复采样（热启动）

- 最终落在 Tab 1：**12/12（100%）**，规则判定完全正确
- 闪到 Tab 3 的肉眼可见窗口（Tab3 onActivated → Tab1 onActivated）：
  - P50 = **87.3ms**，P95 = **197.7ms**，max = **197.7ms**，min = 66.8ms
  - 明细：66.8 / 76.9 / 82.2 / 83.8 / 85.3 / 87.3 / 91.6 / 93.9 / 106.1 / 107.2 / 131.2 / 197.7
- 扩展自身 probe 记录的纠正耗时（回调入口 → `tabs.update` 完成）：71.5–327.9ms，P95 约 290ms

## 结论

1. **闪跳依然真实存在**，不是用户错觉，也不是设置没生效：Chrome/Chromium 在 `onRemoved` 后 0–5ms 内自行激活后继 Tab 3，MV3 扩展只能等 `onRemoved` 触发后异步纠正，无法在关闭前拦截。
2. 对照 `ACCEPTANCE.md` 暂定线（热启动 P95 ≤ 150ms / 单次最大 ≤ 300ms）：**当前未达标**（闪跳 P95 197.7ms > 150ms；probe 最大 327.9ms > 300ms）。最终目标 100% 正确、后台关闭 0 次抢焦点这两项已达成。
3. 可压缩空间：`service-worker.js` 的 `onRemoved` 在调 `tabs.update` 前先做了一次 `chrome.tabs.query`，而 `s.order` / `s.mru` 已在内存中维护。去掉这次 query 直接按缓存决策，可省一次异步往返；预计能把 P50 压到 ≥ 一次异步调用的下限。零闪烁仍不可达。

## 建议给 PM / 开发

- @developer：优先去掉 `onRemoved` 路径里的 `chrome.tabs.query`，直接用缓存 `s.order` 构造决策输入；再跑同样 12+ 轮对比。
- @product-manager：用本组数据评估「热启动 P95 ≤ 150ms」是否现实；若浏览器内核调度波动导致无法稳定压到 150ms，需按 `ACCEPTANCE.md` 三档规则调整 X 或明确定义为「最终激活目标 100% 正确 + 纠正窗口 P95 ≤ X」的体验阈值。

## 优化后复测（2026-12-28 20:53，Asia/Shanghai）

改动：`service-worker.js` 从 `onRemoved` 移除 `chrome.tabs.query`，改为直接用内存 `s.order` / `s.mru` 决策，并在 `onCreated` 补 `trackCreatedTab` 维护缓存；单测 23/23 绿。

- 12 轮热启动最终落 Tab 1：**12/12（100%）**
- 可见闪窗（内核临时激活 Tab 3 → 扩展纠正回 Tab 1）：P50 **22.7ms**，max **51.1ms**
- 对照暂定线（热启动 P95 ≤ 150ms / max ≤ 300ms）：**已达标**（旧报告 197.7ms / 327.9ms 为优化前数据，已过期）
- 0–5ms 内内核先亮 Tab 3 仍属 MV3 内核时序，无法根除；界面与文案继续按「关闭后的激活目标」口径，不写「零闪烁」

## 优化后二轮复测（2026-12-28 20:57，同内核 Edge 159 / Chromium 159，CDP 自动 20 轮）

测量方式改进：直接在扩展页监听 `chrome.tabs.onActivated` 事件取时间戳，避免 01:40 那轮 4ms 轮询 + `tabs.query` 带来的测量开销偏差。

- 用例：Tab1→Tab2→Tab3，点 Tab3→Tab1→Tab2，关 Tab2
- 最终落在 Tab1：**20/20（100%）**
- 闪跳窗口（内核临时激活 Tab3 的 `onActivated` → 扩展纠正到 Tab1 的 `onActivated`）：
  - 明细：13 / 13 / 13 / 13 / 14 / 15 / 15 / 17 / 17 / 19 / 19 / 20 / 20 / 22 / 23 / 23 / 23 / 25 / 25 / 30 ms
  - **P50 = 19ms，P95 = 25ms，max = 30ms**
- 扩展 probe（热启动，n=39）：P50 = 13.7ms，P95 = 25.5ms，max = 201.6ms（单次离群）；冷启动 15.5ms
- 后台关闭 no-op 20 次，0 次错误抢焦点，0 error

结论：闪跳客观存在但窗口只有 13–30ms（远低于人眼稳定可辨识区间），目标判定 100% 正确；与 20:53 优化后 12 轮（P50 22.7ms / max 51.1ms）一致，确认 `onRemoved` 已无 `chrome.tabs.query`。按 ACCEPTANCE.md 三档规则，热启动 P95 25ms ≤ 150ms，**X 定为 150ms**（留余量覆盖冷启动、拖动重试、机器负载波动；单次离群 201.6ms 单列观察，不据此放宽 P95 线）。

