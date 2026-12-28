# 标签管理插件 V1 · 状态机边界规则（实现口径）

面向 @developer 的直接实现规格。覆盖三组设置的决策顺序、退化/兜底链、缓存维护与设置页交互。

## 0. 通用约定

- **窗口隔离**：所有状态按 `windowId` 独立，`info.isWindowClosing === true` 直接 return，不纠正、不埋点。
- **配置项**（`chrome.storage.local`）：`newTabPosition`、`closeActivation`、`newTabActivation`，枚举值与 `core.js` 一致。
- **每窗口缓存**：`order`（按 `tab.index` 升序的 id 数组）、`activeId`、`mru`（最近稳定激活在前，只含存活 id）、`openers`（`tabId -> openerTabId`）。
- **基准 `activeIdBefore`**：创建/关闭事件触发瞬间该窗口的活动标签 id。缓存缺失时用 `tabs.query({active:true, windowId})` 兜底，但回调里不要先 `await tabs.query` 再 `tabs.update`（会把纠正窗口拉长）。
- **pinned 合法区间**：非 pinned 新标签的目标 index 限制在 `[low, high] = [前导 pinned 数, count-1]`；pinned 新标签限制在 `[0, pinnedCount-1]`。以新标签实际 `pinned` 为准。
- **执行顺序**：位置纠正 `tabs.move` 先发起（不等待完成），激活纠正 `tabs.update` 随后发起；`tabs.move` 不得改变 active。若 `desiredIndex === 当前 index` 或 `target === 当前 active`，不调用 Chrome API，记 `no-op`。
- **文案**：统一写「关闭后的激活目标」，不出现「消除闪烁 / 零闪烁」——MV3 的纠正窗口是正常时序。

## 1. 首尾退化（新标签位置 + 关闭后激活）

退化语义 = 落到该方向最合法的现有位置，**永不静默失效、永不「什么都不做」**。

### 1.1 新标签打开位置
设 `r = activeIdBefore` 在**创建前** `preOrder` 中的下标，`refPost` = 其在创建后 `postOrder` 中的下标。

| 设置 | 常规结果 | 首尾退化 / 基准失效 |
| --- | --- | --- |
| `first` | `low` | — |
| `last` | `high` | — |
| `before`（当前左） | `r > 0` → `refPost` | `r === 0` 或基准不在 `preOrder` → `low`（最前） |
| `after`（当前右） | `r < preOrder.length-1` → `refPost + 1` | `r === preOrder.length-1` 或基准失效 → `high`（最后） |
| `default` | 不介入 | — |

- 最终 `clamp(desired, low, high)`；`desired === currentIndex` 时 no-op。
- **pinned 特例**：`activeIdBefore` 是 pinned 且 `after` 算出的 index `< low` 时，clamp 到 `low`（第一个非 pinned 标签），不静默丢弃。
- 覆盖 Ctrl+T、+ 按钮、链接打开、`window.open`、复制标签页、无来源标签页。

### 1.2 关闭活动标签后的激活目标
设 `i = closedIndex`（被关标签在关闭前 `preCloseOrder` 中的下标），`remainingOrder` = 关闭后同窗口剩余标签（按 index 升序）。

| 设置 | 常规结果 | 首尾退化 |
| --- | --- | --- |
| `first` | `remainingOrder[0]` | — |
| `last` | `remainingOrder[last]` | — |
| `left` | `i > 0` → `remainingOrder[i-1]` | `i === 0` → `remainingOrder[0]`（最前） |
| `right` | `i < preCloseOrder.length-1` → `remainingOrder[i]`（原 i+1 左移一位） | `i` 为最后 → `remainingOrder[last]`（最后） |
| `mru` | `mru` 中首个存活 id | `mru` 空 → `remainingOrder[0]` |
| `opener` | 见 §2 | 见 §2 |
| `default` | 不介入 | — |

- `remainingOrder` 为空时全部 no-op。
- **回归用例**：Tab1→Tab2→Tab3，点击 3→1→2，关 Tab2。`preCloseOrder=[1,2,3]`，`i=1`，`remainingOrder=[1,3]`。`left` → Tab1；`mru`（剔除 2 后）→ Tab1。两者都稳定落在 Tab1。

## 2. opener 已关 → 回退「最近使用顺序」

- **opener 识别**：优先 `tab.openerTabId`（仅当该 id 仍在本窗口存活表内），否则查缓存 `openers[tabId]`；`openerTabId` 只在 opener 存活时有值，因此必须自己缓存映射。
- **映射失效**：`onCreated` 记录 `openers[tabId] = openerTabId`；`onRemoved` / `onDetached` 时除了删 `openers.delete(tabId)`，还要**删除所有 `value === tabId` 的条目**（opener 关闭时，所有子标签映射同步作废）。跨窗口 opener 在 V1 视为无效。
- **`closeActivation === 'opener'` 决策链**（仅当被关的是活动标签）：
  1. `openerId` 存在、同窗口且存活 → `openerId`（即使它不是最近激活的）；
  2. opener 缺失或已关 → 取 `mru` 中首个同窗口存活 id（已先剔除被关 tabId）；
  3. `mru` 为空 → `remainingOrder[0]` 最后兜底；**绝不**直接放任 Chrome 默认（除非 `remainingOrder` 为空）。
