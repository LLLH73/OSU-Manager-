# Changelog

All notable changes to **OSU!Manager! (`osu-4k-dual-downloader`)** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.17.1] - 2026-12-04

### Fixed
- **根治大文件/慢速下载过程中自动切换镜像源并从 0% 重新下载的问题**（`server/network.ts`, `server/downloadStream.ts`, `server/downloader.ts`, `server/fastBatch.ts`）：
  - **拆分响应头超时与流传输保活**：`server/network.ts` 新增仅作用于建连/重定向/等待响应头的 `headersTimeoutMs`（并将 Direct/Proxy Agent `headersTimeout` 提至 `30s`），移除原本覆盖整段下载耗时、导致任何超过 `90s` 的活跃下载在半途被强制中止并触发切源重下的固定 `90s` 墙钟 `AbortSignal.timeout(90_000)`；
  - **新建共享断点续传流引擎 `server/downloadStream.ts`**：采用 `35s` 逐块空闲看门狗 (`idleTimeoutMs`)，仅在连续无数据响应时触发中断；遇到瞬时断连、空闲卡死或提前 EOF 时优先在同一镜像与同一路由上发起 `Range: bytes=N-` (`206 Partial Content`) 续传并严格校验 `Content-Range` 与磁盘字节数（最多 3 次低进度连续重连 / 12 次总续传），绝不跨镜像拼接、绝不将正常续传退回 0%；
  - **修复流首 Magic 跨块截断、Windows 文件句柄释放与无效路由重试**：修正 `<4B` 分片导致 `PK\x03\x04` 校验误报切源的问题；统一等待 `WriteStream` `'close'` 事件确保 Windows 刷盘并释放句柄；`HTTP 404/410` 立即跳过备用路由直接切下一镜像；为 `downloader.ts` 增加 `429` (`45s`) 与 `5xx`/网络错误 (`20s`) 镜像冷却及结构化切源日志。

## [1.17.0] - 2026-12-03

### Added
- **设置内 GitHub 自动检查更新与流式下载器**（`server/updater.ts`, `server/index.ts`, `server/types.ts`, `src/types.ts`, `src/api.ts`, `src/App.tsx`, `src/components/SettingsModal.tsx`）：
  - 在「设置 → 关于与帮助」版本卡片新增「检查更新」入口，自动连接 `LLLH73/OSU-Manager-` GitHub Releases（复用代理/直连路由并支持 404/403 限流回退），对比语义化版本、展示 Release Notes 与全部 Windows 发行包（`setup.exe`、`portable.exe`、`win-x64.zip`）体积与推荐标识；
  - 新增后台流式下载通道（`/api/update/status`、`check`、`download`、`cancel`、`open` 及 SSE `app-update` 实时推送），校验 GitHub 安全域名白名单并写入 `.part` 临时文件后原子重命名至用户 `Downloads` 目录，支持实时进度/网速/路由显示、一键取消及下载完成后直接「运行安装程序 / 打开文件」或「打开所在文件夹」。
- **「喵~ (=^･ω･^=)」彩蛋语言模式**（`src/utils/meowify.ts`, `src/i18n.tsx`, `server/i18n.ts`, `server/config.ts`, `server/sources.ts`, `electron/main.ts`, `src/components/SettingsModal.tsx`, `src/components/OnboardingModal.tsx`, `src/components/OverlayApp.tsx`, `src/components/book/BookTextureManager.ts`, `src/components/book/BookArchiveScene.ts`, `src/components/book/BookArchiveMode.tsx`, `src/components/music/MusicVisualizerCanvas.tsx`, `src/utils/maniaEngine.ts`）：
  - 在「设置 → 界面语言」新增第三选项 `喵~ (=^･ω･^=)`（`language: 'meow'`），保留 `data-no-meow="true"` 语言切换按钮清晰可读与输入框值不受影响，实时预览且取消/Esc 或切回 `简体中文`/`English` 时 100% 无损还原；
  - 通过确定性等宽 `meowify` 算法与 React 安全 `MutationObserver` 将全界面可见文本、提示属性、`document.title`、3D Book 书脊与音乐台/预览器 Canvas 标签、后端提示与 Electron 托盘菜单替换为 `喵` / `meow` / `哈` / `ha` / `哈基米` / `！` / `~` 及猫猫颜文字（`(=^･ω･^=)`、`(ฅ'ω'ฅ)`、`(ΦωΦ)` 等）。

## [1.16.2] - 2026-11-26

### Changed & Fixed
- **对齐 `ppy/osu` (`20241007`) 原谱级 Mania 精确变速率算星（修复 HT / DT / NC / 任意倍速 PP 偏差）**（`server/maniaDifficulty.ts`, `server/realmReader.ts`, `server/localLibrary.ts`, `server/index.ts`, `src/api.ts`, `src/components/PpCalculatorPanel.tsx`, `src/components/BeatmapDetailModal.tsx`）：
  - 新增纯 TypeScript、零原生依赖的 `server/maniaDifficulty.ts`，完整移植 `ppy/osu` `ManiaDifficultyCalculator`（`Version => 20241007`，`IndividualStrainEvaluator` + `OverallStrainEvaluator` + `Strain`），直接读取本地 `.osu` 原谱按任意 `clockRate` 实时计算官方 Mania 星数并缓存；
  - `server/realmReader.ts` 读取 `client.realm` 中的 SHA-256 `Hash`，`server/localLibrary.ts` 在 Book 本地曲库成绩评估中优先使用 `.osu` 精确计算 HT/DT/NC 等倍速星数（替换旧有 `rate^0.72` 幂律估算，实测 10 条官服 Top 50 实绩误差收敛至 `0.0–0.5 pp` 内：`SEV-26` HT `425.5 pp` vs 官服 `425 pp`，`Flandre-S` HT `392.0 pp` vs `392 pp`，`Galaxy Collapse` HT `250.0 pp` vs `250 pp`，`World's End` NC `205.1 pp` vs `205 pp`）；
  - 新增 `GET /api/pp/exact-sr` 与 `fetchExactLocalRateSr()`，本地已安装 Mania 谱面在 `PpCalculatorPanel` 中调整 `HT` / `DT` / 自定义倍率时同样自动使用原谱精确星数并显示 `本地实算` / `Exact` 徽标。
- **统一 Lazer (`305`) 与 Stable / Classic (`300`) 同一情景 PP 差异化规则**（`server/pp.ts`, `src/utils/pp.ts`, `src/components/PpCalculatorPanel.tsx`, `src/components/FilterPanel.tsx`）：
  - 修复 `computeManiaCustomAccuracy()` 在默认「直算 (`Direct`)」模式下跳过 `base = classic ? 300 : 305` 的漏洞，使同一首谱面、同一准度与情景下 `Lazer (305 + LN 头尾双判)` 与 `Classic/Stable (300 + LN 单判)` 在全部模式均真实区分计算；
  - `PpCalculatorPanel.tsx` 新增实时对端对比按钮（如 `Stable (300): ~605 pp (-2)` 点击直切）、常显 `320 折算准度` 与有效判定数说明（`LN 头尾双判` vs `LN 单判`）。
- **修复 Book 展开页超长曲名导致左侧封面被挤压及无法垂直滚动的问题**（`src/components/book/BookSpreadOverlay.tsx`）：
  - 为桌面端双栏容器补充行高约束 `lg:grid-rows-[minmax(0,1fr)]`，为左侧滚动栏添加 `overscroll-contain`，并为左侧 5 个直接子块全部补充 `shrink-0`（同时为曲名 `<h2>` 添加 `break-words` / `overflow-wrap: anywhere`），彻底保护 `16:8.2` 封面原始比例并恢复底部音频试听与操作按钮的流畅垂直滚动。

## [1.16.1] - 2026-11-26

### Changed & Fixed
- **对齐 `ppy/osu` 官方 Mania 准度制 PP 公式（修复双端本地实绩与情景计算偏低）**（`server/localLibrary.ts`, `server/pp.ts`, `src/utils/pp.ts`, `src/components/PpCalculatorPanel.tsx`, `src/components/FilterPanel.tsx`）：
  - 对照上游 `ppy/osu` `ManiaPerformanceCalculator.cs`（`20241007+`）：移除过时的 `0.8` 总乘数与误加的 `Classic ×0.96` 惩罚，改用官方 `multiplier = 1.0 * (NF ? 0.75 : 1) * (EZ ? 0.5 : 1)`；
  - `server/localLibrary.ts` 保留 `client.realm` / `osu!.db` 全精度 float64 `StarRating`（并优先采信最新 Lazer `client.realm` 星数）用于本地成绩估算，消除 NM 覆盖旧 `osu!.db` 或 2 位小数舍入误差（实测 `On And On!!` Lazer NM 提升至 `345.4 pp`，`Triumph & Regret` Stable NM 提升至 `293.3 pp`）；
  - `calculateBeatmapPp()` 与 `deriveStarBoundsFromPpFilter()` 新增 `computeManiaCustomAccuracy()` 代数换算 `Lazer (305)` / `Classic (300)` 准度与黄彩比并区分 Lazer LN 双端判定计数，同时将计算器切换按钮文本更新为 `Lazer (305)` / `Classic (300)`。
- **修复卡包模式「点击 360° 检视」悬停标签换行排版**（`src/components/gacha/BeatmapGachaCard.tsx`）：
  - 将正面上方居中胶囊改为跨全宽居中锚点（`inset-x-0 top-[34%]`）并施加 `inline-flex shrink-0 whitespace-nowrap`，在 5 张及 10 张紧凑卡包尺寸下均保持单行居中不换行，且与顶部星数徽标完全错开不重叠。
- **重构「03 星数推演」右侧情景控制台美学与信息布局**（`src/components/gacha/GachaGuessMode.tsx`）：
  - 移除右上角拥挤的串联摘要小框（`DT 1.5× · 95% · ...`）与沉重嵌套底框，改用通透毛玻璃极简描边适配 2D PROUN 背景；
  - 上方展示大字号 Hero PP 与目标难度名，下方 4×2 网格独立舒展列出全部 8 项情景要素（速率倍率、目标准度、黄彩比、失误数、等效 BPM、键数与判定、长条占比、计分与 Mod），并优化 `1280×720` 紧凑高度适配与左侧卡片提示条。

