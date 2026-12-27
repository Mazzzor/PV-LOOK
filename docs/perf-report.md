# 性能对比报告（v2.0.0 Tauri 2 重写 vs v1.3.0 Electron）

- 生成时间：2026-12-27
- 数据来源：`docs/perf-tauri.json`（v2.0.0 Tauri 2 release 构建，`scripts/run-perf.js`）/ `docs/startup-tauri.json`（release exe 5 次启动）/ `docs/startup-tauri-exe.json`（`dist/PotImageViewer-Portable-2.0.0.exe` 5 次启动）/ `docs/selftest-report.json`；Electron 对照数字取自仓库 v1.3.0 的 `docs/perf-after.json`、`docs/perf-report.md`、`docs/startup-exe-after.json`。
- 运行环境：同机同数据（`test/.data`：1200 张 256×192 PNG / 8000×6000 等大图 / 损坏混合目录 / 空目录 / 273 字符长路径），Windows 11 10.0.26300，12th Gen Intel i5-12600KF / 31.8 GB。v2 使用 WebView2 Runtime 159.x。
- 方法：两个版本共用同一套前端脚本（`frontend/app.js` + `selector` 逻辑与 Electron 版一致，后端换为 Rust 命令 + 本地 127.0.0.1 HTTP 图片服务）；打开目录 / 顺序切换 / 随机切换取 3 次运行中位数，启动取 5 次中位数。**全部测试/基准/冒烟窗口隐藏（`visible:false` + `POT_HIDE_WINDOW=1`），不弹前台、不抢焦点、不置顶、不全屏，冒烟用 `POT_SMOKE_EXIT_MS` 自退。** 测量时机器同时有其他桌面负载，绝对值有波动，看量级与方向。

## 一、结论速览（诚实口径）

| 目标 | 结果 |
| --- | --- |
| exe 体积 几 MB–15MB | ✅ **3.63 MB**（3,804,672 字节）vs Electron 117.48 MB（123,184,640 字节）→ **约 1/32** |
| 便携 exe 冷启动 ≤300ms（争取 <100ms） | ❌ **未达到**：可执行文件→界面可交互 中位数 **784ms**（其中 WebView2 环境/窗口创建约 610–670ms，页面脚本与恢复上次目录/首图合计约 70–110ms）。比 Electron v1.3.0 便携版二次启动 1015ms 快 ~1.3×，比其首次冷启动 3407ms 快 ~4.3× |
| 打开 1200 张目录 ≤50ms | ✅ **11ms**（v1.3.0 为 18ms，1.6×） |
| 切图/大图不慢于 Electron 版 | ✅ 顺序切换 **5.71ms/张**（v1.3.0 6.44ms，1.13×）；随机切换 **7.2ms/张**（v1.3.0 8.29ms，1.15×）；8000×6000 首次内容 **23.7ms**（v1.3.0 34.7ms，1.46×）；温缓存 11.1ms（v1.3.0 19.8ms） |
| 内存明显下降 | ⚠️ **部分**：宿主进程工作集 **72.3MB**（v1.3.0 Electron 主进程在打开 1200 张目录后 404.7MB、网格后 1346.8MB）；但 WebView2 子进程合计约 400MB，整棵进程树空闲态 ~470MB，**高于** Electron 空闲态 ~380MB。整树口径内存并未下降 |
| 长列表点第 90 张不跳顶 | ✅ `long_list_scroll` e2e 通过；基准检查 `long_list_scroll_anchor` 通过（点击前 scrollTop 2300 → 点击后 2300，当前行可见） |

Tauri 2 检查项 9/9 通过（`playlist_virtualized`、`grid_virtualized`、`long_list_scroll_anchor`、`memory_growth_bounded`、`blob_cache_bounded`、`thumb_cache_bounded`、`rapid_open_latest_wins`、`missing_folder_friendly`、`long_path_ok`），e2e 14/14 通过，Rust 单元测试 21/21，前端逻辑单元测试 20/20。

## 二、指标明细（v1.3.0 Electron → v2.0.0 Tauri 2）

### 2.1 启动（隐藏窗口，5 次中位数）

| 口径 | v1.3.0 Electron | v2.0.0 Tauri 2 |
| --- | ---: | ---: |
| 便携 exe：spawn → 界面可交互（恢复上次目录 + 首图） | 二次启动 1015ms / 首次冷启动 3407ms | **784ms**（应用内计时 752ms；可执行文件本身启动开销 ~32ms） |
| 开发/release 直接运行 exe：spawn → 界面可交互 | 开发模式 397ms（Electron 主进程 app:ready 口径） | 781ms（wall 中位）/ 750ms（应用内计时） |

启动阶段分解（release exe，三次采样）：`run()` 入口 → `setup()` 约 610–673ms（imgserver 启动 + 读取设置 + **WebView2 环境与窗口创建**）→ 页面脚本执行到 `app_init` 约 80–90ms → 恢复上次目录、加载首图到 `renderer_ready` 约 20–50ms。**WebView2 初始化是当前启动下限的主要来源**；前端与 Rust 应用逻辑合计不到 120ms。后续若要逼近 300ms，需要争取 WebView2 预热/复用浏览器进程（例如常驻托盘进程或共享环境），已成型的独立 exe 难以做到 <100ms。

### 2.2 打开目录 / 目录树 / IPC

