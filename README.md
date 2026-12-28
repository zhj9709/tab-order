# Tab Order · 标签页位置控制

MV3 Chrome 扩展：精确控制新标签页的打开位置、关闭活动标签后的激活目标，以及新标签页是否立即获得焦点。三组规则独立生效、即时自动保存，默认全部为 Chrome 默认（不安装即不干预）。

![深色设置页](design/options-dark.png)

## 功能

| 设置组 | 选项 |
| --- | --- |
| 新标签页打开位置 | Chrome 默认 / 总是最前 / 总是最后 / 当前标签左侧 / 当前标签右侧 |
| 关闭后的激活目标 | Chrome 默认 / 第一个 / 最后一个 / 左侧 / 右侧 / 最近使用顺序 / 打开它的标签页 |
| 新标签页激活方式 | Chrome 默认 / 后台打开(不切换) / 前台打开(立即激活) |

边界处理：
- 「当前标签左/右」在首尾退化为最前/最后，不静默失效；pinned 段按合法区间 clamp。
- 关闭后激活「打开它的标签页」时，若 opener 已关闭则回退「最近使用顺序」；后台标签被关闭不抢焦点。
- 「后台打开」与「打开位置」正交：位置规则照常生效，只不改 active。
- 多窗口按 `windowId` 隔离 order / MRU / opener 映射。

![浅色设置页](design/options-light.png)

深色为默认，通过 `prefers-color-scheme` 自动跟随系统/浏览器浅色主题，无新增设置项与权限。

## 关于 Manifest V3 的行为

Chrome 关闭活动标签时会先自行激活一个后继标签，扩展在 `tabs.onRemoved` 之后才能按规则纠正到目标标签；这是 MV3 的内核时序，扩展无法在关闭前拦截。本扩展承诺**最终激活目标符合规则**，不承诺「零闪烁」。

优化后实测（Chromium 159，20 轮，Tab1→Tab2→Tab3，点 3→1→2 关 Tab2）：最终落 Tab1 **20/20**，可见闪窗 P50 19ms / P95 25ms / max 30ms；后台关闭 0 次抢焦点。验收线 X = 150ms（热启动 P95）。详见 [LIVE-TEST-RESULT.md](LIVE-TEST-RESULT.md) 与 [ACCEPTANCE.md](ACCEPTANCE.md)。

## 权限与隐私

仅申请 `tabs` 与 `storage`，无主机权限、无内容脚本、无任何网络请求；设置仅保存在本地 `chrome.storage.local`。详见 [STORE-COPY.md](STORE-COPY.md) 与 [STORE-RELEASE.md](STORE-RELEASE.md)。

## 开发

```bash
# 状态机单测 + SW 事件链路 harness
npm test

# 全程无窗口真机回归（headless Chromium，自启自收）
node test/run-background.mjs 20
```

加载开发版：`chrome://extensions` → 开发者模式 → 加载已解压的扩展程序，选择本目录根目录。商店发布包为 `dist/`（或 `tab-order-store-v1.0.0.zip`，zip 根目录直接是 `manifest.json`），发布版不含诊断埋点。

## 设计文档

- [DESIGN-SPEC.md](DESIGN-SPEC.md) — 视觉、文案与 §6.1 / §6.2 定稿 token
- [STATE_MACHINE.md](STATE_MACHINE.md) — 状态机边界与退化规则
- [design/options-v3-compact.html](design/options-v3-compact.html) — 一屏收简设计稿
