# 真机 Chrome 采样步骤（用于定 X ms）

本目录代码是 `tab-manager/` 的 MV3 原型。按 `ACCEPTANCE.md` §3 的口径采集真实毫秒数：

1. Chrome 打开 `chrome://extensions`，开启「开发者模式」→「加载已解压的扩展程序」，选择 `tab-manager/`。
2. 打开 `chrome-extension://<id>/options.html`（或点工具栏图标 → 设置），展开底部「原型诊断 · 纠正耗时采样」。
3. 先点「清空」，然后在设置页选好要测的规则组合：
   - 位置：默认 / 最前 / 最后 / 当前左 / 当前右
   - 关闭后的激活目标：最近使用顺序（先跑回归）→ 其余逐项
   - 激活方式：默认 / 后台打开 / 前台打开
4. 冷启动组：点「清空」后重载扩展（`chrome://extensions` 点刷新图标），立刻做第一次标签动作；这条实际纠正样本标 `coldStart: true`。
5. 热启动组：SW 常驻后，每组动作重复 ≥30 次：
   - Ctrl+T（或 + 按钮）新建标签
   - 点击链接 / `window.open` / 复制标签页
   - 关闭活动标签（先跑回归：Tab1→Tab2→Tab3，点 3→1→2，关 Tab2，应落 Tab1）
   - 关闭后台标签（应 0 次抢焦点）
6. 点「刷新」，把输出（含 cold/warm 的 P50/P95/max 与分组明细）及原始 JSON（可在控制台执行 `chrome.storage.local.get('probe', console.log)` 导出）发回房间给 @product-manager 定 X。

口径提醒：样本按 `coldStart` × `kind` × `trigger` × `rule` 分组，`phase: no-op` 单列不计入纠正 P95；`coldStart` 为「重载扩展后首个实际纠正样本」。