## [1.16.0] - 2026-11-26

### Added & Changed
- **纯 2D 平面构成 PROUN × osu! 舞台（#1 · 告别简陋 3D 模型）**：
  - 移除 `GachaSanctumWorld.ts` Three.js 3D 网格渲染，重构 `GachaAtmosphere.tsx` 为零 WebGL 的轻量高精度 2D 矢量海报背景 + 远边距 `osu!mania` 4K 音符轨道，按 `dating` / `pack` / `guess` 模式切换构成主义几何构图并支持 `B` 键显示平面辅助构造线。
- **炉石传说风物理拖拽开包与唤醒祭坛（#2）**：
  - `GachaPackMode.tsx` 与 `GachaPackPlate.tsx` 引入「左侧储备卡包叠放 + 右侧 Opening Altar」双区桌台，支持按住卡包带着速度三维倾角拖向祭坛、祭坛磁吸点亮与锁定框反馈、松手炸开 3D 圆环（未落入祭坛松手则平滑回弹），并继续兼容虚线封条横拉与直接点击开启。
- **原画级高清封面与 20px 矢量金属脊（#3）**：
  - `server/media.ts` 与 `server/index.ts` 新增 `/api/media/cover/:id?hd=1` 通道与独立 `cache/covers-hd/` 缓存，优先代理拉取 `assets.ppy.sh/.../covers/fullsize.jpg` (`1366×768`) 供所有抽卡卡片使用；
  - `GachaCardInspectorModal.tsx` 改用真 3D `translateZ` 推进变焦消除位图模糊，并将侧边升级为 `20px` 高精度矢量 `<svg>` 钛金属雕刻侧脊；`GachaPackMode` 圆环最大缩放限制为 `<= 1.0`，同时在 `index.css` 为 `.gacha-card-face-*` 补充 `translateZ(1px)` 与 `z-index` 隔离，消除 Chromium 翻转剔除错乱。
- **全新动态构成主义 × osu! 动效卡背（#4）**：
  - 以全新 `GachaCardBack.tsx` 替换并移除 `PaimonStarfieldBack.tsx`，采用深炭金属 Foil 质感融合全局 `--t-osu`、包豪斯斜切色块、斜向流光扫掠、双侧实时滚动 `osu!mania` 4K 音符条及中央双旋游标尺 + 节奏缩圈 `osu!` Approach Ring。

## [1.15.0] - 2026-11-26

### Added & Changed
- **PROUN 构成主义 × osu!mania 4K 圣堂舞台与包豪斯斜切卡包（#1 / #8）**：
  - `GachaSanctumWorld` 新增普劳恩斜向钢梁、悬浮几何圆盘、左右对称 `osu!mania` 4K 短键/长条音符下落柱与中央呼吸 Hit Circle / Approach Ring；`GachaAtmosphere` 加入构图斜线法则线与右上角 `4K` 圆环水印；
  - `GachaPackPlate` 重绘包豪斯深红斜梁、4K 双侧虚线轨与 `POOL 01–07` 编号印记，继续跟随全局主题切换。
- **卡包编号去中二、文案精简与随窗口自适配放大（#2 / #3 / #9）**：
  - 将卡池名称重构为干净的 `01 综合图池`–`07 条件自选池`（EN `All-Pool Mix`–`Custom Filter Pool`）与 `标准 / 进阶 / 专家 / 大师 / 巅峰` 等级标识；
  - 移除密封祭坛底部提示胶囊与圆环界面拖拽提示文案，按 Stage 宽高自适配放大未开卡包与 3D 圆环单卡尺寸（兼容 `1280×720` 与 `1440×900`）。
- **360° 检视 `14px` PROUN 工业铭文金属脊与主题同调星空卡背（#4 / #5）**：
  - `GachaCardInspectorModal` 为实体卡侧边打造 `14px` 拉丝暗金属厚脊，刻有纵向 `OSU! // ★SR // BPM // #serial` 铭文与星级霓虹中缝；
  - `PaimonStarfieldBack` 改用中性黑炭底色高比例融合全局 `--t-osu` 与纯 CSS 中央星辉光晕，解决浅粉（Sakura）/ 森绿（Forest）等主题下卡背偏蓝问题。
- **后台预取与后端并发秒开优化（#6）**：
  - `GachaStudio` 挂载后即静默预温 Pool `01`，`GachaPackMode` 撕开动作支持并发等待 `inFlight` 预取，配合后端 `drawRandomBeatmapsets()` Probe 0 扩充抽取与 `Promise.allSettled` 并发 fallback 探针显著缩短开包等待。
- **独立「07 条件自选池」弹窗与持久化多分组心动曲库（#7 / #10）**：
  - 新增 `GachaCustomFilterModal`（Portal 独立配置 `q`/`keys`/`status`/SR/BPM/LN%/时长，支持一键同步当前搜图条件与导入 Filter 存档）；
  - 新增 `server/gachaCollections.ts` 与 `/api/gacha/collections*` 接口将收藏原子写入 `data/gacha-collections.json`，新增 `GachaLikedDrawer` 支持默认分组保护、新建/重命名/清空/删除分组、单曲多分组勾选分配、按组批量下载及约会模式顶部滑动目标分组直选。

## [1.14.0] - 2026-11-26

### Added & Changed
- **随机抽卡工作室 13 项美学、排版、3D 圆环与 360° 立体检视全面升级**：
  - **纤细底部导航 Dock 与约会模式默认直达**（`src/components/gacha/GachaStudio.tsx`）：将顶部模式切换条重构为更纤细的底部导航 Dock，默认模式设为 `01 约会试听`（顺序 `01 约会试听 · 02 卡包典藏 · 03 星数推演`）；实时读取 `--t-canvas` 与 `--t-osu` 同步到 Three.js 圣堂舞台与滑条填充 (`--fill`)。
  - **全主题统一卡包与可收起窄版卡包档案栏**（`src/components/gacha/GachaPackMode.tsx`, `GachaPackPlate.tsx`, `gachaUtils.ts`）：统一 `SERIES 01–07` 卡包封面、光环、半调圆盘与图版点缀至全局主题主色（保留 `GachaPackSigil` 独立符号），左侧档案栏收窄至 `272–292px` 并支持折叠/展开；修复 `--fill` 滑动条填充轨道随滑块 (`1–20`) 实时跟踪。
  - **通透 Three.js 圣堂舞台、3D 椭圆圆环阵列与 360° 3D 立体检视器**（`src/components/gacha/GachaPackMode.tsx`, `GachaCardInspectorModal.tsx`, `BeatmapGachaCard.tsx`, `src/index.css`）：去除开包与封印祭坛整块磨砂遮罩直接透出 Three.js 舞台；翻包舞台升级为支持拖拽空白处、滚轮与左右箭头旋转的 `1–20` 张 **3D 椭圆圆环阵列**（`isolate` 隔离层叠）；新增 Portal 挂载 (`document.body` `z-[48]`, `data-dark="true"` 独立暗色画廊背板) 的 **360° 3D 立体卡片检视弹窗**，支持鼠标惯性 360° yaw/pitch 拖拽、滚轮缩放、`10px` 星级倒角厚边、`F` 翻转至派蒙星空卡背、`R` 复位与 `←/→` 切卡。
  - **约会模式扩幅扇形叠牌与折叠心动曲库**（`src/components/gacha/GachaDatingMode.tsx`）：去除桌面舞台遮罩，放大卡片至 `~405×600px`，并在右侧下方可见扇形叠放预览接下来两张卡片（含 `NEXT` 标识）；右侧「心动曲库」改为默认收起的滑出抽屉。
  - **猜星模式锁定详情、扩充 NM/HT/DT + 黄彩比情景与连击图标焕新**（`src/components/gacha/GachaGuessMode.tsx`, `gachaUtils.ts`）：禁止打开 `BeatmapDetailModal` 详情弹窗防止泄星，扩充 24 组严格采用 `NM (1.0x)` / `HT (0.75x)` / `DT (1.5x)` 倍率（移除 `1.2x`）并展示**黄彩比 (`MA Ratio`)**、Miss 与 Mod 组合的真实情景，去除左右面板遮罩并移除 `🔥` 改用 `Zap` 闪电连击徽标。
  - **修复定格转场压盖与脱离按钮准星残留**（`src/components/gacha/GachaAtmosphere.tsx`, `src/index.css`）：移除 `.ga-fx-veil` 闪烁蒙层并将转场爆发沉底至 `z-[4]` 背景层；Reticle 在悬浮按钮卸载或进入 `footer` 时立即复位脱离目标。
- 版本号同步更新至 `v1.14.0`（`package.json`, `src/constants.ts`, `AGENT.md`, `README.md`），归档 `10..14` 五张实机截图（含新增 [14-gacha-inspector.png](docs/screenshots/14-gacha-inspector.png)），完成双主题/双语/双分辨率浏览验收、360° 拖拽实测与 `npm run electron:pack`（`:3729` `osu-manager.exe` 冒烟 `Health 200` / `GET / => 200` / `POST /api/gacha/draw => 5 cards`）。

## [1.13.0] - 2026-11-26

### Added & Changed
- **打开随机抽卡自动收起主界面左侧栏与存档栏**（`src/App.tsx`）：
  - `openGachaStudio` 参照音乐台行为自动执行 `setSidebarCollapsed(true)` 与 `setArchiveRailCollapsed(true)` 并持久化，进入 `<GachaStudio>` 后立即释放全宽画廊展示舞台（仍保留顶栏手动展开控制）。
