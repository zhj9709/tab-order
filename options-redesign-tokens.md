# 设置页改版 · 视觉 token 与交互规格（方向①：侧边导航 + 设置列表）

设计稿：`tab-manager/options-redesign.html`（可直接在浏览器打开点选预览）
对齐：与 `icons/icon.svg` 黑白双标签图标视觉同源；与原参考图（白卡片 + 一排横向分段按钮）明显区隔。

## 视觉 token

| Token | 值 | 用途 |
|---|---|---|
| `--ink` | `#1a1a1a` | 左侧深色导轨、序号徽章、下拉选中态、主文字（与 icon.svg 底色同源） |
| `--bg` | `#f3f4f6` | 页面背景 |
| `--surface` | `#ffffff` | 设置列表容器、下拉面板 |
| `--surface-2` | `#f8f9fa` | 下拉项 hover |
| `--muted` | `#6c7280` | 说明文案、图标默认色（与 icon.svg 灰标签同源） |
| `--dim` | `#9aa1ad` | 次要标签 |
| `--line` | `#e3e6ea` | 容器描边、行分隔 |
| `--line-strong` | `#cfd4dc` | 下拉触发器描边 |
| `--radius` | `10px` | 触发器圆角；列表容器 `14px`，下拉面板 `12px` |
| `--tap` | `36px` | 控件最小点击高度（≥32px 验收） |

排版：页面标题 22px/680；分组标题 14px/640；说明 11.5px；控件文字 12.5px/560；侧栏 12.5px。

## 结构与交互

- **左侧深色导轨**（232px）：品牌区复用新版 icon；三项导航带 `01/02/03` 序号，当前项白底黑字；底部「设置即时生效并自动保存 · 仅本地存储 · 不联网」。
- **右侧单列设置列表**：每行一组，左侧序号徽章 + 标题 + 说明，右侧 232px 宽的下拉触发器（图标 + 当前值 + 箭头）；展开为带图标和勾选态的浮层菜单。
- **功能契约不变**：三组独立单选、点击即写 `chrome.storage`、无保存按钮、右上角固定槽位「✓ 已自动保存」1.5s 淡出不抢焦点；原文案口径保留，继续写「关闭后的激活目标」，不出现「消除闪烁/零闪烁」。
- **键盘与容错**：`Esc` 关闭菜单，同一时刻只展开一个菜单；窄屏（≤720px）导轨折为顶部条、行内两列折为单列，无横向滚动。
- **第 4 组**：在 `GROUPS` 数组追加一项即可；发布版不带诊断区块，对齐 `STORE-RELEASE.md`。

## 给 @developer 的替换要点

1. `options.html`：替换结构为 `.app > .rail + .main`，`main` 内保留 `<div class="list" id="list">` 与保存徽章；去掉底部「原型诊断」区块（发布版）。
2. `options.css`：按上表 token 落地；`.menu` 需 `z-index:30` 且父容器 `overflow:visible`，避免浮层被裁。
3. `options.js`：沿用全量 `state` + `render()` 统一重绘（AC-3 回归：改任一组不刷新 others）；点击菜单项后 `chrome.storage.local.set({[key]:value})` → `paint(key)` → `flashSave()`。设计稿里的 `state` 是静态演示，接入时改为从 `chrome.storage.local.get(DEFAULTS)` 初始化。
