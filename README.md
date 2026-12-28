# Pot 看图 v2.1.0 —— 仿 PotPlayer 布局的 Windows 图片/视频查看器（Tauri 2 · Rust 后端 · 内置解码器 · 资源管理器播放列表面板 · 免安装单文件）

深色主题、PotPlayer 风格布局（顶部标题/菜单栏 + 中间黑底画面区 + 右侧播放列表面板 + 底部控制条/进度条 + 状态栏）的本地图片与视频查看器。
**Tauri 2 重写（v2.0.0）**：Rust 后端 + 系统自带 WebView2 + 前端；单文件便携 exe，v2.1.0 内嵌 ffmpeg 9.0.2 静态解码器（zstd 压缩、按需解压）。

**v2.1.0 更新（新增「看视频」：完整 PotPlayer 风格 + 内置解码 + 图片视频混排）**：
- **视频与图片同一列表混排**：打开文件夹时视频与图片一起列出（自然排序）、播放列表与资源管理器树用不同图标区分视频项；点击视频就播、点击图片就看图；上一张/下一张、`↑/↓`、`PgUp/PgDn`、网格视图、搜索/排序/重命名/回收站全部对视频生效；幻灯片/连续播放模式下视频播完自动切下一个，图片仍按间隔轮播。
- **完整 PotPlayer 风格播放体验**：播放/暂停（空格/点击画面/按钮）、进度条拖动 seek 与缓冲显示、时间显示、音量滑条与静音（`M`/滚轮）、倍速 0.5×–2×（`[` / `]`/下拉框）、快退/快进 5 秒（`←/→`）与 30 秒（`Shift+←/→`）、全屏（`F11`/双击）、窗口置顶（`Ctrl+T`）、播放完自动下一项、记忆续播（>3 秒的位置自动恢复）、状态栏显示分辨率/格式/编码/时长/播放模式、当前项高亮同步、暂停时画面中央大播放按钮。
- **内置解码（不再只有 mp4/webm）**：
  - 原生直连（WebView2 直接播放）：mp4 / m4v / webm / mov / ogv（H.264 / VP8 / VP9 / AV1 + AAC / MP3 / Opus / Vorbis / FLAC）。
  - 转封装（`-c copy` 不重编码，秒级）：mkv / flv / ts / m2ts / mpg / mov 等容器里的 H.264+AAC/MP3（→ mp4）或 VP8/VP9/AV1+Opus/Vorbis（→ webm）。
  - 转码（→ H.264/AAC mp4，优先 `h264_nvenc → h264_qsv → h264_amf`，失败自动回退 `libx264 veryfast`）：avi（mpeg4/xvid）、flv（flv1）、wmv、hevc/h265、rmvb、3gp、vob、asf 等。
  - 本地回环图片/视频 HTTP 服务支持 `Range`（206 / `Accept-Ranges` / `Content-Range`），seek 流畅；转封装/转码在后台线程执行并显示进度，可取消/切走自动取消；产物按源文件路径+mtime+大小+模式缓存到 `%LOCALAPPDATA%\PotImageViewer\video-cache\`，再次打开直接命中（实测 104ms）。
  - 解码器懒加载：构建时把 ffmpeg.exe 用 zstd 压缩内嵌进 exe（34.4 MB 载荷），**只有打开非直连视频时才首次解压**到 `%LOCALAPPDATA%\PotImageViewer\bin\ffmpeg-9.0.2-<hash>.exe`（约 0.6 秒，一次性）；图片功能完全不触碰它。
- **字幕**：自动加载同目录同名外挂字幕（srt / ass / ssa / vtt，支持 `<视频名>.zh.srt` 这类后缀；UTF-8 与 GB18030 自动识别）；字幕开关（`V`）、点击「字幕」按钮弹窗选择外挂或 **mkv 内嵌字幕轨**（ffmpeg 抽取显示）；ASS 特效样式不渲染只显示文本。
- 测试：Rust 单元 **30/30**、前端逻辑 **25/25**、隐藏窗口端到端 **18/18**、性能基准检查 **10/10**，全部在 release 与打包后的 `PotImageViewer-Portable-2.1.0.exe` 上通过。实测对比见 [`docs/perf-report.md`](docs/perf-report.md)。

**v2.0.0 更新（Tauri 2 重写）**：便携版从 117.48 MB（Electron）降到 3.63 MB、单文件免解压；功能与界面完整对齐 v1.3.0（播放列表树、长列表滚动定位修复、虚拟滚动、网格、幻灯片、重命名/回收站、快捷键、设置持久化）。v1.3.0（Electron）保留在 tag `v1.3.0` 与对应 Release 可回退。

![单图视图](docs/screenshot-main.png)

![缩略图网格](docs/screenshot-grid.png)

---

## 1. 免安装便携版（推荐直接使用）

**文件**：`PotImageViewer-Portable-2.1.0.exe`（单文件，**38,690,816 字节 = 36.90 MB**，sha256 `886d49cb4d26aca4bec5cad8b12a4e614c0721e87acc4da499acda76747bd189`）。exe 不纳入 git 版本库，随 GitHub Release 附件分发；本地构建产物位于 `dist/`（已 gitignore）。

- **双击即可运行**：不写安装目录、不写注册表，不请求管理员权限；无需解压缓存。
- **运行前提**：Windows 10/11 x64 自带的 **WebView2 Runtime**（Windows 11 预装；Windows 10 若缺失请安装微软 Evergreen Runtime）。
- **用户数据**：`%APPDATA%\PotImageViewer\settings.json`（与 Electron 版同 schema；新增视频相关字段：`videoVolume`、`videoMuted`、`videoSpeed`、`subtitleEnabled`、`subtitleSize`、`subtitleDelayMs`、`videoPositions` 续播表）。解码器解压缓存位于 `%LOCALAPPDATA%\PotImageViewer\bin\`，转封装/转码缓存位于 `%LOCALAPPDATA%\PotImageViewer\video-cache\`（可随时删除）。
- **命令行传路径**（图片、视频、文件夹均可）：
  ```bat
  PotImageViewer-Portable-2.1.0.exe "D:\pics\photo.png"
  PotImageViewer-Portable-2.1.0.exe "D:\videos\movie.mkv"
  PotImageViewer-Portable-2.1.0.exe "D:\pics"
  ```
- **重新打包**：
  ```bash
  npm run fetch:ffmpeg        # 首次：下载 ffmpeg 静态构建到 vendor/ffmpeg/ffmpeg.exe（构建用；已 gitignore）
  npm run pack:portable       # cargo build --release → 复制到 dist/PotImageViewer-Portable-<version>.exe 并打印大小/sha256
  ```
  需要 Rust 工具链（rustc/cargo，本机实测 1.100.1）与 Tauri 2 依赖。Windows 上建议设置较短的 `CARGO_TARGET_DIR`（如 `C:\cargo-target\pot-tauri`）避免长路径链接失败。未提供 `vendor/ffmpeg/ffmpeg.exe` 时仍可构建，但视频解码功能不可用（构建脚本会给出警告）。
- **体积说明**：v2.0.0 为 3.63 MB；v2.1.0 内嵌 ffmpeg 9.0.2 essentials 静态构建（105.4 MB，zstd 压缩后 34.4 MB）→ 36.90 MB。代价：启动相对 v2.0.0 慢约 13–20%（约 +100–160 ms，见 `docs/perf-report.md`）。
- **打包后实测**（`docs/packaged-smoke.json` + 打包 exe 上的完整 e2e 18/18）：传目录启动 `ready=true`、`panelTitle=播放列表`、`treeRootCount=1`、`treeRowCount=13`、`count=12`、首图 1280×720；视频混排/播放/转封装/转码/字幕全部通过；自动退出无残留进程。

---

## 2. 开发模式构建与运行

环境：Windows 10/11 x64、Rust 工具链（cargo ≥ 1.80）、WebView2 Runtime、Node.js ≥ 18（测试/基准/获取 ffmpeg 脚本需要）。

```bash
cd potplayer-image-viewer-tauri
npm run fetch:ffmpeg                                # 获取内嵌解码器（首次需要网络）
export CARGO_TARGET_DIR='C:\cargo-target\pot-tauri' # 可选：较短的构建目录，避免 Windows 260 字符链接路径限制
cargo build --manifest-path src-tauri/Cargo.toml --release
# 产物：$CARGO_TARGET_DIR/release/pot-image-viewer.exe
./dist/PotImageViewer-Portable-2.1.0.exe "D:\pics\photo.png"
```

环境变量：`POT_HIDE_WINDOW=1` 保持窗口隐藏；`POT_USER_DATA=<目录>` 覆盖设置目录；`POT_SMOKE_EXIT_MS`/`POT_SMOKE_FILE` 为隐藏窗口冒烟自退；`POT_STARTUP_OUT` 写出“界面就绪”探针；`POT_SELFTEST_OUT`/`POT_SELFTEST_CONFIG` 与 `POT_PERF_OUT`/`POT_PERF_CONFIG` 为隐藏端到端/性能基准入口；`POT_DEBUG_LOG=<文件>` 输出 Rust 侧阶段日志与视频事件日志；`POT_FFMPEG_PATH=<ffmpeg.exe>` 可覆盖内置/外置解码器路径（构建时同样生效，用于测试）。

---

## 3. 功能清单

| 分类 | 能力 |
| --- | --- |
| 打开 | 打开图片/视频 / 打开文件夹（菜单、空状态按钮、`Ctrl+O` / `Ctrl+Shift+O`）；文件/文件夹**拖进窗口**；**命令行传路径**（图片、视频、文件夹） |
| 图片格式 | jpg / jpeg / jpe / jfif / png / gif / bmp / webp / svg / avif / ico（WebView2 解码） |
| 视频格式 | **直连**：mp4 / m4v / webm / mov / ogv（h264/vp8/vp9/av1 + aac/mp3/opus/vorbis/flac）；**转封装（不重编码）**：mkv / flv / ts / m2ts / mpg / mov 等里的 h264+aac/mp3、vp8/vp9/av1+opus/vorbis；**转码**：avi（mpeg4/xvid）、flv（flv1）、wmv、hevc/h265（mkv/mp4）、rmvb、3gp、vob、asf 等 → h264/aac mp4；其余容器/编码只要内置 ffmpeg 能解码即可走转码路径（详见 §4.6） |
| 混排与切换 | 图片与视频在同一列表按名称/时间自然排序混排；`←/→`（图片为上一张/下一张，视频为快退/快进 5 秒）、`↑/↓`、`PgUp/PgDn` 上下切换、`Home/End`（图片首尾；视频开头/结尾）、点击/拖动进度条跳转；当前项高亮同步 |
| 视频播放 | 播放/暂停（空格/点击画面/按钮）、点击画面暂停、进度条 seek + 缓冲条、时间显示 `mm:ss / mm:ss`、音量滑条 + 静音（`M`/滚轮）、倍速 0.5×–2×（下拉框 / `[` `]`）、快退/快进 5s（`←/→`）与 30s（`Shift+←/→`）、全屏（`F11`/双击）、置顶（`Ctrl+T`）、播完自动下一项、续播记忆、转封装/转码百分比进度、状态栏显示 `视频 格式 · 编码 · 时长 · 模式` |
| 字幕 | 自动加载同目录同名外挂字幕 `.srt/.ass/.ssa/.vtt`（兼容 `<视频名>.zh.srt`；UTF-8 / GB18030）；`V` 开关字幕；点击「字幕」按钮弹窗选择外挂或 mkv 内嵌字幕轨（ffmpeg 抽取）；ASS 只显示纯文本 |
| 缩放/旋转 | 滚轮以光标为锚点缩放（2%–6400%）、`+`/`-`、适应窗口（`0`）、实际大小（`1`）、左键拖动平移、左右旋转 90°（`R` / `Shift+R`）——图片模式 |
| 缩略图网格 | `G` 或按钮切换；虚拟滚动 + 缩略图队列/LRU 缓存；视频项显示占位卡片（▶ + 扩展名）；方向键选择、`Enter` 打开、点击回单图 |
| 幻灯片/连续播放 | 图片：空格播放/暂停，间隔 2/3/4/5 秒；视频：空格播放/暂停，播放完自动切下一项；混排连续播放时视频播完→下一项（图片按间隔，视频自动播）；进入网格自动暂停 |
| 文件操作 | `Delete` 先确认再移入 Windows 回收站（与 Electron 版同用 `SHFileOperationW`；图片视频均可）；`F2` 重命名（图片或视频扩展名均可，校验非法字符/保留名/重名） |
| 播放列表面板 | PotPlayer 风格：「播放列表」标题 + 关闭按钮、无专辑标签页、底部「添加 / 删除 / 排序」+ 搜索框；资源管理器树形目录 + 媒体条目（目录懒加载、三角展开、黄色文件夹 / 彩色图片 / 彩色视频图标、当前项高亮自动定位、虚拟滚动）；搜索覆盖目录/图片/视频 |
| 记忆 | 窗口大小/位置/最大化、上次目录与文件、幻灯片间隔、侧栏开关、滚轮模式、排序模式、树根目录、隐藏目录、视频音量/静音/倍速、字幕开关、视频续播位置（最多 200 条） |
| 其他 | 窗口置顶、在资源管理器中显示、快捷键说明（`F1`）、关于对话框、自然排序、损坏图片/视频错误占位、空文件夹提示、Toast、中文错误提示 |

---

## 4. 快捷键

| 按键 | 功能 |
| --- | --- |
| `←` / `→` | 图片：上一张 / 下一张；视频：快退 / 快进 5 秒 |
| `Shift + ← / →`（视频） | 快退 / 快进 30 秒 |
| `↑` / `↓`、`PgUp` / `PgDn` | 上一项 / 下一项（图片、视频通用） |
| `Home` / `End` | 图片：第一张 / 最后一张；视频：跳到开头 / 结尾 |
| `空格` | 图片：幻灯片 播放/暂停；视频：播放/暂停（连续播放） |
| `M`（视频） | 静音开关 |
| `[` / `]`（视频） | 减速 / 加速（0.5×–2×） |
| `V`（视频） | 字幕开关 / 无字幕时打开字幕选择菜单 |
| 滚轮（视频） | 调节音量；滚轮（图片）以光标为中心缩放；「视图」菜单可切换滚轮翻页 |
| 点击画面（视频） | 播放 / 暂停 |
| `+` / `-`、`0`、`1` | 放大 / 缩小、适应窗口、实际大小 100%（图片） |
| 放大后按住左键拖动 | 平移图片 |
| `R` / `Shift+R` | 向右 / 向左旋转 90°（图片） |
| `F11` 或 **双击画面** | 进入 / 退出全屏 |
| `G` | 切换缩略图网格 / 单图视图 |
| 网格中 `←↑→↓` / `Enter` / `Esc` | 移动选择 / 打开选中项 / 返回单图 |
| `Ctrl+B` | 显示 / 隐藏播放列表侧栏 |
| `Ctrl+F` | 聚焦播放列表搜索框（输入即过滤目录/图片/视频；Enter 打开首个匹配；Esc 清空） |
| `Ctrl+T` | 窗口置顶开关 |
| `Ctrl+O` / `Ctrl+Shift+O` | 打开图片或视频 / 打开文件夹 |
| `F2` | 重命名当前项 |
| `Delete` | 将当前项移到回收站（先确认） |
| `Ctrl+E` | 在资源管理器中显示当前项 |
| `F1` 或 `H` | 快捷键说明 |
| `Esc` | 关闭菜单 / 退出网格 / 退出全屏 / 关闭弹窗 |

---

## 4.5 播放列表面板：PotPlayer 风格 + 资源管理器树（目录 + 图片 + 视频）

参考图见 [`docs/potplayer-playlist-reference.png`](docs/potplayer-playlist-reference.png)（标题「播放列表」+ 关闭按钮、深灰底细分隔线、底部「添加 / 删除 / 排序」+ 搜索框；**不显示专辑标签页**）。

- **树根 = 目录**：打开文件夹 / 命令行传路径 / 拖入 / 启动恢复时自动加入并展开；底部「添加」选择任意目录加入为根。
- **目录节点**（黄色文件夹图标 + 左侧三角箭头）：箭头 = 仅展开/折叠（首次展开懒加载子目录与媒体文件）；点击名称/行 = 进入该目录并展开。
- **媒体节点**：图片用彩色图片图标、视频用蓝色胶片播放图标区分；点击即查看/播放；当前项浅色高亮条，自动展开所在目录并滚动到可见（虚拟滚动保持）。
- **底部工具条**：**添加**（目录选择框加入树）；**删除**（从树中移除选中目录，**不删磁盘文件**）；**排序**（名称↑ / 名称↓ / 时间新→旧 / 时间旧→新，树与当前列表同步）；**搜索**（输入即过滤目录与媒体文件，匹配目录自动展开）。
- **持久化**：`treeRoots`、`hiddenFolders`、`sortMode` 写入 `settings.json`。
- **长列表滚动定位**：当前行行号按当前索引动态查表；列表重建保留滚动位置；端到端 `long_list_scroll` 与基准 `long_list_scroll_anchor` 回归覆盖（150/1200 张点第 90 张不跳顶）。

---

## 4.6 视频播放：解码方案与实现

### 4.6.1 三条播放路径
| 路径 | 触发条件 | 实现 | 实测（320×180 样片） |
| --- | --- | --- | --- |
| 直连 `direct` | 扩展名 ∈ {mp4, m4v, webm, mov, ogv}，且 WebView2 能直接解码 | `<video src="http://127.0.0.1:<port>/video?token=..&p=..">`，Rust 本地 HTTP 服务按 `Range` 流式返回源文件（无拷贝、无转码、无解码器解压）；若浏览器报错（如 mp4 里实为 HEVC）自动回退到探测+转封装/转码 | 8 秒 mp4 首次可播 23 ms |
| 转封装 `remux` | 容器非原生（mkv/flv/ts/mpg/mov 等）但编码为 h264 + (aac/mp3/无音频) 或 vp8/vp9/av1 + (opus/vorbis/无音频) | ffmpeg `-c copy`（不重编码）+ faststart → mp4（或 vp9/opus → webm），后台任务 + 进度 | mkv 3 秒 393 ms |
| 转码 `transcode` | 其它（avi/mpeg4、flv1、wmv、hevc/h265、ac3/dts 音频等） | ffmpeg 解码 → H.264/AAC mp4：`-c:v h264_nvenc → h264_qsv → h264_amf` 依次探测可用硬件编码器，失败回退 `libx264 -preset veryfast -crf 21 -pix_fmt yuv420p`，`-c:a aac -b:a 160k`，`-vf scale=trunc(iw/2)*2:trunc(ih/2)*2`，`-movflags +faststart` | hevc mkv 2 秒 561 ms |

- **探测**：`ffmpeg -i` 解析容器/时长/视频编码/分辨率/帧率/音频编码/声道/字幕轨（`video_probe` 命令，纯解析函数有单元测试）。
- **缓存**：转封装/转码产物写入 `%LOCALAPPDATA%\PotImageViewer\video-cache\<hash>.<mp4|webm>`（hash = 源路径+修改时间+大小+模式）；再次打开同一文件直接命中（实测 104 ms）；源文件改动（mtime/大小变化）自动重新生成。转码中切换文件会取消任务并删除半成品。
- **解码器内嵌**：`build.rs` 读取 `vendor/ffmpeg/ffmpeg.exe`（`npm run fetch:ffmpeg` 从 PyPI `imageio-ffmpeg` Windows wheel 获取 gyan.dev essentials 构建，ffmpeg 9.0.2，含 libx264/libx265/libvpx/libaom/libmp3lame/libopus 及 nvenc/qsv/amf/mediafoundation），zstd 压缩到 34.4 MB 嵌入 exe；首次需要时解压到 `%LOCALAPPDATA%\PotImageViewer\bin\ffmpeg-9.0.2-<hash>.exe`（仅管理员/系统可写目录之外的用户缓存；不需联网）。
- **字幕**：`subtitle_find` 扫同目录 `.srt/.ass/.ssa/.vtt`（同名或 `<视频名>.xx.ext`）；`subtitle_read` 自动识别 UTF-8/GBK（GB18030）；`subtitle_extract` 用内置 ffmpeg 把 mkv 内嵌字幕轨 `-map 0:s:N -f srt -` 抽成 SRT；前端 `core.js` 解析 SRT/ASS/VTT 为 cue 列表并按播放时间二分查找显示，字幕延迟 `subtitleDelayMs` 可配置。
- **续播**：播放位置 > 3 秒且距结尾 > 3 秒时保存（`videoPositions`，最多 200 条），切换/退出/每隔 ≥1 秒节流写入；再次打开该视频自动定位并提示“已从 mm:ss 续播”；播完或接近结尾时清除。
- **状态栏**：`视频 MKV(MATROSKA) · H264 / AAC · 0:03 · 转封装` 之类；进度条文本为 `当前时间 / 总时长`，缓冲条显示已缓冲比例，转封装/转码期间显示百分比。

---

## 5. 性能与稳定性（v2.1.0，对照 v2.0.0 / v1.3.0）

完整对照表与口径见 [`docs/perf-report.md`](docs/perf-report.md)。

| 指标 | v2.0.0（Tauri） | v2.1.0（Tauri + 视频） |
| --- | ---: | ---: |
| 便携 exe 体积 | 3.63 MB | **36.90 MB**（内嵌 zstd 压缩 ffmpeg 34.4 MB） |
| release exe 启动到可交互（5 次中位） | 781–795 ms | **896 ms** |
| 便携 exe 启动到可交互（5 次中位） | 784 ms | **945 ms**（min 723） |
| 打开 1200 张目录 | 11 ms | 18 ms |
| 顺序切换 / 随机切换（ms/张） | 5.71 / 7.20 | 6.44 / 8.60 |
| 8000×6000 首次内容 / 温缓存 | 23.7 / 11.1 ms | 41.8 / 16.9 ms（本次受负载偏慢） |
| 大网格渲染 / 首屏缩略图 | 4.1 / 206.3 ms | 5.7 / 194.9 ms |
| 宿主进程工作集（压测后） | 72.3 MB | 28.3 MB |
| 视频：直连 / 转封装（首次）/ 转码（首次）/ 缓存命中 | — | **23 / 393 / 561 / 104 ms** |

> 视频能力懒加载：图片流程不触发解码器；图片相关指标与 v2.0.0 同一量级。**回归项**：exe 因内嵌解码器变大导致启动慢约 13–20%（+100–160 ms），如实记录。

Rust 后端要点：`list_folder` 分批并行 stat + 目录 mtime 键 LRU 缓存（48 个目录）；`probe_image` 只读文件头 ≤256KB 解析图片尺寸；本地回环 HTTP 服务（127.0.0.1 随机端口 + 会话 token，阻塞 accept；`/img` 图片、`/video` 支持 Range）；`trash_image` 专用 STA 线程 + COM 初始化后 `SHFileOperationW(FOF_ALLOWUNDO)`；`long_path` 对 ≥240 字符路径加 `\\?\`；`video.rs` 管理探测/转封装/转码任务/字幕抽取；设置写盘与 Electron 同 schema。

---

## 6. 自测与验证

```bash
npm test               # 前端逻辑单元测试（node --test tests/js/core.test.js）→ 25/25
npm run test:rust      # Rust 单元测试（cargo test --lib）→ 30/30
npm run test:e2e       # 隐藏窗口端到端自测（scripts/run-selftest.js --full）→ 18/18
npm run test:perf      # 隐藏窗口性能基准（scripts/run-perf.js）→ 10/10 检查项
npm run bench:startup  # 启动耗时基准（scripts/bench-startup.js --runs 5）
```

- 端到端 18 步：`app_ready`、`open_folder`、`all_formats_load`、`navigation`、`zoom_pan_rotate`、`tree_panel`、`long_list_scroll`、`video_mixed_list`（图片+视频混排 9 项、点列表视频直接播、直连模式、状态栏、外挂字幕自动加载）、`video_playback_controls`（播放进度前进、暂停冻结、seek、字幕随时间切换、倍速、音量、静音、字幕开关、续播定位、播完自动切到下一项图片）、`video_remux_embedded_sub`（mkv 转封装、内嵌字幕轨抽取显示、缓存重开）、`video_formats_transcode`（webm 直连、avi/flv/hevc 转码、外挂字幕、转码后播放、`↑/↓` 图片视频切换、网格视频占位卡）、`grid_view`、`slideshow`、`rename_delete`、`robustness`、`menus_dialogs`、`settings_persistence`、`cleanup`。报告写入 `docs/selftest-report.json`。
- 测试视频由 `scripts/fixtures.js` 用同款 ffmpeg 现场生成（320×180、2–8 秒，体积几十 KB）：`02-clip.mp4`（h264+aac 直连，配 `02-clip.srt`）、`04-remux.mkv`（h264+aac+内嵌 subrip）、`05-clip.webm`（vp9+opus）、`06-legacy.avi`（mpeg4+mp3）、`07-clip.flv`（flv1+mp3）、`08-hevc.mkv`（hevc+aac，配 `08-hevc.srt`），与 `01-photo.png`/`03-photo.png`/`09-last.png` 混排在 `test/.data/media/`。
- **静默测试约定**：窗口创建为 `visible:false`，测试/基准再加 `POT_HIDE_WINDOW=1`，脚本不调用 show/focus/maximize/全屏/置顶，不移动鼠标不模拟全局键盘；冒烟用 `POT_SMOKE_EXIT_MS` 自动退出。全屏、置顶、桌面截图等会干扰用户的操作不纳入自动 e2e。

---

## 7. 项目结构

```
potplayer-image-viewer-tauri/
├─ frontend/                 # 渲染层（纯静态，打包进 exe）
│  ├─ index.html / styles.css
│  ├─ core.js                # 纯逻辑（自然排序/缩放/虚拟窗口/排序模式/视频扩展名/时间格式化/字幕解析）
│  ├─ bridge.js              # window.potApi → Tauri invoke / 窗口 API / 本地图片视频 HTTP 地址
│  ├─ app.js                 # 主界面逻辑（单图/视频/网格/树形播放列表/幻灯片/重命名/删除/字幕…）
│  ├─ selftest.js / perf.js  # 隐藏窗口 e2e 与性能基准
├─ src-tauri/
│  ├─ Cargo.toml / build.rs（ffmpeg zstd 压缩内嵌）/ tauri.conf.json（含 media-src CSP）
│  ├─ capabilities/default.json / icons/icon.ico
│  └─ src/
│     ├─ main.rs / lib.rs    # 入口、Tauri 命令、AppState、启动/冒烟/selftest/perf
│     ├─ natural.rs          # 自然排序、排序模式、名称校验、图片/视频扩展名
│     ├─ fs_ops.rs           # 目录列表（并行 stat + 缓存，含视频）、重命名、回收站、长路径、MIME
│     ├─ image_meta.rs       # 只读文件头的图片尺寸解析
│     ├─ imgserver.rs        # 127.0.0.1 本地 HTTP（/img 图片、/video Range 视频）
│     ├─ video.rs            # 内嵌 ffmpeg 解压、探测、转封装/转码任务、字幕查找/抽取
│     ├─ settings.rs / pick.rs / capture.rs
├─ scripts/                  # fixtures（含生成测试视频）/ fetch-ffmpeg / run-selftest / run-perf / bench-startup / build-portable
├─ tests/js/core.test.js     # 前端逻辑单元测试
├─ vendor/ffmpeg/            # 构建用 ffmpeg.exe（gitignore，npm run fetch:ffmpeg 获取）
├─ docs/                     # perf-report.md、perf-v2.1.json、perf-tauri.json(v2.0.0)、startup-*.json、selftest-report.json、packaged-smoke.json、截图
├─ dist/                     # 便携 exe（gitignore）
├─ package.json / LICENSE / README.md
```

---

## 8. 已知限制

- **启动**：v2.1.0 因内嵌解码器 exe 36.90 MB，启动比 v2.0.0 慢约 13–20%；如需回到 3.6 MB 级或更快启动，可改用“首次使用时单独下载/旁置 ffmpeg”。
- **首次打开非直连视频**：需解压解码器（~0.6 秒，一次性）+ 转封装/转码时间（与文件大小/编码/是否支持硬件编码有关；4K 长片转码可能数分钟，界面显示进度，可切换取消；已缓存的文件再次打开无需等待）。
- **直连失败回退**：扩展名判断为直连但实际编码不受支持时（如 .mp4 内含 HEVC）自动回退 ffmpeg 探测并转码，首次多花约 0.5–1 秒。
- **字幕**：外挂支持 srt/ass/ssa/vtt（UTF-8/GB18030），ASS 特效样式不渲染；mkv 内嵌文本字幕可抽取显示，图形字幕（PGS/VobSub）不支持。
- **视频缩略图**：网格中为占位卡片，不逐帧解码。
- 未实现二次启动单实例转发；拖入文件依赖 WebView2 拖放事件未纳入自动化；全屏/置顶未纳入静默自动化；exe 未签名（SmartScreen 可能提示未知发布者）；依赖系统 WebView2 Runtime。
- 回收站删除 >260 字符超长路径受系统 API 限制可能失败并提示。

---

## 9. 测试辅助环境变量（可选）

| 变量 | 作用 |
| --- | --- |
| `POT_HIDE_WINDOW=1` | 启动后不显示窗口（自动化/基准/后台） |
| `POT_USER_DATA=<dir>` | 覆盖设置目录（默认 `%APPDATA%\PotImageViewer`） |
| `POT_SMOKE_EXIT_MS` / `POT_SMOKE_FILE` / `POT_SMOKE_SHOT` | 等待界面就绪后延时输出快照 JSON 后退出 |
| `POT_STARTUP_OUT=<file>` | 界面就绪时写出 `{elapsedMs,...}` 并退出（启动基准） |
| `POT_SELFTEST_OUT` / `POT_SELFTEST_CONFIG` | 隐藏窗口端到端自测入口与配置 |
| `POT_PERF_OUT` / `POT_PERF_CONFIG` / `POT_PERF_LABEL` | 隐藏窗口性能基准入口与配置 |
| `POT_DEBUG_LOG=<file>` | Rust 侧阶段日志 + 前端视频事件日志 |
| `POT_FFMPEG_PATH=<ffmpeg.exe>` | 覆盖内置/外置解码器路径（构建与运行均可用） |

---

## 10. 开源协议

MIT，见 [`LICENSE`](LICENSE)。Copyright (c) 2026 Mazzzor