- **参考 [`Funkierry/the-masses-travels`](https://github.com/Funkierry/the-masses-travels) 重构抽卡工作室美术、UI 与动效引擎**（`src/index.css`, `src/components/gacha/gachaSketch.ts`, `GachaSanctumWorld.ts`, `GachaAtmosphere.tsx`, `GachaPackPlate.tsx`, `GachaStudio.tsx`, `GachaPackMode.tsx`, `GachaDatingMode.tsx`, `GachaGuessMode.tsx`, `BeatmapGachaCard.tsx`, `PaimonStarfieldBack.tsx`, `gachaUtils.ts`）：
  - **Atelier 视觉系统与 Three.js 圣堂舞台**：引入浅色矿石纸感（`#e8eceb` + 钴蓝 `#3a5bc2`）与深色玄石圣堂（`#090c14` + `#6c8eff` / 专有 `--ga-cta-*` 按钮变量）双一套 `.gacha-atelier` 令牌；`GachaSanctumWorld` 以 Three.js 程序化构建六组拱柱廊、玫瑰窗、悬浮旋转星仪、光刃碎片与飞羽，支持 3 模式镜头平滑切换、指针视差与高星/开包向外扩张脉冲；
  - **手绘 SVG 原语与构造线 (`Blueprint`) 模式**：`gachaSketch.ts` 移植过头抖动星环 `ring`、拱曲标尺 `rule`、毛笔 `brush`、光刃 `blade` 与四角裁切框 `crops`；`GachaAtmosphere` 提供指针连线点阵、左侧竖排档案注记、右侧刻尺、非侵入式四角 Reticle 锁定框、`ScrambleText` 字符解码、3 帧定格构造爆发转场，以及 `B` 热键 / 顶栏 `构造线` 线框模式切换；
  - **卡背与三大模式精修**：`PaimonStarfieldBack` 保留派蒙星空斗篷并叠加双重套印错位星盘；`BeatmapGachaCard` 保持 `border-0` 无边框并重塑为 `3px` 收藏卡片轮廓（悬停卡背亮起星数光谱光晕与裁切角框，翻牌叠加旋转手绘光刃与炉石风粒子）；卡包封印坛搭载多层视差 `GachaPackPlate` 图版与 `SERIES 01–07` 三色样条档案单，约会模式搭载随拖拽旋转的实时草图罗盘，猜测模式配备光学星数刻度尺与误差对照标尺。
- 版本号更新至 `v1.13.0`（`package.json`, `src/constants.ts`, `AGENT.md`, `README.md`），并将 `docs/screenshots/10..13*.png` 更新为重构后 `1440×900` 实机截图（含新增 [13-gacha-altar.png](docs/screenshots/13-gacha-altar.png)）；复核修复深色模式 `.ga-solid-btn` 反白文本对比度、`1280×720` 左侧竖排注记换行与封印祭坛底部说明间距，并通过 `npm run typecheck && npm run build`、Browser 双主题双语/双分辨率零报错验收及 `npm run electron:pack`（`:3729` `osu-manager.exe` 冒烟 `Health 200` / `POST /api/gacha/draw => 200`）。

## [1.12.0] - 2026-11-26

### Added
- **随机抽卡工作室（Random Card Draw Studio）与非本地谱面抽取接口**（`POST /api/gacha/draw`, `server/search.ts`, `server/index.ts`, `server/types.ts`, `src/api.ts`, `src/types.ts`, `src/App.tsx`, `src/components/gacha/*`, `src/index.css`）：
  - 在搜图选歌工具栏 `Lazer` 视图按钮右侧直接新增 **随机抽卡 / Card Draw** 入口，点击打开 `<GachaStudio>`（进入后自动隐藏底部 `<AudioPlayerBar>`，支持 Esc 返回）；后端 `drawRandomBeatmapsets()` 强制 `installedFilter: 'hide_any'` 并双重过滤 `!inStable && !inLazer`，结合多探针随机偏移与 Fisher-Yates 洗牌确保仅抽取未下载的非本地谱面，支持 `7` 种主题卡包（`standard` / `pp_farm` / `high_star` / `rice_stream` / `ln_tech` / `loved_chaos` / `current_filter`）与 `1–20` 张自定义抽卡数。
  - **无边框矩形谱面卡与派蒙星空斗篷卡背**（`BeatmapGachaCard.tsx`, `PaimonStarfieldBack.tsx`, `src/index.css`）：
    - 正面无边框满铺封面图，呈现曲名/作曲家与谱师、BPM、官方光谱星数、`~XXXpp` 预估 PP、一键音频试听、**下载**按钮与 **详情（`BeatmapDetailModal`）** 入口，并针对 5 列紧凑布局优化为两行标签/按钮分离与单行防截断操作区；
    - 背面采用纯 GPU 合成 SVG + CSS 绘制动态派蒙星空斗篷（星云漂移 `paimon-nebula-drift`、闪烁四角星 `paimon-star-twinkle`、旋转轨道与居中极简细体 `osu!` / `CELESTIAL DECK` 标识）。
  - **三大玩法模式与炉石风视听反馈**（`GachaDatingMode.tsx`, `GachaGuessMode.tsx`, `GachaPackMode.tsx`, `gachaUtils.ts`, `gachaSound.ts`）：
    - **约会模式**：Tinder 风格左右拖拽/快捷键滑卡选曲、撤回上一步、切卡**自动播放试听**，并在右侧心仪清单提供一键与批量下载；
    - **猜测模式**：抽取 Ranked 非本地曲目，遮罩真实星数（`?.??★`），展示随机情景 PP 线索与封面/BPM/LN%/OD，支持光谱滑块/输入猜星数与指数得分计算（`0–1000` / `SS–D`）并持久化个人最高分；
    - **卡包模式**：提供 7 种卡包与 `1–20` 张自定义滑块（默认 `5` 张），支持鼠标拖拽撕开金属箔封条或点击开包；发牌后悬停卡背四周亮起对应真实星数光谱光晕，翻牌触发炉石传说风格分阶粒子与光线爆发特效，内置 Web Audio 合成音效并支持 `Reveal All` 与 `Download All`。

### Changed & Verified
- 版本号同步更新至 `v1.12.0`（`package.json`, `src/constants.ts`, `AGENT.md`, `README.md`），并在 `README.md` 与 `docs/screenshots/10..12*.png` 新增随机抽卡三模式实机截图展示；
- 完成 `npm run typecheck && npm run build`、81 份 TS/TSX AST 双语零遗漏扫描、Chrome `1440×900` & `1280×720`（浅色/Obsidian 暗色 × 中英双语）零控制台报错实机验收、`npm run electron:pack` 构建及独立端口 `:3729` `osu-manager.exe` 冒烟测试。

## [1.11.0] - 2026-11-25

### Added
- **全量中英文双语体系与设置语言切换**（`src/i18n.tsx`, `server/i18n.ts`, `server/sources.ts`, `server/config.ts`, `electron/main.ts`, `electron/preload.cjs`, `src/electron.d.ts`, `src/components/SettingsModal.tsx`, `src/components/OnboardingModal.tsx`）：
  - 新建零外部依赖双语运行时 `src/i18n.tsx`（`I18nProvider` / `useI18n` / `tx` / `osu_mgr_lang` localStorage 与 `<html lang>` 同步）与后端助手 `server/i18n.ts`（`st(zh, en)`）；在 `AppConfig` 中新增并持久化 `language: 'zh' | 'en'` 字段，通过 `PUT /api/config` 推送更新镜像元数据，并新增 `app:setLanguage` IPC 实时切换 Electron 托盘菜单与快捷键提示语言。
  - 在全部 56 份前后端及 Electron 代码文件提供完整 `English` 版本文案（覆盖搜图选歌、Filter 存档、详情与交互式 PP 计算器、Mania 谱面预览器、RhineLab 3D Book 档案库、OSU! AUDIO 音乐台、游戏内亚克力浮窗、下载/快速批量/曲库同步与后端错误提示）；在「设置 → 分区 3」新增 `简体中文 | English` 切换开关，在新手引导页右上角新增 `中文 / EN` 快速切换按钮，支持即时预览、取消/Esc 回滚与单次保存持久化。
- **GitHub `README.md` 界面功能展示图库**（`docs/screenshots/01..09*.png`, `README.md`, `AGENT.md`）：
  - 在浏览器 `1440×900` 实机采集并人工核验 9 张核心界面截图（Lazer 选歌轮盘、英文 Obsidian 暗色主题、谱面详情与 PP 计算器、Mania 预览器、3D 书脊档案架、无字毛玻璃平铺视图、OSU! AUDIO 音乐台、浅色主题联动专注画报、跨机新手配置向导），丰富 `README.md` 双语预览展区与文档。

### Changed & Fixed
- **修复点击右上角连接测速后仍写死显示 `6174` 代理端口的问题**（`src/App.tsx`, `src/components/TitleBar.tsx`, `src/components/SettingsModal.tsx`）：
  - 修复 `handleBenchmark()` 硬编码 `'正在检测代理 6174 与全部镜像源延迟...'`、设置页弹窗副标题及顶部状态栏在未获取测速对象时写死 `6174` 的问题，现均动态读取用户配置的 `proxyPort` 与 `proxyMode`（如 `:7890` 或纯直连 `Direct`）。
- **修复音乐台加载全量曲库 (`821` 首) 导致主线程卡顿的问题**（`src/components/music/MusicPlayerMode.tsx`, `src/components/music/MusicParticleCanvas.tsx`）：
  - 为音乐台曲目表与播放队列增加 `60` 条/批增量视窗渲染（滚底与底部按钮自动加载，筛选/切换归位并完整保留播放全表与队列计数），并将 `MusicParticleCanvas` 暂停空闲帧降频，消除进入音乐台时一次性挂载万级 DOM 节点造成的渲染器阻塞。
- **修复模态框条件 Hook 调用序与设置页保存语言回弹及英文按钮截断**（`src/components/BeatmapDetailModal.tsx`, `src/components/LazerSongSelect.tsx`, `src/App.tsx`, `src/components/SettingsModal.tsx`, `src/components/SideRail.tsx`）：
  - 将 `useMemo(() => getTargetMeta(lang), [lang])` 上移至提前 `return null` 之前以消除 React Hook #310；
  - 移除 `SettingsModal.onClose` 与 `handleCompleteOnboarding` 异步回调中持有旧 `config` 闭包的 `syncConfigLanguage`，解决改语言后首次点击保存被旧配置回滚的竞态，同时保留取消/Esc 回滚；
  - 为设置页语言切换栏应用 `.segmented-auto` 防截断样式（完整显示 `简体中文`），并将左侧栏底部并排入口英文文案精简为 `3D Books` / `OSU! Audio` 以适配 `120%` 字号。

## [1.10.0] - 2026-11-25

### Added
- **适配不同电脑环境的 6 步交互式新手配置向导与本机环境自动探测**（`server/envDetect.ts`, `server/index.ts`, `server/types.ts`, `src/types.ts`, `src/api.ts`, `src/components/OnboardingModal.tsx`, `src/components/SettingsModal.tsx`, `src/App.tsx`）：
  - **后端多盘符与在线端口自动探测**：新增 `server/envDetect.ts` 与 `GET/POST /api/config/detect-env` 接口，自动扫描常见盘符下 `osu!stable` 根目录、解析 `%APPDATA%\osu\storage.ini` 与常见路径以定位 `osu!lazer` 数据目录及 `osu!.exe`、推导可用暂存目录与推荐默认目标，并并发 TCP 探测本机常见代理端口（`6174`、`7890` Clash、`7897` Clash Verge、`10808/10809` v2rayN、`2080` Sing-box、`20171` v2rayA、`1080/1081`、`12334` Hiddify、`8888`）及 IPv6 就绪状态。
  - **6 步可交互向导配置流程**：将首次引导升级为「`01 欢迎` → `02 客户端路径` → `03 网络与端口` → `04 外观与浮窗` → `05 核心功能` → `06 档案与完成`」6 步向导，支持一键填入探测路径、目录/文件浏览、点击候选路径、端口一键探测与快填、IPv6/下载目标/包体格式/线程/首选镜像配置、主题与字号实时预览、浮窗热键与自动导入开关，以及最终配置摘要确认与立即写入生效；在输入框聚焦时自动屏蔽左右箭头翻步，并在跳过或 `Esc` 时安全回滚未保存的预览状态。

### Changed
- **可执行文件更名为 `osu-manager`、启用 `asar` 打包并完善 Windows 全格式发行包与 GitHub Release 工作流**（`package.json`, `electron/main.ts`, `scripts/apply-exe-icon.mjs`, `scripts/publish-github-release.mjs`, `server/network.ts`, `start-desktop.bat`, `start.bat`, `src/components/OnboardingModal.tsx`, `src/components/SettingsModal.tsx`, `README.md`, `AGENT.md`）：
  - 将 `build.productName` 与 `build.win.executableName` 设为 `osu-manager`（输出 `release/win-unpacked/osu-manager.exe`，同步保留 `name: "osu-4k-dual-downloader"` 以兼容既有 `%APPDATA%\osu-4k-dual-downloader\data` 用户配置目录）；
  - 启用 `asar: true` + `asarUnpack: ["build/**"]` 并在 `electron/main.ts` 的 `resolveAppIconPath()` 中优先读取磁盘解包目录 `app.asar.unpacked/build/icon.ico`，将包内散落文件数从 `7,215` 项收敛至 `79` 项，显著加速压缩与便携版启动自解压；
  - 将 `scripts/apply-exe-icon.mjs` 接入 `electron-builder` 的 `afterPack` 钩子，并新增 `npm run electron:dist` 一次性输出 `dir`、`osu-manager-1.10.0-win-x64.zip`、`osu-manager-1.10.0-portable.exe` 与 `osu-manager-1.10.0-setup.exe`，配合零依赖 `scripts/publish-github-release.mjs` 与 `SHA256SUMS.txt` 自动上传 GitHub Releases；
  - 同步更新中英文 `README.md`、新手引导首屏及设置页关于副标题为面向全键位 `osu!mania` 双端玩家（默认 4K，支持 4K/7K/全键数切换筛选），并在 `README.md` 快速开始与顶部导航新增 GitHub Releases 一键下载入口。

## [1.9.0] - 2026-11-25

### Added
- **极简粗体「`OM`」品牌应用与可执行文件图标**（`build/icon.svg`, `build/icon.png`, `build/icon.ico`, `scripts/apply-exe-icon.mjs`, `electron/main.ts`, `index.html`, `src/components/TitleBar.tsx`, `package.json`）：
  - 全新设计白描黑底圆角方形粗线条 `OM` 几何图标（8× 超采样生成 `512×512` PNG 与 `16–256px` 多分辨率 `.ico`），并更新顶部标题栏单色 `LaneEmblem` 与网页 `<link rel="icon">`。
  - 新增 `scripts/apply-exe-icon.mjs` 并在 `npm run electron:pack` 中自动调用本地 `rcedit.exe` 向 `release/win-unpacked/osu-4k-downloader.exe` 写入 `.ico` 图标与 `OSU!Manager!` `1.9.0` 版本信息；`electron/main.ts` 同步配置 Windows `AppUserModelId` 与 `.ico` 窗口/托盘图标加载路径，确保任务栏、托盘与可执行文件图标一致显示。
- **首次安装 5 步交互式新手引导**（`src/components/OnboardingModal.tsx`, `src/App.tsx`, `server/config.ts`, `server/types.ts`, `src/types.ts`）：
  - 在配置模型中新增 `onboardingCompleted` 字段（配合 `localStorage` 双重持久化）；初次安装打开应用时自动弹出 5 步新手引导弹窗（欢迎与免登录定位、Lazer 选歌与 PP 筛选、双端同步与 Mania 预览、Book 档案库与音乐台、游戏内浮窗与首次路径检查），支持步骤条直跳与 `←` / `→` / `Esc` 键盘操作，之后可在设置中随时重看。
- **设置页版本号展示、GitHub 开源地址与新手引导重看入口**（`vite.config.ts`, `src/constants.ts`, `src/electron.d.ts`, `src/components/SettingsModal.tsx`）：
  - 通过 Vite 构建注入 `package.json` 的 `__APP_VERSION__` (`v1.9.0`)；在设置弹窗顶部、新增的「5. 关于与帮助」分区与底部页脚清晰展示当前版本号、`https://github.com/LLLH73/OSU-Manager-` 可点击外链与一键复制按钮，以及「重新观看新手引导」入口。
- **中英文双语 GitHub README**（`README.md`）：完善包含项目定位、全功能介绍、安装运行与构建命令、数据目录说明及目录结构的简体中文 + English 双语开源仓库主页文档。

### Fixed
- **修复音乐台「专注画报 (`ZEN`)」模式不跟随全局主题、始终呈暗色样式的问题**（`src/components/music/MusicPlayerMode.tsx`, `src/components/music/ConstructivistPosterBg.tsx`, `src/components/music/MusicVisualizerCanvas.tsx`, `src/components/music/MusicParticleCanvas.tsx`）：
  - 移除 `data-player-dark={zenMode || isDark}` 与 `zenRootStyle` / `ZenPosterInfoCard` / `ConstructivistPosterBg` 中写死的暗黑背景与半透明黑底板，改由当前主题的 `--t-canvas`、`--t-surface-*`、`--t-ink*` 与封面谐振主色联动驱动；并让可视化与粒子画布响应 `theme` 变化实时重绘，使「专注画报」在全部 4 套浅色主题与 4 套暗色主题间无缝同步切换。

## [1.8.0] - 2026-11-24

### Added
- **构成主义 / 瑞士风格 OSU! 背景音乐播放器 (`OSU! AUDIO // 音乐台`)**（`server/playlists.ts`, `server/localLibrary.ts`, `server/index.ts`, `electron/main.ts`, `src/components/music/*`, `src/components/SideRail.tsx`, `src/components/book/*`, `src/App.tsx`, `src/index.css`）：
  - **多入口与后台纯播放架构**：新增 `MusicPlayerProvider`（`MusicControlContext` + `MusicTimeContext` 分离降低重渲染）作为根级持久化音频与 Web Audio `AnalyserNode` 引擎；支持从 **左侧栏**（三段工作区模式 `搜图 | Book | 音乐` 与 `OSU 音乐台` 按钮）及 **Book 模式**（顶栏 `音乐台` 按钮与预览浮卡/展开双页内 `在音乐台中播放`）进入，切离后通过 `MusicMiniDock` 悬浮迷你条继续后台纯播放（与搜图试听/谱面预览/Book 试听互斥防串音）；Electron 主窗启用 `backgroundThrottling: false`，支持「后台挂机」隐藏至系统托盘（含托盘播控菜单）及 Windows MediaSession 媒体键联动。
  - **本地 `.osu` 节奏解析与实时可视化**：新增 `GET /api/books/:bookKey/rhythm`（解析本地 `.osu` 非继承红线 TimingPoints、Kiai 高潮区间与 72 段物件密度分布）及前端 `rhythmEngine.ts`，驱动 `ConstructivistCoverStage`（「构成画幅」与无框「瑞士唱盘」双封面展示、动态节拍矩阵 `[01]..[04]`、有效倍速 BPM、Kiai 高潮徽章、高精度落针唱臂与角度复位保护）及横贯底部的宽轴 `MusicVisualizerCanvas`（`FFT // 频谱` 与 `SCOPE // 示波` 双模式高分屏画布）。
  - **专注画报 (`ZEN`) 原图直出与可开关音频律动粒子**（`src/components/music/constructivistRedraw.ts`, `ConstructivistPosterBg.tsx`, `MusicParticleCanvas.tsx`, `MusicPlayerMode.tsx`）：在「专注画报」下直接全屏高清展示原始曲目封面并保留 CieLab 快速取色，使前景可收起信息卡与宽轴可视化依据封面色系自适应谐振配色；同步在顶栏新增「`粒子`」开关（支持常规模式与专注画报双重叠加跟随低频与节拍脉动的几何微粒效果，`localStorage` 记忆状态）。
  - **全套播放控制、歌单持久化与清晰侧栏层级**（`src/App.tsx`, `MusicPlayerMode.tsx`）：主界面左侧导航栏启动默认展开，切入音乐台时主动收起主界面左侧栏（仍可随时通过标题栏开关手动展开），音乐台内置左侧「曲库与歌单」栏默认收起并支持一键折叠；居中齐边双层密度/进度条、几何化 `osu!` 圆形徽标（`OsuMusicMark`）、播放/暂停、上/下一首、列表/单曲/随机循环、`0.50×–2.00×` 连续倍速及「原调锁高 / Nightcore 磁带变调」、滚轮音量与静音、定时关闭；新增 `server/playlists.ts` 与 `GET/POST/PUT/DELETE /api/playlists`（持久化至 `data/playlists.json`）。

### Fixed
- **修复 Lazer 曲库高索引曲目仅有 9 秒在线试听或 0 秒无法播放完整本地音源的问题**（`server/realmReader.ts`, `server/localLibrary.ts`, `src/components/music/MusicPlayerContext.tsx`）：修复 Realm 二进制解析中簇索引偏移、字符串偏移、`BPlusTree` 长文件列表及 `ObjLink` 误按有符号 16 位读取导致 `>=32,768` 键值（如 `最終鬼畜妹`、`End Time`、`NANO DEATH!!!!!` 等 93 套 Lazer 曲目）溢出回绕成负数并丢失音频哈希的缺陷，并补充 `.osu` `AudioFilename` 与主音轨启发式回退以及 `<audio onDurationChange>` VBR 时长刷新。
- **修复音乐台封面/唱盘框体右上角 `STABLE` / `LAZER` / `KIAI` 徽标溢出问题**（`src/components/music/ConstructivistCoverStage.tsx`）：调整画幅/唱盘卡片容器内边距与 `min-w-0` 约束，使顶栏信息条支持自适应换行（`flex-wrap`）、长 `SET #...` 编号安全截断，并收紧徽标字距与内边距，确保双端曲目同时展示 `STABLE`、`LAZER`、`KIAI` 时在所有桌面宽度下均不超出框体边界。
- **修复在搜图选歌主界面切换后台音乐播放状态触发谱面列表重新搜索加载的问题**（`src/App.tsx`）：在 `AppWorkspace` 中改用解构后的 `useMusicPlayer()` 稳定回调引用（`pause` / `playTrack`）与 `isPlayingRef`，消除 `openManiaPreview` 因依赖整包 `musicPlayer` 上下文对象而在播放/暂停切换时重建、进而触发初始化 `useEffect` 重连 SSE 与重复执行默认搜索的问题。

### Changed
- **品牌更名为 `OSU!Manager!`**（`src/components/TitleBar.tsx`, `index.html`, `electron/main.ts`）：将主界面左上角标题、网页标题、Electron 窗口标题与托盘菜单/提示更名为 **`OSU!Manager!`**（保持既有安装包产物名与用户数据目录兼容不变）。

## [1.7.0] - 2026-11-24

### Added
- **Book 模式入口与 RhineLabUI 风格 3D 本地曲库档案库**（`server/realmReader.ts`, `server/localLibrary.ts`, `server/index.ts`, `server/types.ts`, `src/api.ts`, `src/types.ts`, `src/components/SideRail.tsx`, `src/App.tsx`, `src/index.css`, `src/components/book/*`）：
  - **双端本地曲库深度聚合与零依赖 Realm 读取**：新增只读 Realm v24 二进制解析器 `realmReader.ts` 与本地曲库聚合器 `localLibrary.ts`，统一融合 `osu!stable`（`osu!.db`、`Songs/`、`scores.db`）与 `osu!lazer`（`client.realm`、`files/`），支持谱面与成绩跨端去重、Mania PP 估算、MA 比统计及延迟 `.osu` 背景解析（无背景时输出 RhineLab 建筑线框 SVG 回退）与 `206 Range` 本地音频直出；开放 `GET /api/books`、`GET /api/books/:bookKey`、`GET /api/books/:bookKey/cover`、`GET /api/books/:bookKey/audio` 接口。
  - **Three.js 3D 书脊档案架与平铺毛玻璃视图 (`BookMosaicView`)**：每首本地歌曲默认以大号加粗描边书脊字样、纯哑光无封面顶面及双阶段重度高斯模糊侧脊/正面封面陈列于 3D 多通道档案架（修复悬停抽出倾斜改为严格垂直升降），支持前后档案无缝循环、Slot 对象池与分帧绘制消除卡顿、远景平滑雾化、`uSlotFade` 淡入淡出、鼠标中键移动视角、点击渐清及平滑放回动画；同步在顶部新增 `平铺毛玻璃` 视图入口，以无字无缝平铺封面配合邻界混色、**方案 A 柔和光学窗**（边缘毛玻璃柔融 + 中心清晰）与**毛玻璃虹膜叠化 (`frost-iris`)** 翻页动效呈现，点击任意封面均可打开详情内页。
  - **加载校准遮罩、仿下载页高级筛选与双页展开内页**：在 `SideRail` 新增「工作区模式（搜图下载 | Book 模式）」与「进入 Book 档案库」入口；新增 `RhineLoadingVeil`（进入/主题校准/刷新）与筛选切换 `RhineFilterTransitionHud`；新增可折叠 `BookFilterPanel` 高级筛选矩阵（复用 `StarRangeSlider`/`PpRangeSlider`/`SelectField` 与高频词条，支持来源/模式/键数/状态/评级/星数/PP/BPM/时长/LN%/谱师与 8 维双向排序）；支持右中 `ACCESS BOOK` 浮卡收起/展开记忆；双页 Spread 展示 `01 难度一览`、`02 历史成绩` 与 `03 曲目详档`。
- **Filter 存档功能与默认收起右侧栏（含浏览位置与上下文保存/恢复）**（`server/filterArchives.ts`, `server/index.ts`, `src/utils/filterArchive.ts`, `src/components/FilterArchiveRail.tsx`, `src/components/TitleBar.tsx`, `src/components/FilterPanel.tsx`, `src/App.tsx`）：
  - 在标题栏新增对称「存档」开关（默认收起）并在筛选栏新增快捷 `存档` 按钮，支持 `2xl:`（`>=1536px`）内联停靠与 `<=xl` 右侧覆盖抽屉两种响应式形态。
  - 支持将当前搜索状态（全部筛选选项、搜索框内容、存档名称、创建时间与可选「当前页面浏览位置与前后上下文」）持久化保存至 `data/filter-archives.json`，提供关键词过滤、置顶、内联重命名、覆盖更新与两步安全删除。
  - 恢复含浏览位置的存档时，支持自动翻页或深层偏移窗口直跳并附带「向上加载更早谱面 / 回到第 1 页」上下文条，在 `Lazer`、`列表` 与 `卡片` 视图下自动定位高亮目标曲目；若原曲变动则自动降级定位至相邻上下文并提供「查看原谱面」详情入口。

### Changed
- **PP 情景预设库升级为左右主从分栏层级**（`src/utils/pp.ts`, `src/components/PpScenarioLibrary.tsx`, `src/components/FilterPanel.tsx`, `src/components/PpCalculatorPanel.tsx`）：
  - 将 `NM 常速`、`DT 1.5x`、`HT 0.75x`、`变速 Rate` 与 `自定义` 5 个主词条独立为左侧垂直主模式轨道（带模式色条、副注与当前生效指示点），右侧独立面板展示去冗余前缀、突出准度/倍速与黄彩比/Miss 的副词条网格，清晰区隔主词条与副词条关系。

### Fixed
- **修复窄屏抽屉堆叠层级与双侧栏横向收缩**（`src/App.tsx`）：将左右窄屏抽屉移至根节点 `z-50` 层级以免顶部标题栏遮挡抽屉关闭按钮，并为 `<main>` 添加 `min-w-0` 防止双侧栏展开时横向溢出。

## [1.6.3] - 2026-11-24

### Added
- **扩展 PP 筛选与计算器的 DT / HT / 变速多维情景预设库与自定义持久化**（`src/utils/pp.ts`, `src/components/FilterPanel.tsx`, `src/components/PpCalculatorPanel.tsx`）：
  - 在 `src/utils/pp.ts` 内置 35 组覆盖 **`NM 常速`**、**`DT 1.5x`**、**`HT 0.75x`** 与 **`变速 Rate` (`0.85x–1.4x`)** 的典型 Mania 表现组合（含对应准度 `94%–100% SS`、黄彩比 `1.5:1–8:1` 与 `0–8 Miss`），支持 `localStorage` 自定义命名持久化（上限 24 条、自动去重与跨面板实时同步）。
  - 升级 `FilterPanel` PP 情景浮层：新增五标签情景库、视口自适应上下弹出与最大高度约束、常用区间补充至 `1000+`；在自定义区新增倍速输入窗+滑块+快捷档、准度快捷档、黄彩比实时彩占/折算准度读数+快捷档、Miss 快捷档及「`+ 存为自定义`」持久化保存栏；右侧触发按钮支持溢出省略，收起态徽章同步显示完整情景标签。
  - 在 `PpCalculatorPanel` 同步加入同类多标签快捷情景栏与自定义情景保存能力，并联动 `LazerSongSelect` 左侧 PP 速览（自动跟随筛选倍速切换 HT/NM/DT 并套用黄彩比/Miss/Mod）。

### Changed
- **完善 `Miss > 0` 情景下的后端星数上界反推**（`server/pp.ts`）：在 `deriveStarBoundsFromPpFilter()` 中对失误大于 0 的 DT/HT/NM 组合补充保守准度折损下界估算，在上游搜索阶段即可合理收窄最高星数并保证零漏召回。

## [1.6.2] - 2026-11-24

### Changed
- **星数与 PP 滑块升级为更扁长的 `24×14px` 纯色矩形手柄，并提升有限上限至 `15.0★` / `2000pp`**（`src/components/StarRangeSlider.tsx`, `src/components/PpRangeSlider.tsx`, `src/components/FilterPanel.tsx`）：
  - 将左右滑动手柄由 `10×20px` 竖向短块升级为更扁更长的 `24×14px` 扁平圆角纯色矩形，改用内缩定位以在左右端精准贴齐 `12px` 滑轨且不遮挡数值胶囊；
  - 将星数滑块与手动输入上限由 `10.0★+` 提升至 `15.0★`（尾段留出 `∞` 档位），将 PP 滑块与手动输入上限提升至 `2000pp`（尾段留出 `∞` 档位），微调第 3 行栅格比例保证窄窗口不挤压轨道。

### Fixed
- **彻底修复拖动右侧上界滑块在「无穷 (`∞`) ↔ 有限数值」边界反复抽搐跳动的问题**（`src/components/StarRangeSlider.tsx`, `src/components/PpRangeSlider.tsx`）：
  - 将清除复位图标改为固定占位槽（无条件占位 + 禁用/隐形态切换）、为上下界数值胶囊与编辑框设定等宽 `rem` 尺寸，消除切换 `∞` 与有限值时右侧胶囊/按钮显隐导致 `flex-1` 滑轨宽度跳变引发的坐标反馈震荡；
  - 同步在拖拽期间冻结滑轨边界矩形并记录手柄抓点偏移量 (`grabOffset`)，命中手柄点击不瞬间跳值，靠近滑轨末段设置清晰的非震荡回滞区 (`15.0★` vs `≥15.2` → `∞`、`2000pp` vs `≥2025` → `∞`)。

## [1.6.1] - 2026-11-24

### Changed
- **加粗星数双滑块滑轨与扁平圆角纯色矩形手柄**（`src/components/StarRangeSlider.tsx`）：将星数光谱滑轨由 `8px` 加粗至 `12px`，左右双滑块升级为 `10×20px` 扁平圆角纯色矩形（`rounded-[4px] bg-osu`，去除了白边与投影）。
- **新增同步风格 PP 范围双滑块 `PpRangeSlider`**（`src/components/PpRangeSlider.tsx`, `src/components/FilterPanel.tsx`）：将主筛选栏中的 PP 上下限输入替换为与星数滑块同风格的 `0–1000pp` 双滑块（`12px` 滑轨 + `10×20px` `bg-lazer` 扁平圆角纯色矩形手柄 + 点击胶囊直输上限至 `5000pp` + 一键复位 + 情景按钮集成）。

## [1.6.0] - 2026-11-24

### Added
- **PP 计算自定义黄彩比滑块与数值输入窗**（`src/utils/pp.ts`, `src/components/PpCalculatorPanel.tsx`）：
  - 新增「自定义黄彩比 (彩300 : 黄300)」控制卡片，提供连续滑动条（`0–20`，步进 `0.1`）与同步数值输入框（`0–999`，带 `: 1` 后缀及一键「直算」清除），实时显示双视角比值（`彩:黄` / `黄:彩`）、彩 300 占比与折算准度，并修复 `maRatio = 0` 的全黄边界计算。
- **Lazer 风格星数上下界双滑块 `StarRangeSlider`**（`src/components/StarRangeSlider.tsx`, `src/components/FilterPanel.tsx`）：
  - 在搜索筛选面板常驻 Lazer 选歌风格官方光谱双滑块（`0.0★–10.0★+ / ∞`），支持指针捕获双柄自由拖动设定下界/上界、键盘微调、点击星数胶囊精准编辑与一键复位，并移除「高级筛选」中冗余的纯数字星数输入框。
- **给定 / 自定义情景下的大致 PP 范围筛选**（`server/pp.ts`, `server/search.ts`, `server/index.ts`, `server/types.ts`, `src/types.ts`, `src/components/FilterPanel.tsx`, `src/components/BeatmapCard.tsx`, `src/components/BeatmapListRow.tsx`, `src/components/LazerSongSelect.tsx`, `src/components/BeatmapDetailModal.tsx`, `src/components/FastBatchModal.tsx`, `src/App.tsx`）：
  - 在筛选主栏右侧新增「大致 PP」上下限输入与悬浮「情景」配置浮层（含常用 PP 区间、8 组给定情景预设、自定义准度/倍速/黄彩比/Miss/Mod 与「含未上架谱面」模拟选项）；
  - 后端新增 `server/pp.ts` 分析反推公式 `deriveStarBoundsFromPpFilter()`，自动将情景 PP 区间换算为上游 `osu.direct` / `Sayobot` 星数与状态过滤范围后再按单难度精确匹配，并使列表 `.chip-pp`、Lazer 难度行及详情计算器实时响应当前筛选情景。
- **左侧栏一键启动 osu!stable / osu!lazer**（`server/config.ts`, `server/library.ts`, `server/installer.ts`, `server/index.ts`, `src/api.ts`, `src/components/SideRail.tsx`, `src/App.tsx`）：
  - 新增 `POST /api/game/launch` 接口与 `SideRail`「启动 Stable」「启动 Lazer」按钮：启动前自动检测已运行进程并优先切至前台以防 `osu!stable` 弹出双开警告，未运行时脱离启动并在缺失路径时引导至设置面板；同步优化 `SideRail` 与 `FilterPanel` 垂直间距，确保 `1280×720` 与 `1040×680` 下无滚动遮挡与按钮文字裁切。

## [1.5.0] - 2026-11-23

### Added
- **极速跨页批量下载模式 + IPv6 双栈/分流网络引擎**（`server/fastBatch.ts`, `server/network.ts`, `server/installer.ts`, `server/index.ts`, `server/types.ts`, `src/types.ts`, `src/api.ts`, `src/components/FastBatchModal.tsx`, `src/components/SideRail.tsx`, `src/components/SettingsModal.tsx`, `src/App.tsx`）：
  - 新增纯文本极简「快速批量下载」工作台：支持按当前筛选条件自定义目标下载数量（`1–500` 首，含 `10`/`25`/`50`/`100`/`200` 快捷档），自动跨页搜索补齐目标数量并跳过本地已装曲目，仅展示编号、歌名、艺术家、难度胶囊与实时速率/协议标签，不加载封面、音频与详情页以消除界面开销；
  - 后端新增高并发多镜像负载均衡调度（`concurrency: 1–12`，按单源在途数 / 历史带宽 EWMA / 429 冷却期智能分流）、`DNS` 5 分钟内存缓存、`undici` 连接池复用（16 连接/源）、ZIP 尾目录异步极速校验 (`verifyOszFileFast`，跳过整包同步解压)、Stable 直投 `.osz` 及 Lazer 合并批量 IPC 导入（每 15 首触发一次）；
  - 全站与设置弹窗/批量工作台新增 **IPv6 网络栈策略**（`auto` 自动双栈 Happy Eyeballs、`ipv6_first` IPv6 优先、`ipv6_only` 仅 IPv6、`ipv4_first`、`ipv4_only`）与批量直连优先/仅直连分流选项，实时显示本机 IPv6 就绪状态与 IPv6/IPv4/代理命中计数。

### Changed
- **全局默认字号缩放调整为 `120%`，并完善谱面预览弹窗 120%–125% 布局适配**（`server/config.ts`, `src/constants.ts`, `index.html`, `src/index.css`, `src/App.tsx`, `src/components/SettingsModal.tsx`, `src/components/OverlayApp.tsx`, `src/components/ManiaPreviewModal.tsx`, `src/components/FilterPanel.tsx`）：
  - 默认 `fontScale` 从 `1.0` 提升为 `1.2`（`120%`），全新启动与「恢复默认」即采用更易读的大号字体；
  - 扩充 `ManiaPreviewModal` 左侧控制栏响应式宽度（`clamp(268px,16.75rem,320px)`）并新增 `.segmented-compact` / `.segmented-auto`，彻底消除 `120%` 字号下「播放倍速」「谱面方向」「LN 长条速选」分段按钮文字拥挤与裁切问题。

### Fixed
- **Lazer 初次展开默认难度平滑左移**（`src/index.css`）：通过 `--diff-x` 变量将 `@keyframes lazer-diff-in` 终点与 `.lazer-diff-row[data-active="true"]` 对齐（`-8px`），消除点击歌曲展开难度时首个默认选中难度先归零再瞬间跳至 `-8px` 的闪烁感。
- **优化列表视图点开详情弹窗的滚动流畅度**（`src/index.css`, `src/components/BeatmapListRow.tsx`, `src/components/BeatmapCard.tsx`, `src/components/BeatmapDetailModal.tsx`, `src/App.tsx`）：为列表/卡片启用 `content-visibility: auto` 与 `memo` 记忆化、移除列表缩略图 `backdrop-blur-md`/`will-change-transform` 与 `data-has-bg="true"` 下弹窗内部冗余毛玻璃叠加，并为 `.modal-surface` 与详情页滚动容器添加独立的 GPU 合成层 (`isolation: isolate; contain: layout style paint; overscroll-contain`)，大幅降低百行列表背景叠加详情弹窗时的滚动合成掉帧。
- **统一 `LN%` 与 `Rice` / `Hybrid` 谱面倾向标签语义并优化详情表列宽**（`src/constants.ts`, `src/components/LazerSongSelect.tsx`, `src/components/BeatmapCard.tsx`, `src/components/BeatmapListRow.tsx`, `src/components/BeatmapDetailModal.tsx`）：扩展 `getLnCategory()` 返回 `LnCategoryInfo`（`label: "LN XX%"`、`styleTag: "单键 Rice" | "综合 Hybrid" | "长条 LN"`、`fullLabel: "Rice · LN XX%" | "Hybrid · LN XX%" | "LN XX%"` 及双占比 `tooltip`），消除此前 Lazer 左侧属性条显示 `LN% 13%` 而难度胶囊显示 `Rice 13%` 的语义矛盾，并放宽详情弹窗至 `max-w-[960px]` 且收紧表格水平内边距，确保 `Hybrid · LN XX%` 完整无裁切展示。

## [1.4.1] - 2026-11-23

### Added
- **全局界面字体大小自定义缩放**（`server/types.ts`, `server/config.ts`, `src/types.ts`, `src/constants.ts`, `src/App.tsx`, `src/components/SettingsModal.tsx`, `src/components/OverlayApp.tsx`, `index.html`）：
  - 在设置弹窗「界面主题、字体与桌面背景」新增 **界面字体大小** 设置项，支持 4 档快捷预设（`紧凑 90%`、`标准 100%`、`偏大 110%`、`大号 120%`）与 `85%–125%` 连续滑块实时预览，取消不覆盖原配置，保存后持久化至 `config.json` 与 `localStorage`。
  - 通过 `--ui-font-scale` 驱动根字号并在 Tailwind v4 `@theme inline` 中固定 `--spacing: 4px`，使全站 `rem` 文字及控件字号同步放大/缩小而保持布局间距紧凑不臃肿。
- **「回到顶部」与 Lazer「回到选中歌曲」快捷定位导航**（`src/App.tsx`, `src/components/LazerSongSelect.tsx`）：
  - 卡片与列表视图向下滚动后在右下角显示悬浮「回到顶部」按钮（自动避让底部试听条）。
  - Lazer 选歌轮盘内当当前选中歌曲滑出视口时自动提示「回到选中 ↑/↓」按钮，滚动过首屏后同步显示「回到顶部」按钮，并复用 GPU 居中滚动定位。
- **超长歌名/难度名跑马灯组件 `<MarqueeText>`**（`src/components/MarqueeText.tsx`, `src/index.css`, `src/components/LazerSongSelect.tsx`, `src/components/AudioPlayerBar.tsx`, `src/components/BeatmapCard.tsx`, `src/components/BeatmapListRow.tsx`）：
  - 基于全局共享单例 `ResizeObserver` 仅对实际溢出的单行文本启用往返平滑滚动与右缘渐隐，完整呈现 Lazer 选歌卡片/展板/底部试听条与卡片/列表视图（悬停触发）的超长标题。

### Changed
- **默认主题调整为「瓷器白 (`light`)」，背景图默认不透明度调整为 `75%`**（`server/config.ts`, `index.html`, `electron/main.ts`, `src/App.tsx`, `src/components/TitleBar.tsx`, `src/components/SettingsModal.tsx`, `src/components/OverlayApp.tsx`, `src/index.css`）：
  - 全新配置下默认启用瓷器白浅色主题，Electron 主窗初始底色同步匹配主题配色，消除启动瞬间的深色闪屏；
  - 默认桌面/封面背景不透明度由 `22%` 提升至 `75%`（滑块上限同步开放至 `4%–100%`），并微调瓷器白次级文本与 `data-has-bg="true"` 玻璃层遮罩对比度以兼顾背景氛围与文字清晰度。
- **全面强化中文字号与字重表现**（`src/main.tsx`, `src/index.css`, `src/components/SideRail.tsx`, `src/components/SettingsModal.tsx`, `src/components/BeatmapDetailModal.tsx`, `src/components/PpCalculatorPanel.tsx` 等全部组件）：
  - 引入 `@fontsource/noto-sans-sc/600.css` 并设定正文默认 `500` 字重，将全站像素字号统一升级为可缩放的 `rem` 层级，显著加粗并放大左侧栏、设置弹窗、详情页难度表及 PP 计算器中的中文标签、标题与说明文字。
- **消除左侧栏重复收起按钮**（`src/components/SideRail.tsx`, `src/App.tsx`）：移除左侧栏右上角冗余的折叠按钮，统一保留左上角标题栏中的收起/展开控制。
- **移除「刷PP」与「日常练习」预设及附加词条**（`src/constants.ts`, `src/components/SideRail.tsx`, `src/components/BeatmapDetailModal.tsx`, `src/components/SettingsModal.tsx`, `src/components/LibrarySyncModal.tsx`, `src/components/BeatmapCard.tsx`, `src/components/BeatmapListRow.tsx`, `src/components/LazerSongSelect.tsx`）：简化双客户端标签为纯粹的 `Lazer` / `Stable` / `双端同步`。
- **Lazer 主界面锁定外层视口滚动、消除难度展开区横向滚动条并优化多窗口适配**（`src/App.tsx`, `src/components/FilterPanel.tsx`, `src/components/LazerSongSelect.tsx`, `src/components/AudioPlayerBar.tsx`, `src/index.css`）：
  - 在 `Lazer` 模式下将 `<main>` 与选歌舞台锁定为视口高度自适应弹性布局（`overflow-hidden`），切换回 Lazer 时自动重置外层 `scrollTop = 0`，保证主界面整体不再上下滑动，仅右侧选歌卡片轮盘与左侧展示区按需内部滚动。
  - Lazer 选中卡片展开的难度列表容器增加 `overflow-x-hidden` 与左内边距留白（`pl-2.5`），并将 `.lazer-diff-enter` 填充模式改为 `backwards`，彻底消除悬浮/激活左移时触发的底部水平滚动条。
  - Lazer 模式下展开「高级筛选」改为悬浮毛玻璃浮层展示；响应 `1040×680` 至 `1920×1080`+ 多窗口尺寸自适应调整封面高度、左侧栏宽度（`--sidebar-w`）、弧形轮盘振幅及窄屏难度行信息密度。

## [1.4.0] - 2026-11-23

### Added
- **全窗口动态封面背景与主色调自动配色**（`src/App.tsx`, `src/utils/themeColor.ts`, `src/components/LazerSongSelect.tsx`, `src/index.css`）：
  - 默认呈现模式调整为 **`lazer`**，并在 Lazer 模式切换曲目时将整个桌面窗口背景双缓冲交叉淡入为高透明度当前曲目封面（`html[data-has-bg="true"]` 下各玻璃层自动呈现克制半透效果）。
  - 新增 `src/utils/themeColor.ts`（`extractDominantColor` 24 区间色相直方图提取 + `deriveAccentVariables` / `applyAccentVariables`），自动提取当前背景图鲜明主色调并联动 `--t-osu`、`--t-lazer`、`--pp-*` 与环境微光变量。
- **自定义桌面背景图、8 套主题与强调色配置**（`server/types.ts`, `server/config.ts`, `server/index.ts`, `src/api.ts`, `src/constants.ts`, `src/components/SettingsModal.tsx`, `src/components/TitleBar.tsx`, `src/components/OverlayApp.tsx`）：
  - 主题从 3 套扩展至 **8 套**（暗色 4 套：`dark` / `stone` / `midnight` / `forest`；浅色 4 套：`light` / `paper` / `latte` / `sakura`），标题栏升级为分组弹出主题选择器。
  - 设置弹窗新增「界面主题、动态配色与桌面背景」面板：支持 **10 组预设强调色 + 自由拾色器**、本地图片上传 / 网络链接背景图（`GET /api/media/custom-bg`、`POST /api/config/background`、`DELETE /api/config/background`）、**背景图不透明度滑块 (`4%–75%`)**，以及「Lazer 模式随选中歌曲更换桌面背景」「主题强调色随背景图主色调自动改变」两项独立开关（支持实时预览与取消还原）。
- **顶部筛选搜索栏与左侧栏可收起 / 展开**（`src/components/FilterPanel.tsx`, `src/components/SideRail.tsx`, `src/components/TitleBar.tsx`, `src/App.tsx`）：
  - 桌面左侧栏可在标题栏与侧栏顶部一键收起/展开，折叠后主工作区自动扩宽并持久化至 `localStorage`（`osu4k-sidebar-collapsed`）。
  - 上方 `FilterPanel` 支持收起为紧凑单行搜索条 + 筛选摘要胶囊（`osu4k-filter-collapsed`）。

### Changed
- **`pbakaus/impeccable` 风格左侧栏与底部试听浮窗重构**（`src/components/SideRail.tsx`, `src/components/AudioPlayerBar.tsx`, `src/index.css`）：
  - 左侧栏改为克制编辑风排版（机械感三段式目标胶囊、下划线式格式切换、`5px` 圆点预设索引与单线表格曲库摘要，去掉套娃卡片边框）。
  - 底部 `AudioPlayerBar` 改造成自适应居中圆角胶囊浮窗（圆形专辑缩略图、圆形播放键、`2px` 极细 `.impeccable-range` 滑轨与极简胶囊下载按钮）。
- **品牌更名与黑白粗线简约图标**（`src/components/TitleBar.tsx`, `index.html`, `electron/main.ts`）：主标题与托盘更名为 **`OSU!Downloader!`**，重绘纯单色高对比粗线条圆环下载图标（`LaneEmblem`）。
- **osu!lazer 风格全套离线字体**（`src/main.tsx`, `src/index.css`, `package.json`）：改为打包内嵌 `Quicksand`、`Outfit`、`Exo 2`（几何科技数字）与 `Noto Sans SC`（简体中文配套）+ `JetBrains Mono`。

## [1.3.1] - 2026-11-23

### Changed
- **极简扁平化按钮设计**（`src/index.css`, `FilterPanel.tsx`, `BeatmapCard.tsx`, `BeatmapListRow.tsx`, `LazerSongSelect.tsx`, `OverlayApp.tsx`, `ManiaPreviewModal.tsx`）：移除主按钮与卡片试听按钮的渐变底色、顶部高光内阴影及彩色光晕阴影，改为纯色扁平填充与干净的悬停状态过渡。
- **Mania 预览舞台严格 16:9 比例与真实材质动效**（`ManiaPreviewModal.tsx`, `maniaEngine.ts`, `server/skins.ts`）：
  - 预览主画布采用 `ResizeObserver` 锁定严格 `16:9` 比例，对齐 `osu!mania` 480p 轨道坐标系与 768p/`@2x` 1536p 纹理缩放规则。
  - `mania-stage-bottom` 以选定的 `1.50x` 倍率按 `BottomCentre` 不拉伸绘制在最上层，强制以 `60 FPS` 播放，并使用独立 `1x` 播放态时钟（暂停时立即定格）；内置 `SkinAnimator` 支持 240 帧 `ImageBitmap` 完整 LRU 流式缓存（`36f-2` 210 帧全程丝滑不卡顿），其余光效/长条动画尊重皮肤配置（缺省默认 `60 FPS`）。
  - 移除本地皮肤假 CSS/Canvas 渐变光效，接入真实 `mania-stage-light`（`ColourLight#` 乘法着色）、`lightingN`（点击/松手加法帧）与 `lightingL`（长按循环加法帧）渲染。

### Fixed
- **Windows 11 浮窗 Acrylic 真模糊生效**（`electron/main.ts`, `electron/preload.cjs`, `OverlayApp.tsx`, `src/index.css`）：移除破坏 DWM Acrylic 合成的 `frame: false` 与 `win.setOpacity()` 调用，改用 `titleBarStyle: 'hidden'` + `titleBarOverlay: false` + `backgroundMaterial: 'acrylic'` 与原生主题同步，并通过 `--mac-tint-alpha` CSS 变量实时控制毛玻璃底色浓度。
- **无完整本地音频谱面预览卡死 10 秒**：不再回落到官网 10 秒试听 MP3；无完整音频时以静音软件时钟完整推进全曲并显示「静音时间轴 · 16:9」提示。
- **音符过线残留与球皮/CANTARELLA 长条错位**：单键过判定线及长条过尾部时间立即从舞台消失；长条身体精确起止于头尾中心赤道以消除球皮底部多余凸出；对省略 `NoteBodyStyle` 的皮肤默认使用 Stretch (`0`) 并在缺省 `NoteImage#T` 时自动翻转头部作为长条尾部（修复 `[雪] Project CANTARELLA` 等胶囊长条显示）。

## [1.3.0] - 2026-11-23

### Added
- **osu!mania 谱面实时预览器**（`ManiaPreviewModal.tsx`, `maniaEngine.ts`, `server/preview.ts`, `server/skins.ts`）：
  - 完成下载后（或针对任意本地 Stable / Lazer 已装 Mania 谱面）即可打开演示预览窗口，支持 **可拖动 NPS 密度进度条**、**暂停/继续/±5s/重头**、**播放倍速 (`0.5x`–`1.5x`)**、**流速控制 (`1–40`，还原 osu!stable `13720/speed * hitPos/480` 与 BPM+SV 绿线联动)**、**下落/上升方向切换** 与 **右侧可上下滑动/缩放/跟随的缩略图**。
  - 支持扫描并切换本机 `D:\OSU\Skins` 全量本地皮肤（自动识别游戏当前激活皮肤 `osu!.<user>.cfg`）与 3 套内置极简演示皮肤（条形/圆珠/箭头）；内建零依赖 **PerCy 超长 LN 贴图无损裁切引擎**（`cropPngTopRows`），完美还原 `36f-2` 等 38,000px+ 长条纹理。
- **macOS 毛玻璃浮窗模式与游戏内实时加载**（`OverlayApp.tsx`, `electron/main.ts`, `server/installer.ts`）：
  - 新增始终置顶的 **Windows 11 Acrylic + macOS Vibrancy 磨砂浮窗**（支持红黄绿红绿灯折叠为 64px 极简搜索条/隐藏/展开主窗、透明度滑块、系统托盘与可配全局热键 `Alt+Shift+O`）。
  - 支持在 `osu!lazer` 与 `osu!stable` 运行时下载后自动触发客户端导入加载，并提供 `POST /api/game/load` 支持对已安装谱面一键「再次导入」在游戏内加载。

### Fixed
- 修复 `SelectField.tsx` 在使用 `<optgroup>` 分组选项时首组未命中即提前返回导致显示标签不随选择更新的问题，并为预览弹窗添加拖拽防误选保护。

## [1.2.0] - 2026-11-22

### Added
- **全视图滚底自动加载更多**：在 `卡片 (grid)`、`列表 (list)` 与 `Lazer (lazer)` 三种呈现形式下均接入基于对应滚动容器的 `IntersectionObserver` 自动加载（含并发锁、搜索纪元竞态过滤、错误熔断重试与 Lazer 键盘翻页预取）。
- **Ranked 谱面大致 PP 展示与多情景计算器**：
  - 新增 [src/utils/pp.ts](src/utils/pp.ts)：实现 `ppy/osu` Mania 准度制 PP 引擎（含物件长度加成、Miss 扣减、`EZ`/`NF`/`Classic` Mod 倍率、Mania `320:300 (MA 比)` 折算及 `HT`/`DT` 自定义倍速等效星数与 BPM 估算）。
  - 新增 [src/components/PpCalculatorPanel.tsx](src/components/PpCalculatorPanel.tsx)：内嵌于 [BeatmapDetailModal.tsx](src/components/BeatmapDetailModal.tsx)，提供实时 PP 与 4 档（95%/98%/99%/100% SS）情景对比矩阵、准度/倍速滑块、Mod 与 MA 比切换，以及未上架谱面「模拟上架计算」模式。
  - 在 `卡片`、`列表`、`Lazer` 轮盘与展开难度行对 `ranked`/`approved` 谱面展示可点击的 `~XXXpp`（`.chip-pp`）徽章；在 `Lazer` 左侧楔形面板内置 `HT / NM / DT` 快速切换 `PP 速览` 条；详情弹窗难度表新增 `大致 PP (98%/SS)` 列。

### Changed
- **Lazer 选歌界面动效性能优化**：
  - 解耦 `.lazer-slot`（纯 rAF 弧线位移 + `contain: layout style`）与 `.lazer-slot-inner`（点击/悬停水平滑移），消除滚动与切换动画冲突。
  - 改用批量先读后写、视口裁剪与增量写入的 `updateArcPositions()`；使用 `React.memo` 封装 `LazerCarouselSlot` 并仅对当前激活项挂载交错入场（`.lazer-diff-enter`）的难度列表；采用双缓冲背景交叉淡入（`blur-lg`）并移除轮盘卡片内 `backdrop-blur` 堆栈开销。

### Fixed
- 修复 [BeatmapDetailModal.tsx](src/components/BeatmapDetailModal.tsx) 新增 `大致 PP` 列后难度表星数胶囊内部 `★` 与星数数字折行的问题，并为全部视图星数胶囊补齐 `whitespace-nowrap shrink-0 leading-none` 防护。

## [1.1.0] - 2026-11-22

### Added
- **Song 选项卡三形态呈现切换**（`卡片 grid` / `列表 list` / `Lazer 选歌轮盘 lazer`），状态自动持久化至 `localStorage` 与 `config.json` (`viewMode`)：
  - 新增紧凑高密度列表组件 `src/components/BeatmapListRow.tsx`。
  - 新增 osu!lazer 风格选歌轮盘组件 `src/components/LazerSongSelect.tsx`：基于 `requestAnimationFrame` + CSS 变量 `--arc-x` 的二次曲线弧形滚动偏移、手风琴平滑展开/收起难度列表、左侧楔形大封面展示与 4 项属性动态进度条 (`SR` / `OD` / `HP` / `LN%`)、切歌自动试听开关及全键盘快捷键导航（`↑↓/WS`、`←→`、`Space`、`Enter`）。
  - 在 `src/index.css` 新增适配三套主题的 `--lazer-*` 语义色阶、GPU 合成动效类（`.animate-view-in`、`.lazer-slot`、`.lazer-diff-accordion` 等）。
- **结构化运行日志系统**：
  - 新增 `server/logger.ts`：向控制台与 `data/logs/server.log` 写入带时间戳和作用域的结构化日志，单文件超过 2 MB 自动轮转至 `server.log.1`。
  - 在 `server/index.ts`、`server/network.ts`、`server/downloader.ts` 接入启动/关闭、配置更新、代理与镜像测速、下载排队/完成/失败、搜索异常及 Lazer 批量导入日志。
  - 新增 `GET /api/logs?lines=120` 检索接口。
- **Git 版本管理与新对话交接文档**：
  - 初始化 Git 仓库（`main` 分支）并完善 `.gitignore`。
  - 新增 `README.md`、`AGENT.md`、`CHANGELOG.md` 与 `docs/DEVLOG.md`。

## [1.0.0] - 2026-11-22

### Added
- **Web MVP 核芯功能**：
  - 免登录搜索与下载：支持 `osu.direct` + 小夜镜像（Sayobot）双源搜索与自动故障转移；内置 7 个下载源（小夜自动/腾讯、Nekoha、osu.direct、BeatConnect、Nerinyan、可选官方源）。
  - 本地代理自动路由：默认探测 `127.0.0.1:6174`，支持多节点延迟测速推荐。
  - 双客户端协同（Stable `D:\OSU` + Lazer `D:\OSU\OSUlazer\osu-lazer`）：支持自动解压/保留 `.osz`、Lazer 运行中自动 IPC 导入与待导入队列批量导入、本地曲库扫描查重、Stable → Lazer 零流量同步打包。
  - Mania 4K 全量筛选、LN% 长条占比估算与 Rice/Hybrid/LN 分类、封面图缓存与底部音频试听栏。
- **Electron 桌面客户端**：
  - 新增 `electron/main.ts` 与 `electron/preload.cjs`，提供无边框自定义标题栏、原生路径选择对话框、外部官网链接唤起与 `electron-builder` 免安装打包（`release/win-unpacked/osu-4k-downloader.exe`）。
- **UI 精修与三主题体系**：
  - 新增三套简约主题实时切换（`曜石黑`、`瓷器白`、`浅咖啡`）。
  - 集成离线 `@fontsource` 四字体层级（`Plus Jakarta Sans`、`Inter`、`Space Grotesk`、`JetBrains Mono`）。
  - 为本地已安装谱面增加四边金色框体（`.card-installed` / `.card-installed-both`）与高对比金色徽章（`.chip-gold`）。

### Fixed
- 修复卡片悬停动画过程中卡片中间闪烁线条的问题：移除整体 `translateY` 位移，新增 `.cover-frame` 独立合成层与图片/遮罩 `-inset-[1px]` 溢边。
- 新增 `src/components/SelectField.tsx`，解决 Chromium 原生下拉箭头与自定义箭头重叠的双箭头显示问题。