- **MRU 纯净性（关键）**：
  - `onActivated` 的稳定激活才 `pushMru(id)`。
  - `onRemoved` 后 Chrome 选的 `postActive` **不参与 MRU 决策**：计算 `mru` / `opener→MRU` 目标时，先从 MRU 剔除被关 id 与 `postActive`，避免临时后继插队。
  - 纠正完成后只把**最终稳定激活的目标** `pushMru(target)`；若 `target === postActive`（Chrome 本来就选对、无纠正），同样 `pushMru(target)`。绝不留下被纠正掉的 `postActive`，否则会污染「最近使用顺序」与「opener 已关回退」。
  - 冷启动 / SW 唤醒时用 `Tab.lastAccessed` 降序重建，再按 `onActivated` 增量维护；剔除所有已不存在的 id。

## 3. 后台打开与位置叠加

两条规则**正交**：`newTabPosition` 决定 index，`newTabActivation` 决定 active。**后台打开只影响 active，位置照常计算并执行。**

| `newTabActivation` | 位置 | active |
| --- | --- | --- |
| `background` | 按 §1.1 正常 `tabs.move`（基准为 `activeIdBefore`） | 若 Chrome 激活了新标签 → `tabs.update(prevActive, {active:true})`;`prevActive` = `activeIdBefore`（仍存活于同窗口），否则 `mru` 中首个同窗口存活 id；若窗口只剩新标签则保持新标签 active，不报错 |
| `foreground` | 按 §1.1 正常 `tabs.move` | 新标签 active；若 Chrome 未激活则 `tabs.update(newTabId, {active:true})` |
| `default` | 按 §1.1 正常 `tabs.move` | 完全交 Chrome |

- 顺序上 `move` 与 `update` 可并行发起，互不取消；`background` 不得因为「不改 active」而跳过位置纠正。
- 扩展自己 `tabs.create` 的路径：直接传 `{active:false, index: 计算后的目标 index, openerTabId}`，可免一次事后纠正。
- **后台关闭不抢焦点**：`onRemoved` 中 `!wasActive` 时只清理缓存、记 `close:background`，绝不调用 `tabs.update` / `tabs.move`。

## 4. 设置页交互

- **载体**：独立 `options.html`（manifest 已配 `options_ui.open_in_tab: true`），工具栏图标点击打开设置。
- **结构**：三个分组，每组单选（radio / segmented control，默认项明确选中）：
  1. 新标签页打开位置
  2. 关闭后的激活目标
  3. 新标签页激活方式
  - 第 4 组原图被裁，V1 不渲染；页面结构预留一个分组槽位，补齐后再并。
- **即时生效**：change 事件直接 `chrome.storage.local.set({[key]: value})`；**不放保存按钮、不放确认弹窗**。SW 顶层 `chrome.storage.onChanged` 同步刷新内存 `settings`，下一条标签事件即按新值决策。打开页面时从 `storage.local` 回填已保存值。
- **「已保存」微状态**：每组标题右侧固定高度的静态槽位，切换后显示「已保存」+ 轻勾，约 1.5s 后淡出；`aria-live="polite"`；不弹 toast、不抢焦点、不引起布局跳动；连续快速切换重置计时器。写入失败时同槽位显示「保存失败，请重试」，不静默吞错。
- **文案**：分组二标题写「关闭后的激活目标」；组下灰字说明「MV3 下浏览器会先自行切换，扩展随即按此规则纠正」，不承诺零闪烁。

## 5. 与 `tab-manager/` 现有原型的对齐清单

已符合：`computeNewTabIndex` 的 `before`/`after` 首尾退化、`pickCloseTarget` 的 `left`/`right`/`opener→MRU` 主链、后台关闭不抢焦点、options 页 `open_in_tab: true`、顶层注册事件监听。

需补齐/修正：

1. **埋点污染（会影响 PM 定 X ms）**：`background.js` 中 `recordLatency('activation:already-background', performance.now())` 和 `activation:foreground` 传的是绝对时间戳而非耗时；且 `setTimeout(0)` 里的 `startedAt` 丢了 `onCreated` 到定时器的时间，应在 `onCreated` 入口取 `startedAt` 并带入回调。
2. **冷启动设置竞态**：`chrome.storage.local.get(DEFAULTS).then(...)` 是异步的，首个标签事件可能先于它 resolve 而按默认值决策；建议顶层 `await` 或在决策前保证完成 hydrate。
3. **opener 反向清理**：`pruneClosed` 只 `s.openers.delete(tabId)`，未清 `value === tabId` 的条目；按 §2 补反向删除。
4. **MRU 被临时激活污染**：`onRemoved` 里把 Chrome 临时选中的 `postActive` 直接 `pushMru` 了；按 §2 计算时先剔除 `postActive`，纠正完成后只把最终目标 `pushMru`，否则「opener 已关回退 MRU」和「最近使用顺序」排序会偏。
5. **options 页缺失**：`options.html` / `options.js` 尚未创建，manifest 已指向它；按 §4 补。
