# Tab Order · 标签页位置控制

Chrome Manifest V3 扩展：按自己的习惯控制新标签页打开位置、关闭活动标签后的激活目标，以及新标签页是否立即抢焦点。三组规则一屏并列、独立生效、即时自动保存，深色/浅色自动跟随系统外观。

![深色设置页](design/options-dark.png)

## 功能

1. **新标签页打开位置**：Chrome 默认 / 总是最前 / 总是最后 / 当前标签左侧 / 当前标签右侧。以当前活动标签为基准，覆盖 Ctrl+T、+ 按钮及无来源标签页；首尾位置自动退化为最前/最后，不静默失效。
2. **关闭后的激活目标**：Chrome 默认 / 第一个 / 最后一个 / 左侧 / 右侧 / 最近使用顺序 / 打开它的标签页。仅在关闭活动标签时生效，后台标签被关闭不抢焦点；opener 已关闭时回退最近使用顺序。
3. **新标签页激活方式**：Chrome 默认 / 后台打开(不切换) / 前台打开(立即激活)。覆盖链接、`window.open`、复制标签页等场景，与打开位置正交生效。

![浅色设置页](design/options-light.png)

## 关于 Manifest V3 的时序

关闭活动标签时，Chrome 会先自行切到一个后继标签，扩展随后收到 `tabs.onRemoved` 并按规则纠正到目标标签。这是 MV3 的内核时序，扩展没有「关闭前激活权」，因此本扩展承诺**最终激活目标符合规则**，不承诺消除这一瞬间的切换。实测热启动纠正窗口 P50 约 19ms、P95 约 25ms（验收线 150ms）。

## 安装与开发

- **加载已解压扩展**：Chrome 打开 `chrome://extensions` → 开启开发者模式 →「加载已解压的扩展程序」→ 选择本目录（或 `dist/` 发布版）。
- **单测 + 事件链路 harness**：`npm test`
- **全后台真机回归**（无窗口弹出，自启自收）：`node test/run-background.mjs 20`
  要求：20/20 最终落在 Tab 1、后台关闭 0 抢焦点、闪窗 P95 ≤ 150ms。

> 本机 Chrome 稳定版可能禁用命令行 `--load-extension`，后台脚本使用同内核的 Edge 159 headless；在 Chrome 手动加载扩展后，`node test/live-repro.mjs [port] [extensionId] [rounds]` 也可直接连 SW 跑同一套回归。

## 权限与隐私

仅申请 `tabs` 与 `storage` 两个权限，无主机权限、无内容脚本、无任何网络请求。所有设置仅保存在本机 `chrome.storage.local`，不收集、不上传任何个人数据。

## 目录说明

| 路径 | 说明 |
|---|---|
| `manifest.json` / `service-worker.js` / `core.js` | 扩展入口与纯决策逻辑 |
| `options.html` / `options.css` / `options.js` | 唯一一份设置页源码，一屏三组单选 |
| `dist/` | 商店发布目录（由源码同步生成） |
| `icons/` | `icon.svg` 与 16/32/48/128 同源 PNG |
| `design/store/` | 商店素材：3 张 1280×800 截图 + 440×280 小图 |
| `docs/` | GitHub Pages：`privacy.html` 隐私政策页 |
| `design/options-v3-compact.html` | 设置页定稿稿；`options-dark.png` / `options-light.png` 为 1280×800 深浅预览 |
| `test/` | 单测、SW 事件链路 harness、后台真机回归脚本 |
| `DESIGN-SPEC.md` / `STATE_MACHINE.md` / `ACCEPTANCE.md` | 设计、状态机与验收规格 |
| `STORE-RELEASE.md` / `STORE-COPY.md` | Chrome Web Store 上架清单与商店文案 |

## 上架状态

版本 `1.0.0`，正式名 `Tab Order · 标签页位置控制`。商店素材已就绪：3 张 1280×800 截图与 440×280 小图在 `design/store/`。待补：支持邮箱、隐私政策页公网托管（`docs/privacy.html` 草稿已写）、开发者账号与身份核验；详见 `STORE-RELEASE.md`。
