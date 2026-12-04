# 项目开发日志 (DEVLOG)

本日志按会话时间**倒序**记录（最新会话在最上方），方便新开对话的 AI 助手快速回溯上下文、技术决策、已踩坑点与提交历史。

---

## Session 30 — 根治下载中自动切源重下（拆分响应头/空闲超时 + 同源 HTTP `Range` 断点续传）(`v1.17.1`)

- **日期**：2026-12-04
- **对话 ID**：`75043ccb-21b6-409a-aa00-668ff864c2d0`
- **功能代码提交**：`4040a04`

### 需求与根因排查
1. **下载半途自动更换镜像并反复从 0% 重下根因**：
   - 核查本机运行日志与实况任务（如 `#2062263` 在 `114 KB/s` 传输至 `44%` / `9.14 MB` 时被中断并依次切换 `sayobot-auto → sayobot-txy → nerinyan → beatconnect`）：`server/network.ts` `fetchWithRoute()` 将 `AbortSignal.timeout(timeoutMs)` 直接传入 `undiciFetch`，导致 `downloader.ts` 与 `fastBatch.ts` 传入的 `timeoutMs: 90_000` 变成覆盖**整段下载耗时**的固定 90 秒墙钟超时。只要谱面体积/网速使耗时超过 90 秒，即使数据流仍在稳定传输也会被强行 abort、删除 `.part` 并触发切源重下。
   - 此外，原有流式读取在遭遇瞬时 TCP 重置、空闲挂起或提前 EOF 时缺乏同源 `HTTP 206 Range` 续传（实测 `sayobot-auto`、`sayobot-txy` 与 `osudirect` 均支持 `Range: bytes=N-` 返回 `206 Partial Content`，但可能省略 `Accept-Ranges` 响应头），同时存在 `<4B` 首包跨分片 Magic (`PK\x03\x04`) 误判、`downloader.ts` 未等待背压及 `'close'` 刷盘锁竞争、`HTTP 404` 冗余切路由及无镜像冷却等问题。
2. **修复方案**：
   - **分离响应头超时与逐块空闲看门狗**：`server/network.ts` 新增 `headersTimeoutMs`（`try/finally` 在收到 `Response` 后立即清除定时器，并将直连/代理 Agent `headersTimeout` 增至 `30s`）；
   - **共享弹性流式引擎 `server/downloadStream.ts`**：实现 `streamDownloadToPartFile()`（`25s` 响应头超时 + `35s` 逐块空闲看门狗、跨块 `4B` ZIP Magic 校验、`WriteStream` 背压与 `'close'` 落盘等待、同镜像同路由 `206 Partial Content` 断点续传及严格的 `Content-Range` 与磁盘大小校验、`404/410` `noRouteRetry` 快速跳过）；
   - **双下载器统一接入**：`server/downloader.ts` 与 `server/fastBatch.ts` 全部切换至 `streamDownloadToPartFile()`，并在 `downloader.ts` 补充瞬态错误镜像冷却（`429` 冷却 `45s`，`5xx`/零字节网络异常冷却 `20s`，不惩罚 `404/410`）与切源 `logWarn` 日志。

### 关键变更文件
- **新增共享流下载模块**：`server/downloadStream.ts`
- **网络与下载核心**：`server/network.ts`、`server/downloader.ts`、`server/fastBatch.ts`
- **版本号**：`package.json` (`1.17.1`)、`src/constants.ts`、`server/updater.ts`
- **文档**：`CHANGELOG.md`、`AGENT.md`、`README.md`、`docs/DEVLOG.md`

### 验证结果
- **静态检查与完整构建**：`npm run typecheck` 与 `npm run build` 均以退出码 `0` 通过（Web / Server / Electron）。
- **本地 HTTP 服务器流式集成测试 (`verify-download-fix.mjs`)**：6 组真实 `undici` + `fetchWithRoute` 测试全部通过：
  1. 慢速活跃流超过 `5× headersTimeoutMs`（`2.2s` vs `400ms`）不断流完成，SHA-256 与 `verifyOszFile` / `verifyOszFileFast` 全过；
  2. 流中途 TCP `socket.destroy()` 触发同源 `HTTP 206 Range` 续传，进度单调不归零，最终字节与 SHA-256 精确吻合；
  3. 提前 EOF 截断被准确拦截并通过 `Range` 续传补齐；
  4. 空闲卡顿超过 `idleTimeoutMs` 自动触发看门狗并经 `206` 续传完成；
  5. `2B + 2B` 拆分 ZIP 头跨块校验无误；
  6. `HTTP 404` 标记 `noRouteRetry=true`、忽略 `Range` 返回 `200` 自动中止清理防损坏、非 ZIP 首字节立即拒绝且不触发续传。
- **Electron 打包与 Computer-Use (`browser` 子代理) 实机验收 (`:3729`, `1440×900`)**：
  - 停止旧运行实例后执行 `npm run electron:pack` 生成新版 `release\win-unpacked\osu-manager.exe`（`249,975,808` 字节，`FileVersion=1.17.1`, `ProductVersion=1.17.1`）；
  - 于隔离 `:3729` + 临时 `OSU_DL_DATA_DIR` 拉起 `osu-manager.exe`（`GET /api/health` `200`，`currentVersion: "1.17.1"`），由 `browser` 子代理在 UI 验证设置 `v1.17.1`、搜索 `#2062263` (`Parallel Universe Shifter`) 并于详情弹窗**手动指定 `osudirect` 下载**、同时排队 `#2566798` (`auto` 下载) 及打开快速批量弹窗；
  - 实测 `#2062263` 经 `osudirect`（代理）耗时 **4 分 38 秒**（远超原 90 秒断流阈值）全程保活未切源、未回 0% 重下，最终 `100%`（`20,962,717` 字节）落盘入待导入队列（`triedMirrors: ["osudirect"]`）；`#2566798` 遇到 `nerinyan` `404` 即刻跳过重试并经 `nekoha` 完成（`2,926,080` 字节）；零控制台报错；
  - 验收结束关闭测试 `osu-manager.exe`，确认 `:3721` / `:3729` 无残留监听且仓库真实 `data/config.json` 保持 `898` 字节未改。

---

## Session 29 — 设置内 GitHub 检查更新与流式下载器 +「喵~ (=^･ω･^=)」彩蛋语言 (`v1.17.0`)

- **日期**：2026-12-03
- **对话 ID**：`af2b764e-39fb-4ed1-bd80-af6cb30367de`
- **提交状态**：已提交（`1e5b6e9`）

### 需求与设计实现
1. **设置内 GitHub 检查更新与流式下载器**：
   - 新建 `server/updater.ts` 并在 `server/index.ts` 注册 `GET /api/update/status`、`POST /api/update/check`、`POST /api/update/download`、`POST /api/update/cancel`、`POST /api/update/open` 与 SSE `app-update` 实时推送；
   - `checkForUpdates()` 复用 `fetchSmart`（自动适配本机代理/直连）请求 `https://api.github.com/repos/LLLH73/OSU-Manager-/releases/latest`（含 `404` 列表回退与 `403/429` 重定向标签解析回退），通过 `compareSemver()` 比较版本、解析 Release Notes 与分类 Windows 资产（`setup` / `portable` / `zip` / `other`），校验 GitHub 域名白名单后流式写入 `Downloads/*.part` 并在完成时原子重命名（取消/中止时确保 `WriteStream` 绑定常驻 `error` 监听并在 `close` 后删除 `.part`，防止 Windows 文件锁与 `ERR_STREAM_DESTROYED` 竞态）；
   - 前端 `SettingsModal.tsx` Section 5 新增「检查更新」按钮与完整状态卡片：最新版本提示、新版本更新日志、多包体卡片选择、GitHub 实测下载进度/网速/路由标签、取消/重试及「运行安装程序 / 打开文件 / 打开所在文件夹」操作。
2. **「喵~ (=^･ω･^=)」彩蛋语言模式 (`language: 'meow'`)**：
   - 扩展 `UiLanguage = 'zh' | 'en' | 'meow'` 贯穿前端 (`src/i18n.tsx`、`src/utils/meowify.ts`)、后端 (`server/config.ts`、`server/i18n.ts`、`server/sources.ts`) 与 Electron 托盘菜单/热键错误 (`electron/main.ts`)；
   - `meowify()` 基于 FNV-1a + xorshift32 生成确定性且视觉等宽的喵星语（涵盖 `喵`、`meow`、`哈`、`ha`、`哈基米`、`！`、`~` 及 `(=^･ω･^=)`、`(ฅ'ω'ฅ)`、`(ΦωΦ)` 等颜文字），保证同一文本幂等且不撑破紧凑胶囊按钮；
   - `I18nProvider` 在 `'meow'` 态挂载 `startMeowDomObserver()`（跳过 `data-no-meow="true"` 语言切换栏与输入框值，退出或按取消/Esc 时仅在 DOM 未被 React 覆写的前提下精确无损还原）；同步覆盖 `BookTextureManager` 3D 书脊贴图、`MusicVisualizerCanvas` 与 `maniaEngine` Canvas HUD。

### 关键变更文件
- **版本号与共享类型**：`package.json` (`1.17.0`)、`src/constants.ts`、`server/types.ts`、`src/types.ts`、`src/electron.d.ts`
- **后端与桌面端**：`server/updater.ts`（新增）、`server/index.ts`、`server/config.ts`、`server/i18n.ts`、`server/sources.ts`、`electron/main.ts`
- **前端 Meow 引擎与设置 UI**：`src/utils/meowify.ts`（新增）、`src/i18n.tsx`、`src/api.ts`、`src/App.tsx`、`src/components/SettingsModal.tsx`、`src/components/OnboardingModal.tsx`、`src/components/OverlayApp.tsx`、`src/components/book/{BookTextureManager.ts,BookArchiveScene.ts,BookArchiveMode.tsx}`、`src/components/music/MusicVisualizerCanvas.tsx`、`src/utils/maniaEngine.ts`
- **文档**：`CHANGELOG.md`、`README.md`、`AGENT.md`、`docs/DEVLOG.md`

### 验证结果
- **静态检查与完整构建**：`npm run typecheck` 与 `npm run build` 均以退出码 `0` 通过（涵盖 Web / Server / Electron）。
- **模块与实时 GitHub / 喵言验证**：
  - `verify-features.mjs` 实测 `compareSemver`、`classifyReleaseAsset`、`isAllowedGitHubDownloadUrl`，并实时访问 GitHub API 查得 `LLLH73/OSU-Manager-` 最新 `v1.16.2`（3 个安装包，route=`proxy`），`1.17.0` 返回 `hasUpdate=false`、模拟 `1.0.0` 返回 `hasUpdate=true`；
  - `verify-download-stream.mjs` 实测从 GitHub 下载 `osu-manager-1.16.2-setup.exe`（经 `proxy` 接收 `49,152` 字节）后立即 `cancelUpdateDownload()`，无未捕获流错误且 `.part` 清理干净（`partExists: false`）；
  - `verify-meow.ts` 验证 20 组词条的确定性、幂等性、空白/纯分隔符保留与喵言词表/颜文字覆盖。
- **浏览器实机验收 (`:3728`, `1440×900`)**：
  - 设置第 5 区实点「检查更新」返回 `200 OK` 并展示 `当前已是最新版本 (v1.17.0)` 与 `GitHub 最新正式版 v1.16.2`；
  - 设置第 3 区切换 `喵~ (=^･ω･^=)` 实时覆盖全窗、浏览列表/Lazer 轮盘、Book 与音乐台，语言按钮保留清晰可读且所有输入值不变、无横向溢出；取消回滚与保存后切回 `简体中文` 均 100% 还原无残留；控制台错误 `0`。随后已修复语言按钮内 `<Cat />` 图标单行内联对齐并重新通过 `typecheck` + `build`。
- **Electron 打包与隔离冒烟**：`npm run electron:pack` 刷新 `release\win-unpacked\osu-manager.exe`（`FileVersion=1.17.0`, `ProductVersion=1.17.0`）；隔离 `:3729` 冒烟 `GET /` (`200`) 与 `GET /api/update/status` (`currentVersion=1.17.0`) 通过并关闭进程，确认 `3721`/`3728`/`3729` 无残留监听，真实 `data/config.json` 保持 `898` 字节未改。

---

## Session 28 — 对齐 `ppy/osu` (`20241007`) 原谱精确倍速算星、Lazer/Stable 同情景 PP 区分与 Book 左页滚动修复 (`v1.16.2`)

- **日期**：2026-11-26
- **对话 ID**：`b77055a5-c9a6-48e8-8c6a-ac6acae69e19`
- **功能代码提交**：`7f01156`

### 需求与根因排查
1. **HT / DT / 倍速 Mania PP 计算偏差根因**：
   - 玩家反馈两首 HT 实绩与官服明显偏差：`SEV-26` (`[4K] Deranged Desire // feat. Auros`, Lazer `HT 94.50%`) 官服 `425pp` 误算为 `398.8pp`；`最終鬼畜妹フランドール・S` (`[4K] Calamity at the Scarlet Mansion`, Lazer `HT 95.59%`) 官服 `392pp` 误算为 `400.0pp`。
   - 核对上游 `ppy/osu` `ManiaDifficultyCalculator.cs` (`Version => 20241007`) 与 `rosu-pp` 源码后确认：此前 `rate^0.72` 幂律近似无法区分不同谱面的长条重叠 (`HoldFactor = 1.25` / `ReleaseThreshold = 30`) 与单柱/综合 Strain 衰减差异（如 `SEV-26` HT 实算 `7.37258★` 而近似低估，`Flandre-S` HT 实算 `6.83096★` 而近似高估）。
   - 新建零原生依赖模块 `server/maniaDifficulty.ts` 精确移植 `20241007` 算法，并在 `server/realmReader.ts` 读取 SHA-256 `Hash`、在 `server/localLibrary.ts` 按需直读 `.osu` 计算任意 `clockRate` 精确星数，同时暴露 `GET /api/pp/exact-sr` 供前端 `PpCalculatorPanel` 对本地已安装谱面实现同等原谱实算。
2. **同一谱面、同一情景下 Stable (`Classic`) 与 Lazer PP 未区分**：
   - `server/pp.ts` 与 `src/utils/pp.ts` 的 `computeManiaCustomAccuracy()` 此前在默认「直算 (`maRatio === null`)」分支直接提前 `return`，完全跳过了 `base = classic ? 300 : 305` 的基准准度与 `320` 上限换算，导致切换 `Lazer (305)` / `Classic (300)` 在直算模式下 PP 完全相同（`0.0pp` 差值）且隐藏折算准度。
   - 统一直算与黄彩比模式公式，使 `Lazer (305 + LN 头尾双判)` 与 `Classic/Stable (300 + LN 单判)` 在全部情景下（100% 全彩除外，短 LN 谱亦因判定总数影响 `lengthBonus`）精确产生官服机制差异，并在 `PpCalculatorPanel` 新增一键点击切换的对端 PP 对比胶囊（如 `Stable (300): ~605 pp (-2)`）、常显 `320 折算准度` 与有效判定数说明。
3. **Book 展开页超长曲名导致左侧封面压缩及无法滚动**：
   - `BookSpreadOverlay.tsx` 双栏网格缺少 `lg:grid-rows-[minmax(0,1fr)]` 约束，且左侧 `flex-col` 直接子元素缺少 `shrink-0`（默认 `flex-shrink: 1`），当 `最終鬼畜妹フランドール・S...` 标题换行至 4 行撑高内容时，Flexbox 优先纵向压缩 `aspect-[16/8.2]` 封面图而非触发 `overflow-y-auto`。补充 `lg:grid-rows-[minmax(0,1fr)]`、`overscroll-contain`、全 5 个子块 `shrink-0` 及标题断词后彻底恢复。

### 关键变更文件
- **版本号**：`package.json` (`1.16.2`)、`src/constants.ts`
- **后端核心与 API**：`server/maniaDifficulty.ts`（新增）、`server/realmReader.ts`、`server/localLibrary.ts`、`server/pp.ts`、`server/index.ts`
- **前端 PP 与 Book UI**：`src/utils/pp.ts`、`src/api.ts`、`src/components/BeatmapDetailModal.tsx`、`src/components/PpCalculatorPanel.tsx`、`src/components/FilterPanel.tsx`、`src/components/book/BookSpreadOverlay.tsx`
- **文档**：`CHANGELOG.md`、`README.md`、`AGENT.md`、`docs/DEVLOG.md`

### 验证结果
- **静态检查、构建与官服 Top 50 实绩基准 (`verify-pp-v2.mjs`)**：`npm run typecheck` 与 `npm run build` 均退出码 `0`；冷扫 826 本耗时仅 `~739–944ms`，10 条真实官服成绩全数吻合在 `0.0–0.5 pp` 内（`SEV-26 HT` `425.5` vs `425`、`Flandre-S HT` `392.0` vs `392`、`SEV-26 Memoriae HT` `308.0` vs `308`、`Luminous Memory HT` `328.8` vs `329`、`SEISHUN HT` `269.3` vs `269`、`Galaxy Collapse Cataclysmic HT` `250.0` vs `250`、`Galaxy Collapse Ayase Stable` `294.3` vs `294`、`On And On!! NM` `345.4` vs `345.4`、`Triumph & Regret Stable` `293.3` vs `293.3`、`World's End NC` `205.1` vs `205`）；`calculateBeatmapPp` 验证直算与黄彩比模式下 Lazer 与 Classic 均清晰拉开差距。
- **浏览器实机验收 (`:3728`, `1280×860`)**：
  - `Book 档案库` 实显 `SEV-26` HT 为 `425.5 pp`，`最終鬼畜妹フランドール・S` HT 为 `392.0 pp`；
  - `Flandre-S` 左页封面实测尺寸 `423.33×216.96px`（纵横比 `1.951 = 16/8.2`，零挤压），左 `<section>` (`clientHeight=601.03px`, `scrollHeight≈805.03px`) 平滑向下滚动 `204px` 后底部 `试听本地音源` / `在音乐台中播放` / `Mania 谱面预览` 按钮完整进入视口；
  - `BeatmapDetailModal → PpCalculatorPanel` (`SEV-26 #2513401`) 默认 `直算 98%` 显示 `Lazer (305): 906 pp (8883 判定 LN 头尾双判)` 对比 `Stable (300): ~902 pp (-4) (6552 判定 LN 单判)`；切换 `HT 0.75x` 后立即触发本地实算显示 `等效 SR: 7.37★ [本地实算]` 与 `607 pp` (`Stable ~605 pp`)。
- **Electron 打包与隔离冒烟**：执行 `npm run electron:pack` 刷新 `release\win-unpacked\osu-manager.exe`（`FileVersion=1.16.2`），于隔离 `:3729` 验证接口并通过清理，确认无残留监听进程且 `data/config.json` 维持 `898` 字节未改。

---

## Session 27 — 修复卡包 360° 悬停换行、对齐官方 Mania PP 公式与重构星数推演八要素极简台 (`v1.16.1`)

- **日期**：2026-11-26
- **对话 ID**：`b77055a5-c9a6-48e8-8c6a-ac6acae69e19`
- **功能代码提交**：`beb515c`

### 需求与根因排查
1. **卡包模式「点击 360° 检视」悬停排版换行**：`BeatmapGachaCard.tsx` 原悬停浮条锚定于 `top-11 left-1/2 -translate-x-1/2` 且缺少 `inline-flex whitespace-nowrap`，在紧凑圆环窄卡（`134–266px`）受限于半宽收缩被迫折成两行并与顶部星数徽标接近。改为跨全宽居中容器 `inset-x-0 top-[34%] flex justify-center` + `inline-flex shrink-0 whitespace-nowrap`，确保在 5 张/10 张卡包下始终单行居中且不遮挡上下角标与标题。
2. **osu!mania PP 计算偏差根因与公式对齐**：
   - 用户实测两份成绩偏差：`On And On!! feat. Jenga (Club Extended)` `[4K] And Or Nor Not`（Lazer NM `95.50%`, `2510/1902/403/44/10/12`）官服 `345.419pp` 误算为 `275.9pp`；`Triumph & Regret` `[4K] Regret`（Stable NM `98.83%`, `2542/1194/105/5/2/5`）官服 `293.32pp` 误算为 `225.3pp`。
   - 对照上游 `ppy/osu` `ManiaPerformanceCalculator.cs`（`20241007+`）源码，定位两处公式误差与两处精度/换算误差：**官方总乘数基数为 `1.0`（而非 `0.8`），且 `ModClassic` 在 Mania 中无 `×0.96` 惩罚**（仅保留 `NF ×0.75` 与 `EZ ×0.5`）；同时 `localLibrary.ts` 之前将 `starRating` 截断为 2 位小数且 NM 仍查表 `starsByMod[0]`，而情景计算器未按 `Lazer (305)` / `Classic (300)` 基准将界面准度代数换算到官方 `320` 制 `customAccuracy`。
   - 全量修正 `server/localLibrary.ts`（保留 `rawStarRating` float64 精度并优先采信最新 Lazer `client.realm` 星数）、`server/pp.ts` 与 `src/utils/pp.ts`（新增 `computeManiaCustomAccuracy()`、区分 Lazer LN 双判定计数并同步更新 `deriveStarBoundsFromPpFilter()`），以及 `PpCalculatorPanel.tsx` / `FilterPanel.tsx` 的 `Lazer (305)` / `Classic (300)` 按钮文案。
3. **「03 星数推演」右侧情景 UI 极简化重构**：在 `GachaGuessMode.tsx` 彻底移除右上角拥挤串联小框（`DT 1.5× · 95% · 黄彩比 2:1 · 5M`）及嵌套实心底框，改用通透毛玻璃描边融入 2D PROUN 舞台；上方突出 Hero PP 与目标难度，下方 4×2 网格大方拆出 **速率倍率 / 目标准度 / 黄彩比 / 失误数 / 等效 BPM / 键数与判定 / 长条占比 / 计分与 Mod** 全部 8 项独立情景要素，并在 `1280×720` 复测捕捉到底部说明行贴边后微调自适应垂直间距彻底消除裁切。

