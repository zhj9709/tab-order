# Tab Order · 标签页位置控制

精确控制新标签页的打开位置与关闭后的激活行为，设置即时自动保存。Chrome Manifest V3 扩展，个人开发者上架版。

## 功能

三组规则独立生效、互不干扰：

1. **新标签页打开位置**：Chrome 默认 / 总是最前 / 总是最后 / 当前标签左侧 / 当前标签右侧。以「当前活动标签页」为基准，覆盖 Ctrl+T、+ 按钮及无来源标签页；首尾位置自动退化到最前/最后，不静默失效。
2. **关闭后的激活目标**：Chrome 默认 / 第一个 / 最后一个 / 左侧 / 右侧 / 最近使用顺序 / 打开它的标签页。仅在关闭活动标签时生效，后台标签被关闭不抢焦点；opener 已关闭时回退到最近使用顺序。
3. **新标签页激活方式**：Chrome 默认 / 后台打开(不切换) / 前台打开(立即激活)。覆盖链接、`window.open`、复制标签页；与打开位置正交，后台打开时位置照常生效。

设置页一屏三卡、无保存按钮，切换即写入 `chrome.storage.local`，自动跟随系统深浅外观。

## 关于 Manifest V3 的时序

Chrome 关闭活动标签时会先自行激活一个后继标签，扩展随后收到 `onRemoved` 并按规则纠正到目标标签。这是 MV3 内核时序，扩展层无法在关闭前拦截；本扩展保证**最终激活目标符合规则**，不承诺消除这一瞬间的切换。

实测（Edge/Chromium 159，20 轮回归，Tab1→Tab2→Tab3，点 3→1→2，关 Tab2）：最终落 Tab1 **20/20**，可见闪窗 P50 **19ms** / P95 **25ms** / max **30ms**，后台关闭 0 次抢焦点。验收线为热启动 P95 ≤ 150ms，详见 `LIVE-TEST-RESULT.md` 与 `ACCEPTANCE.md`。

## 权限与隐私

- 仅申请 `tabs` 与 `storage`，无主机权限、无内容脚本、无任何网络请求。
- 所有设置仅保存在本机 `chrome.storage.local`，不收集、不上传任何数据。

## 本地开发与测试

```bash
# 单元测试 + SW 事件链路 harness
npm test

# 全后台无窗口真机回归（自启临时 profile、自清理）
node test/run-background.mjs 20
```

加载开发版：Chrome/Edge 打开 `chrome://extensions` → 开启开发者模式 → 「加载已解压的扩展程序」→ 选择本目录。

发布包在 `dist/`（根目录 `manifest.json`），打包 zip 时须让 `manifest.json` 位于 zip 根目录。

## 文档

- `ACCEPTANCE.md` — 验收口径与 V1 切片
- `STATE_MACHINE.md` — 状态机边界规则
- `DESIGN-SPEC.md` — 交互与视觉规格（含 V3 收简定稿）
- `LIVE-TEST-RESULT.md` — 真机复现与优化前后实测数据
- `STORE-RELEASE.md` / `STORE-COPY.md` — Chrome Web Store 上架清单与商店文案
