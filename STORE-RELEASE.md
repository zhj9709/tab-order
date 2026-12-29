# Chrome Web Store 上架清单（个人开发者）

 Owner 决定：以**个人名义**发布。状态：准备中（2026-12-28）。

## 1. 个人开发者账号
- Google 账号登录 [Chrome Web Store Developer Console](https://chromewebstore.google.com/dev/dashboard)
- 一次性注册费 **$5**（个人开发者，无需公司主体/营业执照）
- 填发布者显示名、支持邮箱（会被公开）、商户/收款信息（用于收款或税务）
- 发布者名不支持随意改，建议用稳定且愿意长期公开的名字

## 2. 商店素材（必填）
| 项目 | 要求 | 当前状态 |
|---|---|---|
| 扩展正式名 | ≤75 字符，别带 "Prototype" | 已定：`Tab Order · 标签页位置控制`（根/dist/ZIP 已同步 1.0.0） |
| 简短描述 | ≤132 字符 | 已写：`STORE-COPY.md` |
| 详细说明 | 功能、用法、MV3 行为边界 | 已写：`STORE-COPY.md` |
| 图标 | 128×128 PNG | ✅ 已按最新 `icons/icon.svg` 同源重渲染 16/32/48/128（2026-12-28 21:27） |
| 截图 | ≥1 张 1280×800（推荐 3 张） | 已就绪：`design/store/01-settings-dark.png`、`02-settings-light.png`、`03-close-activation.png`（1280×800） |
| 小图 / 宣传图 | 440×280 小图；920×680 宣传图 | 440×280 小图已就绪（`design/store/440x280-small-tile.png`）；920×680 宣传图可选、未做 |
| 分类 & 关键词 | 选 Productivity，3–5 个关键词 | 建议见 `STORE-COPY.md` |
| 隐私政策 URL | CWS 强制，必须公网可访问 | 草稿已写：`docs/privacy.html`；待替换支持邮箱并开 GitHub Pages |

## 3. 隐私声明草稿（个人发布可直接用）
> **隐私政策**
> 本扩展不收集、不传输、不共享任何用户个人数据或个人身份信息。
> 所有设置项与诊断采样仅保存在您本地浏览器的 `chrome.storage.local` 中，不会上传至任何服务器，也不包含任何网络请求或第三方追踪。
> 扩展仅申请 `tabs` 与 `storage` 权限，用于读取/排列标签页及持久化您的偏好设置。
> 联系方式：<支持邮箱>
> 生效日期：2026-12-28

托管方式：GitHub Pages / 任意静态托管，拿到可访问 URL 后填进 Developer Console 的「隐私政策」字段。

## 4. 发布前代码收口（S2 切片）
1. **移除诊断埋点**：`probe.js`、`__prototypeMetrics`、`probe` storage 读写，以及 options 页底部「原型诊断 · 纠正耗时采样」区块；发布版不带调试入口
2. **manifest 正式化**：`name` 改正式名、`version` 升 `1.0.0`、`description` 正式化、`icons` 补 `128`；权限维持 `tabs` + `storage` 最小集
3. **图标同源重渲染**：✅ 已完成（2026-12-28 21:27，四档 PNG 均由 `icons/icon.svg` 渲染）
4. **文案复核**：统一「关闭后的激活目标」，不写「消除闪烁/零闪烁」；商店说明主动交代 MV3 下浏览器会先自行切换、扩展随即纠正，避免用户按「零闪烁」报 bug
5. **发布前门禁**：`node test/run-background.mjs 20` 后台回归，要求 20/20 落 Tab1、后台关闭 0 抢焦点、闪窗 P95 ≤ 150ms
6. **打包**：以 `dist/` 目录内容（12 个文件，已剥掉 `probe.js` 与 `test/`）压 zip，`manifest.json` 在 zip 根目录，不能多套一层文件夹

## 5. 审核节奏
上传草稿 → 发布 → 审核通常 1–3 天；个人开发者若首次发布可能触发额外身份核验。被拒常见原因：隐私政策链接打不开、描述含「消除闪烁」等与实际不符的承诺、打包目录层级错误。