| 指标 | v1.3.0 Electron | v2.0.0 Tauri 2 | 变化 |
| --- | ---: | ---: | --- |
| 打开 1200 张图片目录（3 次中位数, ms） | 18 | **11** | ✅ 1.64× |
| 目录列表调用 `list_folder`（5 次中位数, ms） | 4.9 | 6.3 | 略慢（serde 序列化 1200 条 JSON 走 IPC；量级相当） |
| 目录树子目录 `list_children`（3 次中位数, ms） | 4.1 | 5.6 | 略慢，量级相当 |
| 播放列表渲染行数（1200 张） | 29 | 29 | 持平（虚拟滚动保持） |

### 2.3 切换图片 / 大图 / 网格

| 指标 | v1.3.0 Electron | v2.0.0 Tauri 2 | 变化 |
| --- | ---: | ---: | --- |
| 顺序切换 60 张平均（3 次中位数, ms/张） | 6.44 | **5.71** | ✅ 1.13× |
| 随机切换 40 张平均（3 次中位数, ms/张） | 8.29 | **7.2** | ✅ 1.15× |
| 8000×6000 首次内容（ms） | 34.7 | **23.7** | ✅ 1.46× |
| 8000×6000 温缓存（ms） | 19.8 | **11.1** | ✅ 1.78× |
| 大网格渲染（ms） | 6.6 | **4.1** | ✅ 1.61× |
| 大网格首屏 12 张缩略图就绪（ms） | 119.8 | 206.3 | 较慢（WebView2 缩略图管线 + 本地 HTTP 往返；单次实测受负载影响大） |

> 实现注记：图片数据由 Rust 起的 127.0.0.1 随机端口 + 会话 token HTTP 服务提供（阻塞 `accept`，无轮询延迟）；最初版本 accept 循环里 15ms 轮询休眠，把顺序切换拖到 15.5ms/张、大图首次内容拖到 45.5ms，改为阻塞 accept 后降到上表数字。前端与 v1.3.0 完全同源（虚拟列表、Blob LRU、缩略图 LRU、预取、渐进预览等均保留）。

### 2.4 内存（工作集，粗略口径）

| 口径 | v1.3.0 Electron | v2.0.0 Tauri 2 |
| --- | ---: | ---: |
| 宿主/主进程工作集（压测后，`app_memory`） | 404.7MB（打开 1200 张后）/ 1346.8MB（网格后） | **72.3MB**（私有 41.8MB） |
| 整棵进程树工作集（空闲、打开一个 12 图目录，`tasklist/Win32_Process` 采样） | ~380MB（4 个 `PotImageViewer.exe` 进程：147.1 + 102.6 + 46.4 + 83.6MB） | ~470MB（宿主 70.7MB + 6 个 `msedgewebview2.exe` 子进程合计 ~400MB） |

> 说明：两版的进程树口径都包含共享内存的重复计数，只是同一个 `Win32_Process.WorkingSetSize` 字段求和，用于同口径对照。Tauri 版宿主进程内存约为 Electron 主进程的 1/5–1/18，但 WebView2 多进程架构使整树空闲内存反而略高（~+24%）。**“内存降低一个数量级”在整树口径不成立**，仅在宿主进程口径成立。

### 2.5 体积与分发

| 指标 | v1.3.0 Electron | v2.0.0 Tauri 2 |
| --- | ---: | ---: |
| 便携 exe 字节数 | 123,184,640 | **3,804,672** |
| MB | 117.48 | **3.63** |
| sha256 | 87c39df2…（见 v1.3.0 Release） | `0c17c70d1d5f6b44f218ae24920d331190cf032033c0f4e8441e223f2bf06883` |
| 运行时前置依赖 | 无（自带 Chromium/Node） | 系统自带 WebView2 Runtime（Win11 预装；Win10 若缺失需安装 Evergreen Runtime） |
| 便携方式 | 自解压启动器 → `%LOCALAPPDATA%\PotImageViewer\app\<ver>-<hash>` | 单文件直接运行，无需解压 |
| 用户数据 | `%APPDATA%\PotImageViewer\settings.json` + Chromium 缓存 | 同路径 `%APPDATA%\PotImageViewer\settings.json`（与 Electron 版同 schema 可迁移）；WebView2 数据由系统管理 |

## 三、打包后冒烟（`docs/packaged-smoke.json`）

`dist/PotImageViewer-Portable-2.0.0.exe` 隐藏窗口 + 独立 `POT_USER_DATA` + 命令行传目录 + `POT_SMOKE_EXIT_MS` 自退：`ready=true`、`panelTitle=播放列表`、`treeRootCount=1`、`treeRowCount=13`、`count=12`、当前 `01-日落山景.png`（1280×720，`imageState=ready`），进程退出后无残留。

## 四、与 v1.3.0 的差异与已知限制

- 新增 Rust 后端：`list_folder`（分批并行 stat + 目录 mtime 缓存 LRU 48）、`probe_image`（PNG/JPEG/GIF/BMP/WebP/SVG 头解析）、`rename_image`、`trash_image`（专用 STA 线程 + COM 初始化后 `SHFileOperationW` 移入回收站）、`reveal`、`pick_file`/`pick_folder`（PowerShell WinForms 选择器）、设置读写（与 Electron 版同 schema）、本地图片 HTTP 服务（127.0.0.1 随机端口 + 会话 token）、窗口状态保存、置顶、全屏、拖放。
- 已知限制：① 未实现“二次启动单实例转发”，重复打开会开新窗口；② 拖入文件依赖 WebView2 的 `onDragDropEvent`，未纳入自动化 e2e；③ 全屏/置顶/桌面截图相关步骤因静默测试约束不在自动化中执行（保留代码路径与手动验证）；④ 启动未达 ≤300ms、整树内存未下降（见上）；⑤ exe 未签名，SmartScreen 可能提示未知发布者。