### 关键变更文件
- **版本与后端计算**：`package.json` (`1.16.1`)、`src/constants.ts`、`server/localLibrary.ts`、`server/pp.ts`
- **前端 PP 与抽卡 UI**：`src/utils/pp.ts`、`src/components/PpCalculatorPanel.tsx`、`src/components/FilterPanel.tsx`、`src/components/gacha/BeatmapGachaCard.tsx`、`src/components/gacha/GachaGuessMode.tsx`
- **文档与截图**：`README.md`、`AGENT.md`、`CHANGELOG.md`、`docs/DEVLOG.md`、`docs/screenshots/12-gacha-guess.png`

### 验证结果
- **静态构建与纯 Node 实绩 PP 校验**：`npm run typecheck` 与 `npm run build` 均退出码 `0`；`verify-pp.mjs` 验证 `On And On!!` Lazer NM 为 `345.4 pp`（官服 `345.419`）、`Triumph & Regret` Stable NM 为 `293.3 pp`（官服 `293.32`，位列第一高于 Lazer `286.1 pp`），`calculateBeatmapPp` 与 `deriveStarBoundsFromPpFilter` 一致且包络真实星数。
- **浏览器实机视觉验收 (`:3728`, `1440×900` & `1280×720`, Light/Obsidian)**：5 张与 10 张紧凑卡包悬停「点击 360° 检视」均测得单行 `93.00×18.35px`、水平零偏移居于封面中上区；「03 星数推演」浅色/曜石黑及揭晓态通透协调，修正后 `1280×720` 底部说明距底栏留白 `26px`、零横向溢出；`Book 档案库` 实显 `345.4 pp (估算)` 与 `293.3 pp (估算)`，计算器显示 `Lazer (305)` / `Classic (300)`；控制台与 HTTP `>=400` 报错均为 `0`。
- **本地 EXE 打包与冒烟**：`npm run electron:pack` 生成 `release\win-unpacked\osu-manager.exe`（`FileVersion=1.16.1` / `ProductVersion=1.16.1`），隔离 `:3729` 冒烟实测 `GET /api/health` (`200`)、`GET /` (`200`) 及 `GET /api/books`（`On And On!!` `bestPp=345.4`、`Triumph & Regret` `bestPp=293.3`），清理后监听端口为 `0` 且 `data/config.json` 保持 `898` 字节未改动。

---

## Session 26 — 纯 2D PROUN 平面舞台、炉石风拖拽开包、?hd=1 原画高清封面、20px 矢量金属脊与全新动效卡背 (`v1.16.0`)

- **日期**：2026-11-26
- **对话 ID**：`09e49c4e-3701-4043-82c7-d9fba139a0f4`
- **功能代码提交**：`964a5ba`

### 需求与关键改造 (4 项体验与画质全面升级)
1. **去除 3D 建模改用纯 2D 平面构成背景 (#1)**：删除 `src/components/gacha/GachaSanctumWorld.ts`，重写 `GachaAtmosphere.tsx` 为零 WebGL 的纯 2D SVG 构成主义 × `osu!mania` 4K 海报舞台 + 轻量 2D 点阵画布与定格脉冲，兼顾锐利平面视觉与极低 GPU 开销。
2. **炉石传说风拖拽开包桌台 (#2)**：重构 `GachaPackMode.tsx` 与 `GachaPackPlate.tsx`，将密封舞台拆分为左侧物理储备卡包叠放与右侧「Opening Altar」唤醒祭坛；卡包拖拽按指针速度产生 `rotateX/rotateY` 立体倾角并触发 `data-drop-active="true"` 磁吸锁框，拖入松手即刻吸附开启、拖出松手平滑回弹，并保留虚线撕拉与单击兼容。
3. **高清封面、真 3D 推进变焦与 20px 矢量金属脊 (#3)**：新增 `/api/media/cover/:id?hd=1` 优先拉取 `fullsize.jpg` 原画并独立缓存于 `cache/covers-hd/`；`GachaCardInspectorModal.tsx` 将缩放改为 `translateZ` 真 3D 推近及固定纵横比 `20px` 矢量 `<svg>` 钛金属雕刻侧脊；浏览器视觉复测同时捕捉并修复了 Chromium 3D 卡片翻转时的 Z 轴共面剔除 Bug（为 `.gacha-card-face-front/back` 增加 `translateZ(1px)` 分层与 `z-index` 切换，移除干扰 `will-change` 与 `decoding="async"`）。
4. **全新动态构成主义 × osu! 卡背 (#4)**：移除 `PaimonStarfieldBack.tsx`，新建 `GachaCardBack.tsx` 与配套纯 GPU 关键帧（包豪斯斜切 Foil、双侧实时 4K 下落轨道、双旋游标尺与缩圈 `osu!` Approach Ring）。

### 关键变更文件
- **版本与后端媒体代理**：`package.json` (`1.16.0`)、`src/constants.ts`、`server/media.ts`、`server/index.ts`
- **前端 Gacha 视觉与交互组件**：`src/components/gacha/{GachaAtmosphere.tsx,GachaCardBack.tsx(新增),GachaPackPlate.tsx,GachaPackMode.tsx,BeatmapGachaCard.tsx,GachaCardInspectorModal.tsx}`、`src/index.css`；删除 `GachaSanctumWorld.ts`、`PaimonStarfieldBack.tsx`
- **文档与截图**：`README.md`、`AGENT.md`、`CHANGELOG.md`、`docs/DEVLOG.md`、`docs/screenshots/10–14*.png`

### 验证结果
- **静态构建**：`npm run typecheck` 与 `npm run build` 均以 exit code `0` 通过；`src` 下零残留 `GachaSanctumWorld` / `PaimonStarfieldBack` 引用。
- **浏览器全链路与复测 (`:3728`, `1440×900` / `1280×720`)**：确认 `.gacha-atelier canvas` 仅 `1` 个（零 WebGL）；实测 `1011011?hd=1` 返回 `200 / 48,132B`（对比普通缩略图 `21,017B`），实拍卡背在多主题下动态翻转正常、炉石拖拽未入坛回弹 & 入坛磁吸 (`data-drop-active="true"`) 开包、5 卡圆环正反面同屏与 `YAW 067° / 174°` 360° 检视无模糊无裁切；`1280×720` 下无横向溢出，控制台 / WebGL / HTTP `>=400` 报错均为 `0`。
- **本地打包与冒烟**：`npm run electron:pack` 生成 `release\win-unpacked\osu-manager.exe`（`FileVersion=1.16.0`），隔离 `:3729` 冒烟验证 `/api/health`、`GET /`、`/api/gacha/collections`、`GET /api/media/cover/1011011?hd=1` (`48132B`) 与 `POST /api/gacha/draw` (`5` 张) 均通过，清理后监听端口为 `0` 且 `data/config.json` 保持 `898` 字节未改动。

---

## Session 25 — PROUN 圣堂、主题星图卡背、14px 金属脊、秒开预取、自选池弹窗与多分组持久心动曲库 (`v1.15.0`)

- **日期**：2026-11-26
- **对话 ID**：`09e49c4e-3701-4043-82c7-d9fba139a0f4`
- **功能代码提交**：`fbdb581`

### 需求与设计决策 (`/grill-me` 对齐 10 项需求)
1. **背景 × 卡包视觉统一 (#1 / #8)**：选用「方案 A · 普劳恩节奏圣堂 (`PROUN`)」，将 Three.js 场景与 `GachaAtmosphere` / `GachaPackPlate` 统一为斜梁、悬浮几何盘、`osu!mania` 4K 下落轨道、中央呼吸 Hit Circle 与包豪斯斜切卡包。
2. **精简文案与自适应放大 (#2 / #3)**：移除开包底部及圆环拖拽提示文案；根据舞台宽高比放大卡包封套、3D 圆环单卡与检视器卡片尺寸，并通过 `1280×720` 与 `1440×900` 零溢出验证。
3. **360° 金属脊与主题卡背 (#4 / #5)**：`GachaCardInspectorModal` 新增 `14px` PROUN 工业铭文金属脊（纵向 `OSU! // ★SR // BPM // #serial` + 星级中缝光）；`PaimonStarfieldBack` 改为中性黑炭基色混合 `--t-osu` 与纯 CSS 中央辐射光晕，使 Sakura/Forest 等主题呈现纯正同调深色星空。
4. **秒开、定制自选池与去中二编号 (#6 / #7 / #9)**：采用编号图池 `01 综合图池`–`07 条件自选池`；后端 `drawRandomBeatmapsets()` 并发执行 fallback 探针、前端 `GachaStudio` 挂载即预热 Pool `01` 并让 `handleRipOpen` 并行接入在途预取；新增 `GachaCustomFilterModal` 支持自主配池、同步浏览筛选与导入 Filter 存档。
5. **持久化多分组心动曲库 (#10)**：新增 `server/gachaCollections.ts` 将收藏组与曲目原子落盘至 `data/gacha-collections.json`，配合 `GachaLikedDrawer`、卡片收藏红心与约会模式目标分组直选完成跨模式持久化收藏闭环。

### 关键变更文件
- **版本与共享类型**：`package.json` (`1.15.0`)、`src/constants.ts`、`server/types.ts`、`src/types.ts`、`src/App.tsx`
- **后端服务**：`server/gachaCollections.ts`（新增）、`server/index.ts`、(`+8` `/api/gacha/collections*` 路由)、`server/search.ts`
- **前端接口与 Gacha UI**：`src/api.ts`、`src/components/gacha/{GachaSanctumWorld.ts,GachaAtmosphere.tsx,GachaPackPlate.tsx,GachaStudio.tsx,GachaPackMode.tsx,GachaCardInspectorModal.tsx,GachaDatingMode.tsx,GachaCustomFilterModal.tsx,GachaLikedDrawer.tsx,BeatmapGachaCard.tsx,PaimonStarfieldBack.tsx,gachaUtils.ts}`
- **文档与截图**：`README.md`、`AGENT.md`、`CHANGELOG.md`、`docs/DEVLOG.md`、`docs/screenshots/10–14*.png`

### 验证结果
- **静态检查与构建**：`npm run typecheck` 与 `npm run build` 均以 exit code `0` 通过（未出现未包裹 i18n CJK 文案）。
- **无头浏览器全链路 + 复测**：在隔离端口 `:3728` 完成 `1440×900` 与 `1280×720` 全模式验收与跨刷新多分组收藏持久化验证；精修复测证实 Sakura (`--t-osu: #e14b88`) 与 Forest (`--t-osu: #34d399`) 卡背分别呈纯正深樱粉与深森绿星空，`01 约会试听` 停留 `1600ms` 后切换至 `02 卡包典藏` 点击 `撕开卡包 · 5 张` 用时 `1297ms` 完成圆环渲染，控制台/WebGL/HTTP 报错均为 `0`。
- **本地打包与冒烟**：`npm run electron:pack` 生成 `release\win-unpacked\osu-manager.exe`（`FileVersion=1.15.0`），隔离 `:3729` 冒烟验证 `GET /api/health`、`GET /`、`GET /api/gacha/collections`（含 `default` 组）与 `POST /api/gacha/draw` (`5` 张) 全数通过并清理零残留进程，仓库 `data/config.json` 保持 `898` 字节未改动。

---

## Session 24 — 随机抽卡工作室 13 项 UX/美学全面升级、3D 圆环与 360° 立体检视 (`v1.14.0`)

- **日期**：2026-11-26
- **对话 ID**：`09e49c4e-3701-4043-82c7-d9fba139a0f4`
- **版本**：`v1.14.0`
- **关联代码提交**：`5242f04`
- **本次需求（13 项优化）**：
  1. 导航栏移至底部并更纤细，默认模式设为约会试听；
  2. 卡包配色统一跟随全局主题色与强调色、风格一致；
  3. 卡包左侧栏更窄并支持收起，修复抽卡数滑动条填充轨道不随滑块移动问题；
  4. 开包后所有卡牌呈 **3D 椭圆圆环阵列** 排布，翻开后点击可进入 **360° 3D 立体检视**（鼠标拖拽任意旋转查看正反面与实体厚边）；
  5. 去除卡包右侧开包舞台大块磨砂蒙层；
  6. 约会模式放大卡牌尺寸（更宽更修长）；
  7. 约会模式在右侧下面可见扇形叠放下一张预览卡；
  8. 去除约会模式舞台遮罩层，完整展现 Three.js 背景；
  9. 约会模式右侧「心动曲库」支持收起且默认收起；
  10. 猜星模式禁用详情弹窗防泄星，扩充基于 **NM/HT/DT** 倍率与 **黄彩比 (`MA Ratio`)** 的情景线索；
  11. 去除猜星模式画布与右侧控制台大块磨砂蒙层；
  12. 精准连击指标移除 `🔥` Emoji；
  13. 修复切换模式入场构造动画浮压界面元素及按钮卸载后准星标签残留问题。
- **关键视觉复核与根因修复**：
  - **360° 检视弹窗层叠遮挡（`inspector_v3 -> inspector_v4 -> inspector_v5`）**：初版弹窗位于 `<main z-10>` 内 `z-50`，被顶栏 `z-40`、底栏 `z-20` 与圆环卡片 `zIndex: 10..90` 反向压盖；改为 `createPortal(..., document.body)` 置于 `z-[48]`（严格高于主界面 `z-10`/底栏 `z-20`/顶栏 `z-40`，且低于 `BeatmapDetailModal` `.modal-backdrop z-50`）并对圆环舞台容器施加 `isolation: isolate`。同时因 `.gacha-atelier { background-color: var(--ga-bg) }` 优先级高于 Tailwind `@layer utilities`，在弹窗根容器显式强制 `data-dark="true"` 与内联 `rgba(7, 10, 18, 0.90)`、`#ffffff`，确保浅色「瓷器白」主题下依然保持清晰暗色画廊背景与高对比 HUD。
  - **Reticle 残留与全开延迟**：在 `GachaAtmosphere.tsx` 的 rAF 循环内检测 `!targetEl.isConnected` 时立即清零锁框状态并避开 `footer`；在 `GachaPackMode.tsx` 将 `handleRevealAll` 错峰间隔缩紧为 `Math.min(80, Math.round(520 / N))`，避免 5 张牌长时间停在半翻状态。
- **验证结果**：
  - `npm run typecheck`、`npm run build`、Gacha 模块双语 AST 扫描（`13` 文件 `0` 处未受控中文）均 0 报错通过；
  - 独立隔离服务端 (`http://127.0.0.1:3728`，临时 `OSU_DL_DATA_DIR`) 全量浏览器验收：`dating_v3` / `altar_v3` / `pack_ring_settled` / `inspector_v5` (`YAW 000° -> 050° -> 184° -> 280°` 拖拽与 `F`/`R`/`Esc`) / `guess_dark_en_v4` 在 `1440×900` 与 `1280×720` 下 `0` 报错、滑动条 `--fill` 实测 `21% / 58% / 100%`；
  - `npm run electron:pack` 生成 `release/win-unpacked/osu-manager.exe`（`FileVersion=1.14.0`），`:3729` 隔离冒烟实测 `/api/health => 200`、`/ => 200`、`POST /api/gacha/draw => 5 cards`，测试结束后端口 `0` 残留、`data/config.json` 保持 `898` 字节原样。

## Session 23 — 打开随机抽卡自动收起左侧栏、参考 `Funkierry/the-masses-travels` 重构抽卡美术/UI/动效与视觉精修 (`v1.13.0`)

- **日期**：2026-11-26
- **对话 ID**：`09e49c4e-3701-4043-82c7-d9fba139a0f4`
- **版本**：`v1.13.0`
- **关联代码提交**：`f3de3c2`
- **本次需求**：
  1. 点开随机抽卡后主界面左侧栏自动收回，提供完整展示视野；
  2. 参考 [`Funkierry/the-masses-travels`](https://github.com/Funkierry/the-masses-travels) 全面重构随机抽卡工作室的美术风格、UI 版式与交互动效，同时完整保留既有一切非本地抽取、三玩法与试听/下载能力。
- **关键改动与视觉复核修复**：
  1. **左侧栏与存档栏自动收起**（`src/App.tsx`）：
     - `openGachaStudio` 内同步调用 `setSidebarCollapsed(true)` 与 `setArchiveRailCollapsed(true)` 并保存右侧栏折叠态，进入 `<GachaStudio>` 后立即全宽展开抽卡画布。
  2. **Three.js 程序化圣堂舞台与手绘平面图版系统**（`src/components/gacha/gachaSketch.ts`, `GachaSanctumWorld.ts`, `GachaAtmosphere.tsx`, `GachaPackPlate.tsx`, `src/index.css`）：
     - 基于 `three` 搭建支持明/暗主题切换、3 模式运镜与 `Blueprint (B)` 线框切换的程序化拱柱廊与悬浮星仪舞台，并与开包/高星炸裂脉冲联动；
     - 移植确定性手绘 SVG 原语（过头抖动圆 `ring`、拱曲标尺 `rule`、毛笔笔触 `brush`、光刃 `blade`、裁切角 `crops`），串联 `GachaPackPlate` 多层视差图版、`PaimonStarfieldBack` 双重套印星盘、`BeatmapGachaCard` `3px` 无边框收藏卡片+悬停裁切角与旋转光刃爆裂特效，以及四角 Reticle 锁定框、`ScrambleText` 解码与 3 帧定格构造脉冲。
  3. **三模式界面重塑与实机截图排查修复**（`GachaStudio.tsx`, `GachaPackMode.tsx`, `GachaDatingMode.tsx`, `GachaGuessMode.tsx`, `gachaUtils.ts`）：
     - 实机截图目视核验中定位并根治了 3 项细节问题：
       1. 暗色 (`Obsidian`) 模式下 `Next Card` 主按钮原继承 `--ga-ink`（浅白）导致与残留选中高亮叠加反白低对比——新增 `--ga-cta-*` 专属变量使深色模式固定渲染钴蓝 `#3a5bc2` 配纯白文字并为按钮统一设置 `user-select: none`；
       2. `1280×720` 下左侧竖排注记发生折行——追加 `whitespace-nowrap` 锁定单行竖排；
       3. 封印祭坛底部提示条轻微压住 `GachaPackPlate` 底沿——收敛图版最大高度与上移封包/定格提示条距，确保无任何遮挡。
- **验证与本地打包记录**：
  - `npm run typecheck && npm run build` 退出码 `0`（`vite built in 8.53s`）；TS AST 扫描 `src/components/gacha/` 12 个文件未本地化 UI 中文残留 `0`；
  - 浏览器（`1440×900` & `1280×720`、瓷器白中文 & 曜石黑英文）实机复核：进入随机抽卡前后 `<aside>` 宽度从 `248px`/`280px` 自动收起至 `0px`；Three.js `<canvas>`、构造线 `B` 切换、约会音频 `HTTP 206` 自动试听、撤回、猜测校准对比标尺与深色 Cobalt 按钮对比度全部通过，控制台与网络失败请求均 `0`，保存 [10-gacha-pack.png](docs/screenshots/10-gacha-pack.png)、[11-gacha-dating.png](docs/screenshots/11-gacha-dating.png)、[12-gacha-guess.png](docs/screenshots/12-gacha-guess.png)、[13-gacha-altar.png](docs/screenshots/13-gacha-altar.png)；
  - `npm run electron:pack` 生成 `release\win-unpacked\osu-manager.exe`（`249,975,808` 字节，`FileVersion=1.13.0`），并在隔离 `PORT=3729` + 临时目录通过启动与 `/api/gacha/draw` 冒烟（`Health 200 in 1.15s`, `POST /api/gacha/draw => 200 got=5 provider=osudirect nonLocalOnly=True`），清理全部临时文件与监听端口，确认 `data/config.json` 保持 `898` 字节完整。

---

## Session 22 — 随机抽卡工作室（约会模式 / 猜测星数 / 派蒙星空与炉石风卡包）、双端非本地过滤及全链路验收 (`v1.12.0`)

- **日期**：2026-11-26
- **对话 ID**：`09e49c4e-3701-4043-82c7-d9fba139a0f4`
- **版本**：`v1.12.0`
- **关联代码提交**：`a603701`
- **本次需求**：
  1. 在搜图选歌栏 `Lazer` 模式按钮后方新增「随机抽卡」功能入口，仅抽取 Stable 与 Lazer 本地均未拥有的非本地谱面；
  2. 无边框矩形谱面卡：正面含封面、曲名/作者、BPM、星数、大致 PP 与详情弹窗；背面采用原神派蒙身后斗篷星空动效与极简细体 `osu!` 标识；
  3. 实现约会模式（左右滑卡 + 自动试听）、猜测模式（情景 PP + 封面猜星数与距离评分）和卡包模式（多主题卡包、`1–20` 自定义张数、撕包开启、悬停显示对应星数光晕、翻牌炉石风分阶特效），且所有卡片均提供下载选项。
- **关键改动**：
  1. **后端非本地随机抽卡 API (`POST /api/gacha/draw`)**（`server/types.ts`, `server/search.ts`, `server/index.ts`, `src/types.ts`, `src/api.ts`）：
     - `drawRandomBeatmapsets()` 强制 `installedFilter: 'hide_any'` 并二次校验 `!set.localStatus.inStable && !set.localStatus.inLazer`，支持 `standard` / `pp_farm` / `high_star` / `rice_stream` / `ln_tech` / `loved_chaos` / `current_filter` 共 7 种卡包、`1–20` 数量限制与 `requireRankedPp`（猜测模式专用），通过多探针随机排序/偏移与 Fisher-Yates 洗牌保障随机性与覆盖率。
  2. **无边框 3D 矩形卡与派蒙星空背面**（`BeatmapGachaCard.tsx`, `PaimonStarfieldBack.tsx`, `src/index.css`）：
     - `PaimonStarfieldBack.tsx` 使用纯 GPU 合成的 SVG + CSS 动画（星云漂移、四角闪烁星辰与极简细体 `osu!` / `CELESTIAL DECK` 徽标），零单卡 `requestAnimationFrame` 开销；
     - `BeatmapGachaCard.tsx` 采用 `border-0` 无边框卡片与 `.gacha-perspective` 3D 翻转，并在发现 5 卡并排紧凑态文本挤压/换行后优化为紧凑两行顶标与顶右 `▶` 试听分离、比例列宽统计栏与单行不截断的「下载 / 详情」按钮。
  3. **抽卡工作室三模式与炉石风开包动效**（`GachaStudio.tsx`, `GachaDatingMode.tsx`, `GachaGuessMode.tsx`, `GachaPackMode.tsx`, `gachaUtils.ts`, `gachaSound.ts`, `src/App.tsx`）：
     - 在 `src/App.tsx` 工具栏 `Lazer` 按钮右侧 `9px` 处接入 `随机抽卡 / Card Draw` 按钮，打开 `<GachaStudio>` 时隐藏底部 `<AudioPlayerBar>` 并由工作室统一接管试听音轨；
     - 约会模式支持拖拽/快捷键左右滑卡、撤回、切卡自动试听与右侧心仪列表一键/批量下载；
     - 猜测模式隐藏星数 (`?.??★`) 并生成随机情景 PP 线索，指数评分 (`0–1000` / `SS–D`) 并持久化最佳成绩；
     - 卡包模式支持 `1–20` 自定义张数（默认 `5`）、交互撕开顶部金属箔封条、发牌后悬停点亮真实星数光谱光晕、翻牌触发炉石风分阶粒子与射线爆裂（`.gacha-ring-expand` / `.gacha-beam-sweep` / `.gacha-spark-fly` / `.gacha-stage-shake`）及 Web Audio 合成音效。
- **验证与本地打包记录**：
  - `npm run typecheck && npm run build` 退出码 `0`；TS AST 扫描 `81` 个 TS/TSX 文件未本地化中文残留 `0`；
  - 在线抽卡接口实测：`standard` (`5/5`)、`pp_farm` (`12/12`)、`high_star` (`5/5`) 全部返回 `provider=osudirect nonLocalOnly=True`；
  - 浏览器全流程实机验收（`1440×900` 与 `1280×720`、浅色与 Obsidian 暗色、中文与英文）：卡包三连/五连无挤压截断、约会试听触发 HTTP `206` 音频流、猜测评分揭晓、详情弹窗与设置/双语无泄漏均正常，控制台报错 `0`、失败请求 `0`；采集并保存 `docs/screenshots/10-gacha-pack.png`、`11-gacha-dating.png`、`12-gacha-guess.png`；
  - `npm run electron:pack` 生成 `release\win-unpacked\osu-manager.exe`（`249,975,808` 字节，`FileVersion=1.12.0`，含 `OM` 图标），在隔离 `PORT=3729` 与临时 `OSU_DL_DATA_DIR` 下实机启动冒烟通过（`Health 200 in 1.06s`, `GET / => 200`, `POST /api/gacha/draw => got=5 nonLocalOnly=True`），清理全部临时测试进程与目录。

---

## Session 21 — 全量中英文双语切换、动态代理端口测速修复、音乐台增量视窗优化与 README 截图展区 (`v1.11.0`)

- **日期**：2026-11-25
- **对话 ID**：`09e49c4e-3701-4043-82c7-d9fba139a0f4`
- **版本**：`v1.11.0`
- **关联代码提交**：`f0ee92c`
- **本次需求**：
  1. 在不更新线上 GitHub Releases 的前提下，全量实现前端、后端及 Electron 的英文版本并在设置中添加中英文切换开关；
  2. 修复点击右上角测速检查后写死提示 `6174` 代理端口（未随用户实配端口动态变化）的 Bug；
  3. 丰富 `README.md` 展示多张 UI 与功能截图，并更新本地打包目录 `osu-manager.exe` 推送 `main`。
- **关键改动与踩坑记录**：
  1. **零依赖双语系统与全量本地化**（`src/i18n.tsx`, `server/i18n.ts`, `server/sources.ts`, `server/config.ts`, `electron/main.ts`, `electron/preload.cjs`, `src/electron.d.ts`, `src/constants.ts`, `src/utils/*`, `src/components/*`）：
     - `AppConfig` 新增 `language: 'zh' | 'en'`（默认 `'zh'`），通过 `I18nProvider` / `useI18n()` / `tx()` 与 `st()` 实现全端覆盖，并经 `app:setLanguage` IPC 同步更新系统托盘菜单。
  2. **动态代理端口文本修复**（`src/App.tsx`, `src/components/TitleBar.tsx`, `src/components/SettingsModal.tsx`）：
     - 将 `handleBenchmark`、TitleBar 代理胶囊与设置页副标题统一绑定至当前配置的 `proxyPort` / `proxyMode`，支持 `Direct` 与任意自定义端口（如 `7890`）。
  3. **实测排查并修复的 3 项隐蔽 Bug**：
     - **React Hook #310**：浏览器打开详情弹窗时捕获 `BeatmapDetailModal.tsx` 与 `LazerSongSelect.tsx` 中 `useMemo(() => getTargetMeta(lang), [lang])` 位于 `if (...) return null` 之后，已移至组件顶层声明；
     - **音乐台进入卡顿 (`OP_TIMEOUT`)**：本地 `821` 首曲目一次性全量渲染 DOM 且粒子画布暂停期 60fps 空转导致主线程堵塞；在 `MusicPlayerMode.tsx` 引入 `TRACK_RENDER_BATCH = 60` 滚底/点击增量视窗（保留全量筛选、队列计数与播放列表），并在 `MusicParticleCanvas.tsx` 暂停态节流重绘；
     - **设置保存语言回弹竞态 & 按钮截断**：`SettingsModal` 提交保存时调用的 `App.tsx` `onClose` 持有未更新的旧 `config` 闭包并触发 `syncConfigLanguage(config)`，导致改语言首次点保存被回滚；移除 `onClose` 与 `handleCompleteOnboarding` 异步 `.then` 的 `syncConfigLanguage`（保留 `Cancel`/`Esc`/蒙层取消回滚），同步通过 `.segmented-auto` 修复 `简体中...` 截断并调整侧栏入口为 `3D Books` / `OSU! Audio`。
  4. **9 张实机截图与 `README.md` 增强**（`docs/screenshots/01..09*.png`, `README.md`, `AGENT.md`）：
     - 采编 9 张覆盖搜图轮盘、Obsidian 英文界面、PP 计算器、PerCy 预览、3D 书脊、平铺毛玻璃、音乐台、浅色专注画报及新手向导的高清截图并写入 `README.md` 双语展区（保留快速开始指向 Releases 最新正式版，不发布 `v1.11.0` 线上 Release）。
- **验证结果**：
  - **静态与 AST 审计**：`npm run typecheck` 通过；TypeScript AST 全量扫描 `73` 个 `.ts`/`.tsx` 文件确认仅保留 `3` 处语言切换按钮固有字面量（`0` 处未本地化 UI 泄漏）。
  - **浏览器全流程实测**（隔离服务 `http://127.0.0.1:3728`，`1440×900` 与 `1280×720`，全程 `0` console errors / `0` page errors / `0` 失败请求）：
    - 音乐台秒开且主侧栏自动收起、`STABLE / LAZER / KIAI` 无溢出、浅色专注画报与全局主题同步正常；
    - 设置页 `简体中文` / `English` 单次点击保存即生效无回滚，取消准确回滚；
    - 将代理改为 `7890` 后，测速 Toast 实时展示 `Checking proxy :7890 & all mirror latencies...`（EN）与 `正在检测代理 7890 与全部镜像源延迟...`（ZH），无任何 `6174` 残留。
  - **本地打包与隔离 `osu-manager.exe` 冒烟**：`npm run electron:pack` 退出码 `0`（`release\win-unpacked\osu-manager.exe` `249,975,808` 字节，`ProductName=OSU!Manager!`, `FileVersion=1.11.0`，含 `OM` 图标）；以隔离 `OSU_DL_DATA_DIR` + `PORT=3729` 启动 `1.69s` 内就绪，`/` (`200`)、`/api/health` (`200`)、`PUT /api/config` (`language="en"`) 与 `/api/network/status` 全英文镜像返回（`hasCJK=False`）全通过；清理后 `3721`/`3728`/`3729` 监听数 `0`，用户 `data\config.json`（`898` 字节）完好无损。

## Session 20 — EXE 更名 `osu-manager`、`asar` 打包优化、GitHub Releases 全格式发行与 README 更新 (`v1.10.0`)

- **日期**：2026-11-25
- **对话 ID**：`09e49c4e-3701-4043-82c7-d9fba139a0f4`
- **版本**：`v1.10.0`
- **关联提交**：`feb24d8`
- **本次需求**：将 Electron 生成的可执行文件改名为 `osu-manager`，在线上仓库 Releases 发布 `zip` / `portable.exe` / `setup.exe` 等下载包，并将 `README.md` 文案拓宽为面向全键位 `osu!mania` 双端玩家且在快速开始给出 Releases 跳转链接。
- **关键改动与踩坑记录**：
  1. **EXE 更名与全格式打包配置**（`package.json`, `electron/main.ts`, `scripts/apply-exe-icon.mjs`, `start-desktop.bat`, `start.bat`, `server/network.ts`）：
     - 设置 `build.productName = "osu-manager"`、`build.win.executableName = "osu-manager"`，保留顶层 `name = "osu-4k-dual-downloader"` 不变以延续 `%APPDATA%\osu-4k-dual-downloader\data` 用户配置兼容；
     - 将 `scripts/apply-exe-icon.mjs` 改造为 `electron-builder` 的 `afterPack` 钩子，确保在压缩 `zip` / `portable` / `nsis` 前统一向 `osu-manager.exe` 注入粗体 `OM` `.ico` 图标与 `OSU!Manager!` `1.10.0` 版本元数据（严禁对 NSIS 压缩封装后的 `setup.exe`/`portable.exe` 再次运行 `rcedit.exe`，以免破坏尾部归档校验）。
  2. **从 `asar: false` 切换至 `asar: true` + `asarUnpack: ["build/**"]`**：
     - 初次以 `asar: false` 打包全格式时，产物内含 `7,215` 个散落文件，导致 `osu-manager-1.10.0-portable.exe` 运行期自解压与磁盘扫描耗时超过 `75s` 仍未完成端口绑定；
     - 启用 `asar: true` 与 `asarUnpack: ["build/**"]` 并更新 `electron/main.ts` 的 `resolveAppIconPath()` 解析 `app.asar.unpacked/build/icon.ico` 后，包内文件数降至 `79` 项，`win-unpacked\osu-manager.exe`（`2.5s`）与 `osu-manager-1.10.0-portable.exe`（`16.3s`）均顺利完成启动并正常挂载 `app.asar` 内的 `dist-server` 与 `dist/` 前端静态资源。
  3. **GitHub Release 自动发布脚本与文档/文案同步**（`scripts/publish-github-release.mjs`, `README.md`, `AGENT.md`, `src/components/OnboardingModal.tsx`, `src/components/SettingsModal.tsx`）：
     - 新建零依赖发布脚本 `scripts/publish-github-release.mjs`（通过 `GH_TOKEN`/`GITHUB_TOKEN` 或 `git credential fill` 内存鉴权，幂等创建/更新 GitHub Release 并流式上传安装包与 `SHA256SUMS.txt`）；
     - 同步更新中英文 `README.md`、新手引导与设置页关于副本，去掉仅限 `4K` 的表述改为面向 `osu!mania` 双端玩家，并在 `README.md` 顶部与「快速开始」加入 Releases 下载方式。
- **验证结果**：
  - `npm run typecheck`、`npm run electron:pack` 与 `npm run electron:dist`（`v1.10.0`）均退出码 `0` 通过，生成：
    - `release\win-unpacked\osu-manager.exe`（`249,975,808` 字节，`ProductName=OSU!Manager!`，`FileVersion=1.10.0`，`32×32` 关联图标 verified；确认无遗留 `osu-4k-downloader.exe`）
    - `release\osu-manager-1.10.0-win-x64.zip`（`190,610,129` 字节，ZIP 校验含 `79` 项及 `resources/app.asar`、`resources/app.asar.unpacked/build/icon.ico`、`osu-manager.exe`）
    - `release\osu-manager-1.10.0-portable.exe`（`142,510,795` 字节，`32×32` 图标 verified）
    - `release\osu-manager-1.10.0-setup.exe`（`142,736,657` 字节，`32×32` 图标 verified）
    - `release\SHA256SUMS.txt`
  - **双产物启动冒烟**（隔离 `OSU_DL_DATA_DIR` + `PORT=3729`）：
    - `release\win-unpacked\osu-manager.exe` 用时 `2.5s` 就绪，`/` (`200`, 含 `OSU!Manager!`)、`/api/health` (`200`)、`/api/config/detect-env` (`200`) 全通过；
    - `release\osu-manager-1.10.0-portable.exe` 用时 `16.3s` 自解压并就绪，`/` (`200`, 含 `OSU!Manager!`)、`/api/health` (`200`)、`/api/config/detect-env` (`200`) 全通过；清理后 `3721`/`3728`/`3729` 端口监听数 `0`，`data\config.json` 完整无损。
  - **真实浏览器 UI 文案实测**（`http://127.0.0.1:3728`，`1440×900`，`0` console/page errors）：新手引导 Step 1 正确显示 `跨端 osu!mania 谱面管理`，设置页分区 5 正确显示 `osu!mania 双端管理下载器 · Book 档案库 · OSU! 音乐台`、`v1.10.0` 与 GitHub 开源地址。

---

## Session 19 — 新手引导交互式跨机配置向导与本机环境/端口自动探测 (`v1.10.0`)

- **日期**：2026-11-25
- **对话 ID**：`09e49c4e-3701-4043-82c7-d9fba139a0f4`
- **版本**：`v1.9.0` → `v1.10.0`
- **关联提交**：`08d901d`
- **本次需求**：在新手教程中加入配置选项（包含但不限于配置端口、路径、下载与外观偏好等），充分适配不同电脑上的安装路径与代理环境。
- **关键改动**：
  1. **本机环境与在线代理端口探测后端**（`server/envDetect.ts`, `server/index.ts`, `server/types.ts`, `src/types.ts`, `src/api.ts`）：
     - 新增 `detectLocalEnvironment()` 与 `GET/POST /api/config/detect-env`，扫描常见盘符下的 Stable 安装目录、解析 `%APPDATA%\osu\storage.ini` 定位迁移后的 Lazer 数据目录并推算 `osu!.exe` 与可用暂存目录；
     - 并发 TCP 探测本机常见代理端口（`6174`、`7890` Clash、`7897` Verge、`10808/10809` v2rayN、`2080` Sing-box、`20171` v2rayA、`1080/1081`、`12334` Hiddify、`8888`）并返回在线端口列表、当前端口连通性及 IPv6 就绪状态。
  2. **6 步交互式新手配置向导**（`src/components/OnboardingModal.tsx`, `src/components/SettingsModal.tsx`, `src/App.tsx`, `package.json`, `src/constants.ts`）：
     - 将 `OnboardingModal` 升级为 6 步向导（`01 欢迎`、`02 客户端路径`、`03 网络与端口`、`04 外观与浮窗`、`05 核心功能`、`06 档案与完成`）；
     - 支持 `一键填入探测路径`、候选路径快选、目录/文件浏览、代理策略切换、主机与端口输入、在线端口快选、常见端口预设、`检测端口`、IPv6/下载目标/格式/镜像/并发数、8 主题与字号实时预览、浮窗热键与最终配置摘要确认保存；
     - 加入打开态重入防重置守卫（切换主题预览不重置步骤）、输入框聚焦防左右箭头误翻步，以及跳过/`Esc` 自动回滚未保存预览状态。
- **验证结果**：
  - `npm run typecheck` 与 `npm run electron:pack`（`v1.10.0`）退出码 `0` 通过，生成 `release\win-unpacked\osu-4k-downloader.exe`（`249,975,808` 字节，`FileVersion=1.10.0`，`ProductName=OSU!Manager!`）。
  - **真实浏览器实测**（`http://127.0.0.1:3728`，`1440×900` & `1280×720`，空隔离目录 `%TEMP%\osu-dl-verify-v110`，0 控制台/页面报错）：
    - 首次加载自动打开 `1 / 6` 向导（`v1.10.0`）；Step 2 显示 `D:\OSU`、`D:\OSU\OSUlazer\osu-lazer`、`osu!.exe` 实时存在状态徽标且「重新探测本机环境」正常；
    - Step 3 点击 `7890 Clash` 预设正确填值，端口输入聚焦按 `←`/`→` 保持停留在 `3 / 6`（无误翻步），切回 `6174` 并点「检测端口」显示 `端口 :6174 在线`；
    - `1280×720` 下 Step 3/4 弹窗高度 `648px <= 720px` 底部按钮完整无裁切；Step 4 主题实时预览（`瓷器白` → `浅咖啡` → `瓷器白`）正常；Step 6 配置摘要与保存持久化通过（重载不再弹窗，设置页可点击「重新观看新手引导」再次进入）。
  - **打包 EXE 冒烟与清理**：`release\win-unpacked\osu-4k-downloader.exe`（`PORT=3729`）实测 `GET /api/health` 与 `POST /api/config/detect-env` 均返回 `200` 完整数据，清理测试进程与临时目录后 `3721`/`3728`/`3729` 端口监听数均为 `0`，用户 `data/config.json` 完整无损。

---

## Session 18 — 专注画报主题同步、`OM` 图标重绘与 EXE 注入、设置信息、新手引导及双语 README 发布 (`v1.9.0`)

- **日期**：2026-11-25
- **对话 ID**：`09e49c4e-3701-4043-82c7-d9fba139a0f4`
- **版本**：`v1.8.0` → `v1.9.0`
- **关联提交**：`4e7c0f3`
- **本次需求**：
  1. 修复音乐台「专注画报」模式不跟随全局主题、始终显示黑色主题的问题；
  2. 在设置中展示应用版本号与开源项目地址（`https://github.com/LLLH73/OSU-Manager-`）；
  3. 编写包含中英文项目介绍、功能介绍与使用方式的 GitHub `README.md`，核对 `.gitignore` 并推送至 `https://github.com/LLLH73/OSU-Manager-.git`；
  4. 将 Electron EXE 与任务栏图标及标题栏徽标统一修改为简约粗体线条包含 `O` 与 `M` 两字的图标；
  5. 新增首次安装自动展示、后续可在设置中重新观看的新手引导。
- **关键改动**：
  1. **简约粗体 `OM` 图标设计及全端接入**（`build/icon.svg`, `build/icon.png`, `build/icon.ico`, `scripts/apply-exe-icon.mjs`, `package.json`, `electron/main.ts`, `index.html`, `src/components/TitleBar.tsx`）：
     - 重绘深黑圆角方形底 + 粗体纯白 `O` / `M` 几何矢量图标（8× 超采样输出 `512px` PNG 与 `16–256px` 多分辨率 `.ico`），同步更新浏览器 Favicon 与标题栏 `LaneEmblem`；
     - 新增 `scripts/apply-exe-icon.mjs`，在 `npm run electron:pack` 后自动通过 `rcedit.exe` 向 `release\win-unpacked\osu-4k-downloader.exe` 嵌入 `build/icon.ico` 与 `OSU!Manager!` `1.9.0` 版本元数据，并在 `electron/main.ts` 配置 Windows `AppUserModelId` 与 `.ico` 窗口/托盘图标解析。
  2. **专注画报全 8 主题同步**（`src/components/music/MusicPlayerMode.tsx`, `ConstructivistPosterBg.tsx`, `MusicVisualizerCanvas.tsx`, `MusicParticleCanvas.tsx`）：
     - 取消 `data-player-dark={zenMode || isDark}` 的强制暗黑锁定，改将 `zenRootStyle`、`ZenPosterInfoCard` 与底部宽轴可视化底座统一绑定至全局 `--t-canvas` / `--t-surface-*` / `--t-ink*` 主题变量并叠合封面谐振色；同时改造无图底色/边角压暗/角标与 Canvas 画布 `theme` 依赖刷新，实现浅色 4 主题与暗色 4 主题实时同步切换。
  3. **版本号、开源地址与 5 步新手引导**（`vite.config.ts`, `src/constants.ts`, `src/electron.d.ts`, `server/types.ts`, `src/types.ts`, `server/config.ts`, `src/components/OnboardingModal.tsx`, `src/components/SettingsModal.tsx`, `src/App.tsx`）：
     - 从 `package.json` 注入 `__APP_VERSION__` (`1.9.0`)，在 `SettingsModal` 顶部、新增的「5. 关于与帮助」与底部展示 `v1.9.0`、GitHub 开源外链与复制按钮及「重新观看新手引导」按钮；
     - 新增 5 步 `OnboardingModal` 与 `onboardingCompleted`（`config.json` + `localStorage`）持久化，初次安装自动弹出，完成/跳过/Esc 关闭后重载不再弹出。
  4. **中英文双语 README 与 `.gitignore` 加固**（`README.md`, `.gitignore`）：
     - 补全 `*.tsbuildinfo` 忽略规则，并重写 `README.md` 涵盖简体中文 + English 项目定位、全部特性、安装启动与打包指令及目录结构。
- **验证结果**：
  - `npm run typecheck` 与 `npm run electron:pack`（`v1.9.0`）退出码 `0` 通过，生成 `release\win-unpacked\osu-4k-downloader.exe`（`249,975,808` 字节）；提取 PE 关联图标与 `VersionInfo` 验证确认为新版粗体 `OM` 图标及 `ProductName=OSU!Manager!`、`FileVersion=1.9.0`。
  - **真实浏览器实测**（`http://127.0.0.1:3728`，`1440×900`，空隔离数据目录 `%TEMP%\osu-dl-verify-v190`，0 控制台/页面报错）：
    - 首次加载自动弹出 5 步新手引导（`1 / 5` → `5 / 5` 无裁切溢出），点「开始使用」并刷新页面后不再自动弹出；
    - 打开设置确认顶/中/底三处 `v1.9.0`、`https://github.com/LLLH73/OSU-Manager-` 链接与「重新观看新手引导」按钮（点击可重新打开引导）；
    - 进入音乐台「专注画报」依次切换 `瓷器白`（`data-player-dark="false"` 亮色磨砂底板）、`浅咖啡`（`data-player-dark="false"` 暖浅色调）与 `曜石黑`（`data-player-dark="true"` 深色磨砂底板）均即时响应无强制黑底。
  - **打包产物冒烟与清理**：`release\win-unpacked\osu-4k-downloader.exe`（`PORT=3729`）实测 `GET /api/health` 返回 `{"ok":true,...}`，清理临时文件与测试进程后 `3721`/`3728`/`3729` 端口监听数为 `0`，用户 `data/config.json` 完整无损。

---

## Session 17 — 修复搜图主界面切换音乐播放状态触发列表重载 (`v1.8.0`)

- **日期**：2026-11-25
- **对话 ID**：`09e49c4e-3701-4043-82c7-d9fba139a0f4`
- **版本**：`v1.8.0`
- **关联提交**：`c3d2206`
- **问题描述**：在搜图选歌主界面中，当底部音乐播放器打开并切换播放/暂停状态时，已加载的搜索谱面界面会重新执行搜索并回到默认列表。
- **根因定位**：`src/App.tsx` 中的 `AppWorkspace` 通过 `const musicPlayer = useMusicPlayer()` 获取整包上下文对象，`isPlaying` 每次切换均会生成新的 `musicPlayer` 对象引用；由于 `openManiaPreview` 依赖 `[musicPlayer]`，而全局初始化 `useEffect`（含 `void runSearch(DEFAULT_FILTERS, false)` 与 SSE 建连）依赖 `[applyTheme, applyViewMode, openManiaPreview, runSearch]`，导致切换音乐播放状态时触发整个初始化副作用清理并重新搜索。
- **修复方案**（`src/App.tsx`）：
  1. 解构 `useMusicPlayer()` 仅读取 `musicIsPlaying`、`musicCurrentTrack` 与稳定回调 `pauseMusic` / `playMusicTrack`；
  2. 引入 `isPlayingRef` 避免在 `setIsPlaying` 状态更新器内部调用 `pauseMusic()`；
  3. 更新 `openManiaPreview`、`handleOpenBookInMusicPlayer`、`handleTogglePlay`、`handleStartPlay` 与 `AudioPlayerBar` 仅依赖永久稳定的 `pauseMusic` / `playMusicTrack`，确保音乐状态变化不再重建上述回调或重跑初始化搜索副作用。
- **验证结果**：
  - `npm run typecheck` 与 `npm run electron:pack`（`v1.8.0`）退出码 `0` 通过，更新生成 `release\win-unpacked\osu-4k-downloader.exe`（`249,978,368` 字节）。
  - **真实浏览器实测**（`http://127.0.0.1:3728`，`1440×900`，隔离目录 `%TEMP%\osu-dl-verify-bugfix`，0 控制台/页面报错）：先在搜图模式搜索 `camellia`（`当前显示 24 套谱面`，首项 `Exit This Earth's Atomosphere`），开启音乐返回搜图后对底部 `MusicMiniDock` 连续执行 4 次播放/暂停、静音/取消静音、切下一首，并测试谱面 `试听预览` 与 `AudioPlayerBar` 暂停/关闭后恢复音乐；全程网络请求监控录得 `/api/search` 新增 **`0` 次**、`/api/config` 新增 **`0` 次**，`camellia` 搜索框、结果计数与当前列表完全保持不变。
  - **打包产物冒烟与清理**：启动 `release\win-unpacked\osu-4k-downloader.exe`（`OSU_DL_DATA_DIR=%TEMP%\osu-dl-verify-exe-bugfix`, `PORT=3729`）实测 `GET /api/health` 返回 `{"ok":true,...}`，清理测试进程与临时目录后 `3721`/`3728`/`3729` 端口监听数均为 `0`，用户 `data/config.json` 完整保留。

---

## Session 16 — 音乐台左侧栏自动收起与封面顶栏徽标防溢出优化 (`v1.8.0`)

- **日期**：2026-11-25
- **对话 ID**：`09e49c4e-3701-4043-82c7-d9fba139a0f4`
- **版本**：`v1.8.0`
- **关联提交**：`f97e0fa`
- **本次需求**：
  1. 保持主界面左侧栏默认展开、音乐台内置歌单左侧栏默认关闭，但进入音乐台后主界面左侧栏应主动收起；
  2. 修复音乐台画幅/唱盘框体右上方同时显示 `STABLE`、`LAZER`、`KIAI` 时 `KIAI` 徽标超出框体的问题。
- **关键改动**：
  1. **进入音乐台自动收起主左侧栏**（`src/App.tsx`）：在 `switchWorkspaceMode` 的 `nextMode === 'music'` 分支内调用 `setSidebarCollapsed(true)`（覆写此前 Session 15 中不再收起主左侧栏的设定），确保从左侧栏三段切换、`OSU 音乐台` 按钮、Book 模式或迷你条返回音乐台时主导航栏均主动让出横向空间，同时仍保留标题栏按钮手动重展开能力与音乐台自身歌单栏默认收起态。
  2. **修复 `STABLE` / `LAZER` / `KIAI` 徽标溢出**（`src/components/music/ConstructivistCoverStage.tsx`）：为外层卡片容器补充 `min-w-0` 并微调内边距至 `p-3 sm:p-3.5`（保留无 `overflow-hidden` 以免裁切「加入歌单」弹出菜单）；将 Swiss Header Strip 改为 `min-w-0 flex-wrap`，左侧 `SET #...` 支持截断，右侧徽标容器设为 `ml-auto flex max-w-full shrink-0 flex-wrap justify-end gap-1` 并调整 `STABLE`/`LAZER`/`KIAI` 字号、字距与 `whitespace-nowrap`。
- **验证结果**：
  - `npm run typecheck` 与 `npm run electron:pack`（`v1.8.0`）全部退出码 `0` 通过，生成更新版 `release\win-unpacked\osu-4k-downloader.exe`（`249,978,368` 字节）。
  - **真实浏览器界面实测**（`http://127.0.0.1:3728`，隔离目录 `%TEMP%\osu-dl-verify-v180`，0 控制台/页面报错）：
    - `1440×900` 初始主界面左侧栏默认展开（`width: 248px`），切入音乐台后主动收起为 `0px`（标题栏提示切换为 `展开左侧栏`），音乐台内置「曲库与歌单」侧栏默认收起（DOM 数量 `0`）；手动点「展开左侧栏」可恢复 `248px`，再次切入音乐台后重新自动收起至 `0px`。
    - 选用双端已装曲目 `Dan ~ REFORM ~ JackMap Pack`（`SET #2316976`，`inStable=true, inLazer=true`），分别在 `1440×900`（`xl`，卡片宽 `327px`）与 `1120×760`（`lg`，卡片宽 `277–287px`）下验证 `画幅` 与 `唱盘` 两种模式：DOM `getBoundingClientRect()` 测得 `STABLE`、`LAZER`、`KIAI` 全部满足 `left >= card.left` 且 `right <= card.right`（`0px` 溢出）。
  - **打包产物冒烟与清理**：启动 `release\win-unpacked\osu-4k-downloader.exe`（`OSU_DL_DATA_DIR=%TEMP%\osu-dl-verify-exe-v180`, `PORT=3729`）实测 `GET /api/health` 返回 `{"ok":true,...}`，随后终止全部测试进程并删除临时目录，确认 `3721`/`3728`/`3729` 端口监听数均为 `0`，用户 `data/config.json` 完整无损。

---

## Session 15 — 品牌更名 `OSU!Manager!` 与构成主义/瑞士风格 OSU! 本地背景音乐播放器 (`v1.8.0`)

- **日期**：2026-11-24
- **对话 ID**：`56adc306-8af7-44e5-bd61-cdcc0f025dea`
- **版本**：`v1.7.0` → `v1.8.0`
- **需求来源**：
  1. 将左上角品牌标题改为 `OSU!Manager!`；
  2. 新增可从 Book 模式与左侧栏进入的 OSU! 音乐播放器，支持后台纯播放本地已有歌曲，具备音乐播放/暂停、倍速调整、音量调节、歌单创建、封面展示、节奏跟随与音乐可视化等能力，整体美术采用简约构成主义 / 瑞士国际主义风格。
- **实现要点**：
  1. **品牌统一更名与 Electron 后台播控**（`src/components/TitleBar.tsx`, `index.html`, `electron/main.ts`, `electron/preload.cjs`, `src/electron.d.ts`）：
     - 左上角标题、网页 `<title>`、主窗标题与托盘菜单/提示统一更名为 `OSU!Manager!`（保持 `package.json` `productName: "osu-4k-downloader"` 不变以兼容快捷脚本与历史数据目录）；
     - 主窗配置 `backgroundThrottling: false`，新增 `window:hideToTray` IPC 与系统托盘「播放 / 暂停音乐」「上一曲」「下一曲」联动。
  2. **本地 `.osu` 节奏解析与歌单持久化后端**（`server/localLibrary.ts`, `server/playlists.ts`, `server/index.ts`, `server/types.ts`, `src/types.ts`, `src/api.ts`）：
     - 在 `localLibrary.ts` 补充收集 Lazer `.osu` 路径并新增 `getBookRhythm()` 与 `GET /api/books/:bookKey/rhythm`（解析非继承红线 TimingPoints、Kiai 高潮区间与 72 段物件密度分布，缺失 `.osu` 时自动合成为合成节拍）；
     - 新增 `server/playlists.ts` 与 `GET/POST/PUT/DELETE /api/playlists` 原子持久化自定义歌单至 `data/playlists.json`（支持置顶、重命名、曲目去重排序）。
  3. **根级持久化后台音频引擎与构成主义 / 瑞士风格音乐台**（`src/components/music/rhythmEngine.ts`, `src/components/music/MusicPlayerContext.tsx`, `src/components/music/MusicVisualizerCanvas.tsx`, `src/components/music/ConstructivistCoverStage.tsx`, `src/components/music/MusicMiniDock.tsx`, `src/components/music/MusicPlayerMode.tsx`, `src/index.css`）：
     - `MusicPlayerProvider` 拆分 `MusicControlContext` 与 `MusicTimeContext`，挂载持久化 `<audio>` 与单实例 Web Audio `AnalyserNode`、支持 `0.50×–2.00×` 倍速及「原调锁高 / NC 变调」、滚轮音量/静音、列表/单曲/随机循环、红心收藏、定时关闭（分钟/播完本曲）、Windows MediaSession 媒体键及与搜图试听/谱面预览/Book 试听互斥防串音；
     - `ConstructivistCoverStage` 提供 `画幅 (PROUN)` 与 `唱盘 (DISC)` 双封面展示及 60fps DOM-ref 实时节拍矩阵（`[01]..[04]`）、倍速等效 BPM 与 Kiai 指示；`MusicVisualizerCanvas` 提供 `频谱` / `构成` / `示波` 三模式高分屏画布（`ResizeObserver` 自动重绘待机网格，后台 `document.hidden` 自动挂起零 GPU 占用）；
     - 切回搜图或 Book 模式后，通过 `MusicMiniDock` 悬浮迷你条继续后台纯播放（Book 模式下自动抬高至 `bottom-[82px]` 避让底栏刻度）。
  4. **左侧栏与 Book 模式双入口**（`src/components/SideRail.tsx`, `src/components/book/BookArchiveMode.tsx`, `src/components/book/BookSpreadOverlay.tsx`, `src/App.tsx`）：
     - `SideRail` 顶部工作区切为 `搜图 | Book | 音乐` 三段，本地曲库下方改为并排 `Book 档案库 | OSU 音乐台`；`BookArchiveMode` 顶栏新增 `音乐台` 按钮，悬浮预览卡及双页展开详情新增 `在音乐台中播放`。
- **验证结果**：
  - `npm run typecheck` 与 `npm run electron:pack`（`v1.8.0`）全部退出码 `0` 通过，更新生成 `release\win-unpacked\osu-4k-downloader.exe`。
  - 隔离数据目录（port `3728`）实测 `/api/books`（`757` 首本地曲目，其中 `664` 首含本地音频）、`/api/books/:bookKey/rhythm`（`200`，含红线与 72 段密度）、`/api/books/:bookKey/audio`（`206`）与 `/api/playlists` CRUD（`201`/`200`）全部通过。
  - 实时浏览器多分辨率（`1440×900` / `1280×720` / `1040×680`）与 `瓷器白` / `曜石黑` 主题验收：确认 `OSU!Manager!` 标识、播放/暂停、倍速 `1.25×` 与 `NC变调`、音量/静音、歌单创建增删、`画幅`/`唱盘`切换、`频谱`/`构成`/`示波`待机与动态绘制、节奏跟随矩阵、搜图与 Book 模式后台持续播放（`MusicMiniDock` 无遮挡）均正常，0 控制台/页面/HTTP 4xx+ 错误。
  - 打包产物 `release\win-unpacked\osu-4k-downloader.exe` 在隔离目录与临时端口 `3729` 冒烟验证 `GET /api/health` 返回 `{"ok":true,...}`，随后结束全部测试进程并清理临时目录，`3721`/`3728`/`3729` 端口监听数归 `0`，用户 `data/config.json` 完整保留。

### 追加优化（11 项音源修复、布局收起、唱盘几何与构成主义专注画报重绘）
- **核心改动**：
  1. **修复 Lazer 本地长音频截断为 9s / 0s 问题**（`server/realmReader.ts`, `server/localLibrary.ts`, `src/components/music/MusicPlayerContext.tsx`）：拆分 `getUInt` / `getSInt`，修复 `ClusterNodeInner` 键偏移、稀疏键、`ArrayStringLong` 偏移、`BPlusTree`（`>256` 文件）及 `ObjLink` 有符号溢出导致 `>=32,768` 键（`最終鬼畜妹`、`End Time`、`NANO DEATH!!!!!` 等 93 套曲目）丢失或错配本地音轨的 bug；补充 Lazer `.osu` `AudioFilename` 与主音轨扫描回退及 `<audio onDurationChange>` VBR 修正，全部 687 套 Lazer 曲库本地音源 100% 命中。
  2. **主界左侧栏默认展开 + 音乐台内置左侧栏默认收起**（`src/App.tsx`, `src/components/music/MusicPlayerMode.tsx`）：修复主界面左侧导航栏始终默认展开（切换音乐台不再强制收起主导航栏），仅将音乐台内部的「曲库与歌单」侧栏设为默认收起并支持顶栏/栏内一键切换。
  3. **几何化 `osu!` 圆形徽标替代红色方块与 Spin 图标**（`src/components/music/OsuMusicMark.tsx`, `SideRail.tsx`, `BookArchiveMode.tsx`, `BookSpreadOverlay.tsx`, `MusicMiniDock.tsx`, `MusicPlayerMode.tsx`, `ConstructivistCoverStage.tsx`）：设计瑞士/构成主义精度圆形 `osu!` 矢量徽标并取代音乐台顶栏红块及各入口旋转碟片图标。
  4. **对齐底部密度波纹与播放进度条**（`src/components/music/MusicPlayerMode.tsx`, `src/index.css`）：将 72 段物件密度条与 `<input class="swiss-range">` 统一包裹进同一 `flex-1 flex-col` 轨道容器并清除默认滑块外边距，实现零像素错位并对齐 RATE/Volume 滑轨可见性。
  5. **无框唱盘、精准落针唱臂与切回画幅角度清零**（`src/components/music/ConstructivistCoverStage.tsx`）：为画幅与唱盘节点赋独立 `key` 并在切换及换曲时清零 `discSpinRef.transform`；移除唱盘模式外部方框，按几何坐标标定唱臂枢轴 `(204, 20)` 与 108px 长度，暂停时停靠右侧支座（`2°`），播放时精确扫过黑胶音轨沟槽（`21°→33°`）。
  6. **移除「构成」可视化并升级横贯全宽的「频谱 / 示波」横轴**（`src/components/music/MusicVisualizerCanvas.tsx`, `MusicPlayerMode.tsx`）：精简为 `FFT // 频谱`（随宽度动态扩展至 60–168 频柱与频率刻度）与 `SCOPE // 示波`（上升沿过零锁定、280–960 点平滑波形），常规模式下横跨封面与歌单列表下方全宽。
  7. **专注画报直出原图封面 + 快速取色谐振 + 可开关音频律动粒子**（`src/components/music/constructivistRedraw.ts`, `ConstructivistPosterBg.tsx`, `MusicParticleCanvas.tsx`, `MusicPlayerMode.tsx`）：应用户偏好移除画面滤镜转换器，在「专注画报」直接高清展示原始封面与微压边角，保留 48×48 快速 CIE Lab 谐振取色以统一深墨信息卡与宽轴可视化配色（支持左上信息卡一键 `收起 / 展开`）；同步新增可开关的 `MusicParticleCanvas` 音频/节拍响应几何粒子层，在常规模式与专注画报中均可自由启闭。

---

## Session 14 — 左侧栏 Book 模式入口与 RhineLabUI 风格 3D 本地曲库档案库 (`v1.7.0`)

- **日期**：2026-11-24
- **对话 ID**：`fa7e8a34-bada-4c8a-9083-8a97a5691139`
- **版本**：`v1.7.0`（增量功能）
- **需求来源**：在左侧栏添加 Book 模式入口并新增 Book 模式：将本地已安装的每首 Song 包装为 3D 书脊长方体陈列在档案库中，书脊截取封面局部并叠加轻微模糊；参考 `LBEILC/RhineLabUI` 美术与动效，悬停时平滑半抽出且周围书籍按距离递减联动微抽；点击选中后完全抽出并翻开内页（难度、历史成绩、游玩次数、PP 等），取消选中后播放放回动画。
- **实现要点**：
  1. **零原生依赖双端本地曲库聚合与 Realm 读取**（`server/realmReader.ts`、`server/localLibrary.ts`、`server/types.ts`、`server/index.ts`）：
     - 自研只读 Realm v24 (`T-DB`) 二进制解析器 `readLazerRealmData`（带文件锁临时拷贝回退），读取 `client.realm` 中的谱面集、难度、元信息、文件映射、规则集、用户与成绩记录；解析 `osu!.db`（兼容 `>=20250107` 浮点数星数词典）、未入库 `Songs/` 目录与 `scores.db`。
     - 延迟按需解析 `.osu` `[Events]` 背景图（`/api/books` 冷构建 `435ms` 聚合 `757` 本 Book 与 `7,094` 条游玩记录）；提供魔数 MIME 嗅探封面输出与建筑线框 SVG 回退、音频 `206 Range` 流式播放、去重成绩与 Mania PP / MA 比计算。
  2. **RhineLabUI 视觉动效与 Three.js 3D 书架舞台**（`src/components/book/rhineMotion.ts`、`src/components/book/BookTextureManager.ts`、`src/components/book/BookArchiveScene.ts`）：
     - 实现临界阻尼弹簧与相邻书脊高斯递减悬停抽出波（`computeHoverWaveLift`）；Canvas 贴图截取封面片段施加 `6-7px` 模糊并叠加磨砂釉面、`NO.XXX` 索引与琥珀色标尺线，支持 LRU 缓存、并发限流与瓷器白/曜石黑动态切换。
     - 通过 `RoomEnvironment`/`PMREMGenerator` 灯光、斜向长焦相机、拖拽/滚轮/射线拾取、视口虚拟化以及 `HeroBookRig` 翻页状态机（抽出 → 翻开 → 闭合 → 放回）呈现完整 3D 体验，并兼容无 WebGL 回退模式。
  3. **档案库界面、打开双页 Spread 与左侧栏入口**（`src/components/book/BookArchiveMode.tsx`、`src/components/book/BookSpreadOverlay.tsx`、`src/components/SideRail.tsx`、`src/App.tsx`、`src/index.css`）：
     - 在 `SideRail` 顶部新增「工作区模式（搜图下载 | Book 模式）」与「进入 Book 档案库」入口并收紧间距以确保 `1280×720` 零裁剪展示；切换至 Book 模式后暂停搜图试听条并锁定 `<main>` 全画布渲染，内置 2.5D 回退架位与磨砂 `ACCESS BOOK` 卡片。
     - 在 `.rhine-book-root` 内渲染双页展开内页（左页：封面、游玩次数、最高 PP / 评级与本地音频播放/加载入游戏/打开目录；右页：`01 难度一览`、`02 历史成绩`含 `SelectField` 筛选与 MA 比、`03 曲目详档`含评级分布与标签）。
- **验证结果**：
  - `npm run typecheck` 通过（exit code 0）；`npm run electron:pack` 重新打包 `release\win-unpacked\osu-4k-downloader.exe` 通过（exit code 0）。
  - 对本地实库 HTTP API 验证 `/api/books` 返回 `757` 本 Book（`391` Stable / `597` Lazer / `231` 双端 / `610` 已游玩、`7,094` 条游玩记录、最高 `320.1pp`），封面/SVG 回退与音频 `206 Range` 均返回 `200`/`206`。
  - 真实浏览器在 `1440×900` 与 `1280×720` 分辨率、瓷器白（浅色）与曜石黑（深色）主题下完成 Book 模式进入、悬停联动波、点击抽出翻开、三标签切换、关书放回及搜图下载 `Lazer` 视图回归检查：0 控制台/页面报错，0 `/api/books/*` 404。

### 追加优化（9 项视觉、动效与性能优化）
- **新增 / 改造组件**：`src/components/book/RhineLoadingVeil.tsx`、`BookTextureManager.ts`、`BookArchiveScene.ts`、`BookSpreadOverlay.tsx`、`BookArchiveMode.tsx`、`src/index.css`。
- **核心改动**：
  1. **书脊排版强化**：侧脊贴图升至 `144×640`，编号（`22px` Bold）与曲名（`30px` ExtraBold + 描边轮廓光晕）显著放大加粗；顶部横脊 `512×72` 同样放大加粗，并**移除顶部封面图**改用纯粹 RhineLab 哑光瓷白/深灰盒体与琥珀索引镶边。
  2. **重度缩采样高斯模糊与点选渐清**：书脊侧面与正封面改用双阶段缩采样高斯模糊（`blurCanvasA/B` 离线重度虚化，主线程单帧 `<0.2ms`）；`HeroBookRig` 叠加模糊+高清双层封面平面，抽出过程中逐步提升清晰度并联动内页 `.rhine-spread-cover-img` 完成 `18px -> 0px` 澄清动画。
  3. **远景雾化模糊与淡入淡出**：所有书架 Slot 材质注入共享 `#include <fog_fragment>` `uSlotFade` 着色器淡入/淡出（边缘平滑溶入雾色），配合顶部 `.rhine-distance-mist` 渐隐模糊遮罩。
  4. **前后档案循环与持久化**：支持 `physRow` 无边界循环浏览（`NO.001` 向前直接衔接末尾 `NO.757`，`rebaseCoordinatesIfNeeded` 自动平移坐标防精度衰减）；`SlotMeshEntry` 实行对象池化复用（取消滚动期 WebGL 材质销毁重建）、图片 `img.decode()` + 分帧绘制预算队列（`processPaintQueue` 限制每帧 ≤2 本 / 3.5ms），彻底消除滚动/切换/关闭放回卡顿。
  5. **RhineLabUI 加载界、视角中键控制、可收起浮卡与筛选过渡**：新增 `RhineLoadingVeil` 覆盖进入 Book 模式、主题校准（异步分批重绘书脊）与手动刷新扫描；支持鼠标中键平移/倾角调节观察视角（双击中键或点击底栏「重置视角」复位）；右中 `ACCESS BOOK` 预览卡新增「收起 / 展开预览」侧边页签并持久化至 `localStorage`；切换 Stable/Lazer/排序等筛选时播放 `RhineFilterTransitionHud` 扫描条与阶梯落雾升起转场。
- **二次验证结果**：
  - `npm run typecheck` 通过（exit code 0）；`npm run electron:pack` 重新打包 `release\win-unpacked\osu-4k-downloader.exe` 通过（exit code 0）。
  - 真实浏览器（`1440×900` 与 `1280×720`）实测通过：进入加载页（`82% SYNC`）、无封面顶面+大号粗体书脊、悬停波与模糊封面、向上按键从 `NO.001` 循环至 `NO.756`、`Stable (391)`/`Lazer (597)`/`全部 (757)` 筛选、鼠标中键移动视角与「重置视角」、右中预览卡收起为侧边页签/展开、打开 `01/03` 双页内页与 `ESC` 放回、`曜石黑` 主题切换校准加载界及搜图 `Lazer` 视图回归均正常；全程 0 控制台/页面报错，0 `/api/books/*` HTTP 错误。

### 三次迭代（纯垂直悬停、仿下载页高级筛选 & 无字平铺毛玻璃视图）
- **新增 / 修改文件**：`src/components/book/bookFilters.ts`、`src/components/book/BookFilterPanel.tsx`、`src/components/book/BookMosaicView.tsx`、`src/components/book/BookArchiveScene.ts`、`src/components/book/BookArchiveMode.tsx`。
- **核心改动**：
  1. **修复悬停倾斜突兀感**：移除 `BookArchiveScene.ts` 悬停波浪的 `slot.mesh.rotation.x` 倾角计算（改为固定 `0`），使悬停与邻书肩部起伏严格沿竖直 `+Y` 方向平滑上下抽出。
  2. **仿下载页高级筛选矩阵**：新增 `bookFilters.ts` 与可折叠悬浮面板 `BookFilterPanel.tsx`，复用下载页 `StarRangeSlider`、`PpRangeSlider`、`SelectField` 与高频词条标签，覆盖本地来源/游玩状态、游戏模式、键数（4K–10K/其他）、谱面状态、最高评级、星数与 PP 范围（含「仅 Ranked PP」）、BPM、时长、LN%（Rice/Hybrid/LN 速选）、谱师过滤及 8 维度升/降序排序。
  3. **实验原型确认 + 平铺毛玻璃视图正式接入**：先生成交互样品 `frosted-mosaic-prototype.html` 确认用户选定的 **方案 A · 柔和光学窗** 与 **毛玻璃虹膜叠化 (`frost-iris`)** 翻页动效，再构建正式组件 `BookMosaicView.tsx`（默认仍保持 `3D 书脊`，顶部新增 `3D 书脊 | 平铺毛玻璃` 切换）。每页封面零文字、无缝平铺拼接、相邻边界混色并整页双层高斯模糊，中心矩形保留高清锐利显示（悬停微扩 `+0.12`），支持 `3×2`/`4×2`/`4×3`/`5×3` 网格与虹膜闭环翻页，点击封面直接打开双页 `BookSpreadOverlay`。
  4. **视觉与缩放细节修复**：为 `BookMosaicView` 补充 `ResizeObserver` 同步重绘以消除 `1440×900 -> 1280×720` 切换瞬间的白板闪屏，并将顶栏「高级筛选」激活态改用 `rhine-solid-btn` 以保证瓷器白/曜石黑高对比度。
- **验证结果**：
  - `npm run typecheck` 通过（exit code 0）；`npm run electron:pack` 重新打包 `release\win-unpacked\osu-4k-downloader.exe` 通过（exit code 0）。
  - 真实浏览器（`1440×900` 与 `1280×720`）复测通过：`3D 书脊` 悬停垂直抽出端正、`3–5★` 筛选精准收敛至 `699 / 757` 本（激活按钮文字清晰）、`平铺毛玻璃` 瓷器白/曜石黑与虹膜翻页（`01 -> 02 / 64 页`）、点击打开详情页及 `平铺 <-> 3D` 往返无卡死、搜图下载视图正常，且 `1280×720` 视口缩放瞬间画布完整无白屏；0 控制台报错、0 页面异常、0 `/api/books*` 错误。

---

## Session 13 — PP 情景主/副词条分栏层级升级与 Filter 存档右侧栏（含浏览位置与上下文恢复）(`v1.7.0`)

- **日期**：2026-11-24
- **对话 ID**：`f07d7fe0-7f66-4f92-8df8-5c59ea9782f4`
- **版本**：`v1.6.3` → `v1.7.0`

### 本次需求
1. **PP 情景主/副词条清晰区分**：在 PP 情景设置中将 `NM / DT / HT / 变速 / 自定义` 主词条与其对应的副词条组合明显区隔，不再仅靠上下按钮堆叠。
2. **Filter 存档功能与默认收起右侧栏**：新建默认收起的右侧栏以保存并管理搜索状态（筛选选项、搜索框内容、存档名称、创建时间、可选「当前页面浏览位置与前后上下文」），支持下一次加载时自动定位到保存的谱面与上下文。

### 关键实现
1. **PP 情景主从分栏共享组件**（`src/utils/pp.ts`, `src/components/PpScenarioLibrary.tsx`, `src/components/FilterPanel.tsx`, `src/components/PpCalculatorPanel.tsx`）：
   - 扩展 `PP_SCENARIO_CATEGORY_META`（`code`, `subtitle`, `tone` 色系标识）与 `PpScenarioPreset`（`primaryText` 与 `secondaryText`），剥离副词条重复的 `NM`/`DT`/`HT` 前缀；
   - 新建 `PpScenarioLibrary` 采用左右主从分栏（Master-Detail Split）：左侧为垂直主模式轨道（3px 模式色条、加粗模式名、副标题与当前生效模式指示圆点），右侧为独立抬升表面的副词条详情面板（顶部主模式彩色徽章 + 数量、双列/三列分栏瓦片及自定义存档卡片）；同步接入 `FilterPanel` 浮层与 `PpCalculatorPanel` 计算器。
2. **Filter 存档后端持久化与 REST API**（`server/types.ts`, `src/types.ts`, `server/filterArchives.ts`, `server/index.ts`, `src/api.ts`）：
   - 新增 `FilterArchive` 与 `FilterArchiveBrowsePosition`（含 `anchorBeatmapsetId`, `anchorBeatmapId`, `anchorIndex`, `batchUpstreamOffset`, `contextBeatmapsetIds`, `contextSnapshot` 等）；
   - 新建 `server/filterArchives.ts` 原子读写 `data/filter-archives.json`（上限 100 条、置顶优先排序、遵循 `OSU_DL_DATA_DIR` 隔离）；在 `server/index.ts` 与 `src/api.ts` 注册并封装 `GET/POST/PUT/DELETE /api/filter-archives`。
3. **默认收起右侧栏、浏览位置捕获与上下文恢复**（`src/utils/filterArchive.ts`, `src/components/FilterArchiveRail.tsx`, `src/components/TitleBar.tsx`, `src/components/LazerSongSelect.tsx`, `src/components/BeatmapCard.tsx`, `src/components/BeatmapListRow.tsx`, `src/components/AudioPlayerBar.tsx`, `src/App.tsx`, `src/index.css`）：
   - `TitleBar` 新增对称「存档」开关（默认收起态 `osu4k-archive-rail-collapsed = true`），`FilterPanel` 展开/收起态均新增快捷 `存档` 按钮并自动聚焦命名输入框；
   - `FilterArchiveRail` 展示筛选摘要、搜索框关键词、创建时间、可选「保存当前浏览位置与上下文」（附实时锚点预览），支持置顶、内联重命名、覆盖更新、两步安全删除与关键词过滤；
   - `App.tsx` 恢复带位置存档时：浅层自动翻页定位、深层（`batchUpstreamOffset > 48`）按 `max(0, batchUpstreamOffset - 24)` 回退窗口拉取上下文并在顶部提供「向上加载更早谱面 / 回到第 1 页」条；`LazerSongSelect` 静默定位目标曲目与难度，`grid`/`list` 视图平滑居中滚动并施加 `.card-locate-pulse` 高亮；若原曲变动则自动降级定位至相邻上下文并提供「查看原谱面」详情入口；
   - 响应式与层级优化：右侧栏在 `2xl:`（`>= 1536px`）内联停靠、`<= xl` 采用根节点 `z-50` 右侧覆盖抽屉（同时将左侧窄屏抽屉移至根节点 `z-50` 彻底解决被 `TitleBar` 遮挡问题），`<main>` 补充 `min-w-0` 防止横向撑开溢出。

### 验证记录
- **类型检查与打包**：`npm run typecheck` 与 `npm run electron:pack`（`v1.7.0`）均以退出码 `0` 通过，生成更新版 `release\win-unpacked\osu-4k-downloader.exe`。
- **REST API CRUD 持久化验证**（`http://127.0.0.1:3728`，隔离目录 `%TEMP%\osu-dl-verify-v170`）：实测 `GET / POST(201) / PUT / DELETE /api/filter-archives` 与磁盘 `filter-archives.json` 读写全部通过。
- **多分辨率实时浏览器验收**（`http://127.0.0.1:3728`，`0` 控制台与未捕获页面错误）：
  - **`1440×900`（`light` & `dark` 主题）**：确认右侧栏默认收起（`aria-pressed="false"`）；`FilterPanel` 浮层与 `PpCalculatorPanel` 均以左侧 `tablist` 主轨道 + 右侧副词条网格呈现并完成自定义保存/删除；实测创建纯筛选存档与 Lazer 第 2 页 `#28` (`Fly to night, tonight`) 定位存档，置顶/改名并刷新页面后持久保留；重置搜索后点「恢复并定位」准确恢复搜索词 `camellia`、48 首结果、`Fly to night, tonight` 选中态及相邻曲目；列表视图测试 `Mei (Camellia's "Yomigae" Remix)` (`#16`) 定位滚动居中并命中 `.card-locate-pulse`。
  - **`1040×680` & `1280×720`**：确认根节点 `z-50` 右侧覆盖抽屉起始于 `y=0` 位于 `TitleBar` 之上（关闭按钮可直接命中，点击左侧遮罩、`Escape` 与关闭按钮均顺利收起），`<main>` 零横向溢出（`1040`/`1280`）且 Lazer 视图零外层滚动，PP 浮层在 `720px` 高下保持在视口内并可内滚至底部按钮。
  - **`1600×900`（`2xl` 双侧栏同时停靠）**：左侧栏 `280px` + `<main>` `1000px` + 右侧栏 `320px` 零溢出、零裁切且 PP 浮层正常弹出。
- **清理确认**：测试服务已关闭，临时目录 `%TEMP%\osu-dl-verify-v170` 已清理，`3721`/`3728` 端口监听数均为 `0`，真实 `data/config.json`（`D:\OSU` / `6174`）完整未动。

---

## Session 12 — DT/HT/变速 PP 筛选与计算器多维情景预设库及自定义情景持久化 (`v1.6.3`)

- **日期**：2026-11-24
- **对话 ID**：`0f9e8be2-483f-48f5-a728-b5ae61581742`
- **版本**：`v1.6.2` → `v1.6.3`
- **关联提交**：`009ed77`

### 本次需求
- 在 PP 筛选中扩充 `DT`、`HT` 与不同倍速模式下的对应准度（Acc）、黄彩比、Miss 数等给定组合，并强化自定义情景参数调整与本地持久化保存体验。

### 关键实现
1. **35 组分类情景预设库与 `localStorage` 持久化引擎**（`src/utils/pp.ts`）：
   - 导出 `PP_SCENARIO_PRESETS`（覆盖 `nm` 常速 9 组、`dt` 1.5x 9 组、`ht` 0.75x 9 组、`rate` 0.85x–1.4x 8 组）与精确比对函数 `matchesScenarioPatch()`（修复此前仅校验 `misses === 0` 的局限）。
   - 新增 `loadSavedPpScenarios()` / `saveCustomPpScenario()` / `deleteSavedPpScenario()`（`osu4k-saved-pp-scenarios`，上限 24 条、参数去重并通过自定义事件跨组件同步），并扩展 `getQuickPpSummary()` 支持基于筛选情景估算 `95%/98%/99%`。
2. **后端失误情景星数反推补全**（`server/pp.ts`）：
   - 更新 `deriveStarBoundsFromPpFilter()` 中的 `maxStars` 分支：当 `misses > 0` 时按 `Math.max(0, rawAcc - misses / 50)` 保守推算 `accFactorMin`，在 `accFactorMin > 0.05` 时正常给出上游最高星数约束，兼顾 DT/HT 含失误筛选效率与零漏召回。
3. **筛选浮层、计算器与 Lazer 速览同步升级**（`src/components/FilterPanel.tsx`, `src/components/PpCalculatorPanel.tsx`, `src/components/LazerSongSelect.tsx`）：
   - `FilterPanel` 情景浮层升级为自适应上下定位与 `maxHeight` 约束（`w-[min(94vw,520px)]`），新增 `NM 常速 / DT 1.5x / HT 0.75x / 变速 Rate / 自定义` 五标签切换，并完善倍速输入+滑块+快捷档、准度快捷档、黄彩比实时折算与快捷档、Miss 快捷档、`+ 存为自定义` 名称保存栏与右侧按钮窄屏防溢出省略。
   - `PpCalculatorPanel` 接入同一套五标签情景预设与自定义保存能力；`LazerSongSelect` 左侧 PP 速览同步响应筛选倍速与黄彩比/Miss/Mod。

### 验证记录
- **类型检查与打包**：`npm run typecheck` 与 `npm run electron:pack`（`v1.6.3`）退出码 `0` 通过，更新生成 `release\win-unpacked\osu-4k-downloader.exe`。
- **DT / HT 含失误搜索接口验证**（`http://127.0.0.1:3728`）：
  - `DT 96.5%·2:1·3M` (`300–450pp`)：反推星数 `[4.8, 7.75]`，HTTP `200` 返回 `12` 套 / `14` 个匹配 Ranked 难度，越界 `0`；
  - `HT 97.5%·3:1·2M` (`180–300pp`)：反推星数 `[6.06, 9.16]`，HTTP `200` 返回 `12` 套 / `14` 个匹配 Ranked 难度，越界 `0`。
- **多分辨率实时浏览器验收**（`http://127.0.0.1:3728`，`1440×900` / `1280×720` / `1040×680`，`0` 控制台错误）：
  - **五标签情景浮层与筛选联动**：验证 `NM 常速 / DT 1.5x / HT 0.75x / 变速 Rate / 自定义` 切换与 `DT 96.5%·2:1·3M` 选中筛选（`350–500pp`），左侧 Lazer `PP 速览` 同步切换为 `DT` 档；
  - **颗粒度自定义、持久化与计算器同步**：实测点按 `HT 0.75x` + `97%` + `3:1` + `2M` 生成 `HT 97%·3:1·2M` 并保存为 `我的HT练习`，整页重载后验证保留并成功同步至 `BeatmapDetailModal` → `PpCalculatorPanel` 的 `自定义 (1)` 栏；完成删除与「重置情景」还原。
  - **窄窗口防溢出与视口约束**：长标签 `DT 96.5%·2:1·3M·CL·EZ` 在 `1280×720` 下保持 `PP` 轨宽 `103.52px` 且右侧按钮限宽 `152px` 优雅省略；浮层在 `1280×720`（`bottom=714 <= 720`）下向下裁剪可内滚，在 `1040×680`（`y=44, h=357.47`）下自动向上翻转弹出，全程 `<main>` 零外层滚动。
- **清理确认**：测试服务已停止，临时数据目录已清除，`3721`/`3728` 端口监听数均为 `0`，用户真实 `data/config.json` 完整未动。

---

## Session 11 — 更扁长滑块手柄、彻底修复右滑块无穷边界抽搐、提升上限至 `15.0★` / `2000pp` (`v1.6.2`)

- **日期**：2026-11-24
- **对话 ID**：`0f9e8be2-483f-48f5-a728-b5ae61581742`
- **版本**：`v1.6.1` → `v1.6.2`
- **关联提交**：`23f96e0`

### 本次需求
1. **滑动点横向更长更扁**：将星数与 PP 双滑块的左右滑动手柄调整得横向更长、纵向更扁一些。
2. **修复右侧滑动点边界抽搐**：解决向右拖动右侧上界滑块时在「不限 (`∞`)」与「接近上界数值」之间反复跳动抽搐的 Bug。
3. **提高有限星数与 PP 上限**：将滑块及上界设置的最大有限值提升至 `15★` 与 `2000pp`（继续保留最右端 `∞` 无限上界）。

### 关键实现与根因修复
1. **右滑块抽搐根因定位与三层根治**（`src/components/StarRangeSlider.tsx`, `src/components/PpRangeSlider.tsx`）：
   - **根因**：此前仅在 `hasFilter` 为真时挂载右侧 `24px` 清除按钮，且上下界胶囊在 `'∞'` 与 `'15.0★'`/`'2000pp'` 间宽度会发生变化；当从 `∞` 向左刚拖进有限值时，清除按钮出现导致 `flex-1` 滑轨右缘向左缩进约 `30–40px`，使原本在滑轨内的鼠标指针瞬间落到新 `rect.right` 右侧，下一次 `pointermove` 立刻把上界弹回 `∞`、卸载清除按钮、滑轨再右扩，形成死循环震荡。
   - **修复**：
     1. 常驻保留清除按钮槽位（未筛选时 `disabled + invisible`，零位移跳变）；
     2. 上下界显示胶囊与点击输入框统一固定宽度（星数 `w-[3.65rem]`、PP `w-[4.15rem]`，`whitespace-nowrap`）；
     3. 拖拽开始 (`pointerdown`) 冻结 `dragRectRef` 并计算命中手柄偏移 `grabOffsetRef`，确保点按宽手柄不瞬间跳值且拖拽中坐标参考系纹丝不动。
2. **更扁长 `24×14px` 滑块手柄与内缩贴边定位**（`src/components/StarRangeSlider.tsx`, `src/components/PpRangeSlider.tsx`）：
   - 将左右双柄改为 `w-[24px] h-[14px] rounded-[4px]` 纯色扁平长条（居中包覆 `12px` 滑轨），采用 `calc(pct% - pct * 24px)` 内缩偏移对齐两端边界、以滑轨内部可用行程 `width - 24` 映射光标坐标，避免宽手柄伸出滑轨遮挡两侧数值胶囊。
3. **提高最大有限上限至 `15.0★` 与 `2000pp`**（`src/components/StarRangeSlider.tsx`, `src/components/PpRangeSlider.tsx`, `src/components/FilterPanel.tsx`）：
   - 星数滑块扩展至 `0.0★–15.0★`（32 段光谱，滑轨右端保留 `[15.2..15.4]` 为 `∞` 区间，`[14.95..15.2)` 稳定吸附 `15.0★`，手动输入上限 `15`）；
   - PP 滑块扩展至 `0–2000pp`（滑轨右端保留 `[2025..2050]` 为 `∞` 区间，`2000pp` 可在滑轨与输入框稳定选定）；
   - 同步支持键盘方向键/`PageUp`/`PageDown` 在 `15.0★ ↔ ∞` 与 `2000pp ↔ ∞` 间平滑切换，并微调 `FilterPanel` 第 3 行 `xl` 栅格比例至 `minmax(0,1fr) / minmax(0,1.22fr)`。

### 验证记录
- **类型检查与打包**：`npm run typecheck` 与 `npm run electron:pack`（`v1.6.2`）退出码 `0` 通过，生成更新版 `release\win-unpacked\osu-4k-downloader.exe`。
- **多分辨率实时浏览器验收**（`http://127.0.0.1:3728`，隔离临时数据目录，`1440×900` / `1280×720` / `1040×680`，`0` 控制台错误）：
  - **滑块几何与防重叠**：4 个滑块手柄实测均为 `24×14px`、`rounded-[4px]` 纯色矩形，内外轨距两侧数值胶囊间距分别为 `+8.0px`（星数）与 `+6.0px`（PP），零重叠；
  - **右滑块无穷边界零抽搐实测**：沿星数与 PP 滑轨右端以 `2–4px` 小步进往返拖拽 `∞ ↔ 15.0★ ↔ 13.4★` 与 `∞ ↔ 2000pp ↔ 1780pp`，全程滑轨 `width` / `right` 位移增量均为 `0px`、数值单调切换零跳回，且均可在滑轨末端拖拽或点击输入稳定选中 `15.0★`（`99` 钳位至 `15.0★`）与 `2000pp`（`5000` 钳位至 `2000pp`）；
  - **响应式布局**：`1280×720` 下星数/PP 轨宽分别为 `168.95px` / `151.81px`，`15.0★`、`2000pp`、`NM 98%` 无裁切；`1040×680` 下第 3 行干净换行且 `<main>` 零外层滚动。
- **清理确认**：测试服务已停止，临时数据目录已移除，`3721`/`3728` 端口监听数均为 `0`，用户真实 `data/config.json` 完整未动。

---

## Session 10 — 加粗星数滑轨、扁平圆角纯色矩形滑块与同步风格 PP 范围滑块 (`v1.6.1`)

- **日期**：2026-11-24
- **对话 ID**：`0f9e8be2-483f-48f5-a728-b5ae61581742`
- **版本**：`v1.6.0` → `v1.6.1`
- **关联提交**：`7e2feb7`

### 本次需求
1. **星数滑动条加粗并升级滑块形态**：将 `StarRangeSlider` 的左右两个滑动点改为两个扁平的圆角纯色矩形，并将滑动条轨道适度加粗。
2. **PP 范围筛选改用对应双滑块**：将 `FilterPanel` 中的「大致 PP」范围筛选同样调整为相同风格的上下界双滑块组件。

### 关键实现
1. **加粗光谱轨道 + 扁平圆角纯色矩形滑块**（`src/components/StarRangeSlider.tsx`）：
   - 将光谱滑轨由 `h-[8px]` 加粗为 `h-[12px] rounded-[6px]`，保持背景 `opacity-25`、选中区间 `clip-path` 全彩呈现。
   - 将两个 `[role="slider"]` 滑块由圆形白边带阴影手柄改为 `10×20px` 扁平圆角纯色矩形（`h-[20px] w-[10px] rounded-[4px] bg-osu`，零边框、零投影），并支持悬停/拖拽轻微纵向缩放反馈。
2. **同步风格 PP 范围双滑块 `PpRangeSlider`**（`src/components/PpRangeSlider.tsx`, `src/components/FilterPanel.tsx`）：
   - 新增 `PpRangeSlider`（`0–1000pp`，步进 `10pp`）：采用一致的 `h-[12px] rounded-[6px]` 轨道与两个 `10×20px` `rounded-[4px] bg-lazer` 扁平纯色矩形滑块，左右胶囊支持点击输入精确数值（上限开放至 `5000pp`），松手即触发搜索并保留「清除 PP 范围」与右侧「情景」浮层按钮。
   - 调整 `FilterPanel` 第三行栅格比例（`xl:grid-cols-[minmax(0,1.05fr)_minmax(0,1.2fr)]`）并清理未使用的输入逻辑与图标引入。

### 验证记录
- **类型检查与打包**：`npm run typecheck` 与 `npm run electron:pack`（`v1.6.1`）退出码 `0` 通过，重新生成 `release\win-unpacked\osu-4k-downloader.exe`。
- **多分辨率实时浏览器验收**（`http://127.0.0.1:3728`，`1440×900` / `1280×720` / `1040×680`，`0` 控制台错误）：
  - `1440×900`：确认 `StarRangeSlider` 与 `PpRangeSlider` 内轨高度均为 `12px`，全部 4 个滑块手柄边界框均为 `10×20px`、`rounded-[4px]` 扁平纯色矩形；测试调整 PP 滑块至 `300pp–450pp` 正常返回 `24` 套对应 Ranked 谱面且清除重置恢复完整结果。
  - `1280×720` & `1040×680`（携带 `NM 98%·3:1` 情景标签）：`1280×720` 下 `StarRangeSlider` 轨宽 `248.13px`、`PpRangeSlider` 轨宽 `199.17px`、`NM 98%·3:1` 宽度 `122.66px` 无裁切；`1040×680` 下自动折行展开（轨宽 `510.00px` / `399.31px`），Lazer 视图 `<main>` `mainDidScroll=false` 且 `.cover-frame` 高度分别为 `115.19px` / `108.80px`。
- **打包冒烟与现场清理**：以 `OSU_DL_DATA_DIR=d:\Code\osumapdownloader\data` 在临时端口 `3729` 启动 `release\win-unpacked\osu-4k-downloader.exe` 验证 `/api/health` 返回 `{"ok":true,...}` 并关闭；`3721`/`3728`/`3729` 端口监听数归 `0`，用户 `data/config.json` 完整保留。

---

## Session 9 — PP 自定义黄彩比、Lazer 星数双滑块、情景化大致 PP 筛选与侧栏双端启动器 (`v1.6.0`)

- **日期**：2026-11-24
- **对话 ID**：`0f9e8be2-483f-48f5-a728-b5ae61581742`
- **版本**：`v1.5.0` → `v1.6.0`
- **关联提交**：`6f06345`

### 本次需求
1. **PP 计算自定义黄彩比**：在 PP 计算器中支持自定义黄彩比，通过滚动条与数值输入窗口同步调节。
2. **Lazer 风格星数上下界双滑块**：将筛选面板中的星数筛选升级为类似 `osu!lazer` 选歌页面上方的光谱双滑块，支持拖动下界与上界滑块设定范围。
3. **给定 / 自定义情景下的大致 PP 范围筛选**：支持按默认或自定义情景（准度 / 倍速 / 黄彩比 / Miss / Mod / 模拟上架）的大致 PP 范围进行谱面筛选。
4. **左侧栏「启动 Stable」与「启动 Lazer」按钮**：在左侧栏添加并实现一键启动 `osu!stable` 与 `osu!lazer` 客户端功能。

### 关键实现
1. **PP 计算自定义黄彩比滑块与数值输入窗**（`src/utils/pp.ts`, `src/components/PpCalculatorPanel.tsx`）：
   - 修复 `calculateBeatmapPp` 对 `maRatio === 0`（全黄 300）的边界判断（改为 `maRatio >= 0`），并新增 `extractPpScenarioFromFilters`、`isDefaultPpScenario`、`formatPpScenarioShort` 与支持自定义情景的 `getBeatmapsetPpBadge`。
   - 在 `PpCalculatorPanel` 新增独立「自定义黄彩比 (彩300 : 黄300)」控制卡片：连续滑块（`0–20`，步进 `0.1`）、同步数值输入窗（`0–999`，带 `: 1` 后缀与清空回「直算」按钮）、双视角实时换算提示（`彩:黄 X:1 · 黄:彩 1:X · 彩占 XX% · 折算准度`）以及快捷档位（`直算` / `1:1` / `2:1` / `3:1` / `5:1` / `8:1` / `全彩`），同时支持从当前筛选条件同步 `initialScenario`。
2. **Lazer 光谱星数双滑块 `StarRangeSlider`**（`src/components/StarRangeSlider.tsx`, `src/components/FilterPanel.tsx`）：
   - 复刻 `osu!lazer` 选歌顶部光谱条（`0.0★–10.0★+ / ∞`），使用 `getStarSpectrum` 生成固定光谱并用 `clip-path` 突出选中区间，支持指针捕获双柄拖拽（消除重叠死区）、键盘微调、点击左右星数胶囊精准输入与一键复位，拖拽松手即自动触发检索；同步移除「高级筛选」内原有的纯数字星数输入框。
3. **情景化大致 PP 范围筛选（前端浮层 + 后端反推过滤）**（`server/types.ts`, `src/types.ts`, `server/pp.ts`, `server/search.ts`, `server/index.ts`, `src/components/FilterPanel.tsx`, `src/components/BeatmapCard.tsx`, `src/components/BeatmapListRow.tsx`, `src/components/LazerSongSelect.tsx`, `src/components/BeatmapDetailModal.tsx`, `src/components/FastBatchModal.tsx`, `src/App.tsx`）：
   - 在 `SearchFilters` 扩展 `minPp`、`maxPp`、`ppAccuracy`、`ppRate`、`ppMisses`、`ppMaRatio`、`ppClassic`、`ppEz`、`ppNf`、`ppIncludeUnranked`。
   - 新增 `server/pp.ts` 镜像计算逻辑与 `deriveStarBoundsFromPpFilter()`：根据设定情景与 PP 上下界反推出匹配星数范围并集约默认上架状态，在上游 `osu.direct` / `Sayobot` 查询前精准收窄星数与状态区间，再按单难度 `Math.round(pp)` 执行后置精确过滤与高亮标注；不可达条件（如 Mania 准度 `< 80%`）直接短路返回空结果。
   - 在 `FilterPanel` 主栏右侧增加紧凑「大致 PP」范围输入与悬浮「情景」配置浮层（含常用 PP 区间、8 组给定情景预设、自定义准度/倍速/黄彩比/Miss/Mod 与「含未上架谱面」开关），保证在 Lazer 视图下展开浮层不挤压选歌区域；列表卡片 `.chip-pp`、Lazer 难度行及详情计算器自动联动当前筛选情景（卡片徽章继续严守仅 `ranked`/`approved` 显示）。
4. **左侧栏「启动 Stable」「启动 Lazer」与后端进程拉起**（`server/config.ts`, `server/library.ts`, `server/installer.ts`, `server/index.ts`, `src/api.ts`, `src/components/SideRail.tsx`, `src/App.tsx`）：
   - 导出 `detectLazerExePath()` 并在 `LocalLibraryStatus` 增补 `stableExeExists`；新增 `launchGameClient('stable' | 'lazer', cfg)` 与 `POST /api/game/launch` 接口：启动前先调用 `detectRunningClients(true)`，若客户端已在运行则尝试切回前台（避免 `osu!stable` 弹出双开警告），未运行时以客户端目录为 `cwd` 分离启动进程并附带 `error` 事件保护与 `cmd start` 兜底，随后在 `1.5s` / `4s` 自动刷新 SSE 曲库运行状态。
   - 在 `SideRail`「本地曲库」区块下方增设并排极简「启动 Stable」「启动 Lazer」按钮，并收紧侧栏与筛选栏垂直间距以确保 `1280×720` 与 `1040×680` 下无需滚动即可完整点击。

### 验证记录
- **类型检查与打包**：`npm run typecheck` 与 `npm run electron:pack`（`v1.6.0`）全部退出码 `0` 通过，重新生成 `release\win-unpacked\osu-4k-downloader.exe`。
- **隔离后端接口与 PP 筛选验证**（端口 `3728`，隔离临时数据目录）：
  - 验证 `/api/library/status` 包含 `stableExeExists`；`POST /api/game/launch` 非法参数返回 `400`、缺失路径返回 `ok: false` 提示、虚拟 `osu!.exe` 存根正常拉起返回 `ok: true`；
  - 验证不可达 PP 条件（`minPp=300&ppAccuracy=70`）直接短路返回 `0` 条结果；
  - 验证 `GET /api/search?mode=3&keys=4&minPp=300&maxPp=420&ppAccuracy=98&ppRate=1.2&ppMaRatio=3&limit=12` 返回 `12` 套 Ranked 谱面、校验 `14` 个匹配难度 `allMatchValid: true`。
- **多分辨率实时浏览器验收**（`http://127.0.0.1:3728`，`1440×900` / `1280×720` / `1040×680`，`0` 控制台错误）：
  - `1440×900`：验证 `StarRangeSlider`（`3.5★–5.5★` 过滤与重置）、`大致 PP`（`300–450pp` + `黄彩比 3:1`）精准筛选、`BeatmapDetailModal` → `PpCalculatorPanel` 自定义黄彩比输入 `2.5`（`177pp → 160pp`，`折算准度 96.25%`）与滑块双向联动（`2.6:1`）、以及点击「启动 Stable」正确触发 `/api/game/launch` 并弹出设置引导提示。
  - `1280×720` & `1040×680`（针对首轮测试发现的按钮截断与侧栏底部遮挡收紧布局后复测）：`SideRail` 未滚动时「启动 Stable」「启动 Lazer」底边 `511.67px` 均清晰位于底栏上方（`1280×720` 留白 `65.14px`、`1040×680` 留白 `25.14px`）；情景按钮 `NM 98%·3:1` 宽度 `122.66px` 无裁切；Lazer `<main>` `mainDidScroll=false` 且 `.cover-frame` 高度分别为 `115.19px` / `108.80px`。
- **打包产物冒烟与现场清理**：以 `OSU_DL_DATA_DIR=d:\Code\osumapdownloader\data` 在临时端口 `3729` 启动 `release\win-unpacked\osu-4k-downloader.exe`，`GET /api/health` 返回 `{"ok":true,...}`；关闭测试进程并清理临时目录后，`3721`/`3728`/`3729` 端口监听数均为 `0`，用户 `data/config.json` 完整保留。

---

## Session 8 — Lazer 难度平滑动效、列表详情滚动提速、120% 默认字号与快速批量下载/IPv6 加速 (`v1.5.0`)

- **日期**：2026-11-23 ~ 2026-11-24
- **对话 ID**：`eac947b0-cb17-4854-a23b-07c9a2bd0fec`
- **版本**：`v1.4.1` → `v1.5.0`
- **关联提交**：`b9074eb`（含 `v1.4.1`–`v1.5.0` 全量功能与修复代码）

### 本次需求
1. **Lazer 模式初始选中难度行平滑动效**：选择歌曲卡片展开默认难度列表时，首个默认选中难度行应当平滑左移进入选中态，而不是先出现在基准位置再瞬间跳移。
2. **列表模式 + 详情弹窗滚动性能**：修复 `列表`（`list`）视图下点开 `BeatmapDetailModal` 后上下滚动明显卡顿的问题。
3. **默认字号提升至 `120%` 并适配 `ManiaPreviewModal`**：全局默认 `fontScale` 设为 `1.2`（`120%`），并修复 `120%–125%` 缩放下谱面预览弹窗左侧 `播放倍速`（`0.5x–1.5x`）与 `谱面方向`（`跟随皮肤/下落/上升`）按钮重叠或裁切问题。
4. **快速批量下载（「快速批量下载」）与 IPv6 / 导入加速**：新增不依赖封面/试听/详情页的跨页极简批量下载器，按当前搜索筛选条件持续翻页拉取并跳过本地已装曲目直到达到自定义数量（`1–500`）或无新曲目，配合 IPv6/双栈优先、多镜像负载均衡、异步 ZIP EOCD 校验与快速导入实现“高速”批量入库。

### 关键实现
1. **Lazer 难度行 `--diff-x` 平滑入场与选中偏移**（`src/index.css`）：
   - 在 `.lazer-diff-row` 引入 CSS 变量 `--diff-x`（默认 `0px`，`:hover` 为 `-4px`，`[data-active="true"]` 为 `-8px`），并让 `@keyframes lazer-diff-in` 终点直接使用 `translate3d(var(--diff-x, 0px), 0, 0)` 配合 `backwards` 填充，避免入场动画结束后瞬间左跳。
2. **列表视图与详情弹窗滚动合成层优化**（`src/index.css`, `src/components/BeatmapListRow.tsx`, `src/components/BeatmapCard.tsx`, `src/components/BeatmapDetailModal.tsx`, `src/App.tsx`）：
   - 新增 `.song-list-row` 与 `.song-grid-card` 布局/绘制隔离规则（`contain` / `content-visibility: auto`），在自定义背景启用（`html[data-has-bg="true"]`）时移除逐行/弹窗内部多余 `backdrop-filter` 开销，并为 `.modal-surface` 设置 `isolation: isolate` 与独立合成层；对 `BeatmapListRow` / `BeatmapCard` 应用 `React.memo`，为详情滚动容器启用 `overscroll-contain` 与独立合成提示，并用 `useCallback` 稳定回调。
3. **默认 `120%` 字号与 `ManiaPreviewModal` 响应式排版适配**（`src/constants.ts`, `server/config.ts`, `index.html`, `src/App.tsx`, `src/components/OverlayApp.tsx`, `src/components/SettingsModal.tsx`, `src/components/ManiaPreviewModal.tsx`, `src/components/FilterPanel.tsx`, `src/index.css`）：
   - 前后端 `DEFAULT_FONT_SCALE`、`clampFontScale`、`getDefaultConfig().fontScale` 及兜底样式统一升级为 `1.2`（`120%`）。
   - 新增 `.segmented-compact` 与 `.segmented-auto` 分段控件样式，并放宽 `ManiaPreviewModal` 难度下拉框、左侧控制栏与右侧缩略图宽度（使用 `clamp(...)`），使 `播放倍速` 与 `谱面方向` 在 `1280×720` 与 `1040×680` 下均无重叠或溢出。
4. **IPv6/双栈网络引擎、快速安装器与快速批量下载模块**（`server/types.ts`, `src/types.ts`, `server/config.ts`, `server/network.ts`, `server/installer.ts`, `server/fastBatch.ts`, `server/index.ts`, `src/api.ts`, `src/components/FastBatchModal.tsx`, `src/components/SettingsModal.tsx`, `src/components/SideRail.tsx`, `src/App.tsx`）：
   - `server/network.ts` 新增本地全局 IPv6 探测（`detectLocalGlobalIpv6`）、5 分钟 DNS 缓存、`IpFamilyMode`（`auto` / `ipv6_first` / `ipv4_first` / `ipv6_only` / `ipv4_only`）连接池，以及 `FastBatchRouteStrategy` 路由选择，并在 `/api/network/status` 暴露 `hasGlobalIpv6` 与 `ipFamily`。
   - `server/installer.ts` 新增异步 ZIP EOCD 尾校验 `verifyOszFileFast()`、`fastInstallToStable()` 与 `fastStageToLazer()`，减少全量内存解压开销；`server/fastBatch.ts` 实现 `1–12` 并发、跨页补齐目标数 `1–500`、250ms 节流 `fast-batch` SSE 推送、暂停/恢复/停止控制及 15 文件合批 Lazer IPC 导入（`target: 'both'` 时前序安装保持 `moveSource: false`、末步移动清理）。
   - `FastBatchModal` 采用纯文本设计（零 `<img>`、零音频/详情组件），直观呈现筛选标签、数量预设（`10/25/50/100/200`）、IPv6 就绪状态、并发与策略开关以及实时队列状态。
5. **统一 `LN%` 与 `Rice` / `Hybrid` 标签语义消除歧义**（`src/constants.ts`, `src/components/LazerSongSelect.tsx`, `src/components/BeatmapCard.tsx`, `src/components/BeatmapListRow.tsx`, `src/components/BeatmapDetailModal.tsx`）：
   - 原 `getLnCategory(lnRatio)` 将长条占比输出为 `Rice 13%` / `Hybrid 24%`，与 Lazer 属性条的 `LN% 13%` 并存时易造成数值矛盾。现扩展 `LnCategoryInfo`（`label: "LN XX%"`、`styleTag: "单键 Rice" | "综合 Hybrid" | "长条 LN"`、`fullLabel: "Rice · LN XX%" | "Hybrid · LN XX%" | "LN XX%"` 与双占比悬停 `tooltip`）。
   - Lazer 右侧难度行、卡片/列表徽章统一使用 `LN XX%`；Lazer 左侧选中难度头部使用纯粹倾向标签（`单键 Rice` / `综合 Hybrid` / `长条 LN`），与下方 `LN%` 属性条互相印证；`BeatmapDetailModal` 放宽至 `max-w-[960px]` 并收紧表格内边距，确保 `Hybrid · LN XX%` 完整无裁切展示。

### 验证记录
- `npm run typecheck && npm run electron:pack`（`tsc --noEmit` + `tsc -p tsconfig.server.json --noEmit` + `tsc -p tsconfig.electron.json --noEmit` + `vite build` + `electron-builder --win dir`）：全部通过（退出码 `0`），产物输出至 `release\win-unpacked\osu-4k-downloader.exe`。
- **独立快速批量下载 E2E 后端测试**（隔离目录 `scratch\fb-test`，端口 `3729`）：验证 `getDefaultConfig()` 默认 `fontScale=1.2` / `ipFamily=auto`；`/api/network/status` 返回 `hasGlobalIpv6=True`、`ipFamily=auto`；`POST /api/fast-batch/start`（`targetCount: 2, target: 'both', variant: 'novideo', concurrency: 2, ipFamily: 'ipv6_first', routeStrategy: 'auto', skipInstalled: true, stableDropOsz: true, lazerBatchImport: false`）执行至 `state=completed, completedCount=2, failedCount=0`，临时 `stable\Songs` 与 `lazer-import` 各落盘 `2` 个有效 `PK\x03\x04` `.osz` 文件且 `cache\osz` 无残留（随后清理临时目录）。
- **实时浏览器验证**（端口 `3728`，`1280×720` & `1040×680`）：
  - `120%` 字号适配、`ManiaPreviewModal`（`播放倍速` & `谱面方向` 无重叠无裁切）、`FastBatchModal`（`0` 张 `<img>`）、`SettingsModal`（IPv6 + `120%` 恢复默认）、`Lazer` 平滑动效与 `列表` 滚动均验收通过。
  - `getLnCategory` 语义统一复测：`src/` 中 `Rice \$\{|Hybrid \$\{` 仅出现在 `tooltip`（对应正确的 `${riceRatio}%`）；Lazer 左侧头部展示 `单键 Rice` / `综合 Hybrid` / `长条 LN`，`LN%` 属性条与右侧行 `LN XX%`（如 `LN 5%`、`LN 29%`、`LN 41%`、`LN 45%`）完全一致，`1280×720` 与 `1040×680` 下零重叠；`列表` 视图 `24` 行及详情表分别展示 `LN XX%` 与 `Rice · LN XX%` / `Hybrid · LN XX%` / `LN XX%`（`Hybrid · LN 29%` 距表格右缘留白 `25.47px`，`tableFitsContainer = true`），浏览器控制台错误 `0` 条。
- **打包产物冒烟与现场清理**：以 `OSU_DL_DATA_DIR=d:\Code\osumapdownloader\data` 启动 `release\win-unpacked\osu-4k-downloader.exe` 验证 `/api/health` 返回 `ok=True`，关闭测试进程后 `3721` 与 `3728` 端口监听计数归 `0`，用户 `data/config.json` 完整保留。

---

## Session 7 — 瓷器白默认主题、75% 背景透明度、字号缩放、Lazer 交互导航与长标题跑马灯优化 (`v1.4.1`)

- **日期**：2026-11-23
- **版本**：`v1.4.0` → `v1.4.1`

### 本次需求
1. 默认主题改为**瓷器白 (`light`)**，背景默认不透明度改为 **75%**。
2. 左侧栏、设置、详细页等界面部分中文字体偏小偏细，适当放大并加粗，并在设置中增加**自定义字体大小**选项。
3. 左上角已有侧栏收起/展开按钮，移除左侧栏右上角重复的收起按钮。
4. 主界面在 Lazer 模式下仅选歌界面卡片轮盘上下滑动，主界面本身禁止上下滑动，并做好不同窗口大小的适配。
5. 去掉左侧栏、详细页、设置与同步弹窗中的「刷PP」「日常练习」词条与对应场景预设。
6. 添加「回到顶部」及 Lazer 模式下「回到当前选中歌曲」快捷定位按钮。
7. 消除 Lazer 选中展开难度区底部的横向滚动条，并为超长歌名/难度名增加平滑滚动展示（跑马灯）。

### 关键实现
1. **默认瓷器白主题、75% 背景不透明度与 Electron 启动底色同步**（`server/config.ts`, `index.html`, `electron/main.ts`, `src/App.tsx`, `src/components/TitleBar.tsx`, `src/components/OverlayApp.tsx`, `src/index.css`）：
   - 将前后端与无缓存兜底默认主题全部切换为 `'light'`（瓷器白），`electron/main.ts` 按 `config.json` 主题查表设置主窗初始 `backgroundColor`（默认 `#f3f5f9`），避免启动闪烁。
   - `server/config.ts` 中 `customBgOpacity` 默认值改为 `0.75`，上限放开至 `1.0`（`4%–100%`）；同时增强 `light` 主题 `--t-ink-2`/`--t-ink-3` 对比度及 `html[data-has-bg="true"]` 玻璃层底色浓度（`.panel` 82% / `.lazer-set-card` 84%）以保证 75% 高透明背景下的文字可读性。
2. **全站中文字体放大加粗与自定义字号缩放**（`src/main.tsx`, `src/constants.ts`, `server/types.ts`, `server/config.ts`, `src/types.ts`, `src/index.css`, `src/components/SettingsModal.tsx` 及全部 UI 组件）：
   - 新增 `@fontsource/noto-sans-sc/600.css`（SemiBold）并设置全局默认 `font-weight: 500`；将全部组件 `text-[...px]` 迁移为 `rem` 单位并放大加粗左侧栏、设置弹窗、详情页与 PP 计算器等核心中文区域。
   - 新增 `AppConfig.fontScale`（范围 `0.85–1.25`，默认 `1`），在 Tailwind v4 `@theme inline` 中固定 `--spacing: 4px` 实现“字号随 `--ui-font-scale` 缩放、间距保持紧凑”，并在设置弹窗新增实时预览的「界面字体大小」预设按钮（`90%`/`100%`/`110%`/`120%`）与连续滑块。
3. **移除左侧栏重复折叠按钮与「刷PP」/「日常练习」词条**（`src/constants.ts`, `src/components/SideRail.tsx`, `src/components/BeatmapDetailModal.tsx`, `src/components/SettingsModal.tsx`, `src/components/LibrarySyncModal.tsx`, `src/components/BeatmapCard.tsx`, `src/components/BeatmapListRow.tsx`, `src/components/LazerSongSelect.tsx`）：
   - 移除侧栏右上角冗余的 `PanelLeftClose` 按钮，保留标题栏左上角唯一折叠入口。
   - 移除 `WORKFLOW_PRESETS` 中 `lazer-pp` 与 `stable-practice` 预设以及 `TargetMeta.sub` 副标题，将双客户端按钮与说明统一简化为纯粹的 `Lazer` / `Stable` / `双端同步`。
4. **Lazer 主界面防滚动、左侧展板窄高防塌与多分辨率窗口适配**（`src/App.tsx`, `src/components/FilterPanel.tsx`, `src/components/LazerSongSelect.tsx`, `src/components/AudioPlayerBar.tsx`）：
   - `viewMode === 'lazer'` 时 `<main>` 与选歌舞台使用视口锁定弹性列布局（`overflow-hidden`、`min-h-0 flex-1`），切回 Lazer 自动归零 `main.scrollTop`；展开「高级筛选」改为顶部悬浮毛玻璃浮层；左侧展板 `.panel` 与 `.cover-frame` 显式增加 `shrink-0` 并以 `mt-auto` 替代 `justify-between`，避免矮窗口筛选栏展开时封面高度坍塌为 `0`；Lazer 封面高度（`clamp(96px, 16vh, 156px)`）、左右分栏断点、窄屏轮盘弧度振幅与 `.lazer-diff-row` 次要信息响应不同窗口尺寸。
5. **消除 Lazer 难度区横向滚动条与 `<MarqueeText>` 超长歌名跑马灯**（`src/components/MarqueeText.tsx`, `src/index.css`, `src/components/LazerSongSelect.tsx`, `src/components/AudioPlayerBar.tsx`, `src/components/BeatmapCard.tsx`, `src/components/BeatmapListRow.tsx`）：
   - 难度展开滚动列表补充 `overflow-x-hidden` 与左内边距 `pl-2.5`，并将 `.lazer-diff-enter` 填充模式改为 `backwards`，彻底消除鼠标悬停/选中左移 `-8px` 引起的底部横向滚动条与左框裁切。
   - 新增基于模块级单例 `ResizeObserver` 的 `<MarqueeText>` 组件：仅当单行文本实际溢出容器时才激活 `marquee-ping-pong` 往返平滑滚动与 `14px` 右缘渐隐（支持 `always` 与 `group-hover` 两种模式，且遵守 `prefers-reduced-motion`），并避免使用 `flex-1` 挤跑相邻的旋转 `<Disc3>` 与 LN 徽章。
6. **「回到顶部」与 Lazer「回到选中 ↑/↓」悬浮定位**（`src/App.tsx`, `src/components/LazerSongSelect.tsx`）：
   - 卡片/列表视图监测 `main.scrollTop > 280` 在右下角弹出悬浮「回到顶部」按钮（自动上移避让底部 `AudioPlayerBar`）。
   - Lazer 轮盘在既有 `updateArcPositions` rAF 测量阶段一并计算当前选中卡片是否滑出上下视口及 `scrollTop > 180`，仅在状态翻转时更新浮钮显示（保持滚动过程零多余重渲染），点击「回到选中 ↑/↓」平滑居中滚动回当前激活歌曲。

### 验证记录
- **静态扫描、类型检查与打包**：`src/` 正则检查 `刷PP|日常练习|Stable · 日常|Lazer · 刷PP|lazer-pp|stable-practice` 返回 `0` 匹配；`npm run typecheck` 与 `npm run electron:pack` 均退出码 `0` 通过；`release\win-unpacked\osu-4k-downloader.exe` 已更新。
- **浏览器实机全面验收**（`http://127.0.0.1:3721`，控制台错误 `0`，HTTP `>=400` 错误 `0`）：
  - 确认全站可见文案、`SideRail` 4 项预设、`设置`、`双端曲库比对同步`与`完整详情`中已无任何「刷PP」「日常练习」词条；
  - 实测多套含多难度与超长歌名的谱面在 `1280×720` 与 `1040×680` 下：展开难度列表所有 `.lazer-diff-row` 均严密位于容器左右边界内（`1040×680` 下 `rowWidth = 279.67px`，`containerWidth = 293.67px`，`leftOk: true, rightOk: true`）；超长歌名/难度名自动触发 `.marquee-viewport[data-overflowing="true"].marquee-run`（`1280×720` 下 `5` 处、`1040×680` 下 `16` 处）且不挤破容器或遮挡 `<Disc3>`；
  - 实测 Lazer 选中第 0 首并下滚 `1400px` 同时显示「回到选中 ↑」与「回到顶部」，打开 `AudioPlayerBar` 后悬浮按钮底边 `y = 629.33`、试听条顶边 `y = 649.17`，留白 `19.83px` 零遮挡；点击「回到选中 ↑」平滑滚回卡片 0 并隐藏按钮；选中第 12 首回顶后显示「回到选中 ↓」，点击定位并再点击「回到顶部」精准归零（`deltaY = 0`）；切换`卡片`视图下滚 `900px` 点击「回到顶部」同样精准归零；
  - 针对初版验收发现的 `1280×720` / `1040×680` 筛选栏展开时 Lazer 左侧 `.cover-frame` 弹性坍塌至 `0px` 问题，补充 `shrink-0` 与 `mt-auto` 后复检通过：`.cover-frame` 在 `1280×720`（`115.20px`）与 `1040×680`（`108.79px`）均完整展示、`试听预览` 可直接点击且左侧栏独立内部滚动，主视口始终锁定 `1040×680` 不产生外层滚动。
- **打包产物冒烟与现场清理**：以 `OSU_DL_DATA_DIR=d:\Code\osumapdownloader\data` 启动 `release\win-unpacked\osu-4k-downloader.exe` 验证 `GET /api/health` 返回 `200 {"ok":true,...}`，关闭后确认 `3721` 端口 `Listen` 监听数为 `0`，用户 `data/config.json` 完整保留。

---

## Session 6 — Impeccable 风格重构、全窗动态封面背景配色、8 主题与 Lazer 离线字体体系 (`v1.4.0`)

- **日期**：2026-11-23
- **对话 ID**：`47592ae1-76a6-4271-857c-db1635c92580`
- **版本**：`v1.3.1` → `v1.4.0`
- **关联提交**：
  - 核心功能：`8dee501` (`feat(ui,theme): add collapsible impeccable sidebar/filter, dynamic cover backdrop & accent, 8 themes, and lazer fonts (v1.4.0)`)

### 本次目标
1. 基于先前的多套设计原型评估（原型保留于本地忽略目录 `ui-prototypes/`），采纳 `pbakaus/impeccable` 克制美学风格重构左侧边栏（并支持收起/展开）与底部试听浮窗。
2. 将默认呈现模式切换为 `lazer`，在 Lazer 选中歌曲后以高透明度封面铺满整个桌面窗口背景，并根据背景主色调自动计算主题强调色。
3. 在设置中补齐自定义背景图、背景图透明度、随选中歌曲切换背景开关、主题颜色随背景主色调开关，以及更多主题与自定义强调色。
4. 顶部搜索筛选栏支持收起与展开；左上角更名为 `OSU!Downloader!` 并重绘黑白粗线条简约图标；全部中英文及数字切换为 osu!lazer 风格离线字体。

### 关键实现
1. **Lazer 风格离线字体与品牌标识重塑**（`package.json`, `src/main.tsx`, `src/index.css`, `src/components/TitleBar.tsx`, `index.html`, `electron/main.ts`）：
   - 在 `devDependencies` 安装 `@fontsource/quicksand`、`@fontsource/outfit`、`@fontsource/exo-2`、`@fontsource/noto-sans-sc`（由 Vite 按子集打包进 `dist/assets/`），配置 `--font-display` / `--font-sans` / `--font-stat` / `--font-mono`。
   - `TitleBar.tsx` 将 `LaneEmblem` 替换为 `strokeWidth="2.3"` 的单色高对比圆环下载极简图标，主窗与托盘更名为 `OSU!Downloader!`。
2. **`pbakaus/impeccable` 左侧栏、底部试听浮窗与双面板收起**（`src/components/SideRail.tsx`, `src/components/AudioPlayerBar.tsx`, `src/components/FilterPanel.tsx`, `src/App.tsx`）：
   - `SideRail.tsx` 去掉嵌套卡片边框与霓虹阴影，采用机械感三段式目标胶囊、下划线式变体切换、`5px` 强调色圆点预设列表与单线曲库摘要，并支持标题栏及侧栏顶部折叠（`osu4k-sidebar-collapsed`）。
   - `AudioPlayerBar.tsx` 改为悬浮胶囊条（`sm:rounded-full`、圆形封面、`2px` `.impeccable-range` 滑轨），随左侧栏折叠态动态调整左侧偏移。
   - `FilterPanel.tsx` 新增「收起 / 展开筛选」（`osu4k-filter-collapsed`），折叠后保留单行搜索框与当前筛选摘要胶囊。
3. **全窗封面背景、主色调提取与 8 主题/自定义配置系统**（`server/types.ts`, `server/config.ts`, `server/index.ts`, `src/types.ts`, `src/api.ts`, `src/constants.ts`, `src/utils/themeColor.ts`, `src/components/SettingsModal.tsx`, `src/components/LazerSongSelect.tsx`, `src/components/OverlayApp.tsx`）：
   - `server/config.ts` 将默认 `viewMode` 改为 `'lazer'`，扩展 `ThemeId` 至 8 套主题（`dark`/`stone`/`midnight`/`forest` 与 `light`/`paper`/`latte`/`sakura`），新增 `customBgImage`、`customBgOpacity`（默认 `0.22`，范围 `0.04–0.75`）、`dynamicBgFromSong`（默认 `true`）、`dynamicThemeFromBg`（默认 `true`）和 `accentColor`。
   - `server/index.ts` 将 JSON 请求体上限升至 `20mb`，新增 `GET /api/media/custom-bg`、`POST /api/config/background`（支持本地路径复制、DataURL 上传与 HTTP 链接）和 `DELETE /api/config/background`。
   - `src/utils/themeColor.ts` 实现 `extractDominantColor()`（48×27 Canvas 24-bin 色相直方图提取与缓存）和 `deriveAccentVariables()` / `applyAccentVariables()`，随封面或壁纸动态刷新 `--t-osu` / `--t-lazer` / `--pp-*` / `--t-glow-*` 并保证暗/浅色主题可读对比度；`LazerSongSelect.tsx` 通过 `onActiveBeatmapsetChange` 向上同步当前选中曲目并在 `hasGlobalBg` 时隐藏内层重复模糊封面。

### 验证记录
- **类型检查与打包**：`npm run typecheck` 与 `npm run electron:pack`（`v1.4.0`）均退出码 `0` 通过，重新输出 `release\win-unpacked\osu-4k-downloader.exe`（`249,978,368` 字节）。
- **浏览器实机视觉与交互验收**（`1440×900` 主界面 + `460×700` 浮窗，控制台错误 `0`，HTTP `>=400` 失败 `0`）：
  - 确认左上角展示 `OSU!Downloader!` 与单色粗线条圆环图标，字体链加载 `Quicksand` / `Exo 2` / `Noto Sans SC`；
  - 默认以 `Lazer` 视图打开，`<html data-has-bg="true">` 生效；从首曲切换至第 2 曲后全窗背景 `<img>` 由 `/api/media/cover/2591669` 切换为 `/api/media/cover/2581294`，`--t-osu` 自动由 `#ae8037` 更新为 `#ae8237`；
  - 验证桌面左侧栏收起（宽度 `0`）与展开（恢复 `232px`）、顶部筛选栏收起/展开、底部 Impeccable 胶囊试听条打开与关闭、设置弹窗 8 主题 / 10 强调色预设 / 取色器 / 自定义壁纸与透明度实时预览及「取消」不覆盖用户配置，以及 `/?mode=overlay` 浮窗正常加载；
  - 实测期间完整保留用户 `data/config.json`（`theme: "latte"`, `viewMode: "lazer"`, `D:\OSU`, `6174` 代理）。
- **打包产物冒烟与现场清理**：以 `OSU_DL_DATA_DIR=d:\Code\osumapdownloader\data` 启动 `release\win-unpacked\osu-4k-downloader.exe` 验证 `GET /api/health` 返回 `200` (`{"ok":true}`)；退出后确认 `3721` 端口 `Listen` 监听数为 `0`。

---

## Session 5 — 浮窗 Acrylic 真模糊、极简扁平按钮与 Mania 16:9 皮肤/长条/光效精准还原 (`v1.3.1`)

- **日期**：2026-11-23
- **对话 ID**：`2ed8f60e-361b-469c-8008-4e0784a0cd84`
- **版本**：`v1.3.0` → `v1.3.1`

### 本次问题与根因
1. **浮窗仅透明不模糊**：`electron/main.ts` 同时启用 `frame: false` 与 `win.setOpacity()`，在 Windows 11 下触发 `WS_EX_LAYERED` 导致 DWM `backgroundMaterial: 'acrylic'` 失效。
2. **按钮立体渐变感偏重**：`src/index.css` 的 `.btn-primary` / `.btn-lazer` / `.btn-stable` / `.btn-both` 与卡片试听按钮存在线性渐变、顶部白色高光与彩色外阴影，需统一改为现代极简扁平化纯色风格。
3. **部分无本地完整音频谱面预览锁死 10 秒**：`server/preview.ts` 在缺少本地完整音频时回落到官网 10s 试听片段，导致 `<audio>` `duration ≈ 10s` 强制拉回软件时钟。
4. **音符越过判定线仍残留**：需要让普通单键与长条按时间判定立即从舞台消失，不再绘制越线残留。
5. **球皮与雪皮（`[雪] Project CANTARELLA`）长条几何异常**：球皮未把长条身体精确截停在球头/尾圆心赤道处导致下部露出多余尾巴；CANTARELLA 省略 `NoteBodyStyle` 与 `NoteImage#T`，导致平铺与缺少头图镜像尾部失败。
6. **画布比例、480p/768p 虚拟坐标、1.50x `stage-bottom` 比例与暂停冻结的 60 FPS 动图**：预览舞台需固定 **16:9**，按 `480p` 轨道逻辑 + `768p`/`1536p (@2x)` 纹理坐标系排版；经过 1.25x/1.40x/1.50x/1.60x 四档对比实测选定 `1.50x` 作为 `stage-bottom` 放大倍率（不拉伸最上层绘制，`36f-2` 210 帧 `2000×960 @2x` 人物占舞台高 ~94% 且双侧完整不裁边）；`stage-bottom` 强制以 `60 FPS` 播放并在暂停时使用独立 1x 播放时钟立即定格。
7. **真实打击光效缺失**：需移除本地皮肤假渐变并按 skin.ini 与教程实现 `mania-stage-light`（`ColourLight#` 乘法着色）、`lightingN`（点击/松手触发）与 `lightingL`（长按期间循环）加法混合帧动画。

### 关键改动
1. **Windows 11 DWM Acrylic 真毛玻璃与动态底色透明度**（`electron/main.ts`, `electron/preload.cjs`, `src/electron.d.ts`, `src/components/OverlayApp.tsx`, `src/index.css`）：
   - 浮窗改用 `titleBarStyle: 'hidden'` + `titleBarOverlay: false` + `autoHideMenuBar: true`（移除 `frame: false` 与全部 `win.setOpacity()` 调用），保留 `backgroundMaterial: 'acrylic'` 与 `roundedCorners: true`，并新增 `overlay:setNativeTheme` IPC 同步 `nativeTheme.themeSource`。
   - `OverlayApp.tsx` 透明度滑块通过 CSS 变量 `--mac-tint-alpha`（范围 `0.16–0.84`）实时调节三主题 `.mac-glass-shell` 半透明蒙版深度，Electron 端铺满全窗无外边距冲突。
2. **极简扁平化按钮统一改造**（`src/index.css`, `src/components/FilterPanel.tsx`, `src/components/BeatmapCard.tsx`, `src/components/BeatmapListRow.tsx`, `src/components/LazerSongSelect.tsx`, `src/components/OverlayApp.tsx`, `src/components/ManiaPreviewModal.tsx`）：
   - 将 `.btn*` 改为纯色扁平填充（`var(--t-osu)` / `var(--t-lazer)` / `var(--t-stable)` / 纯混合色）、悬停仅轻微压暗纯色与边框变化，全部移除顶部 `inset` 高光、线性渐变与外扩霓虹阴影，并同步清理各组件试听/弹窗按钮上的渐变与重阴影。
3. **无完整音频静音时间轴模式**（`server/preview.ts`, `server/types.ts`, `src/types.ts`, `src/components/ManiaPreviewModal.tsx`）：
   - 新增 `ParsedManiaChart.hasFullAudio` 并在 `servePreviewAudio()` 移除 10s 官网片段回落；无完整音频时返回 `audioUrl: null` 且 `/audio/:index` 返回 `404`，前端自动以静音软件时钟完整播放全曲并在顶栏显示 `静音时间轴 · 16:9` 徽章。
4. **皮肤解析器与 16:9 Mania 引擎精准还原**（`server/skins.ts`, `src/utils/maniaEngine.ts`, `src/components/ManiaPreviewModal.tsx`）：
   - `server/skins.ts` 新增 `[General] AnimationFramerate`（缺省默认调整为 `60`，内置皮肤亦默认 `60 FPS`）、`[Mania] LightFramePerSecond`、`LightingNWidth`/`LightingLWidth`、`_blank` 置空、最多 600 帧的 `stageBottom`/`stageLight`/`lightingN`/`lightingL`/`noteBodies` 帧序列扫描，以及省略 `NoteBodyStyle` 时对非 PerCy 皮肤默认 `0 (Stretch)`、保留缺失 `NoteImage#T` 为 `null` 交由前端执行头图垂直翻转。
   - `src/utils/maniaEngine.ts` 新增 `SkinAnimator`（针对 >32 帧大图如 `36f-2` 210 帧采用 240 帧 `ImageBitmap` 完整 LRU 流式缓存、`maxConcurrent = 8`、`960px` 宽下采样与 36 帧前瞻解码队列，`dispose()` 释放显存）；采用严格 16:9 画布（`ResizeObserver` 等比锁定）、`480p` 列宽与 `768p`/`1536p` 纹理缩放；单键过判定线与长条过尾瞬间消失；LN 身体截停在头尾中心赤道并支持 `flippedHead` 尾部回退（CANTARELLA）与 `<=2px` 隐藏尾（36f-2 PerCy）；真实 `stageLight` / `lightingN` / `lightingL` 渲染；`stageBottom` 以 `1.50x` 倍率按 `BottomCentre` 不拉伸绘制在最上层并强制 `60 FPS`（覆盖 `skin.ini` 30 FPS）。
   - `ManiaPreviewModal.tsx` 新增仅在播放态以 `1x` 速率递增的独立动画时钟 `animElapsedMsRef`，暂停即瞬间定格当前帧且不受谱面倍速或进度拖拽影响。

### 验证记录
- **构建与打包**：`npm run typecheck` 与 `npm run electron:pack` 均退出码 `0` 通过，重新生成 `release\win-unpacked\osu-4k-downloader.exe`。
- **后端实机断言**：
  - `36f-2` 解析返回 `animationFramerate: 30`、`stageBottom.frames.length === 210`、`noteBodyStyle: 1`、`noteTails[0].height === 1`；builtin 默认返回 `60 FPS`；
  - `-  ! [雪] Project CANTARELLA` 解析返回 `noteBodyStyle: 0`、`noteTails[0] === null`；
  - `O2Jam UUltimate` 解析返回 `lightingN.frames.length === 12`、`lightingL.frames.length === 8`、`stageLight.width === 128`、`lightFramePerSecond: 24`；
  - 无本地完整音频 Lazer 谱面 `#688459` (`Debug Dance`, `lazer_files`) 返回 `hasFullAudio: false, audioUrl: null`（`/audio/0` 返回 `404`）；Stable 本地谱面 `#1003217` 返回 `hasFullAudio: true`。
- **浏览器真机验证**（`1440×900` 主界面/预览 + `460×700` 浮窗，控制台错误 `0`，网络 >=400 错误 `0`）：
  - 确认搜索与下载按钮均为纯色扁平风格；
  - `#688459` `[4K] VERMILION` 预览呈现严格 `16:9` 画布（实测 `944×530`，比值 `1.781`）、`静音时间轴 · 16:9` 徽章，从 `0:24.9` 播放 2.5 秒顺利推进至 `0:27.8`（突破 10s 限制）；
  - 逐一截图核验：`36f-2` 在 `1.50x` 倍率下左右兔耳少女完整无裁切、60 FPS 动画播放中像素持续更新（500ms `canvasDiff=2631`）、暂停前（700ms 间隔 `canvasDiff=0`）与暂停后（600ms 间隔 `canvasDiff=0`）均完全定格；`CANTARELLA` 长条头尾胶囊衔接平整；`O2Jam UUltimate` 在击打长条/单键时呈现真实 `mania-stage-light` 列光效与 `lightingL`/`lightingN` 加法光束；
  - 浮窗 `?mode=overlay` 调节透明度滑块至 `71%` 后 `--mac-tint-alpha` 动态由 `0.749` 更新至 `0.402`。
- **Electron 打包产物冒烟与现场清理**：以 `OSU_DL_DATA_DIR=d:\Code\osumapdownloader\data` 启动 `osu-4k-downloader.exe` 验证 `/api/health` 返回 `200`，关闭后确认 `3721` 端口无 `Listen` 监听，`data/config.json` 与用户偏好完整保留。

---

## Session 4 — Mania 谱面预览器、PerCy 皮肤无损裁切与 macOS 磨砂游戏内浮窗 (`v1.3.0`)

- **日期**：2026-11-23
- **对话 ID**：`2ed8f60e-361b-469c-8008-4e0784a0cd84`
- **版本**：`v1.2.0` → `v1.3.0`

### 本次目标
1. 新增本地下载后可立即演示的 **osu!mania 谱面预览器**：支持拖动进度条、暂停/继续、流速控制、谱面下落/上升、本地/内置皮肤选择、右侧可上下滑动缩略图。
2. 新增 **macOS 风格毛玻璃浮窗模式**：支持在游戏运行时呼出、搜索下载并直接自动在运行中的 Stable / Lazer 客户端中导入加载。

### 关键实现与技术方案
1. **Mania `.osu` 解析与皮肤引擎**（`server/preview.ts`, `server/skins.ts`, `src/utils/maniaEngine.ts`, `src/components/ManiaPreviewModal.tsx`）：
   - 对齐 osu!stable 480p 坐标与流速公式 `scrollTimeMs = (13720 / speed) * (hitPosition / 480)`，并精确还原 **Red Line BPM + Green Line SV 乘积**（保证 Dan 练习包等变速整合图流速一致）、`NoteBodyStyle` (`0` Stretch / `1` CascadeFromTop / `2` CascadeFromBottom)、`KeysUnderNotes`、`UpsideDown` 与 `WidthForNoteHeightScale`。
   - **PerCy 超长 LN 纹理无损裁切**：针对本机激活皮肤 `36f-2` 等采用的 `150×38039` 索引色（`colorType=3` + `tRNS`）PerCy LN 贴图，在 `server/skins.ts` 实现零依赖 `cropPngTopRows(buf, 2048)`，按行切片解压后的前 2048 行扫描线并保留 `PLTE`/`tRNS`、重算 `IHDR` 与 `CRC32`（配合 LRU 缓存），完美保留 PerCy 尾端透明裁切间隔且避免浏览器 GPU 超限纹理黑块。
   - **音频 Range 断点续播 & 本地缓存**：`server/preview.ts` 支持 Stable `Songs` 目录、`.osz` 压缩包（含 `data/cache/osz` 自动预览缓存）及 Lazer `files/` 哈希库，为磁盘文件与 ZIP 内音频均实现完整 `HTTP 206 Partial Content` 分片响应。
   - **右侧上下滑动缩略图**：采用虚拟总高度滚动容器 + Sticky DPR `<canvas>` 视口裁剪绘制，支持 `1x/2x/4x` 缩放、自动跟随/手动脱离与「回到当前」、点击/拖拽任意位置跳转进度；底部进度条集成 120 柱 NPS 密度直方图。
2. **macOS 毛玻璃浮窗与双端实时加载**（`electron/main.ts`, `electron/preload.cjs`, `src/components/OverlayApp.tsx`, `src/index.css`, `server/installer.ts`, `server/downloader.ts`）：
   - 在 Electron 45 中创建独立置顶浮窗（`frame: false`, `titleBarStyle: 'hidden'`, `backgroundColor: '#00000000'`, `backgroundMaterial: 'acrylic'`, `roundedCorners: true`, `setAlwaysOnTop(true, 'screen-saver')`），配合全局热键（默认 `Alt+Shift+O`，可在设置中切换）与系统托盘菜单随时唤出。
   - `OverlayApp.tsx` 采用适配三主题的 macOS Vibrancy 磨砂样式（`.mac-glass-shell` + 红黄绿红绿灯控制：隐藏 / 折叠 64px 极简搜索条 / 展开主窗口）、透明度实时调节、置顶切换、实时游戏进程状态指示、Spotlight 搜索下载与再次导入。
   - `server/installer.ts` 扩展 `installToStable()` 与 `loadBeatmapIntoRunningGame()`：检测到 `osu!stable` 运行且开启选项时，将 `.osz` 复制到临时隔离文件后直接拉起 `osu!.exe [stagingPath]` 触发热导入加载（不破坏预览缓存原文件）；`osu!lazer` 保持单实例 IPC 导入。
3. **分组下拉框修复**（`src/components/SelectField.tsx`）：
   - 修复 `<optgroup>` 嵌套时首组未命中即提前返回 `firstLabel` 导致后续分组选项标签不刷新的 Bug，并在 `ManiaPreviewModal` 加上 `select-none` 防止拖拽进度条/缩略图误选文字。

### 验证记录
- `npm run typecheck` 与 `npm run electron:pack`（`v1.3.0`）均退出码 `0` 通过，更新 `release\win-unpacked\osu-4k-downloader.exe`。
- **后端 API 实机验收**：`/api/skins` 返回 32 套皮肤（29 本地 + 3 内置，`activeStableSkin: '36f-2'`, `stableManiaSpeed: 31`）；`/api/skins/36f-2/asset?file=Mania%2FN%2FL.png` 返回合法 `150×2048` 索引色 PNG（`tRNS` 完整）；`/api/preview/beatmapset/1079991/chart/0` 正确解析 1355 notes；`/audio/0` 返回 `206 Partial Content`。
- **浏览器实机验收**（主界面 `1440×900` + 浮窗 `/?mode=overlay` `460×700`）：控制台错误 `0`、HTTP >=400 错误 `0`；完整实测 `ManiaPreviewModal` 皮肤切换（`36f-2` / 内置圆珠 / `otya`）标签与渲染同步、播放/暂停、流速滑块、进度条拖拽、右侧缩略图滚轮与「回到当前」及点击跳转、三主题切换，以及浮窗红黄绿灯折叠/展开、透明度滑块与搜索。
- **Electron 实机冒烟**：以 `OSU_DL_DATA_DIR=d:\Code\osumapdownloader\data` 启动打包产物 `osu-4k-downloader.exe`，`/api/health` 返回 `200`，关闭后确认 `3721` 端口已完全释放且 `data/config.json` 用户路径/代理配置完整保留。

---

## Session 3 — 全视图滚底自动加载、Lazer 动效丝滑优化与 Ranked PP 情景计算器 (`v1.2.0`)

- **日期**：2026-11-22
- **对话 ID**：`48daf769-ce1d-4a38-983b-ef1945e9fd0c`（第二轮迭代）
- **版本**：`v1.1.0` → `v1.2.0`
- **关联提交**：
  - 核心功能：`3b0a44b` (`feat(ui): add infinite auto-load, silky lazer carousel optimization, and ranked PP calculator (v1.2.0)`)
  - 文档更新：本次提交（紧随 `3b0a44b` 之后）

### 本次目标
1. 无论当前使用哪种呈现形式（`卡片` / `列表` / `Lazer`），翻到列表底部自动加载更多谱面。
2. 解决 Lazer 模式下点击/切换卡片时的卡顿，使动效更丝滑。
3. 为 Ranked（及 Approved）谱面对应星数难度展示大致 PP，并提供可模拟不同情景的 PP 计算器。

### 关键实现与性能优化分析
1. **全视图滚底自动加载更多**（`src/App.tsx`, `src/components/LazerSongSelect.tsx`）：
   - 在 `卡片`/`列表` 模式中以 `<main>` 作为 `IntersectionObserver` 的 `root`（`rootMargin: '300px 0px'`），在 `Lazer` 模式中以右侧轮盘滚动容器 `carouselRef` 作为 `root`（`rootMargin: '260px 0px'`），并在键盘 `ArrowDown`/`KeyS` 翻到距末尾 3 项内时主动预取。
   - 新增 `loadingMoreRef` 并发锁、`searchEpochRef` 竞态丢弃令牌与 `!searchError` 熔断保护，防止重复请求与错误死循环；底部保留加载状态提示、失败手动重试及「已加载全部」提示。
2. **Lazer 动效卡顿根因与丝滑优化**（`src/index.css`, `src/components/LazerSongSelect.tsx`）：
   - **根因**：此前切换卡片时触发全量槽位重渲染、每张卡片叠加 `backdrop-blur` 合成开销、背景大图 `blur-2xl` 反复重建 DOM，且隐藏的 CSS Grid 手风琴在每次重排时参与布局与弧线测量，加之 `.lazer-slot` 同时混用 rAF 弧线位移与 CSS `transition`。
   - **修复**：
     - 解耦 `.lazer-slot`（纯 rAF 弧线 `--arc-x` / `--arc-opacity`，`contain: layout style`，无 transition）与 `.lazer-slot-inner`（负责 `-20px` 选中弹出 / `-8px` 悬停滑移）；
     - 批量先读（`offsetTop`/`offsetHeight`）后写、仅更新视口上下 `260px` 缓冲内且数值有变化的槽位；
     - 改为仅对当前激活项挂载交错入场（`.lazer-diff-enter`）的难度扇出列表，配合 `React.memo` 封装 `LazerCarouselSlot` 与 `useMemo` 预排序 `sortedDiffsMap`，切换曲目仅重绘新旧两张卡；
     - 改用双缓冲 `<img>`（`blur-lg` + `loadedBgUrlsRef` 缓存秒切）并移除轮盘卡片内嵌套 `backdrop-blur`。
3. **Ranked 谱面大致 PP 展示与情景计算器**（`src/utils/pp.ts`, `src/components/PpCalculatorPanel.tsx`, `src/components/BeatmapDetailModal.tsx`, `BeatmapCard.tsx`, `BeatmapListRow.tsx`, `LazerSongSelect.tsx`）：
   - 基于 `ppy/osu` 官方 `osu!mania` 准度制公式实现 `calculateBeatmapPp()`（包含 `8.0 * max(SR-0.15, 0.05)^2.2 * max(0, 5*acc-4) * (1 + 0.1*min(1, hits/1500)) * 0.8 * modMultiplier`，以及对 `全部模式` 下非 Mania 谱面的参考估算）。
   - 所有视图的 `ranked`/`approved` 谱面展示可点击的 `~XXXpp`（`.chip-pp`）徽章（未上架图保持不展示官方 PP，避免误导）；Lazer 左侧面板内置 `HT / NM / DT` 快速切换 `PP 速览`；详情弹窗难度表增加 `大致 PP (98%/SS)` 列，下方内嵌支持准度滑块/预设、失误数、倍速（HT~DT 0.5x–2.0x 等效 SR/BPM 估算）、`Classic/EZ/NF` Mod、Mania `320:300 (MA 比)` 与「模拟上架计算」开关的完整交互式 `PpCalculatorPanel`。

### 验证记录
- `npm run typecheck` 与 `npm run electron:pack` 均退出码 `0` 通过，更新 `release\win-unpacked\osu-4k-downloader.exe`。
- 在 `1440×900` 实机浏览器验收（控制台错误 `0`、未捕获异常 `0`）：
  - **自动加载**：`卡片` 滚底自动从 `24` 增至 `72`；切至 `列表` 滚底自动增至 `96`；切至 `Lazer` 轮盘滚底自动增至 `120`。
  - **Lazer DOM 与动效**：快速切换 5 张卡片，DOM 内始终仅 `1` 个激活槽位渲染 `.lazer-diff-row`（非激活槽位为 `0`），滚动时 `--arc-x` 实时平滑变化。
  - **PP 计算与三主题**：Ranked 谱面在三视图均正确显示 `.chip-pp` 而 Qualified/Loved 卡片不显示；在 `#2214615 Kiss Me Again (Nightcore Mix)` 实测 Lazer `HT/NM/DT` 速览与计算器弹窗切换难度、95%/SS、Miss、DT 1.5x、`Classic`/`EZ`/`NF` 与 `3:1` MA 比实时联动正常，三主题（曜石黑/瓷器白/浅咖啡）对比度清晰无遮挡。
  - **详情表星数折行修复**：针对 `BeatmapDetailModal` 新增 `大致 PP` 列后 `星数` 胶囊内 `★` 与数字折行的问题，为星数单元格及胶囊（含 `BeatmapCard` / `BeatmapListRow` / `LazerSongSelect`）统一加上 `whitespace-nowrap shrink-0 leading-none` 并将难度名列限宽为 `max-w-[190px]`；实机复检 `#2585097 (Rift (Cut Ver.))` 6 难度与 `#2214615` 4 难度均单行整齐显示（`22px` 高度，无横向滚动条），控制台错误 `0`。

---

## Session 2 — 多形态 Song 选歌界面（含 Lazer 轮盘动效）、运行日志与交接体系

- **日期**：2026-11-22
- **对话 ID**：`48daf769-ce1d-4a38-983b-ef1945e9fd0c`
- **版本**：`v1.0.0` → `v1.1.0`
- **关联提交**：
  - 基线快照：`65f7129` (`feat: initial osu!mania 4K dual-client Electron downloader (v1.0.0)`)
  - 核心功能：`341a4ad` (`feat(ui,server): add grid/list/lazer song views with curved carousel and runtime logging`)
  - 文档与日志：本次提交（紧随 `341a4ad` 之后）

### 本次目标
1. 实现 Song 选项卡多种呈现形式，新增仿 **osu!lazer** 选歌界面布局、弧形轮盘与动态效果。
2. 补齐项目运行日志、Git 仓库初始化与提交规范、面向新 AI 的 `AGENT.md` 与面向用户的 `README.md` / `CHANGELOG.md` / `docs/DEVLOG.md`。

### 关键实现
- **后端配置与结构化日志**：
  - 在 `server/types.ts` 与 `src/types.ts` 新增 `SongViewMode = 'grid' | 'list' | 'lazer'` 及 `AppConfig.viewMode`；在 `server/config.ts` 新增 `LOGS_DIR` (`data/logs`) 与 `normalizeViewMode()` 校验。
  - 新建 `server/logger.ts`：向控制台和 `data/logs/server.log` 写入带 ISO 时间戳与作用域的日志，文件达到 2 MB 自动轮转至 `server.log.1`。
  - 在 `server/index.ts`、`server/network.ts`、`server/downloader.ts` 接入关键生命周期日志，新增 `GET /api/logs?lines=120` 接口。
- **三视图呈现与 Lazer 选歌动效**：
  - `src/constants.ts` 新增 `VIEW_MODE_OPTIONS`（`卡片` / `列表` / `Lazer`）。
  - `src/components/BeatmapListRow.tsx` 实现紧凑列表视图，保留已装四边金色框体、多难度胶囊、统计数字与下载操作。
  - `src/components/LazerSongSelect.tsx` + `src/index.css` 实现 osu!lazer 选歌界面：
    - 右侧弧形轮盘通过 `requestAnimationFrame` 直接向 `[data-lazer-slot]` 写入 `--arc-x` 与 `--arc-opacity`（滚动过程零 React 重渲染），`--active-shift: -20px` 仅在 X 轴平滑合成，彻底规避亚像素悬停闪烁。
    - `clip-path` 仅作用于内部封面层 `.lazer-cover-slant`（包裹于 `.cover-frame` + `-inset-[1px]`），完整保留外层 `.card-installed` 四边金色框体。
    - 手风琴难度面板使用 CSS Grid `grid-template-rows: 0fr -> 1fr` 平滑展开/收起；左侧楔形展示区支持 4 项动画属性条（`SR` / `OD` / `HP` / `LN%`）、物件明细、`自动试听` 开关及键盘快捷键（`↑↓/WS`、`←→`、`Space`、`Enter`，弹窗及输入框聚焦时自动屏蔽）。
  - `src/App.tsx` 接入三视图切换条、按视图定制加载骨架屏与 `localStorage('osu4k-view-mode')` + 后端配置双向同步。

### 验证记录
- **静态检查与打包**：`npm run typecheck`（Web / Server / Electron 三端）与 `npm run electron:pack` 均退出码 `0` 通过，更新产物 `release\win-unpacked\osu-4k-downloader.exe`。
- **实机服务与日志验证**：以 `OSU_DL_DATA_DIR=d:\Code\osumapdownloader\data` 启动 `osu-4k-downloader.exe`，`/api/health` 返回 `200`，`/api/logs?lines=20` 与磁盘 `data/logs/server.log` 均正常记录服务监听、镜像测速（`proxyOpen: true, proxyPort: 6174, recommendedMirror: sayobot-txy`）与配置更新。
- **浏览器 1440×900 全功能实机验收**：
  - 控制台错误 `0`、未捕获异常 `0`、请求失败 `0`。
  - 验证 `卡片`、`列表`、`Lazer` 切换与 `Lazer` 模式下切歌、展开手风琴、切换难度更新左侧属性数值；滚动轮盘实测 `--arc-x` 曲线顶点由上移至中间槽位（`0px`）。
  - 搜索 `nekodex`，确认双端已装谱面 `circles!` 在 `Lazer`、`列表`、`卡片` 三视图及 `曜石黑`、`瓷器白`、`浅咖啡` 三主题下均清晰渲染四边金色框体与金色已装徽章。
  - 测试后已停止后台进程，确认端口 `3721` 释放且 `data/config.json` 中 `D:\OSU`、`D:\OSU\OSUlazer\osu-lazer` 与代理 `6174` 完整保留。

### 后续可继续迭代方向
- 可考虑在界面内（如设置弹窗或标题栏状态区）增加一个轻量「查看运行日志」弹窗直接消费 `GET /api/logs`。
- 可考虑为 `LazerSongSelect` 补充按键位/星数/已装状态的前端快捷切换或随机选曲 (`F2` Random) 功能。

---

## Session 1 — 项目立项、双端下载器、Electron 桌面化与视觉精修

- **日期**：2026-11-22
- **对话 ID**：`3331d119-b73d-41ba-be8e-9953fc4580d9`
- **版本**：`v0.1.0` → `v1.0.0`
- **关联提交**：`65f7129` (`feat: initial osu!mania 4K dual-client Electron downloader (v1.0.0)`)

### 本次目标
1. 从零开发面向 `osu!stable` (`D:\OSU`) 与 `osu!lazer` (`D:\OSU\OSUlazer\osu-lazer`) 的 `osu!mania 4K` 免登录谱面下载器，接入 `6174` 代理智能调度与多国内镜像站。
2. 升级为 Electron 无边框桌面端并提升整体审美设计。
3. 修复悬停闪烁线、为已装谱面加上四边金色框体、升级离线多字体层级，并提供三套简约主题切换与单箭头下拉修复。

### 关键实现与踩坑记录
- **双端与网络核心**：
  - 搭建 Express 后端（`server/search.ts`, `server/network.ts`, `server/sources.ts`, `server/downloader.ts`, `server/installer.ts`, `server/library.ts`, `server/media.ts`），支持 Stable 自动解压、Lazer 运行期 IPC 自动导入与待导入队列管理、Stable → Lazer 零流量 `.osz` 同步。
- **Electron 桌面化**：
  - 搭建 `electron/main.ts`、`electron/preload.cjs` 与 `electron-builder` 无 asar 目录打包配置，输出 `release\win-unpacked\osu-4k-downloader.exe` 与 `start-desktop.bat`。
- **关键 UI 问题根因与修复**：
  - **悬停卡片中间闪现线条**：原因为卡片悬停 `translateY` 位移与内部图片缩放产生亚像素接缝。修复方案：移除卡片整体垂直位移，引入 `.cover-frame` GPU 独立合成层（`translateZ(0); isolation: isolate; backface-visibility: hidden`）并将封面图与 `.cover-vignette` 设 `-inset-[1px]` 溢边。
  - **下拉框双箭头重叠**：部分 Chromium 原生 `<select>` 仍显示系统箭头并与自定义箭头叠加。修复方案：抽象 `src/components/SelectField.tsx`，将原生 `<select>` 透明覆盖在自定义视觉容器之上，保留完整键盘与无障碍操作。
  - **已装谱面金框与四字体、三主题**：打包 `@fontsource` 四字体实现完全离线加载；定义 `曜石黑 (dark)`、`瓷器白 (light)`、`浅咖啡 (latte)` 三套语义变量与 `.card-installed` 四边金色外框。

---

## 新会话追加模板（供后续 AI 助手复制使用）

```markdown
## Session N — <简述本轮核心改动>

- **日期**：YYYY-MM-DD
- **对话 ID**：`<conversation-id>`
- **版本**：`vX.Y.Z`
- **关联提交**：`<hash>` (`<commit message>`)

### 本次目标
- ...

### 关键实现与踩坑记录
- ...

### 验证记录
- `npm run typecheck`：...
- `npm run electron:pack`：...
- 实机 / 浏览器验收：...
```
