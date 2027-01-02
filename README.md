# PV LOOK v0.0.5 —— Windows 图片视频音频三合一查看器（Tauri 2 · Rust 后端 · 原生 mpv 视频内核 + ffmpeg 音频解码器（首次使用按需下载）· 资源管理器播放列表面板 · 免安装单文件）

深色主题的本地图片、视频、音频三合一查看器：顶部标题/菜单栏/信息条 + 中间黑底画面区 + 右侧播放列表面板 + 底部控制条/进度条。
Tauri 2 重写：Rust 后端 + 系统自带 WebView2 + 前端；单文件便携 exe 约 **4.4 MB**（0.0.4 起不再内嵌解码器资源）。首次播放视频/音频时按需下载 **原生 mpv 视频内核**（v0.42.0-269-gafd386480，`--wid` 子窗口 + `d3d11va` 硬解 + `gpu-next` D3D11 渲染，视频不再转码、不写媒体缓存）与 ffmpeg 9.0.2 静态解码器（音频转码/旧视频回退）到 `%LOCALAPPDATA%\PVLOOK\bin\`（zstd 压缩资产，校验 sha256/大小后解压）；离线可在 exe 同目录放置 `PVLOOK-Runtime\` 文件夹直接使用。

> **更名说明**：本应用原名「Pot 看图 / PotImageViewer」，自 v2.2.0 起改名 **PV LOOK**，GitHub 仓库同步改名为 [`Mazzzor/PV-LOOK`](https://github.com/Mazzzor/PV-LOOK)（旧链接自动重定向）。历史 tag 与 Release（v1.3.0 / v2.0.0 / v2.1.0 / v2.2.0）保留不变。

> **版本号规则**：自 **v0.0.1** 起重新计数——小改动第三位 +0.0.1（如 0.0.9→0.0.10→0.0.11，不回进位；0.21.50 亦合法），大改动第二位 +0.1。更新比较沿用 `src-tauri/src/update.rs` 的 `parse_semver`（按数值逐段比较，支持多位段）。此前 v3.0.0 及更早的更新说明保留为历史记录。

> **桥接发布说明**：当前版本 **0.0.5**（`PVLOOK-Portable-0.0.5.exe`，约 4.4 MB；运行时资源 mpv/ffmpeg 单独放在固定 Release tag **`runtime`**）。0.0.1 曾作为桥接版本发布在 Release tag **v3.0.1**（tag 与附件应用版本不同），用于保留旧版 v3.0.0 的更新通道；0.0.1 起的新版更新检查按 release 列表里的 `PVLOOK-Portable-<ver>.exe` 附件解析应用版本、只认 0.x 候选（忽略旧的 2.x/3.x release 以及非数字 tag 的 `runtime` 资源 Release）。0.0.2 发布为 Release tag **v0.0.2**，附件 `PVLOOK-Portable-0.0.2.exe`；0.0.3 发布为 Release tag **v0.0.3**，附件 `PVLOOK-Portable-0.0.3.exe`；0.0.4 发布为 Release tag **v0.0.4**，附件 `PVLOOK-Portable-0.0.4.exe`，运行时资源作为固定 tag `runtime` 的独立附件（`manifest.json` + 4 个 `pvlook-runtime-*.zst`）；0.0.5 发布为 Release tag **v0.0.5**，附件 `PVLOOK-Portable-0.0.5.exe`（仍为小 exe，运行时资源继续复用固定 tag `runtime`）。**仍在使用 v3.0.0 的用户请尽快通过应用内更新提示升级，或手动下载新版 exe 替换。**

**v0.0.5 更新（更新体验适配「小 exe + 运行时按需下载」：后台静默下载更新包、更新文案适配、旧运行时与更新残留自动清理）**：
- **更新文案适配运行时拆分**：`frontend/app.js` 更新弹窗 `upd-meta` 注明「仅程序本体，不含运行时资源」；异步调用 `runtimeStatus()` 追加提示——本机 mpv/ffmpeg 都已就绪显示「本机运行时资源已缓存，更新后无需重新下载」，有缺失显示「首次播放对应媒体时会按需下载运行时资源」（不阻塞弹窗，原有 `upd-version` / `upd-notes` / `upd-meta` 字段与前缀不变）。
- **后台静默自动下载更新**：启动后台检查发现新版本时仍点亮帮助菜单红点并显示 toast，同时在后台自动下载并校验更新包（不弹模态、不打断使用）。下载中 toast 显示「后台下载中…」，点击 toast/红点打开更新弹窗可查看进度或取消；下载并校验完成后 toast 变为「已下载，点击重启更新」，点击直接进入已下载弹窗（立即重启更新 / 稍后 / 前往 Release 页）；后台下载失败静默恢复为「发现新版本 vX · 点击查看」，点击进入 offer 弹窗可重试，不自动重启、不弹错误。手动「检查更新」流程（offer → 下载 → downloaded → 立即重启）保持不变；自动化/测试模式仍不跑后台检查。
- **旧运行时与更新残留清理**：`src-tauri/src/runtime.rs` 新增 `cleanup_stale()` / `cleanup_stale_in()`：安装运行时成功后及应用启动（`lib.rs` 后台线程）清理 `<runtime_dir>` 下不属于当前构建的旧 `mpv-*` 目录与旧 `ffmpeg-*.exe`，只匹配这两种命名模式（不碰其它文件），`POT_MPV_PATH` / `POT_FFMPEG_PATH` 指向的条目保留，失败忽略。`src-tauri/src/update.rs` 新增 `cleanup_stale()`：启动时清理更新缓存目录残留的 `*.part`、`probe-*.json`、`apply-update-*.ps1` / `*.log`、`*.tmp`（运行中的下载任务文件不动）；`apply_update` 成功后的临时文件删除逻辑保留。
- **验证**：前端 36/36；Rust 74/74（新增 `cleanup_stale_removes_old_runtime_keeps_current_and_unrelated`、`cleanup_stale_removes_update_temp_files_only`）；隐藏 e2e 55/55（release 与打包 `PVLOOK-Portable-0.0.5.exe` 均通过，consoleErrors=0）；update 9/9（`startup_silent` 扩展为等待后台下载完成，校验 toast 含版本号与可重启提示、下载状态 done、无弹窗、点击 toast 打开已下载弹窗且按钮齐全）；persist 4/4；perf 12/12。
- **体积**：`PVLOOK-Portable-0.0.5.exe` 4,583,424 字节（4.37 MB），sha256 `27c39f53e650fdbdcdc03a2b0694213b032c2a02f79a93a76b35c78e99f1a0d6`。

**v0.0.4 更新（彻底拆分运行时资源：主 exe 不再内嵌 mpv / ffmpeg，首次使用按需下载；更新只下小 exe）**：
- **主 exe 体积**：`PVLOOK-Portable-0.0.4.exe` 由 83.95 MB 降到 **4.36 MB**（4,576,768 字节）；mpv（zstd 47.1 MB）与 ffmpeg（zstd 34.5 MB）不再内嵌，日常更新只下载这个小 exe。
- **按需下载**：首次播放视频需要下载视频内核（约 48MB：`mpv.exe` + `d3dcompiler_43.dll` + `mpv\fonts.conf`），首次播放音频需要下载音频解码器（约 35MB：`ffmpeg.exe`）；弹窗显示进度条/百分比/字节，失败可「重试」或「前往 Release 页」。下载到 `%LOCALAPPDATA%\PVLOOK\bin\`（mpv：`mpv-v0.42.0-269-gafd386480-<hash>\`，ffmpeg：`ffmpeg-9.0.2-<hash>.exe`），完成后仅需一次。Rust 新增 `runtime.rs`（`runtime_status` / `runtime_download_start` / `runtime_download_status`）：从固定 Release tag **`runtime`** 读取 `manifest.json`（`schema:1`，各资产 `name/sha256/size/rawSize`），要求资产文件名含本构建哈希（不匹配报「运行时版本不匹配」），逐文件校验 sha256 与大小 → zstd 解压 → 校验解压后大小；失败清理临时文件；复用更新通道的 curl 代理链（与「更新代理设置」共用）与下载进度。
- **离线支持**：把 `PVLOOK-Runtime\` 文件夹放在 exe 同目录（内含 `mpv.exe`、`d3dcompiler_43.dll`、`mpv\fonts.conf`、`ffmpeg.exe` 原始文件），应用优先直接使用，不联网下载；`POT_MPV_PATH` / `POT_FFMPEG_PATH` 覆盖保持不变；`POT_RUNTIME_DIR` 可覆盖缓存目录（默认 `%LOCALAPPDATA%\PVLOOK\bin`），`POT_RUNTIME_BASE` 可覆盖下载基址（默认 `https://github.com/Mazzzor/PV-LOOK/releases/download/runtime/`）。
- **更新链路**：`release_app_version` 对非数字 tag（如 `runtime`）返回 `None`，运行时资源 Release 不会被当成应用版本候选；应用更新仍只下载 `PVLOOK-Portable-*.exe` 小 exe。
- **资源发布**：`npm run pack:runtime`（`scripts/build-runtime.js`）从最新 release OUT_DIR 复制 4 个 zst 到 `dist/runtime/` 并按内容哈希命名：`pvlook-runtime-mpv-a4345ec2.zst`（47,059,474 字节）、`pvlook-runtime-mpv-dll-a4345ec2.zst`（1,941,912 字节）、`pvlook-runtime-mpv-fonts-a4345ec2.zst`（1,032 字节）、`pvlook-runtime-ffmpeg-f197b0b5.zst`（34,468,029 字节），同时生成 `manifest.json`（schema:1）；发布到 GitHub Release tag `runtime` 时上传这 5 个文件。
- **验证**：Rust 72/72（新增 manifest 解析/期望文件名匹配/临时 `POT_RUNTIME_DIR` 下 `runtime_status`/本地 HTTP mock 下载→解压→ready 与坏 sha256→error 用例）；前端 36/36；隐藏 e2e 55/55（release 与打包 `PVLOOK-Portable-0.0.4.exe` 均通过，consoleErrors=0）；update 9/9；persist 4/4；perf 12/12；测试脚本（selftest/perf/persist/update/bench）默认用 vendor 文件设置 `POT_MPV_PATH`/`POT_FFMPEG_PATH` 并把 `POT_RUNTIME_DIR` 隔离到临时目录。
- **体积**：`PVLOOK-Portable-0.0.4.exe` 4,576,768 字节（4.36 MB），sha256 `525d4726fe7a3ff1b3c520bbee1b67ad1c5be9bae9a5c473a4b2853f1dfbbb0d`。

**v0.0.3 更新（修复 0.0.2 播放所有视频黑屏：mpv 子窗口被 WebView2 盖住）**：
- **根因**：0.0.2 性能修复把 `mpv::move_child` 的 `SetWindowPos` 改成 `SWP_NOACTIVATE|SWP_NOZORDER`（0.0.1 为 `SWP_NOACTIVATE|SWP_SHOWWINDOW`，不带 `NOZORDER`、`hWndInsertAfter=null(HWND_TOP)` 即置顶），`show_child` 的 `ShowWindow(SW_SHOWNOACTIVATE)` 也不改 Z 序；mpv 子窗口 `PVLookMpvChild` 在同级子窗口 Z 序里掉到 `WRY_WEBVIEW` 之下，被不透明 WebView2（video-layer 黑底）盖住，播放任何视频都是黑屏。e2e 未发现是因为隐藏窗口 + `mpv_screenshot` 走 mpv 内部抓帧，不依赖窗口层级。
- **修复**：`src-tauri/src/mpv.rs`：`move_child` 恢复 `SetWindowPos(hwnd, null(HWND_TOP), x, y, w, h, SWP_NOACTIVATE|SWP_SHOWWINDOW)`（去掉 `SWP_NOZORDER`），每次可见 `set_rect` 都保证子窗口置顶；`show_child(visible=true)` 显示后追加 `SetWindowPos(HWND_TOP, SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE|SWP_SHOWWINDOW)`；保留 0.0.2 的 rAF 合并/去重与鼠标/滚轮 WndProc 转发逻辑不动。`mpv_get_state` 新增 `aboveWebview` 字段（`EnumChildWindows` 枚举主窗口直接子窗口 Z 序，判断 `PVLookMpvChild` 在 `WRY_WEBVIEW` 之上），`frontend/selftest.js` 的 `video_mixed_list` 步骤加入断言防回归。顺带修复 `destroy_child` 跨线程：子窗口由消息泵线程创建，`shutdown` 改为 `PostMessage(WM_CLOSE)`，在 WndProc 中 `DestroyWindow` + `PostQuitMessage` 让泵线程退出，并等待线程结束（2s 超时则 `TerminateThread` 强制回收并兜底销毁窗口），修复退出时从 tokio 线程调用 `DestroyWindow` 失败导致的窗口/线程泄漏。
- **验证**：Rust 69/69；前端 36/36；隐藏 e2e 55/55（release 与打包 `PVLOOK-Portable-0.0.3.exe` 均通过，consoleErrors=0；`video_mixed_list` 的 `aboveWebview=true`，`mpv_no_residual` 0 个残留 mpv 进程）；update 9/9；隐藏窗口播放中枚举主窗口直接子窗口 Z 序（顶→底）：`PVLookMpvChild` → `TAURI_DRAG_RESIZE_BORDERS` → `WRY_WEBVIEW`（0.0.2 中 `PVLookMpvChild` 在最底）。
- **体积**：`PVLOOK-Portable-0.0.3.exe` 88,026,112 字节（83.95 MB），sha256 `377db9cdecaa88e1846631e9aca3ebd4bc6ace027de9d6166b2392770fa63750`。

**v0.0.2 更新（修复视频播放中拖动窗口缩放非常卡顿；修复视频区滚轮音量/鼠标点击被 mpv 子窗口吞掉）**：
- **根因**：播放视频时拖动窗口缩放，前端每个 `resize` 事件 + `ResizeObserver` 回调都同步 `relayout → getBoundingClientRect → mpv_set_rect` IPC（每秒几十次、无合并、无去重）；Rust `mpv::set_rect` 对同一矩形连续 `MoveWindow + SetWindowPos`（两次 WM_SIZE），且每次都 `ShowWindow`；mpv 命令为同步 `#[tauri::command]`（主线程执行），`SetWindowPos` 跨进程等待 mpv 窗口线程，mpv `gpu-next` 每次 WM_SIZE 重建 D3D11 swapchain 时堆积事件卡住主线程；每 80ms 的 `mpv_get_state` 内还同步查询 `time-pos`（阻塞主线程最多 4s）。
- **修复**：`frontend/app.js`：`syncMpvRect` 改为 rAF 合并（保存期望可见性与已发送的圆整矩形 `[x,y,w,h,vis]`，未变化不发送、每帧最多一次），新增 `syncMpvRectNow` 供停止/切换/开始播放时立即隐藏或同步；`resize` 监听与 `ResizeObserver` 改为 rAF 合并后再 `relayout()`。`src-tauri/src/mpv.rs`：`move_child` 去掉 `MoveWindow`，仅一次 `SetWindowPos(SWP_NOACTIVATE|SWP_NOZORDER)`；`Ctx` 记录 `last_visible`，仅可见性变化时才 `ShowWindow`（`stop`/`shutdown`/重建子窗口同步复位）；`get_state` 删除每次都同步查询 `time-pos` 的调用，改用 observe 缓存的播放位置（`hwdec-current` 仅在尚未获得时一次性补查）；`src-tauri/src/lib.rs`：全部 `mpv_*` 命令改为 `async fn`，在异步运行时线程池执行，不再占用主线程；Rust 侧用全局操作锁串行化 mpv 命令并为 IPC 写入加锁，确保 `stop`/`load`/`seek` 等不并发乱序；mpv 子窗口改由独立消息泵线程创建并持有，避免异步线程跨线程 `SetWindowPos`/`ShowWindow` 同步消息卡死。
- **验证**：Rust 69/69；前端 36/36；隐藏 e2e 55/55（打包 `PVLOOK-Portable-0.0.2.exe`，consoleErrors=0）；update 9/9；缩放压力实测（播放中连续 40 次 `mpvSetRect`）：总耗时 159.6ms、平均 4.0ms/次、最大 14.8ms，rAF 最大帧间隔 8.9ms，播放位置持续推进（0.36s → 1.04s）；连续派发 40 次 `resize` 事件主线程仅 0.2ms。
- **修复视频区滚轮音量/鼠标点击被 mpv 子窗口吞掉**：根因为 mpv 子窗口（`WS_EX_TRANSPARENT`）覆盖整个视频区，但该样式只在同线程兄弟窗口间被 hit-test 跳过，WebView2 在另一进程，真实鼠标滚轮/单击/双击/右键全被 mpv 子窗口吞掉（e2e 合成事件走 DOM 所以测不出）。修复：`src-tauri/src/mpv.rs` 用 `RegisterClassExW` 自注册窗口类 `PVLookMpvChild`（带 WndProc）创建 mpv 子窗口；`EnumChildWindows` 查找 WebView2 窗口（类名 `Chrome_WidgetWin` 且非本进程，优先 `Chrome_WidgetWin_1`）并缓存；WndProc 将 `WM_MOUSEMOVE`/左中右/X 键按下抬起双击/`WM_MOUSEWHEEL`/`WM_MOUSEHWHEEL` 用 `PostMessageW` 转发给 WebView2（按键/移动消息 lParam 由子窗口客户区经 `ClientToScreen → ScreenToClient` 换算，滚轮 lParam 屏幕坐标原样转发，wParam 原样），返回 0，其它消息交 `DefWindowProcW`。
- **验证（鼠标转发，真窗口消息）**：外部脚本 `PostMessageW` 到 mpv 子窗口（`PVLookMpvChild`）——播放中 `WM_MOUSEWHEEL`（-120）→ WebView2 收到 wheel（`deltaY=100`、target=VIDEO、defaultPrevented）、`videoVolume` 100→98、toast「音量 98%」；`WM_LBUTTONDOWN/UP` → 收到 mousedown/mouseup/click 且播放暂停切换。隐藏窗口下点击可转发、Chromium 不处理隐藏窗口的滚轮消息，故滚轮验证在可见窗口（不获焦）下完成；验证后已还原隐藏与清理进程。
- **体积**：`PVLOOK-Portable-0.0.2.exe` 88,024,576 字节（83.95 MB），sha256 `80a17c1ab234c979fe0660bb4c5ebe85230e826de79c8e7481d89f9cd4707156`。

**v3.0.0 更新（原生 mpv 视频播放内核：4K HEVC 10bit 直接硬解渲染，无转码/无缓存）**：
- **视频播放层改为原生 mpv 子进程**：`src-tauri/src/mpv.rs` 新增 Win32 子窗口（`WS_CHILD|WS_CLIPCHILDREN|WS_CLIPSIBLINGS`，`WS_EX_TRANSPARENT|WS_EX_NOACTIVATE` 鼠标穿透，位于 WebView 之上）与 mpv `--wid` 嵌入；`--vo=gpu-next --gpu-api=d3d11 --hwdec=d3d11va`（`POT_MPV_HWDEC` 覆盖 hwdec，如 `no`），named-pipe JSON IPC（`\.\pipe\pvlook-mpv-<pid>-<seq>`）实现 loadfile/seek/pause/volume/mute/speed/subtitle/screenshot/get_state/stop/quit；视频全程 **不转码、不写 `media-cache`**，按需解压内嵌 mpv 资源到 `%LOCALAPPDATA%\PVLOOK\bin\mpv-v0.42.0-269-gafd386480-<hash>\`（mpv.exe + `d3dcompiler_43.dll` + `mpv/fonts.conf`）；`POT_MPV_PATH` 可指定外置 mpv.exe。视频层在窗口/全屏/侧栏/控制条变化时由前端发送 rect（CSS→物理像素），停止/切图/切网格/音频模式隐藏子窗口。
- **状态与交互**：~80ms 轮询 `mpv_get_state` 映射到现有 `state.video`（`mode='native'`、`engine='mpv'`、`ready/paused/currentTime/duration/width/height/hwdec/volume/muted/speed`），快照新增 `videoEngine`、`savedLastFolder/savedLastFile`；`#st-video` 显示如 `MP4 · H.264/AAC · 0:08 · 硬解 d3d11va`、`MKV · HEVC/DCA · 1:36:07 · 硬解 d3d11va`；播放/暂停、进度 seek（TS 起始 PTS 偏移自动校准）、音量/静音/M/滚轮、倍速、续播、上一张/下一张/首尾、全屏、右键、点击切换、V 字幕开关/字幕选择菜单、mkv 内嵌字幕与外挂模糊字幕（mpv 渲染 + `sub-text`/track-list 状态）、自动下一项全部接 mpv；音频（`kind='audio'`）保持原 HTML `<video>`/ffmpeg 路径不变；图片/网格/专辑/目录树/启动空状态/来源隔离不变。
- **回退**：`POT_USE_MPV=0` 或 mpv 不可用/加载失败时自动回退旧 ffmpeg 直连/转封装/转码路径（代码保留；e2e 独立阶段 `ffmpeg_fallback_transcode` 以 `POT_USE_MPV=0, POT_HWDEC=0` 验证旧转码+软件解码仍可用）。退出（正常关窗/Exit/selftest/perf/persist/update 退出）清理 mpv 子进程并 kill 所有后台 ffmpeg 任务，避免残留进程。
- **测试**：Rust **90/90**（新增 mpv 状态/资源元数据 + 原生 mpv 冒烟：启动/加载 320×180 H.264 硬解 `d3d11va`/截图/位置前进/暂停冻结/退出）；前端 36/36；隐藏 e2e **56/56**（新增 `mpv_native_4k`：3840×2160 HEVC Main10 4K 样片 mpv 硬解首帧 ≤1.5s、非黑帧、seek 非黑、`cacheFiles=0`、状态含 `硬解 d3d11va`；`mpv_no_residual` 退出后无 mpv 进程；`ffmpeg_fallback_transcode` 回退阶段；旧视频步骤改为 mpv 语义：`video_mixed_list`/`video_playback_controls`/`video_fit_window`/`video_remux_embedded_sub`/`video_formats_transcode`/`hevc_mp4_transcode`/`hevc_hwdec`/`hevc_88s_stream_bench`/`ts_variants`/`media_cache_menu`/`tb_info_status`；release 连跑 2 轮 + 打包 exe 均 0 consoleErrors）；persist 4/4；update 9/9；perf 12/12（`docs/perf-v3.0.0.json`：88s 720p HEVC 首帧 579ms、4K HEVC Main10 首帧 827ms、硬解 d3d11va、无缓存文件；对比旧 ffmpeg 转码 88s 需完整写缓存/4K 长片写数十 GB 缓存）。真实 `Z:\影视\电影\天才游戏.mkv`（3840×1608 HEVC Main10 15.6GB，只读）：`hwdec=d3d11va`、`firstMs=936ms`、seek 3600s 后 `3601.13s`、`cacheFiles=0`、mpv 峰值工作集 361.6MB / 私有 471.6MB / 启动播放+seek 期间 CPU 1.69s、应用峰值 71.4MB，退出后无 mpv 残留。
- **体积与第三方组件**：便携 exe 37.17MB → **83.97MB**（内嵌 mpv 0.42.0-269-gafd386480，shinchiro 20261210 winbuild，zstd 压缩；mpv 为 GPLv2+ 开源软件，源码见 https://github.com/mpv-player/mpv 与 https://github.com/shinchiro/mpv-winbuild-cmake ；`d3dcompiler_43.dll` 随构建分发；ffmpeg 9.0.2 继续用于音频转码与回退路径）。首次使用解压 mpv 约 0.5–1 秒（一次性）。

**v2.12.3 更新（关闭系统阴影，贴顶自然无缝）**：
- **根因**：`decorations:false` 的无边框窗口默认 `shadow:true`，Tauri/tao 会为 Windows 阴影预留透明边距（四周约 8px、Win11 顶部额外 1px）：窗口外框顶边在 0 时内容区从 1 开始，四周还有 8px 透明边距，贴顶看起来有一条空隙；旧实现用 `fix_top_edge_gap` 把窗口外框上移 8px 做硬补偿，拖动贴顶时会跳变、显得生硬。
- **修复**：`tauri.conf.json` 关闭 `shadow`；删除 `fix_top_edge_gap`/`snap_top_y`/`invisible_border_y` 硬补偿，以及窗口 Moved 事件、启动恢复、`window_move_to_top` 中的补偿调用；`window_probe` 改为实际测量内容区相对外框的偏移（`borderPx`/`borderPxY`，关闭阴影后为 0）。窗口贴顶即外框贴屏幕顶部、内容同步贴顶，无透明内缩、无强制跳变，用户拖到离顶 2px 时也保留其位置。
- **测试**：`window_top_edge_gap` 更新为 shadow=false 语义（内容顶=屏幕顶、无 8px/1px 内缩、距顶 2px 位置被尊重、远离不干预）；Rust 87/87。

**v2.12.2 更新（顶栏信息条动态自适应 + 信息简化）**：
- **动态显示/隐藏**：顶栏 `#tb-info` 不再用固定视口阈值（原 <1080/900/760/640/560 的 @media 隐藏与 `st-name` max-width 省略号），改为 `layoutTopInfo()` 按实际可用宽度测量：能完整显示就完整显示（不限宽、不截断、不省略号）；放不下时按优先级**整项隐藏**——先隐藏标题（文件名），依次序号→缩放→尺寸，最后才隐藏视频/音频信息；空文本项自动隐藏不占位（如图片模式无视频信息、视频/音频模式无缩放）。窗口缩放/状态文字变化时实时重新布局。
- **信息简化**：图片尺寸 `1280×720`、序号 `1/12`；视频去掉「视频 」前缀与括号重复（`MP4 · H264/AAC · 0:03 · 直连`、转码/硬解如 `HEVC/AAC · 0:03 · 转码 · 硬解`，硬解具体名称保留在 title 提示）；音频 `MP3 · 192kbps · 44.1kHz · 单声道 · 0:06`（有封面时尺寸位显示「封面」）；视频/音频不再显示占位缩放「—」。
- **测试**：`tb_info_status` 与 `controlbar_responsive` 改为动态断言（1280 图片/视频全部完整显示且无截断；逐步缩窄验证按 `st-name → st-index → st-zoom → st-dims → st-video` 顺序隐藏、优先隐藏标题而视频信息保留、无溢出、加宽恢复）；Rust 87/87。

**v2.12.1 更新（修复默认专辑点击误报「文件不存在」）**：
- **根因**：后端 `path_exists` 命令被 `test_mode` 门禁限制（仅在自测/性能基准进程返回真实结果，正常启动恒返回 `false`）。前端点击默认专辑条目时的预检（以及截断目录选择文件时的存在性判断）因此在正常使用中总是失败：点击默认专辑里打开过的视频/图片会提示「文件不存在或已被移动」并从专辑移除。
- **修复**：`path_exists` 改为始终检查真实文件存在性（空路径返回 false），测试模式门禁只保留给 `remove_tree` 等危险测试命令；新增 Rust 单测 `path_exists_raw_checks_real_files_without_test_mode`（Rust 87/87）。

**v2.12.0 更新（默认启动空状态：不自动恢复/播放上次内容）**：
- **正常启动不再自动打开上次内容**：无命令行/文件关联参数（`info.initialPaths` 为空）时，`frontend/app.js` 启动不恢复 `lastFolder`/`lastFile`、不自动打开首个历史根；`state.folder=null`、`items=[]`、`index=-1`，调用 `showEmpty()` 停在空状态（空状态提示「打开图片或文件夹开始浏览」、右上角信息条「未打开图片」、默认专辑为空、视频层隐藏无音源）。
- **保留项**：带命令行路径/文件关联/二次启动参数（`initialPaths` 非空）仍走 `openPaths` 正常打开并按原规则播放（单文件进默认专辑、不触目录树）；拖放/手动打开图片/文件夹、视频/音频自动播放与续播位置记忆不变；`lastFolder`/`lastFile` 照常保存，其中 `lastFolder` 仅作打开对话框默认目录；已保存的 `treeRoots` 照常加载到「目录树」标签作为根节点展示，但**不自动展开/不加载根下子项/图片、不设为当前文件夹**（移除启动后台自动加载历史根）；默认专辑启动为空。
- **隔离回归**：`scheduleRevealCurrentFolder` 仅在 `source:'tree'` 浏览时自动展开/定位树节点，外部打开/专辑点击/启动打开即使路径已在保存的树根中也绝不修改目录树（保持 v2.10 来源隔离）；目录树内点击/展开仍照常懒加载。
- **测试**：Rust 86/86（无 Rust 改动，连跑 5 次）；前端 36/36；隐藏 e2e **54/54**（`source_isolation_restart` 改为空状态启动断言 + 已保存 treeRoots 仅根展示未展开/未加载；新增 `startup_no_autoplay` 验证延迟 450ms 后仍无自动打开/无图片/无视频音源且 video 元素 paused 无 src；`album_restart_clear` 同步空状态；新增独立进程阶段 `startup_with_args`：带 `02-clip.mp4` 命令行参数启动仍打开、单文件入专辑、自动播放且画面非黑、seek 正常，已保存树根保持折叠；`cleanup` 重启前保存 2 个 treeRoots + lastFolder/lastFile=视频路径且文件有效；release 连跑 3 轮 + 打包 exe 均 0 consoleErrors）；persist 4/4；update 9/9；perf 12/12。

**v2.11.0 更新（视频画面随窗口自适应：contain 等比放大/缩小）**：
- **`#video` 渲染自适应**：`frontend/styles.css` 中 `#video` 由 `width:auto/height:auto`（按原始像素尺寸渲染）改为 `width:100%; height:100%; max-width:100%; max-height:100%; object-fit:contain; display:block;`，视频元素盒子铺满 `#video-layer`/`#stage` 可用区域，内容按 contain 等比缩放（可放大可缩小、居中、不裁剪不变形、多余区域黑边）；`#video-layer` 保持绝对定位铺满 stage、flex 居中、黑色背景。纯 CSS 改动，未改 Rust/解码路径/性能/其他布局；`videoWidth/videoHeight` 元数据与状态栏原始分辨率不变。
- **实时跟随**：窗口缩放/最大化、全屏、开关侧栏、控制条/标题栏显示变化时 stage 尺寸变化由 CSS 自动重排，无需 JS 尺寸监听；`#video-layer` 内字幕、spinner、错误提示、大播放按钮等绝对定位仍相对容器居中/贴底，不受 video 固有尺寸影响；video 铺满后点击切换播放/暂停（含黑边区域）、双击全屏、右键菜单、seek/字幕/续播等既有行为保持（无 JS 依赖 video rect 布局，检查确认仅使用 `videoWidth/Height` 元数据与 canvas 采样）。
- **测试**：Rust 86/86（无 Rust 改动，连跑 5 次）；前端 36/36；隐藏 e2e **52/52**（新增 `video_fit_window`：320×180 直接播放样片在 1280×820 下内容盒 988×555.75（>原始尺寸 3×）、16:9 比例误差 ≤2px、contain 贴合一维居中留黑边；1600×900 放大到 1308×735.75；400×300/320×200 缩小不溢出；全屏 1280×720、关侧栏 1280×720、开侧栏 988×555.75；网格/图片切回尺寸一致；视频点击切换、seek 后非黑帧校验通过；release 连跑 3 轮 + 打包 exe 均 0 consoleErrors）；persist 4/4；update 9/9；perf 12/12。另将 `hevc_mp4_transcode` seek 后单次采样黑帧改为有限轮询非黑帧（仍要求 avgLuma>8，修复偶发抖动）。

**v2.10.0 更新（默认专辑与目录树来源隔离）**：
- **外部打开只进默认专辑，不进目录树**：拖放、打开图片/打开文件夹（菜单/快捷键/空状态按钮）、命令行/文件关联/二次启动 `initialPaths`、默认专辑标签底部「添加」→ 内容只收录到默认专辑（单个媒体文件只收录该文件；文件夹按当前排序顺序收录整目录全部图片/视频/音频，去重/上限/排序/重命名回收站同步等既有规则不变），**绝不**新增/修改目录树根、节点展开状态或 `treeRoots` 持久化；即使路径已在树中也不复用/修改树节点数据，当前视图始终使用本次 `listImages` 返回并排序的条目。默认专辑标签保持当前标签不强制切换；在专辑标签下可看到新增项并高亮当前项。
- **目录树只由目录树标签「添加」加根**：目录树底部「添加」按钮负责把目录加入目录树（`ensureRootInTree`）；点击树中目录/图片/视频/音频、树搜索 Enter 打开、吸顶行点击、树内「删除」后回退、以及因当前无内容而打开新加根目录，一律 `source:'tree'` 且 `collectAlbum:false`，**不向默认专辑追加任何条目**。
- **启动恢复与专辑点击**：启动恢复 `lastFolder` / 历史根回退使用 `source:'restore'`、`collectAlbum:false`，不因恢复 lastFolder 而新增树根，不写专辑；点击默认专辑条目使用 `source:'album'`，可跨目录/同目录播放、保留 `strictSelect` 与失效条目处理，不修改目录树、不重复收录。用户已有 `treeRoots` 配置保留（启动仍按原逻辑恢复历史根），之后外部打开不再自动加根。
- **入口归类**：`openFolder(folder, { source: 'external' | 'tree' | 'album' | 'restore', collectAlbum: 'folder' | 'file' | false })`；`openPaths`（拖放/对话框/命令行/`initialPaths`/文件关联）文件夹/媒体文件分别 `external + folder/file`；`cmdOpenFolder`/`cmdAlbumAdd` 为 `external + folder`；树内各处为 `tree + false`；启动与专辑点击为 `restore/album + false`。
- **测试**：Rust 86/86（无 Rust 改动，连跑 5 次）；前端 36/36（无新增纯函数，保持 36）；隐藏 e2e **51/51**（旧 48 项仅调整测试准备：需目录树/播放列表场景先显式加根，需专辑场景外部打开 `collectAlbum:'folder'`，未削弱断言；新增 `source_isolation_external`、`source_isolation_tree` 与重启阶段 `source_isolation_restart`，覆盖单文件图片/视频、文件夹、对话框/默认专辑添加、树内目录/图片/视频/搜索播放、专辑点击、重启恢复无树根/无专辑；release 连跑 3 轮 + 打包 exe 均 0 consoleErrors）；persist 4/4；update 9/9；perf 12/12（`playlist_virtualized` 显式加根后仍测得 29 行）。

**v2.9.0 更新（转码路径硬件解码加速 + 可切换/自动回退）**：
- **仅转码路径启用硬件解码**：`transcode_args_full` 新增 `hwaccel: Option<&str>`，在 `-i` 之前插入 `-hwaccel <name>`（不设置 `-hwaccel_output_format`，保持帧下载到系统内存供现有编码器使用）；`None` 时参数与旧版逐字节一致。直连 WebView2 与 `remux -c copy` 路径不变（不需要解码）。
- **候选探测与缓存**：启动后台线程预热探测（不阻塞窗口就绪；探测进行中任务按软件解码继续，不等待锁）。解析 `ffmpeg -hwaccels`，按优先级 `d3d11va → cuda → qsv → dxva2` 过滤，并用 `%LOCALAPPDATA%\PVLOOK\bin\hwdec-probe.mp4`（首次生成 0.3s lavfi testsrc 样本）逐个执行 `ffmpeg -hwaccel <name> -i probe -f null -` 验证（5s 超时），结果会话内缓存。本机实测探测结果：`d3d11va` 可用并被选中为默认硬件解码（`cuda` 的 hwaccel 校验未通过，`qsv`/`dxva2` 不在本机可用列表）。
- **开关**：`POT_HWDEC` 环境变量——未设置或 `auto`/空 = 自动按上述优先级启用；`0`/`off`/`none`/`software` = 强制软件解码；其它名称（如 `d3d11va`）= 仅使用该名称（仍需探测通过，不可用则软件解码）。
- **执行与回退**：转码任务（含边转边播 seek 临时流与 remux 失败回退转码）首个编码器先尝试首个可用 hwaccel；若硬件解码失败（非用户取消/超时终止），用**同一编码器**改用软件解码重试一次；后续编码器一律软件解码；每个任务最多一次因硬解失败产生的额外重试。任务状态 `job_status.hwdec` 记录实际解码 `"pending" → "<hwaccel>" | "software"`；`prepare` / `prepare_seek` 非阻塞返回 `hwdec` 提示（`"auto"` / 已缓存名称 / `"software"`）。同一 hwaccel 本会话累计硬解失败 2 次且软件重试成功后，从会话候选缓存移除并写调试日志。
- **界面**：前端保存 `job_status.hwdec`（快照 `videoHwdec`）；转码完成后顶部信息条在「转码」后追加 `· 硬解 <name>`（软件解码不显示）；边转边播转码中状态显示 `· 硬解`；既有状态文本断言保持不变。
- **实测与取舍（本机：i5-12600KF / RTX 5060 / 内置 ffmpeg 9.0.2）**：88 秒 720p30 HEVC 样片默认硬解（`d3d11va`）vs `POT_HWDEC=0` 软件解码——全量 perf：首帧 1004ms vs 541ms、转码写完 4310ms vs 2675ms、缓存重开 373ms vs 325ms；聚焦基准交替 3 次中位：首帧 911ms vs 792ms、写完 4207ms vs 3074ms、重开 521ms vs 457ms，ffmpeg 子进程累计 CPU 约 10.4s vs 15.7s（-34%）。结论：硬件解码显著降低 CPU 占用，但本机墙钟更慢（硬件解码后需将帧拷回系统内存再由 nvenc 编码），因此默认仍保留 `auto` 能力与开关，追求本机最快墙钟可设 `POT_HWDEC=0`；数据详见 `docs/perf-report.md` 与 `docs/perf-v2.9.0.json`。
- **测试**：Rust 86/86（新增 6 项：hwaccel 参数位置、`POT_HWDEC` 解析与候选过滤/排序、硬解失败同编码器单次软件重试、失败 2 次移除候选、`job_status.hwdec` 字段、`hwdec` 提示非阻塞与模式感知；连跑 5 次）；前端 36/36；隐藏 e2e **48/48**（新增主流程 `hevc_hwdec` 与独立阶段 `POT_HWDEC=0` 的 `hevc_hwdec_off`；release 连跑 3 轮 + 打包 exe 均 0 consoleErrors）；persist 4/4；update 9/9；perf 12/12（硬解与软解各一轮）。

**v2.8.0 更新（复查修复批次：白名单 LRU、并发转码复用、设置原子写、配额统计、搜索防抖串扰、截断目录选文件、目录树内存上限、缩略图重试）**：
- **白名单 LRU 性能**：`PathAllowlist` 改 `HashMap<String,u64> + BTreeMap<u64,String>` O(log n) 淘汰；`allow_paths` 批量单次持锁；单测 max=100 插入 1000 条顺序/续命/淘汰次数与批量等价验证，毫秒级。
- **同 out_path 并发 prepare 复用**：`prepare` 若已有同 out_path 的 running 任务直接复用返回该 jobId（不新建、不重复 add_streaming）；STREAMING 登记统一 `unregister_streaming`（`streaming.swap(false)` 后仅移除一次）覆盖 cancel/线程结束/ffmpeg 错误路径，旧任务收尾不误删新任务登记；sidecar 临时文件名带 pid+序号避免并发覆盖；新增对应 Rust 单测。
- **settings 原子写**：tmp 带 pid 直接 `rename` 覆盖旧文件（无原文件消失窗口）；rename 失败回退「备份→替换→失败恢复备份」并清理自己的 tmp，绝不提前删除唯一有效文件；单测覆盖覆盖成功与锁定写失败原文件完好。
- **配额统计修正**：`prune_media_cache` 配额总量只统计媒体文件（不含 `.done` sidecar / `seek-*` / `.part`），删除媒体时 remaining 只减媒体大小、`freed_bytes` 统计实际释放（含 sidecar），避免多删缓存；单测覆盖 800B 媒体 + sidecar 上限 700B 只删最旧一个。
- **搜索防抖跨标签隔离**：`scheduleSideSearchInput` 记录 pending 标签；`setSideTab` 切换前清除 pending timer 并把旧标签当前输入 flush 到旧标签字段（旧标签搜索保留、新标签输入框/查询/视图不受污染）；Esc/清空取消 pending；Enter/Esc 仍立即生效；新增 e2e `search_tab_isolation`。
- **截断目录 + selectFile**：当目录 `truncated` 且目标不在前 N 项时区分「文件仍存在但超出显示上限」与「文件已不存在」——前者 toast「目标文件超出目录显示上限（前 N 项），无法定位」，保持当前视图与专辑条目（不误删专辑、不误报不存在、不静默跳第 0 项）；`openAlbumItem` 与 `strictSelect` 协同；`openPaths` 返回 openFolder 结果；新增 e2e `truncated_select`（limit=20 打开第 21 项）。
- **缩略图瞬时失败重试**：`decodeThumbJob` 对失败（503/网络抖动）退避 250ms 重试一次（abort/cancel 不重试），仍失败才标 broken；`core.thumbShouldRetry` 纯函数单测。
- **目录树已加载节点内存上限**：`POT_TREE_DATA_MAX_NODES`（钳制 5–100000，默认 400）经 `app_init` 传入；仅清理「已加载 + 折叠 + 非根 + 不在当前文件夹祖先链」节点（`core.planTreeDataPrune` 纯函数，按 lastAccessTick 最久未用优先），清空 images/dirs/loaded/mtimeMs 保留节点壳，再展开走懒加载重新读取；新增 e2e `tree_data_cap`（limit=5 展开/折叠 8 个目录验证已加载折叠节点 ≤5、被清空目录懒加载恢复、目录切换正常）。
- **自查修复**：bridge `init` 透传 `treeDataMaxNodes`；`hevc_88s_stream_bench` seek 后非黑帧改为有限轮询等待（不削弱断言）；并发 503 测试改轮询等待连接回收；所有改环境变量 Rust 单测加锁避免并行 flake（cargo test 连跑 5 次全绿）。
- **测试**：Rust **80/80**（连跑 5 次全绿）；前端 **36/36**；隐藏 e2e **46/46**（release 连跑 3 轮全绿 + 打包 exe 全绿，consoleErrors=0）；persist 4/4；update 9/9；perf 12/12（本轮工作集 28.8MB，低于 v2.7.0 的 72.6MB，无回退）。

**v2.7.0 更新（健壮性与性能深度专项：子进程超时 + 缓存完整性 + 服务加固 + 大目录保护 + 前端容错 + 测试扩充）**：
- **子进程超时与看门狗（Rust）**：`ffmpeg` 探测改为 spawn + 读线程 + `try_wait` 轮询，默认 15s（`POT_PROBE_TIMEOUT_MS`，夹取 1000–120000ms），超时 kill 并返回「媒体探测超时（文件可能损坏或磁盘无响应）」；内嵌字幕抽取默认 30s、编码器探测 10s 同样限时；转码/转封装任务增加看门狗：stdout 连续 ≥180s 无任何进展 kill 并置 error「转码长时间无响应已中止」，总时长上限 `max(15min, duration_ms×30)`（可 `POT_JOB_TIMEOUT_MS` 覆盖），取消/完成照旧回收子进程。
- **缓存完整性（sidecar）**：任务成功完成写 `<key>.done`（mode/size/time）；`prepare` 命中缓存必须 sidecar 存在且 size 与实际文件一致（mode 一致），无 sidecar / size 不符视为无效并删除重做；启动后台治理清理无 sidecar 的孤儿缓存与孤立 `.done`；配额统计计入 sidecar 并随同 key 媒体一起删除；`clear_cache` 一并清 sidecar；修复半截 MP4 重启后被误命中。
- **设置损坏备份**：`settings::load` 解析失败（含非 UTF-8）先把原文件复制为 `settings.json.bak`（覆盖旧 bak）再返回默认值；写盘失败返回 Err、保留内存状态不 panic。
- **本地 HTTP 服务加固**：token 改多源熵（高精度时间/进程/线程/栈地址/RandomState/计数器）生成 256bit hex；请求行/单行头 >8KB 或累计头 >32KB → 431；非法百分号编码/空 target/非 HTTP/1.x → 400；重复参数取首个；并发连接上限 32（超出 503）+ 10s 读写超时；`/img` 改 64KB 分块流式写出（保留 Content-Length，HEAD 无 body）；Range 支持后缀式 `bytes=-N`、越界/start>end 返回 416；**路径白名单**：仅服务本会话登记过的路径（list_folder/list_children/resolve_path/rename_image/prepare/prepare_seek/启动 initialPaths；LRU 50000），未登记 403；绑定失败重试 5 次，失败返回明确错误不再 expect 崩溃。
- **大目录保护**：`list_folder` 单目录媒体上限 50000（`POT_FOLDER_ITEM_LIMIT` 可覆盖），返回 `truncated` / `itemLimit`，前端 toast 一次「该目录媒体文件过多，仅显示前 N 项」；`FolderCache` 总条目上限 200000，超限按最久未用整目录 LRU 淘汰（替代满 48 个直接清空）。
- **panic 风险清查**：锁访问改 poison-safe（`unwrap_or_else(|e| e.into_inner())`）；`imgserver::start()` 不再 expect；畸形图片/音频/MP4 头（随机截断字节）加入不 panic 单测；确认切片/索引均有边界检查。
- **前端容错与效率**：新增 `window error` / `unhandledrejection` 全局兜底（计数写 `perfStats.errors` 并通过 console.error 输出，不静默）；`getBlob` fetch 增加 20s AbortController 超时，失败 toast「图片读取失败，可重试」且不污染缓存、可再次点击/切图恢复；缩略图 fetch 15s 超时；默认专辑上限 5000（超出丢弃最旧并 toast 一次；`albumTrim` 纯函数）；目录树/专辑搜索输入 120ms 防抖（Enter/Esc 先 flush 立即生效，连续输入只重建一次）；移除 `openModal` 的字符串 innerHTML 分支（只接受 DOM 节点）。
- **测试**：Rust 单元 **73/73**（新增 sidecar 四种命中/孤儿清理/配额带 sidecar、超时 runner 与超时夹取、imgserver token/请求上限/非法编码/HEAD/Range 边界/并发 503/白名单 LRU、大目录截断、缓存 LRU、rename 保留名与冲突、long_path 边界、设置损坏备份/写失败、畸形媒体头不 panic）；前端 **33/33**（新增 albumTrim、路径规范化、rename 边界、cueAt 边界）；隐藏 e2e **43/43**（新增 `album_cap`、`whitelist_denied`、`imgserver_stream`、`cache_integrity`、`unhandled_error_recovery`、`huge_folder_truncated`（独立进程低上限）、搜索防抖断言；release **连跑 3 轮全绿** + 打包 exe 全绿，consoleErrors=0）；persist 4/4；update 9/9；perf 12/12（工作集 72.6MB，与 v2.6.0 72MB 基本持平/测量波动）。`probe_timeout` 以 Rust 单测安全覆盖（挂起子进程由 cmd/ping 模拟，不依赖外部 ffmpeg 脚本）。

**v2.6.0 更新（质量与效率专项：媒体缓存治理 + 资源/轮询优化 + bug 修复 + 测试隔离）**：
- **媒体缓存生命周期治理（Rust）**：统一 `video::media_cache_dir()`（`POT_MEDIA_CACHE_DIR` 非空优先，否则 `%LOCALAPPDATA%\PVLOOK\media-cache`），prepare/prepare_seek/clear_cache/cleanup_seek_temps 与 imgserver streaming 全部走同一目录；新增缓存配额（默认 2 GiB，`POT_MEDIA_CACHE_MB` 正整数 MB 覆盖），纯函数 `prune_media_cache` 超限按 mtime 从旧到新删除，跳过 `seek-*` / `*.part*`、streaming 与 running 任务文件、最近 30 分钟访问（prepare 命中与 /video 服务记录内存访问表）或 mtime <30 分钟的文件，删除失败跳过继续；启动后 ~1s 后台清理一次 seek 临时文件 + 配额清理（不阻塞窗口就绪），任务线程结束限频（≥60s）触发清理；`JOBS` 表超 64 时按 id 淘汰已结束旧任务（保留最近完成、永不淘汰 running/streaming）；`clear_media_cache` 保留手动全清（跳过 streaming/running）；文件菜单新增「清空媒体缓存」并 toast「已清空媒体缓存（N 个文件）」。
- **测试隔离**：`run-selftest.js`、`run-perf.js`、`run-persist.js`、`run-update-test.js` 启动子进程时设置 `POT_MEDIA_CACHE_DIR=<临时 userData>/media-cache`，测试不再读写/清空用户真实缓存。
- **全屏轮询优化（bridge.js）**：窗口 `resize` / `focus` 触发 50ms 防抖立即检测；兜底轮询 400ms → 1200ms（`document.hidden` 时 2000ms，不停止，隐藏窗口 e2e 仍同步）。
- **死代码/重复 CSS 清理**：移除 `st-filesize` 死引用与 `setText`（snapshot `statusFileSize` 改为从当前 item 计算，语义不变）；合并重复的两份 `#sidebar` / `body.no-sidebar #sidebar` 定义。
- **修复默认专辑失效条目**：点击已被外部删除/移动的专辑条目时先 `api.exists` 检查并给 `openFolder` 加 `strictSelect` 兜底——不加载、不改变当前视图，toast「文件不存在或已被移动：<name>」并从专辑移除（不删磁盘），其他正常条目仍可点击。
- **修复内嵌/已选字幕在重新挂载后丢失（`video_remux_embedded_sub` 偶发超时根因）**：边转边播期间 seek 走临时定位流会重新 `attachVideo` → `loadedmetadata` → `loadSubtitlesFor`，旧逻辑无条件清空 `state.sub.cues/activeSource`，导致已选内嵌字幕被清掉（流式/缓存竞态，故偶发）；现在同一媒体重新挂载（seek 流 / 回退转码 / 缓存完成重载）保留已选字幕（含内嵌字幕与外挂选择），不再重复弹「已加载字幕」toast。
- **测试**：Rust 单元 **55/55**（新增 `media_cache_dir_env_override_and_limit`、`prune_media_cache_quota_and_skips`（超限删最旧/未超限不删/keep/最近访问/seek/.part/删除失败跳过）、`plan_job_evictions_bounds_jobs_table`）；前端 29/29；隐藏 e2e **37/37**（新增 `album_missing_item`、`media_cache_menu`；`video_remux_embedded_sub` 增加内嵌字幕保留断言；release 连跑 2 轮 + 打包 exe 均通过）；persist 4/4；update 9/9；perf 12/12（启动后台清理不阻塞启动）。

**v2.5.0 更新（修复侧栏关不掉 + 新增「默认专辑」临时列表）**：
- **修复播放列表侧栏关不掉**：删除 `body.video-mode #sidebar { display: flex }`（它覆盖了 `body.no-sidebar #sidebar` 与全屏隐藏规则）；`body.no-sidebar #sidebar { display:none !important }` 在图片/视频/音频/全屏模式下均生效；修复窄窗口（`auto-narrow`）下 `toggleSidebar()` 无法真正关闭的问题——自动收起时首次点击/ Ctrl+B 视为强制展开并移除 `auto-narrow`，再次点击真正隐藏。
- **侧栏标签栏**：`播放列表` 标题下方新增「默认专辑（数量徽标）」与「目录树」两个标签（默认激活默认专辑；**无「+ 新建专辑」按钮**，不做多专辑/重命名/删除/持久化）。目录树标签保留全部既有功能（目录懒加载、展开/折叠、吸顶目录头、添加/删除根、搜索、排序）。
- **默认专辑（纯内存临时列表，重启清空）**：
  - 平铺列表（无目录层级，28px 行高、复用图片/视频/音频彩色图标、当前项高亮、`title` 完整路径、独立虚拟滚动，长列表流畅）；空状态提示「打开图片或视频后会出现在这里」，徽标显示未过滤条目总数。
  - **收录规则**：打开文件夹（菜单/对话框/拖放/命令行目录/目录树打开目录/专辑「添加」）按打开后的顺序整目录追加全部图片+视频+音频；打开单个文件（对话框/拖放/命令行/openPaths）只追加该文件一项；按规范路径去重（已有保留原位置、新条目追加末尾）；重复打开不重复；切换文件夹/操作目录树/重启均不写入专辑（启动恢复 `openFolder(lastFolder,{selectFile})` 传 `collectAlbum:false`；命令行/双击带路径启动走正常收录）。
  - **交互**：点击专辑条目若在当前 `state.items` 中直接切换，否则 `openFolder(item.folder,{selectFile,collectAlbum:false})` 加载定位；底部「添加」= 打开文件夹并收录整目录；「删除」= 从默认专辑移除选中项（无选中则当前项），**绝不删除磁盘文件**；「排序」= 按当前 `sortMode` 重排专辑（同步核心排序模式）；「搜索」= 按文件名过滤（Enter 打开首个匹配，Esc 清空）；重命名成功按路径同步更新专辑 path/name，移到回收站成功后从专辑移除；专辑无吸顶（仅目录树有）。
- **测试**：前端逻辑 **29/29**（新增默认专辑纯函数用例：去重合并/文件夹整目录/单文件仅一项/过滤/排序/移除/重命名）；隐藏 e2e **35/35**（新增 `sidebar_close`：图片/视频/音频/全屏/窄窗口下关闭按钮与 Ctrl+B、窄窗强制展开后再点真正隐藏；新增 `album_temp_list`：默认标签与空提示、整目录收录顺序、单文件只加 1 项、重复不追加、跨目录点击切换高亮、搜索/Enter/Esc、排序、底部删除仅移除专辑不删磁盘、目录树/专辑切换保留、150 条长列表虚拟滚动；新增重启阶段 `album_restart_clear`：同一 userData 重启后专辑清空且启动恢复不写入专辑；`rename_delete` 增加专辑重命名/删除同步断言；旧树/吸顶用例显式切到「目录树」标签）；Rust 单元 52/52；persist 4/4；update 9/9；perf 12/12（基准在目录树标签下测量）。

**v2.4.0 更新（播放列表目录行滚动吸顶 + 自动化测试不再弹外部窗口）**：
- **播放列表吸顶目录头（sticky folder header）**：右侧「播放列表」树向下滚动时，已滚出视口的所在目录链（根→子→孙…）固定在列表视口顶部，目录内图片/视频在下方正常滚动；二级/三级/多级目录按根→深顺序堆叠吸顶。
  - 纯函数 `core.stickyFolderRows(flat, nodes, scrollTop, padTop, rowH, viewH)`：取视口顶部行 `topIndex`，folder 取自身 key、image 取 `folderKey`、note 取 `key` 中 `|` 前目录 key，沿 `parentKey` 回溯到根，只保留 flat 行索引 `< topIndex`（已滚出视口）的目录行；搜索过滤后的 `treeFlat` 同样适用。
  - DOM 为 `#playlist-wrap` 内的独立覆盖层 `#pl-sticky`（`position: sticky; top: 0; z-index: 8`），高度 = 吸顶行数 × 28px 并以 `margin-bottom: -height` 抵消，**不改变 `[0, total×rowH]` 内容坐标与 scrollHeight/虚拟滚动**；仅当吸顶链变化时重建 DOM，吸顶行复用普通行渲染样式并带 `data-row` 原 flat 索引，点击箭头折叠/展开、点击名称进入目录复用同一事件委托；选中/当前高亮与搜索/切换目录同步。
  - 新增前端单测（无吸顶/一级/二级/三级/四级/图片行/note/搜索/其他根切换/边界/缺失 parentKey）与隐藏 e2e `playlist_sticky_folder`（构造 root→A→B→C 四级目录 + 另一根 z-other：吸顶行文字/depth/堆叠位置/在视口顶部、继续滚动吸顶不变而普通行内容变化、切换根区域吸顶链切换/消失、搜索模式、点击吸顶行名称进入目录、点击箭头折叠 B、吸顶行 DOM ≤ 最大深度+1 且虚拟渲染行数 ≤ 40、scrollHeight 不受吸顶影响）。
- **自动化/测试模式禁止弹出外部窗口（用户投诉修复）**：`POT_HIDE_WINDOW=1` 或任一测试环境变量（`POT_SELFTEST_*` / `POT_PERF_*` / `POT_STARTUP_OUT` / `POT_PERSIST_*` / `POT_UPDATE_*` / `POT_SMOKE_*`）存在时：
  - `reveal`（打开目标文件夹）只校验路径存在后直接返回 true，不启动 `explorer.exe`；
  - `open_external` 不启动 `cmd start`/浏览器；
  - `pick_file` / `pick_folder` 直接返回 None，不弹 PowerShell WinForms 对话框；
  - `update.rs` 的 `system_proxy()` 调用 `reg` 增加 `CREATE_NO_WINDOW`，避免控制台闪窗；其余外部进程（ffmpeg/curl/powershell/新 exe）均已带隐藏标记。
  - 新增 Rust 单测 `automation_mode_guards_external_spawns` 验证测试模式下 reveal/open_external/pick 不启动外部程序。
- **测试**：Rust 单元 52/52（新增 `automation_mode_guards_external_spawns`）、前端逻辑 28/28（新增 stickyFolderRows 单测）、隐藏 e2e 32/32（新增 `playlist_sticky_folder`，release 与打包 exe 均通过）、persist 4/4、update 9/9、perf 12/12。

**v2.3.4 更新（底部控制条宽度自适应 + 状态栏迁移到顶栏）**：
- **删除底部状态栏 `#statusbar`**：信息迁移到顶部标题栏、最小化按钮左侧的紧凑信息条 `#tb-info`（顺序：文件名 · 尺寸/音频 · 序号 · 缩放 · 视频/音频信息；无图时显示「未打开图片」，文件名 hover `title` 为完整路径）。
  - 宽度响应：<1080 隐藏尺寸；<900 隐藏视频/音频信息；<760 隐藏缩放且文件名最大宽 110px；<640 隐藏序号；<560 隐藏整个信息条。
- **底部控制条按视口宽度逐级缩小/收起**（全部 `@media (max-width: …)` 实现，高度保持 48px，`flex-wrap: nowrap` 不换行）：
  - <920：间距/内边距收紧，按钮 30×30、播放 34×32、音量条 64px、进度区最小 90px、间隔下拉内边距缩小；
  - <760：隐藏幻灯片间隔、倍速下拉、1:1 按钮；按钮 28×28、音量条 52px、进度区最小 70px；
  - <640：隐藏缩放/旋转整组；按钮 26×26、文字按钮 11px、进度文字 11px/最小 46px、音量条 40px；
  - <520：隐藏音量条（保留静音按钮）、字幕按钮、进度文字；进度区最小 36px；
  - <420：隐藏重命名、缩略图网格；≤200：仅保留 上一张/播放/下一张/进度条（150×110 下仍无溢出且可点）。
- **测试**：新增隐藏 e2e `tb_info_status`（`#statusbar` 不存在、`#tb-info` 位于最小化按钮左侧、图片/视频/音频内容与 `title` 正确）与 `controlbar_responsive`（宽度序列 1280→900→750→630→510→410→320→240→150，逐档断言控制条 `scrollWidth ≤ clientWidth+2`、上一张/播放/下一张/进度条在视口内且 `elementFromPoint` 命中、隐藏项与信息条规则符合上表；缩回 1280 后控件全部恢复）。Rust 51/51、前端 27/27、隐藏 e2e 31/31（release 与打包 exe 均通过）、persist 4/4、update 9/9、perf 12/12。

**v2.3.3 更新（修复：顶部菜单下拉被图片/画面遮挡或裁剪）**：
- **根因**：v2.3.2 为极小窗口自适应给 `.menubar` 全局加了 `overflow-x: auto; overflow-y: hidden`，而顶部下拉菜单 `.dropdown` 原本是 `.menubar` 内 `.menu` 的绝对定位子元素——被 overflow 容器裁剪（同时形成新的滚动/层叠上下文），点「文件 / 视图 / 播放 / 帮助」后只露出一小块灰底，其余被图片/画面盖住或裁掉。
- **修复**：
  - 下拉面板改为挂到 `document.body` 的固定定位 portal（`position: fixed`，`z-index: 180`）：点击菜单按钮时按按钮 `getBoundingClientRect()` 计算 left/top，超出右/下边缘自动左移/上移并夹取在视口内，面板始终完整显示在图片/视频/网格之上，不再受 `.menubar` 的 overflow 裁剪或层叠上下文影响。
  - `.menubar` 的横向滚动 overflow 仅保留在窄窗口（`body.narrow`），常规窗口恢复为无 overflow。
  - 面板宽度/高度限制在视口内（`max-width/max-height: calc(100vw/vh - 8px)`），极小窗口（如 240×160）面板内部可纵向滚动、菜单项自动换行不截断文字；窄窗口缩小快捷键提示占用。
  - 关闭时机：点击空白、Esc、窗口滚动 / 滚轮缩放、窗口尺寸变化、切换菜单（始终只有一个下拉面板）、窗口失焦。
- **测试**：新增隐藏 e2e `menu_dropdown`——常规 1280×820 逐个点开 文件/视图/播放/帮助：断言面板挂在 BODY、`position: fixed`、矩形完整在视口内且不横向裁剪、每一项滚动到可见后 `elementFromPoint` 命中菜单项而不是 img/stage，并通过真实命中元素派发 click 验证能点到（重命名弹窗、网格开关、幻灯片间隔、关于弹窗）；窄窗 320×200 与极小窗 240×160 下对 4 个菜单逐项命中/视口内断言并实际点击菜单项；另测菜单切换只保留一个面板且对齐新按钮、点空白 / Esc / 滚动 / 滚轮 / 窗口 resize 均关闭。Rust 单元 51/51、前端 27/27、隐藏 e2e 29/29（release 与打包 exe 均通过）、persist 4/4、update 9/9、perf 12/12。

**v2.3.2 更新（窗口最小宽高不设下限 + 极小窗口自适应）**：
- **取消最小尺寸限制**：移除 `tauri.conf.json` 的 `minWidth: 780 / minHeight: 520`，恢复上次窗口尺寸的夹取也改为只拒绝明显非法值（≥80×60），前端不再有最小尺寸夹取。实测（隐藏 e2e `window_min_size`）可一路缩到 **150×110**（内尺寸），320×200、200×140 均按请求生效、不再被夹回 780×520。
- **极小窗口自适应，布局不崩**（`window.innerWidth/Height` 驱动，body class `narrow / tiny / short / auto-narrow`）：
  - 宽度 <640：播放列表侧栏自动收起（点侧栏按钮可强制展开，恢复宽度后自动回到常规状态）；状态栏隐藏路径。
  - 宽度 <470：隐藏品牌文字、缩放/旋转控件组、幻灯片间隔下拉、状态栏文件大小与序号；按钮/音量条/进度文本缩小；菜单栏可横向滚动（不换行、不溢出）。
  - 高度 <380：隐藏状态栏，把空间让给画面区。
  - 网格视图按容器宽度自适应列数与卡片尺寸（<380 → 92px 卡；<560 → 118px；否则 164px）。
  - 弹窗宽度按视口夹取（`min(设定宽, 窗口宽-20)`），内容超高可滚动。
  - e2e 断言 320×200 / 200×140 / 150×110 下：无横向溢出（`scrollWidth - innerWidth ≤ 2`），标题栏/菜单栏/上一张/下一张/播放/进度条/画面区仍在视口内可点，小窗口下仍可切图。
- 其余功能与 v2.3.1 一致（MPEG-TS、在线更新、音量记忆、边转边播等）。

**v2.3.1 更新（MPEG-TS 完整支持 + 自定义右键菜单）**：
- **`.ts / .m2ts / .mts`（MPEG-TS）真正可播**：此前 TS 的 H.264+AAC 走“流拷贝转封装”，但 TS 里的 AAC 是 **ADTS** 流，拷进 MP4 会被 mp4 muxer 直接拒绝（`Malformed AAC bitstream detected`），表现为“打不开/报错”；另外 TS 常见**起始 PTS 偏移**（实测样片 start≈1.46s，机顶盒/录屏可到 120s），转封装后播放器会当成“前面有一大段空档”，时长/进度/seek 全错。修复：
  - 转封装加 `-bsf:a aac_adtstoasc`（TS 的 AAC 转 ASC），并保留 `-fflags +genpts+discardcorrupt`、`-avoid_negative_ts make_zero`；
  - 探测新增 **起始 PTS 偏移**（`probe.startSeconds`），偏移 >0.05s 时用 `-output_ts_offset -<偏移>` 归一化到 0（转封装与转码两条路径都处理）；
  - 音频为 MP2 时改为“视频流拷贝 + 音频重编码 AAC”（仍远快于整段转码）；AC3/E-AC3/DTS/HEVC/MPEG-2 视频等仍走整段转码；
  - **转封装失败自动回退整段转码**（任务状态新增 `fallback`，UI 显示为转码）。
  - 实测覆盖（隐藏 e2e `ts_variants`，全部播放进度前进、canvas 采样非黑、可 seek）：720×960 竖屏 H.264 High + AAC ADTS（用户文件同规格，时长归一化为 12.08s）→ 转封装；H.264+MP2 → 转封装（音频重编码）；H.264+AC3 → 转码；HEVC+AAC → 转码；MPEG-2+AC3（1080i）→ 转码；AVCHD `.m2ts`（H.264+AC3）→ 转码、`.mts`（H.264+AAC）→ 转封装；起始 PTS 偏移 120s 的 `.ts` → 转封装后时长 3.1s（不是 123s）；两段拼接的时间戳不连续 TS → 可播放非黑；损坏 TS → 明确错误提示不崩溃。
- **右键菜单改造**：屏蔽 WebView2/Edge 默认右键菜单（不再有“复制图像链接 / 共享 / 更多”等无意义项；输入框仍保留系统编辑菜单），改为 PotPlayer 风格深色自定义菜单，画面区 / 播放列表项 / 网格项右键均可用（作用于当前项或右键命中的项）：
  - **属性信息**：弹窗显示名称、类型（图片/视频/音频/文件夹 + 扩展名）、所在文件夹、完整路径、大小（含字节）、修改时间、只读属性；图片附像素尺寸；音频附格式/时长/码率/采样率/声道/标题/歌手/专辑/是否含封面；视频附容器格式、分辨率、时长、视频编码与帧率、音频编码/采样率/声道、码率、起始 PTS 偏移、字幕轨数量与播放方式（直连/转封装/转码）。
  - **打开目标文件夹**：调用资源管理器定位并选中该文件（目录项则定位该目录）。
  - 另附实用项：复制文件路径、重命名…、移到回收站。
  - Esc / 点击别处 / 滚动 / 失焦自动关闭；隐藏 e2e `context_menu` 验证默认菜单被拦截（`defaultPrevented`）、菜单项内容、属性弹窗字段、reveal 调用、网格/列表右键、Esc 关闭。
- 测试：Rust 单元 **50/50**（新增 MPEG-TS 起始 PTS 解析/路由、`aac_adtstoasc` 与 `output_ts_offset` 参数用例）、前端逻辑 **27/27**、隐藏窗口端到端 **27/27**（新增 `ts_variants`、`context_menu`）、`npm run test:persist` 4/4、`npm run test:update` 9/9、性能检查 12/12；release 与打包 exe 上均通过。

**v2.3.0 更新（在线更新 + 贴顶缝隙修复）**：
- **在线更新（半自动）**：
  - 启动后延迟 2.5 秒后台静默检查 GitHub Release（`https://api.github.com/repos/Mazzzor/PV-LOOK/releases/latest`，失败回退 releases 列表取最新正式版，忽略 draft/prerelease）；**有新版本才提示**：右下角非模态提示条「发现新版本 vX · 点击查看」+ 帮助菜单红点；无新版/检查失败一律静默，不打扰、不弹窗。
  - 「帮助 → 检查更新…」手动检查：已是最新 → 提示当前版本与检查时间；发现新版 → 弹窗显示新版本号、发布时间、附件名/大小、完整更新说明；失败 → 显示原因 + 「重试」。
  - 弹窗按钮：**下载更新** / 前往 Release 页 / 稍后。下载显示实时进度（已下载字节 / 总大小 / 百分比）且**可取消**；完成后按 Release 附件的 `sha256:` digest 校验（无 digest 时校验大小），**校验失败绝不替换**并提示重试。
  - 校验通过后点「立即重启更新」：程序把自身改名为 `*.old` 备份 → 复制新 exe 到原路径 → 启动新版并退出（改名失败时回退到独立 PowerShell 脚本：等待本进程退出后替换再启动）；目录不可写时给出清晰提示并提供「打开所在文件夹」「前往 Release 页」手动替换。
- **更新代理设置**（「帮助 → 更新代理设置…」）：`自动`（依次尝试 环境变量 HTTPS_PROXY/ALL_PROXY → Windows 系统代理 → 直连 → 本地常见代理 10808/7890/1080/7897/10809/1087）/ `直连` / `自定义`（如 `socks5h://127.0.0.1:10808`、`http://127.0.0.1:7890`），保存在 `settings.json` 的 `updateProxy`；网络层用系统自带 `curl.exe --ssl-no-revoke`（规避离线 CRL 吊销检查失败），支持超时、多路由重试与取消，并记住上次成功的路由优先复用。
- **修复窗口化贴顶缝隙**：无边框窗口（`decorations:false` + `shadow:true`）在 Windows 上仍保留不可见 resize/阴影边框，拖到屏幕顶部时菜单栏上方露出几像素缝隙。现在在窗口移动时检测：若窗口顶部落在屏幕上边缘 ±2×边框范围内，则把窗口外框上移 `SM_CYSIZEFRAME + SM_CXPADDEDBORDER`（按 DPI 缩放，本机 7px）让不可见边框藏到屏幕外，菜单栏真正贴住上沿；最大化/全屏不干预，远离顶部时不改动用户位置，常规拖动/缩放/记忆位置不受影响（补偿后的位置照常持久化并在启动时重新应用）。
- 测试：Rust 单元 **48/48**（新增 `snap_top_y` 几何用例、`sha256`/semver/release 选择/代理候选/文件名清洗用例）、前端逻辑 **27/27**、隐藏 e2e **25/25**（新增 `window_top_edge_gap`：贴顶后 `visibleTopGap ≈ 0`、外框 = 屏幕顶 − 边框；远离顶部不干预）、新增 **`npm run test:update`**（本地 mock GitHub API + 限速假附件）9/9：检测到新版、相同/更旧/预发布忽略、弹窗内容与按钮、下载进度、取消下载、SHA256 校验失败不替换、启动静默提示条+菜单红点且不弹窗、替换脚本演练（临时目录假 exe，校验目标内容/备份清理/日志）、目录不可写拒绝；真实 GitHub API 检查亦通过（发布后另测 v2.2.4 视角能检测到 v2.3.0）。

**v2.2.4 更新（修复：记住上次关闭时的音量/静音）**：
- **根因（两处）**：① Rust 侧 `settings.rs` 的白名单 `sanitize()` 只放行 lastFolder/lastFile/slideshowIntervalMs/sidebarVisible/wheelMode/sortMode/treeRoots/hiddenFolders，`merge_patch` 与 `load` 都会重新 sanitize → `videoVolume`/`videoMuted`（以及 `videoSpeed`/字幕设置/`videoPositions` 续播位置）在写盘和读盘时被静默丢弃，音量从未真正持久化；② 前端 `savePrefs` 有 200ms 防抖，且自定义关闭按钮 `api.quit()` 只调用了后端 `flush_settings`，没有先把前端 pendingPatch 发出去（`beforeunload` 里的异步 `flushPrefs` 在 WebView 销毁时不可靠）→ 改完音量立刻关窗也会丢。
- **修复**：① `settings.rs` 补全白名单与校验（videoVolume 0–100 取整夹取、videoMuted 布尔、videoSpeed 合法档位、subtitleEnabled/Size/DelayMs、videoPositions ≤200 条正值），合并与载入均保留；默认设置补齐同名字段；② 前端音量/静音改动调用新增的 `savePrefsNow` **立即** `invoke('save_settings')` 同步写盘（不等防抖）；`api.quit()` 先 `await` 刷新前端补丁队列再通知后端刷盘/保存窗口状态/关窗；后端 `CloseRequested`/`ExitRequested` 仍写快照兜底；③ 启动时 `applyVideoPrefs()` 在 prefs 载入后立即把记住的音量/静音应用到 `<video>` 元素、音量滑条与静音图标（任何后续进入视频/音频/续播/连续播放都沿用 `state.prefs`）。
- **测试**：新增跨重启持久化测试脚本 `npm run test:persist`（`scripts/run-persist.js` + `frontend/persist.js`，同一用户数据目录连续启动 4 个隐藏窗口进程自动退出）：① 默认 100% → 播视频 → 设 37% → **不等待防抖立刻退出**；② 断言 37% 恢复到状态/滑条/图标/播放器元素，播放中按 M 静音 → 立即退出；③ 断言静音恢复（元素/图标/状态），取消静音仍 37%，设 0% → 立即退出；④ 断言 0% 恢复（未静音、滑条 0、图标静音样式、元素 volume=0）→ 恢复 100%。4/4 通过（release 与打包 exe 均验证）。Rust 单元新增 settings 白名单回归测试（42/42），隐藏 e2e 24/24、前端逻辑 27/27、perf 12/12 全部通过。

**v2.2.3 更新（小改：音量滚轮步长 2%）**：视频/音频播放时用鼠标滚轮调节音量，步长由每次 5% 改为 **每次 2%**（向上滚 +2%、向下滚 -2%，仍受 0–100 限制；静音时向上滚从 0 起恢复音量并取消静音；提示 HUD 显示当前百分比不变）。

**v2.2.2 更新（转码提速：边转边播 + 编码提速，HEVC 88 秒 720p 从“等 5.8 秒”变成“0.5 秒出画面、2.4 秒转完”）**：
- **边转边播（分片 MP4 流式）**：转码/转封装不再等整个 ffmpeg 跑完才播——视频输出改为 fragmented MP4（`-movflags frag_keyframe+empty_moov+default_base_moof`，每 1 秒关键帧一个分片）直接写入最终缓存路径，本地 HTTP 服务新增 chunked 动态流式响应（文件只追加写，边写边发；转码完成自动收尾）。首片段就绪（约 0.3 秒输出）立即交给 `<video>` 开播，后台继续转码直到写完缓存；状态栏显示「转码中 xx%（边转边播）」。
  - **边转边播期间 seek**：chunked 流没有长度/Range，Chromium 不能原生跳转；此时拖动进度条会启动一个带 `-ss 目标时间` 的临时流式转码任务，从目标时间重新出流（实测定位到 5 秒处约 0.5 秒出画面，画质/时间显示正确，原完整转码任务与缓存不中断）；后台转完后任意 seek 走原生 Range。
  - **缓存完成后的重开/长跳转**：缓存就是最终分片 MP4，再次打开直接 Range 秒开（实测 ~0.22 秒）；重开后的 seek（如跳到 40s/60s）为原生瞬时 seek。
- **转码参数提速**（保持画质）：
  - 硬件编码（本机 RTX 5060，`h264_nvenc` 运行时可用的最小样本试编探测并缓存）：`-preset p1 -tune ll -rc vbr -cq 23 -b:v 0 -g 30 -keyint_min 30`（低延迟 + 1 秒关键帧，首片段更快出）；qsv/amf 探测到可用时同样给低延迟参数，失败自动回退 libx264。
  - CPU 回退 libx264：`-preset veryfast -crf 23 -bf 0 -g 30 -keyint_min 30 -sc_threshold 0 -threads 0`（去 B 帧保证分片时间戳顺序，与源 SSIM 0.993，接近 v2.2.1 crf21 的 0.994）。
  - 音频：源为 AAC/MP3 时 `-c:a copy` 直接复用（不重编码），其它源转 AAC 160k；`-map 0:v:0 -map 0:a:0?` 只取首视频+首音频；`-stats_period 0.2` + 前端 60ms 轮询更快感知首片段。
  - 实测硬件解码（`-hwaccel cuda/d3d11va`）反而更慢（2.9s vs 2.0s），未采用。
- **实测（同一 88 秒 720p30 HEVC hvc1 样片、同机）**：v2.2.1 首次出画面约 **5.76 秒**（探测 131ms + 完整转码 5.50–5.63s + 附加）→ v2.2.2 **0.47 秒**（应用内实测 466–473ms，打包 exe 698ms）→ **约 12×**；完整转码 5.50s → **2.11s（2.6×）**（应用内“加载→缓存写完”2.41s）；缓存重开 0.22s。CPU 回退路径 6.79s → 4.43s（1.53×）。画质 SSIM：nvenc 0.997 vs 基线 0.997；libx264 0.993 vs 基线 0.994。详见 [`docs/perf-report.md`](docs/perf-report.md)。
- 测试：Rust 单元 **41/41**、前端逻辑 **27/27**、隐藏 e2e **23/23**（新增 `hevc_88s_stream_bench`：冷转码首帧 ≤1.5s 且 streaming=true、边转边播中播放/暂停/seek/非黑帧、完成后 40s 原生 seek、缓存重开 ≤800ms），性能基准检查 **12/12**（新增 `hevc_stream_fast_start`），全部在 release 与打包后的 `PVLOOK-Portable-2.2.2.exe` 上通过。

**v2.2.1 更新（修复 HEVC/H.265 MP4 黑屏）**：
- **根因**：`.mp4/.mov` 扩展名此前被一律当作可直连交给 WebView2 `<video>`；但 WebView2 对 HEVC（hvc1/hev1）往往**能解析容器（loadedmetadata 正常触发）却解不出画面**——`videoWidth/videoHeight` 为 0、不触发 error 事件，音频照常播放 → 用户看到“有声黑屏”，也不会触发原有的 error 回退。
- **修复（三层保障）**：
  1. **直连前编码嗅探**（新增纯 Rust `codec_sniff.rs`，只读 moov/stsd 的 sample entry fourcc，毫秒级、不依赖 ffmpeg）：mp4/m4v/mov 只有视频编码为 `avc1/avc3/vp09/av01`（H.264 / VP9 / AV1）且音频为 `mp4a/.mp3/Opus/fLaC` 才直连；**hvc1/hev1（含 10-bit Main10）、mp4v、alac/ac-3 等一律直接走内置 ffmpeg 转封装/转码**。m4a 内含 ALAC 同样直接走音频转码。
  2. **运行时兜底**：若仍走了直连，在 `loadedmetadata` 时发现视频尺寸为 0（黑屏的特征）→ 自动回退 `probe → 转码 → 重播`；`error` 事件同样回退；另有 6/8 秒无元数据看门狗。
  3. **转码链路**：HEVC → H.264/AAC MP4（优先 nvenc→qsv→amf，回退 libx264 veryfast），产物缓存 `%LOCALAPPDATA%\PVLOOK\media-cache\`。
- **回归测试**：新增 `hevc_mp4_transcode` 端到端步骤（fixtures 用 libx265 生成：与反馈同规格的 `02-hevc-hvc1.mp4` 1280×720/30fps/Main@L4/hvc1/yuv420p + AAC、10-bit `03-hevc-main10.mp4`、`04-hevc-hev1.mov`）——断言播放模式为 `transcode`、`videoWidth=1280/720`、播放进度前进、暂停冻结、seek 正常、并用 canvas 采样当前帧验证 **画面非黑**（实际采样平均亮度 127.7/255、非黑像素 100%）。Rust 40/40、前端逻辑 27/27、隐藏 e2e 22/22、性能检查 11/11 全过。
- 实测（v2.2.0 → v2.2.1）：exe 38,720,000 → **38,727,168 字节（36.93 MB，+7 KB）**；HEVC 3 秒 720p 样片转码首次约 0.55–0.58 秒、缓存重开约 0.1 秒；启动/开目录/切图/视频/音频指标无回退。

**v2.2.0 更新（改名 PV LOOK + 音频支持）**：
- **改名 PV LOOK**：窗口标题 / 关于 / 快捷键说明 / 状态栏 / 页面标题 / 品牌标识 / 应用标识（`com.mazzzor.pvlook`）/ 便携 exe 文件名（`PVLOOK-Portable-2.2.0.exe`）全部切换为 PV LOOK；设置目录 `%APPDATA%\PVLOOK`（首次启动自动读取旧 `%APPDATA%\PotImageViewer\settings.json` 迁移），解码器与转码缓存目录 `%LOCALAPPDATA%\PVLOOK\`。
- **音频与图片、视频同一列表混排**：打开文件夹时图片 / 视频 / 音频一起按自然顺序列出；播放列表与目录树用彩色音符图标区分音频；点击即播，上下切换、连续播放/播完自动下一项、搜索、排序、重命名、回收站全部生效。
- **音频格式**：
  - 原生直连（WebView2 直接播放，零转码）：**mp3、flac、wav、m4a、ogg、oga、opus、weba**；直连失败时自动回退内置解码。
  - 内置 ffmpeg 解码转 MP3（VBR q1 ≈ 220 kbps，约 0.3–1 秒，缓存后秒开）：**aac（原始 ADTS）、wma（wmav2）、m4a(ALAC)、ape、aiff/aif、mka、amr、ac3、dts、mp2、wv、tak** 等 ffmpeg 能解码的音频。
- **PotPlayer 风格播放体验（音频）**：播放/暂停（空格/点击封面）、进度条拖动 seek + 缓冲条 + 时间、音量/静音（滚轮/M）、0.5×–2× 倍速（`[` / `]`）、循环/播完自动下一首、续播记忆（>3 秒自动恢复）、主画面区**封面 + 标题/歌手/专辑**卡片（mp3 ID3v2 内嵌封面、flac PICTURE）、状态栏显示 `音频 MP3 · 192 kbps · 44.1 kHz · 单声道 · 0:06 · 直连/转码`。
- **元数据读取（纯 Rust，零编解码开销）**：mp3 ID3v2.2/2.3/2.4（标题/歌手/专辑/APIC 封面，UTF-16/UTF-8/GBK 兼容）+ 首帧 MPEG 头（码率/采样率/声道）；flac STREAMINFO + VORBIS_COMMENT + PICTURE；wav fmt/data；其余格式回退文件名。
- 实测（详见 [`docs/perf-report.md`](docs/perf-report.md)）：音频 mp3 直连首播 **17ms**、wma 转码首次 **354ms**、缓存命中 **86ms**；exe **36.93 MB（38,720,000 字节）**，仅比 v2.1.0 大 29 KB；启动/开目录/切图/视频等指标与 v2.1.0 持平无回退。
- 测试：Rust 单元 **40/40**（v2.2.1 新增 codec_sniff 4 项）、前端逻辑 **27/27**、隐藏窗口端到端 **22/22**（新增 hevc_mp4_transcode）、性能基准检查 **11/11**，全部在 release 与打包后的 `PVLOOK-Portable-2.2.1.exe` 上通过。

**v2.1.0 更新（视频）**：图片视频混排；PotPlayer 风格播放（暂停/seek/音量/倍速/续播/自动下一个）；内置 ffmpeg 9.0.2（zstd 内嵌、懒解压）：直连 mp4/m4v/webm/mov/ogv，mkv/flv/ts 等 `-c copy` 转封装，avi/flv1/wmv/hevc 等转码 H.264/AAC（优先 nvenc→qsv→amf，回退 libx264）；外挂 srt/ass/ssa/vtt 与 mkv 内嵌字幕轨；转封装/转码缓存。

**v2.0.0 更新（Tauri 2 重写）**：便携版从 117.48 MB（Electron）降到 3.63 MB、单文件免解压；功能与界面完整对齐 v1.3.0（播放列表树、长列表滚动定位修复、虚拟滚动、网格、幻灯片、重命名/回收站、快捷键、设置持久化）。v1.3.0（Electron）保留在 tag `v1.3.0` 与对应 Release 可回退。

> **界面截图**：本次未能生成新的界面截图（隐藏窗口下系统截图 API 返回黑屏，离屏浏览器渲染工具超时），旧品牌截图已移除；可运行 `dist/PVLOOK-Portable-0.0.1.exe` 直接查看界面。

---

## 1. 免安装便携版（推荐直接使用）

**文件**：`PVLOOK-Portable-0.0.4.exe`（单文件，**4,576,768 字节 = 4.36 MB**，sha256 `525d4726fe7a3ff1b3c520bbee1b67ad1c5be9bae9a5c473a4b2853f1dfbbb0d`；运行时资源 `dist/runtime/`：`manifest.json` + 4 个 `pvlook-runtime-*.zst` 共约 81.5 MB，随 Release tag `runtime` 分发；旧版 `PVLOOK-Portable-0.0.3.exe`、`PVLOOK-Portable-0.0.2.exe`、`PVLOOK-Portable-0.0.1.exe` 仍保留在 `dist/`）。exe 不纳入 git 版本库，随 GitHub Release 附件分发；本地构建产物位于 `dist/`（已 gitignore）。

- **双击即可运行**：不写安装目录、不写注册表，不请求管理员权限；无需解压缓存。
- **运行前提**：Windows 10/11 x64 自带的 **WebView2 Runtime**（Windows 11 预装；Windows 10 若缺失请安装微软 Evergreen Runtime）。
- **用户数据**：设置保存在 `%APPDATA%\PVLOOK\settings.json`（窗口大小/位置、上次打开的目录与文件、幻灯片间隔、侧栏开关、排序模式、树根目录、隐藏目录、**视频/音频音量与静音（每次改动立即写盘，重启恢复）**、倍速、字幕开关/字号/延迟、音视频续播位置 `videoPositions`）。**首次运行会自动读取旧版 `%APPDATA%\PotImageViewer\settings.json` 并沿用**（不修改旧文件）。解码器解压缓存位于 `%LOCALAPPDATA%\PVLOOK\bin\`，转封装/转码缓存位于 `%LOCALAPPDATA%\PVLOOK\media-cache\`（可随时删除；默认配额 2 GiB，超出自动按 mtime 清理旧文件，最近 30 分钟访问过的文件保留；每个缓存带 `<key>.done` sidecar，无 sidecar 或大小不符的半截缓存不会被误用并会被自动清理；「文件 → 清空媒体缓存」可手动全清；可用 `POT_MEDIA_CACHE_DIR` / `POT_MEDIA_CACHE_MB` 覆盖目录与配额）。
- **命令行传路径**（图片、视频、音频、文件夹均可）：
  ```bat
  PVLOOK-Portable-0.0.4.exe "D:\pics\photo.png"
  PVLOOK-Portable-0.0.4.exe "D:\videos\movie.mkv"
  PVLOOK-Portable-0.0.4.exe "D:\music\song.flac"
  PVLOOK-Portable-0.0.4.exe "D:\pics"
  ```
- **重新打包**：
  ```bash
  npm run fetch:ffmpeg        # 首次：下载 ffmpeg 静态构建到 vendor/ffmpeg/ffmpeg.exe（构建用；已 gitignore）
  npm run pack:portable       # cargo build --release → 复制到 dist/PVLOOK-Portable-<version>.exe 并打印大小/sha256
  npm run pack:runtime        # 从最新 release OUT_DIR 生成 dist/runtime/（4 个 zst + manifest.json，用于 Release tag runtime）
  ```
  需要 Rust 工具链（rustc/cargo，本机实测 1.100.1）与 Tauri 2 依赖。Windows 上建议设置较短的 `CARGO_TARGET_DIR`（如 `C:\cargo-target\pv-look`）避免长路径链接失败；默认使用 `src-tauri/target`（在 `<project>` 这类短路径下可直接使用）。未提供 `vendor/ffmpeg/ffmpeg.exe` 时仍可构建，但视频/音频解码功能不可用（构建脚本会给出警告）。
- **体积说明**：v2.0.0 为 3.63 MB；v2.1.0 起内嵌 ffmpeg 9.0.2 essentials 静态构建（105.4 MB，zstd 压缩后 34.4 MB）→ 36.93 MB；v3.0.0 起内嵌 mpv → 83.95 MB；**v0.0.4 起运行时资源拆分**：主 exe 仅 4.36 MB，mpv/ffmpeg 首次使用时按需下载（离线可用 `PVLOOK-Runtime\` 文件夹）。
- **打包后实测**（`docs/packaged-smoke.json`、`docs/selftest-report-packaged.json`；打包 exe 上完整 e2e 48/48、音量持久化 4/4、在线更新自测 9/9）：传目录启动 `ready=true`、`panelTitle=播放列表`、`treeRootCount=1`、`treeRowCount=13`、`count=12`、首图 1280×720；视频/音频混排与转码、字幕、贴顶缝隙补偿全部通过；自动退出无残留进程。

---

## 2. 开发模式构建与运行

环境：Windows 10/11 x64、Rust 工具链（cargo ≥ 1.80）、WebView2 Runtime、Node.js ≥ 18（测试/基准/获取 ffmpeg 脚本需要）。

```bash
cd <project>
npm run fetch:ffmpeg                                # 获取内嵌解码器（vendor/ffmpeg 已存在时跳过）
cargo build --manifest-path src-tauri/Cargo.toml --release
# 产物：src-tauri/target/release/pv-look.exe（或 $CARGO_TARGET_DIR/release/pv-look.exe）
./dist/PVLOOK-Portable-0.0.4.exe "D:\pics\photo.png"
```

环境变量：`POT_HIDE_WINDOW=1` 保持窗口隐藏；`POT_USER_DATA=<目录>` 覆盖设置目录；`POT_SMOKE_EXIT_MS`/`POT_SMOKE_FILE` 为隐藏窗口冒烟自退；`POT_STARTUP_OUT` 写出“界面就绪”探针；`POT_SELFTEST_OUT`/`POT_SELFTEST_CONFIG` 与 `POT_PERF_OUT`/`POT_PERF_CONFIG` 为隐藏端到端/性能基准入口；`POT_DEBUG_LOG=<文件>` 输出 Rust 侧阶段日志与播放器事件日志；`POT_FFMPEG_PATH=<ffmpeg.exe>` 可覆盖解码器路径（构建/运行均可用）；`POT_MPV_PATH=<mpv.exe>` 可覆盖 mpv 路径；`POT_RUNTIME_DIR=<目录>` 覆盖运行时资源缓存目录（默认 `%LOCALAPPDATA%\PVLOOK\bin`）；`POT_RUNTIME_BASE=<url>` 覆盖运行时资源下载基址（默认 `https://github.com/Mazzzor/PV-LOOK/releases/download/runtime/`）；`POT_MEDIA_CACHE_DIR=<目录>` 覆盖媒体缓存目录（测试隔离）；`POT_MEDIA_CACHE_MB=<MB>` 覆盖缓存配额（默认 2048）；`POT_PROBE_TIMEOUT_MS=<ms>` 覆盖媒体探测/字幕提取超时（默认 15000/30000，夹取 1000–120000）；`POT_JOB_TIMEOUT_MS=<ms>` 覆盖转码任务总时长上限；`POT_FOLDER_ITEM_LIMIT=<n>` 覆盖单目录媒体条目上限（默认 50000）；`POT_TREE_DATA_MAX_NODES=<n>` 覆盖目录树已加载折叠节点内存上限（默认 400，钳制 5–100000）；`POT_HWDEC=<auto|0|off|none|software|d3d11va|cuda|qsv|dxva2>` 控制旧 ffmpeg 转码回退路径的硬件解码；`POT_USE_MPV=0` 禁用 mpv 内核回退旧 ffmpeg 视频路径（默认启用）；`POT_MPV_HWDEC=<d3d11va|no|...>` 覆盖 mpv hwdec（默认 d3d11va）；`POT_MPV_PATH=<mpv.exe>` 指定外置 mpv（构建/运行均可用）。

---

## 3. 功能清单

| 分类 | 能力 |
| --- | --- |
| 打开 | 打开图片/视频/音频 / 打开文件夹（菜单、空状态按钮、`Ctrl+O` / `Ctrl+Shift+O`）；文件/文件夹**拖进窗口**；**命令行传路径**；文件选择对话框包含图片、视频、音频过滤器 |
| 图片格式 | jpg / jpeg / jpe / jfif / png / gif / bmp / webp / svg / avif / ico |
| 视频格式 | **直连**：mp4 / m4v / webm / mov / ogv（h264/vp8/vp9/av1 + aac/mp3/opus/vorbis/flac）；**MPEG-TS 家族完整支持**：ts / m2ts / mts（H.264+AAC/MP2 走转封装并自动修 ADTS→ASC 与起始 PTS 归一化，H.264+AC3、HEVC、MPEG-2 视频走转码）；**转封装（不重编码）**：mkv / flv / ts / m2ts / mpg / mov 等里的 h264+aac/mp3、vp8/vp9/av1+opus/vorbis；**转码**：avi（mpeg4/xvid）、flv（flv1）、wmv、hevc/h265、rmvb、3gp、vob、asf 等 → h264/aac mp4 |
| 音频格式 | **直连**：mp3、flac、wav、m4a（AAC）、ogg/oga（Vorbis）、opus、weba；**转码为 MP3**（内置 ffmpeg，缓存）：aac（原始 ADTS）、wma、alac(m4a)、ape、aiff/aif、mka、amr、ac3、dts、mp2、wv、tak 等 ffmpeg 可解码格式 |
| 混排与切换 | 图片、视频、音频在同一列表按名称/时间自然排序混排；`←/→`（图片上一张/下一张；音频/视频快退/快进 5 秒，Shift 为 30 秒）、`↑/↓`、`PgUp/PgDn` 上下切换、`Home/End`（图片首尾；播放器为开头/结尾）、点击/拖动进度条跳转；当前项高亮同步 |
| 视频播放 | 播放/暂停（空格/点击画面/按钮）、进度条 seek + 缓冲条、时间 `mm:ss / mm:ss`、音量/静音、0.5×–2× 倍速、快退/快进、全屏（F11/双击）、置顶、播完自动下一项、续播记忆、转封装/转码百分比进度、状态栏 `视频 格式 · 编码 · 时长 · 模式` |
| 音频播放 | 播放/暂停（空格/点击封面）、进度条 seek + 缓冲条 + 时间、音量/静音（`M`/滚轮）、0.5×–2× 倍速（`[` `]`）、播完自动下一首（连续播放循环）、续播记忆、主画面区封面+标题/歌手/专辑卡片（mp3 ID3v2 封面、flac PICTURE）、状态栏 `音频 格式 · 码率 · 采样率 · 声道 · 时长 · 直连/转码` |
| 字幕 | 自动加载同目录同名外挂字幕 `.srt/.ass/.ssa/.vtt`（兼容 `<视频名>.zh.srt`；UTF-8 / GB18030）；`V` 开关字幕；「字幕」按钮弹窗选择外挂或 mkv 内嵌字幕轨（ffmpeg 抽取）；ASS 只显示纯文本（仅视频） |
| 缩放/旋转 | 图片模式：滚轮以光标为锚点缩放（2%–6400%）、`+`/`-`、适应窗口（`0`）、实际大小（`1`）、左键拖动平移、左右旋转 90°（`R` / `Shift+R`） |
| 缩略图网格 | `G` 或按钮切换；虚拟滚动 + 缩略图队列/LRU 缓存；视频显示蓝色胶片占位卡、音频显示橙色音符占位卡（带扩展名标签）；方向键选择、`Enter` 打开、点击回单图 |
| 幻灯片/连续播放 | 图片：空格播放/暂停，间隔 2/3/4/5 秒；视频/音频：空格播放/暂停，播完自动切下一项；混排连续播放时视频/音频播完→下一项（图片按间隔），进入网格自动暂停 |
| 文件操作 | `Delete` 先确认再移入 Windows 回收站（图片/视频/音频均可）；`F2` 重命名（保留图片/视频/音频扩展名均可，校验非法字符/保留名/重名） |
| 播放列表面板 | 标题「播放列表」+ 关闭按钮（图片/视频/音频/全屏/窄窗口均可关闭，Ctrl+B 切换）；「默认专辑（数量徽标）｜目录树」标签栏（无新建专辑按钮）；默认专辑为纯内存平铺临时列表（打开文件夹整目录收录、单文件仅一项、规范路径去重、重启清空；独立虚拟滚动；点击跨目录切换定位/高亮；底部添加/删除(仅移出专辑不删磁盘)/排序/搜索）；目录树保留资源管理器树形目录 + 媒体条目（目录懒加载、三角展开、彩色图标、当前项高亮、虚拟滚动、目录行吸顶）；搜索按当前标签过滤 |
| 记忆 | 窗口大小/位置/最大化、上次目录与文件、幻灯片间隔、侧栏开关、滚轮模式、排序模式、树根目录、隐藏目录、音量/静音/倍速、字幕开关、音视频续播位置（最多 200 条） |
| 在线更新 | 启动后台静默检查 GitHub Release（有新版本才提示：提示条 + 帮助菜单红点）；「帮助 → 检查更新…」手动检查并弹窗显示新版本号/发布时间/更新说明/附件信息；「下载更新」带进度与取消，按 SHA256（或大小）校验，校验失败不替换；「立即重启更新」自动备份旧 exe → 替换 → 启动新版；目录不可写时提示并支持打开所在文件夹/Release 页手动替换；「帮助 → 更新代理设置…」可选自动/直连/自定义代理 |
| 右键菜单 | 画面区 / 播放列表 / 网格项右键：属性信息、打开目标文件夹、复制文件路径、重命名、移到回收站（已屏蔽 Edge 默认菜单的“复制图像链接 / 共享 / 更多”等无意义项） |
| 小窗口 | 窗口最小宽高不设下限（实测可缩到 150×110）；窄/矮时自动收起侧栏与次要控件、菜单栏可横向滚动、网格列数与卡片自适应、弹窗随视口夹取可滚动 |
| 其他 | 窗口置顶、在资源管理器中显示、快捷键说明（`F1`）、关于对话框、自然排序、损坏媒体错误占位、空文件夹提示、Toast、中文错误提示；无边框窗口贴屏幕顶部时自动补偿不可见边框（不再露缝隙） |

---

## 4. 快捷键

| 按键 | 功能 |
| --- | --- |
| `←` / `→` | 图片：上一张 / 下一张；视频/音频：快退 / 快进 5 秒 |
| `Shift + ← / →`（视频/音频） | 快退 / 快进 30 秒 |
| `↑` / `↓`、`PgUp` / `PgDn` | 上一项 / 下一项（图片、视频、音频通用） |
| `Home` / `End` | 图片：第一张 / 最后一张；视频/音频：跳到开头 / 结尾 |
| `空格` | 图片：幻灯片 播放/暂停；视频/音频：播放/暂停（连续播放） |
| 点击画面 / 封面（视频/音频） | 播放 / 暂停 |
| `M`（视频/音频） | 静音开关 |
| `[` / `]`（视频/音频） | 减速 / 加速（0.5×–2×） |
| `V`（视频） | 字幕开关 / 无字幕时打开字幕选择菜单 |
| 滚轮（视频/音频） | 调节音量（每次 ±2%）；滚轮（图片）以光标为中心缩放；「视图」菜单可切换滚轮翻页 |
| `+` / `-`、`0`、`1` | 放大 / 缩小、适应窗口、实际大小 100%（图片） |
| 放大后按住左键拖动 | 平移图片 |
| `R` / `Shift+R` | 向右 / 向左旋转 90°（图片） |
| `F11` 或 **双击画面** | 进入 / 退出全屏 |
| `G` | 切换缩略图网格 / 单图视图 |
| 网格中 `←↑→↓` / `Enter` / `Esc` | 移动选择 / 打开选中项 / 返回单图 |
| `Ctrl+B` | 显示 / 隐藏播放列表侧栏 |
| `Ctrl+F` | 聚焦播放列表搜索框（输入即过滤目录/图片/视频/音频；Enter 打开首个匹配；Esc 清空） |
| `Ctrl+T` | 窗口置顶开关 |
| `Ctrl+O` / `Ctrl+Shift+O` | 打开媒体文件 / 打开文件夹 |
| `F2` | 重命名当前项 |
| `Delete` | 将当前项移到回收站（先确认） |
| `Ctrl+E` | 在资源管理器中显示当前项 |
| `F1` 或 `H` | 快捷键说明 |
| `Esc` | 关闭菜单 / 退出网格 / 退出全屏 / 关闭弹窗 |

---

## 4.5 播放列表面板：PotPlayer 风格 + 资源管理器树（目录 + 图片 + 视频 + 音频）

参考图见 [`docs/potplayer-playlist-reference.png`](docs/potplayer-playlist-reference.png)（v2.5.0 起标题「播放列表」下新增「默认专辑（徽标）｜目录树」标签栏，默认激活默认专辑；保留深灰底细分隔线、底部「添加 / 删除 / 排序」+ 搜索框；**不显示「+ 新建专辑」按钮**）。

- **树根 = 目录**：仅目录树标签底部「添加」选择目录时加入并展开为根（v2.10.0 起外部打开/拖入/命令行/启动恢复 lastFolder 不再自动加根）；启动保留历史 `treeRoots` 恢复（v2.12.0 起仅展示根节点，不自动展开/加载根下子项/图片，不设为当前目录）。
- **来源隔离（v2.10.0）**：拖放、菜单/快捷键打开图片/文件夹、命令行/文件关联、默认专辑底部「添加」→ 只进入默认专辑，不修改目录树（不加根、不改节点展开、不写 treeRoots）；目录树内点击目录/图片/视频/搜索打开/吸顶行点击 → 不向默认专辑追加条目；点击默认专辑条目 → 不修改目录树、不重复收录；需要把目录放进目录树请用侧栏「目录树 → 添加」。
- **目录节点**（黄色文件夹图标 + 左侧三角箭头）：箭头 = 仅展开/折叠（首次展开懒加载子目录与媒体文件）；点击名称/行 = 进入该目录并展开。
- **媒体节点**：图片用彩色图片图标、视频用蓝色胶片播放图标、音频用橙色音符图标区分；点击即查看/播放；当前项浅色高亮条，自动展开所在目录并滚动到可见（虚拟滚动保持）。
- **视频画面自适应（v2.11.0）**：`#video` 盒子铺满 stage 可用区域并以 `object-fit:contain` 等比缩放（可放大可缩小、居中、黑边、不裁剪不变形），窗口/全屏/侧栏/控制条变化实时跟随；状态栏仍显示原始分辨率。
- **底部工具条**：**添加**（目录选择框加入树）；**删除**（从树中移除选中目录，**不删磁盘文件**）；**排序**（名称↑ / 名称↓ / 时间新→旧 / 时间旧→新，树与当前列表同步）；**搜索**（输入即过滤目录与媒体文件，匹配目录自动展开）。
- **持久化**：`treeRoots`、`hiddenFolders`、`sortMode` 写入 `%APPDATA%\PVLOOK\settings.json`。
- **长列表滚动定位**：当前行行号按当前索引动态查表；列表重建保留滚动位置；端到端 `long_list_scroll` 与基准 `long_list_scroll_anchor` 回归覆盖。

---

## 4.6 视频播放：解码方案

> **v3.0.0（默认）**：所有视频统一走原生 **mpv** 子进程内核（`mpv_init/mpv_set_rect/mpv_load/...`）：`--wid` 嵌入 Win32 子窗口（鼠标穿透），`--vo=gpu-next --gpu-api=d3d11 --hwdec=d3d11va` 直接硬解渲染 4K HEVC 10bit 等格式，**不再转码、不写 media-cache**；支持全格式（mp4/mkv/webm/avi/flv/ts/m2ts/mov 等）、内嵌/外挂字幕、seek、倍速、音量/静音、续播、截图（`mpv_screenshot`，测试采样非黑帧）。以下旧的直连/转封装/转码三条 ffmpeg 路径仍保留，仅在 `POT_USE_MPV=0` 或 mpv 不可用/加载失败时作为**回退**使用（独立 e2e 阶段 `ffmpeg_fallback_transcode` 覆盖）。

### 4.6.1 三条播放路径

> **显示（v2.11.0）**：视频层 `#video` 使用 `width:100%;height:100%;object-fit:contain;display:block`，小分辨率视频（如 320×180）随窗口等比放大填满可用区域，窗口缩放/全屏/侧栏变化实时生效；黑边区域也属于视频点击区域。
| 路径 | 触发条件 | 实现 | 实测（320×180 样片） |
| --- | --- | --- | --- |
| 直连 `direct` | 扩展名 ∈ {mp4, m4v, webm, mov, ogv}，且 WebView2 能直接解码 | `<video src="http://127.0.0.1:<port>/video?token=..&p=..">`，Rust 本地 HTTP 服务按 `Range` 流式返回源文件；若浏览器报错（如 mp4 里实为 HEVC）自动回退到探测+转封装/转码 | 8 秒 mp4 首次可播 18 ms |
| 转封装 `remux` | 容器非原生（mkv/flv/ts/mpg/mov 等）但编码为 h264 + (aac/mp3/无音频) 或 vp8/vp9/av1 + (opus/vorbis/无音频) | ffmpeg `-c copy`（不重编码）+ faststart → mp4（或 vp9/opus → webm），后台任务 + 进度 | mkv 3 秒 347 ms |
| 转码 `transcode` | 其它（avi/mpeg4、flv1、wmv、hevc/h265、ac3 音频等） | ffmpeg 解码（v2.9.0：可选 `-hwaccel` 硬件解码，默认 auto 探测，失败同编码器单次软件重试）→ H.264/AAC mp4：`-c:v h264_nvenc → h264_qsv → h264_amf` 依次探测，失败回退 `libx264 -preset veryfast -crf 23 -bf 0`，音频 AAC/MP3 源直接 copy，其余 `-c:a aac -b:a 160k`，`-vf scale=trunc(iw/2)*2:trunc(ih/2)*2`，流式分片 MP4 | hevc mkv 2 秒 550 ms |

- **探测**：`ffmpeg -i` 解析容器/时长/视频编码/分辨率/帧率/音频编码/声道/采样率/码率/字幕轨（`video_probe` 命令，解析函数有单元测试）。
- **缓存**：转封装/转码产物写入 `%LOCALAPPDATA%\PVLOOK\media-cache\<hash>.<mp4|webm|mp3>`（hash = 源路径+修改时间+大小+模式）；再次打开同一文件直接命中（实测 92 ms）；源文件改动自动重新生成；切换时取消未完成任务。
- **解码器资源（v0.0.4 拆分）**：`build.rs` 读取 `vendor/ffmpeg/ffmpeg.exe`（`npm run fetch:ffmpeg` 从 PyPI `imageio-ffmpeg` Windows wheel 获取 gyan.dev essentials 构建，ffmpeg 9.0.2，含 libx264/libx265/libvpx/libaom/libmp3lame/libopus/wmav2 及 nvenc/qsv/amf/mediafoundation），zstd 压缩写入 OUT_DIR（供 `npm run pack:runtime` 生成 `dist/runtime/` 的 Release 资源，不再嵌入 exe）；应用首次播放音频时按需下载到 `%LOCALAPPDATA%\PVLOOK\bin\ffmpeg-9.0.2-<hash>.exe`，或直接使用 exe 同目录 `PVLOOK-Runtime\ffmpeg.exe`（离线）。
- **边转边播（v2.2.2）**：转码/转封装（mp4 流式）输出 fragmented MP4 并直接写入缓存路径；`imgserver /video` 对注册为“流式写入中”的文件走 chunked 动态流式响应（只追加文件边写边发，转码完成注销登记后读完剩余并结束）；前端在 `video_job` 报告首片段就绪（已产出 ≥0.25s 且文件 >8KB）时立刻开播，后台任务继续写缓存。流式播放中 seek：播放中 `-ss 目标时间` 起一个临时流式转码任务（写 `media-cache/seek-*.mp4`，停止/切换时清理），`baseTime` 偏移保证时间/进度/续播显示为绝对时间；缓存写完后 seek 走普通 Range 文件（`reloadNativeAt`）。
- **字幕**：`subtitle_find` 扫同目录 `.srt/.ass/.ssa/.vtt`（同名或 `<视频名>.xx.ext`）；`subtitle_read` 自动识别 UTF-8/GBK；`subtitle_extract` 用内置 ffmpeg 把 mkv 内嵌字幕轨 `-map 0:s:N -f srt -` 抽成 SRT；前端 `core.js` 解析为 cue 列表并按播放时间二分查找显示。

### 4.6.2 转码路径硬件解码（v2.9.0）

- **范围**：仅 `transcode`（含边转边播 seek 临时流、remux 失败回退转码）启用；直连 WebView2 与 `remux -c copy` 不经过 ffmpeg 解码。
- **参数**：`transcode_args_full` 新增 `hwaccel: Option<&str>`，在 `-i` 前插入 `-hwaccel <name>`，不设置 `-hwaccel_output_format`（保持系统内存帧供现有编码器使用）；`None` 与旧版软件路径完全一致。
- **候选探测**：后台预热线程解析 `ffmpeg -hwaccels`，按 `d3d11va → cuda → qsv → dxva2` 过滤，再用 `%LOCALAPPDATA%\PVLOOK\bin\hwdec-probe.mp4` 逐个以 `ffmpeg -hwaccel <name> -i probe -f null -` 验证（5s 超时），结果会话缓存。探测进行中打开视频不等待（立即按软件解码执行，缓存就绪后的任务再使用硬件解码）。
- **开关**：`POT_HWDEC`：未设置/空/`auto` = 自动；`0`/`off`/`none`/`software` = 关闭；具体名称 = 只用该名称（仍需探测通过）。
- **回退**：首个编码器先尝试硬件解码；失败（非取消/终止）时同一编码器用软件解码重试一次；后续编码器一律软件；每任务最多一次额外重试。累计 2 次硬解失败后从会话候选缓存移除该 hwaccel。
- **可见性**：`job_status.hwdec` 报告实际解码（`pending` → 名称或 `software`），`prepare`/`prepare_seek` 返回非阻塞 `hwdec` 提示，前端快照 `videoHwdec`；转码完成后信息条显示 `· 硬解 <name>`（软件不显示）。
- **本机实测（88s 720p30 HEVC，RTX 5060）**：默认 `d3d11va` 硬解 vs `POT_HWDEC=0` 软解：首帧 1004ms vs 541ms、转码写完 4310ms vs 2675ms、缓存重开 373ms vs 325ms；聚焦交替 3 次 CPU 约 10.4s vs 15.7s（-34%）。硬解降低 CPU，但本机墙钟更慢（硬件帧回拷 + nvenc 上传开销），默认保持 auto 与开关，可按需设 `POT_HWDEC=0`。详见 `docs/perf-report.md`。

---

## 4.7 音频播放：解码方案与元数据

| 路径 | 文件 | 实现 | 实测（2~6 秒样片） |
| --- | --- | --- | --- |
| 直连 `direct` | mp3, flac, wav, m4a(AAC), ogg/oga(Vorbis), opus, weba | 与视频相同的本地 HTTP `/video`（Range）流式返回源文件，`<video>` 元素无画面播放；零解码器解压、零转码 | mp3 6 秒首次可播 + ID3 解析 17 ms |
| 转码 `audio` | aac(原始 ADTS), wma, alac(m4a), ape, aiff/aif, mka, amr, ac3, dts, mp2, wv, tak 等 | 内置 ffmpeg：`-vn -map 0:a:0 -c:a libmp3lame -q:a 1 -map_metadata 0 -id3v2_version 3` → 缓存 mp3；后台进度、可取消 | wma 2 秒 354 ms，缓存重开 86 ms |

- **元数据/封面（`audio_meta` 命令，纯 Rust 只读文件头，最多 8MB）**：mp3 ID3v2.2/2.3/2.4 标题/歌手/专辑/APIC 封面（UTF-16 BOM、UTF-8、GBK 自动识别）+ 首帧 MPEG 头（码率/采样率/声道）；flac STREAMINFO + VORBIS_COMMENT + PICTURE；wav fmt/data（采样率/声道/码率/时长）；其它格式背面只显示文件名与时长（由 `<video>` 元素提供）。
- **界面**：音频模式主画面显示封面卡片（有封面图片则显示，否则音符占位）+ 标题/歌手/专辑/文件名；点击卡片播放/暂停，暂停时中央显示大播放按钮；底部为音量滑条、倍速下拉；状态栏 `音频 MP3 · 192 kbps · 44.1 kHz · 单声道 · 0:06 · 直连`。
- **续播**：与视频共用 `videoPositions`（>3 秒且距结尾 > max(1.5s, 时长×15%) 时保存；播完/接近结尾清除）。
- **启动行为（v2.12.0）**：正常双击/无参数启动不自动恢复上次文件夹/图片/视频，停在空状态（空状态提示 + 顶部「未打开图片」+ 默认专辑空）；带命令行/文件关联参数或拖放/手动打开仍正常打开并播放；`lastFolder`/`lastFile` 照常保存（`lastFolder` 仅用作打开对话框默认目录），已保存 `treeRoots` 仍在目录树标签显示根节点但不自动展开/加载。

---

## 5. 性能与稳定性（v2.2.0 对照 v2.1.0 / v2.0.0）

完整对照表与口径见 [`docs/perf-report.md`](docs/perf-report.md)。

| 指标 | v2.0.0 | v2.1.0 | v2.2.0 |
| --- | ---: | ---: | ---: |
| 便携 exe 体积 | 3.63 MB | 36.90 MB | **36.93 MB** |
| release 启动到可交互（5 次中位） | 781–795 ms | 896 ms | **872 ms** |
| 便携 exe 启动到可交互（5 次中位） | 784 ms | 945 ms | **885 ms** |
| 打开 1200 张目录 | 11 ms | 18 ms | **11 ms** |
| 顺序切换 / 随机切换（ms/张） | 5.71–6.44 / 7.20 | 6.44 / 8.60 | **6.18 / 7.45** |
| 8000×6000 首次内容 / 温缓存 | 23.7 / 11.1 ms | 41.8 / 16.9 ms | **28.9 / 13.8 ms** |
| 大网格渲染 / 首屏缩略图 | 4.1 / 206.3 ms | 5.7 / 194.9 ms | **5.1 / 87.0 ms** |
| 宿主进程工作集（压测后） | 72.3 MB | 28.3 MB | 71.9 MB |
| 视频：直连 / 转封装 / 转码 / 缓存 | — | 23 / 393 / 561 / 104 ms | **18 / 347 / 550 / 92 ms** |
| 音频：mp3 直连 / wma 转码 / 缓存 | — | — | **17 / 354 / 86 ms** |

> v2.2.0 与 v2.1.0 持平无回退；相对 v2.0.0（3.63 MB）启动慢约 10–13%，为内嵌 34.4 MB 压缩解码器载荷的代价（如实记录）。v2.2.1 实测见 `docs/perf-report.md`（含 HEVC 转码与机器负载波动说明）。

---

## 6. 自测与验证

```bash
npm test               # 前端逻辑单元测试（node --test tests/js/core.test.js）→ 36/36
npm run test:persist   # 音量/静音跨重启持久化测试（4 个隐藏进程分阶段启动，自动退出）→ 4/4
npm run test:update      # 在线更新自测（本地 mock GitHub API + 限速假 exe 附件，9 个隐藏进程阶段）→ 9/9
npm run test:update:real # 真实 GitHub API 检查更新（需可访问 api.github.com，自动尝试代理）
npm run test:rust      # Rust 单元测试（cargo test --lib）→ 90/90
npm run test:e2e       # 隐藏窗口端到端自测（scripts/run-selftest.js --full）→ 56/56
npm run test:perf      # 隐藏窗口性能基准（scripts/run-perf.js）→ 12/12 检查项
npm run bench:startup  # 启动耗时基准（scripts/bench-startup.js --runs 5）
```

- 端到端 56 步：`app_ready`、`open_folder`、`all_formats_load`、`navigation`、`zoom_pan_rotate`、`tree_panel`、`long_list_scroll`、`video_mixed_list`、`video_playback_controls`、`video_remux_embedded_sub`、`video_formats_transcode`、`wheel_volume_step`（滚轮音量每次 ±2%、上下限、静音恢复、HUD）、`hevc_mp4_transcode`（HEVC hvc1 mp4 / 10-bit Main10 / hev1 mov 都必须走转码、首帧经 canvas 采样非黑、进度前进/暂停/seek）、`ts_variants`（11 项 MPEG-TS 变体：竖屏 H.264+AAC、H.264+MP2、H.264+AC3、HEVC+AAC、MPEG-2+MP2/AC3(1080i)、AVCHD .m2ts/.mts、起始 PTS 偏移 120s、时间戳不连续、损坏 TS；播放/进度/seek/非黑/时长归一化/重命名/搜索）、`context_menu`（右键自定义菜单、属性信息字段、打开目标文件夹、复制路径、Esc 关闭）、`window_min_size`（缩到 320×200 / 200×140 / 150×110 不被夹回、无横向溢出、核心控件仍可点、侧栏自动收起与强制展开、恢复尺寸后布局复原）、`hevc_88s_stream_bench`（88 秒 720p30 HEVC 冷转码：≤1.5s 出首帧且 streaming=true、边转边播中进度/暂停/seek/非黑帧、转完 40s 原生 seek、缓存重开 ≤800ms）、`audio_mixed_list`（图片+音频混排 11 项、点列表 mp3 直接播、ID3 标题/歌手/专辑/封面、状态栏参数）、`audio_playback_controls`（进度前进、暂停冻结、seek、倍速、音量、续播、播完自动下一首 flac）、`audio_formats_transcode`（wav/m4a/ogg/opus 直连，原始 aac/wma/alac 转码并播放、转码缓存重开、网格音频占位卡、↓ 切到图片）、`grid_view`、`slideshow`、`rename_delete`、`robustness`、`menus_dialogs`、`menu_dropdown`（v2.3.3：顶部 4 菜单在常规/320×200/240×160 下 portal 定位、完整可见、命中菜单项并可点）、`tb_info_status`（v2.3.4：状态栏移除、顶栏信息条位于最小化按钮左侧、图片/视频/音频内容与 title）、`controlbar_responsive`（v2.3.4：1280→150 九档宽度控制条无溢出、核心控件可点、隐藏项与信息条规则）、`playlist_sticky_folder`（v2.4.0：多级目录滚动吸顶链、继续滚动/切换根/搜索/点击吸顶行折叠与进入目录、虚拟行数上限）、`sidebar_close`（v2.5.0：图片/视频/音频/全屏/窄窗口下关闭按钮与 Ctrl+B 隐藏与恢复；窄窗强制展开后再点真正隐藏）、`album_temp_list`（v2.5.0：默认专辑标签与空提示、整目录收录顺序、单文件仅加 1 项、重复不追加、跨目录点击切换高亮、搜索/Enter/Esc、排序、底部删除仅移出专辑不删磁盘、目录树/专辑切换保留、150 条虚拟滚动）、`album_restart_clear`（v2.5.0 重启阶段：同一 userData 重启后专辑清空且启动恢复不写入专辑）、`album_missing_item`（v2.6.0：专辑失效条目→toast「文件不存在或已被移动」、移除专辑、当前视图不变、其他条目仍可点）、`media_cache_menu`（v2.6.0：文件菜单「清空媒体缓存」可点、toast 文件数正确、隔离缓存目录清空后二次清空为 0）、`album_cap`（v2.7.0：默认专辑上限 5000 可低值测试，超限丢弃最旧并 toast 一次）、`whitelist_denied`（v2.7.0：未登记路径 /img 返回 403）、`imgserver_stream`（v2.7.0：8000×6000 大图经 /img 分块流式加载正确）、`cache_integrity`（v2.7.0：无 sidecar 的假缓存不命中并重做、redo 后 sidecar 恢复、再次命中）、`unhandled_error_recovery`（v2.7.0：人为未捕获异常/Promise 拒绝被全局处理计数并恢复 UI）、`huge_folder_truncated`（v2.7.0 独立进程低上限：截断到 20 项并 toast）、`search_tab_isolation`（v2.8.0：输入未满 120ms 切标签两个标签搜索值与视图互不串、Enter/Esc 立即生效）、`truncated_select`（v2.8.0 截断目录打开第 21 项：toast 显示上限、不误报不存在、视图与专辑条目不变）、`tree_data_cap`（v2.8.0 低上限 5 展开折叠 8 目录：已加载折叠节点 ≤5、被清空目录懒加载恢复、导航正常）、`hevc_hwdec`（v2.9.0：清空缓存冷转码 3 秒 720p HEVC，`videoHwdec` 为合法解码名，默认本机为 `d3d11va`，信息条含「转码 · 硬解 d3d11va」，播放与 seek 非黑帧）、`hevc_hwdec_off`（v2.9.0 独立进程 `POT_HWDEC=0`：`videoHwdec=software`、信息条不含「硬解」、播放与 seek 非黑帧）、`source_isolation_external`（v2.10.0：openPaths 单图/单视频/文件夹、openFolder 对话框与默认专辑「添加」→ 只进默认专辑，目录树 roots/nodes 不变，专辑高亮当前项）、`source_isolation_tree`（v2.10.0：目录树「添加」加根后点击树内目录/图片/搜索 Enter/视频播放不收录专辑；点击默认专辑条目跨目录/同目录播放不改目录树不重复收录）、`source_isolation_restart`（v2.10.0 重启阶段：恢复 lastFolder 不新增树根/不创建节点/不写专辑）、`video_fit_window`（v2.11.0：320×180 视频在 1280×820/1600×900/400×300/320×200/全屏/侧栏开关/网格与图片往返下 contain 等比缩放、贴合一维居中留黑边、不溢出、比例 ≤2px；点击切换播放、seek 非黑帧）、`startup_no_autoplay`（v2.12.0 重启阶段：即使已保存 lastFolder/lastFile 指向有效视频，启动延迟 450ms 后仍无自动打开 folder/items、empty 可见、未打开图片、album 0、video 无 src 暂停且 video-layer 隐藏）、`startup_with_args`（v2.12.0 独立进程带视频命令行参数启动：正常打开并自动播放、单文件入默认专辑、树根保持折叠未加载、seek 正常）、`mpv_native_4k`（v3.0.0：3840×2160 HEVC Main10 4K 样片走 mpv 原生硬解 `d3d11va`，首帧 ≤1.5s、非黑帧、seek 后非黑、无 media-cache 缓存文件、状态显示 `硬解 d3d11va`）、`ffmpeg_fallback_transcode`（v3.0.0 独立阶段 `POT_USE_MPV=0,POT_HWDEC=0`：旧 ffmpeg 转码回退路径仍可用、`videoEngine=html/mode=transcode`、软件解码）、`mpv_no_residual`（v3.0.0：测试退出后无 mpv 残留进程）、`settings_persistence`、`cleanup`。报告写入 `docs/selftest-report.json`。
- 测试媒体由 `scripts/fixtures.js` 用同款 ffmpeg 现场生成（几百 KB）：`test/.data/media/`（视频 9 项混排，320×180 2–8 秒）、`test/.data/hevc/`（HEVC hvc1 1280×720/30fps MP4、10-bit Main10 MP4、hev1 MOV）、`test/.data/ts/`（11 项 MPEG-TS 变体，含 720×960 竖屏 H.264+AAC、AC3/MP2、AVCHD m2ts/mts、起始 PTS 偏移、时间戳不连续、损坏）、`test/.data/bench/`（88 秒 720p30 HEVC hvc1 ~80MB 基准片，不入库）、`test/.data/audio/`（音频 11 项混排，mp3 6 秒含 ID3+PNG 封面 / flac / wav / aac / m4a / ogg / opus / wma / alac）。
- **静默测试约定**：窗口创建为 `visible:false`，测试/基准再加 `POT_HIDE_WINDOW=1`，脚本不调用 show/focus/maximize/全屏/置顶，不移动鼠标不模拟全局键盘；冒烟用 `POT_SMOKE_EXIT_MS` 自动退出。全屏、置顶、桌面截图等会干扰用户的操作不纳入自动 e2e。

---

## 7. 项目结构

```
<project>\
├─ frontend/                 # 渲染层（纯静态，打包进 exe）
│  ├─ index.html / styles.css
│  ├─ core.js                # 纯逻辑（自然排序/缩放/虚拟窗口/排序模式/视频音频扩展名与直连判定/时间格式化/字幕解析）
│  ├─ bridge.js              # window.potApi → Tauri invoke / 窗口 API / 本地媒体 HTTP 地址
│  ├─ app.js                 # 主界面逻辑（图片/视频/音频/网格/树形播放列表/幻灯片/字幕/重命名/删除）
│  ├─ selftest.js / perf.js  # 隐藏窗口 e2e 与性能基准（含 ts_variants / context_menu / window_top_edge_gap）
│  ├─ persist.js / update-test.js  # 跨重启音量、在线更新的隐藏自测脚本
├─ src-tauri/
│  ├─ Cargo.toml（package pv-look）/ build.rs（把 mpv/ffmpeg 压缩到 OUT_DIR 并写 hash/size，供发版资源脚本生成 dist/runtime）/ tauri.conf.json（productName PV LOOK、identifier com.mazzzor.pvlook）
│  ├─ capabilities/default.json / icons/icon.ico
│  └─ src/
│     ├─ main.rs / lib.rs    # 入口、Tauri 命令、AppState、启动/冒烟/selftest/perf
│     ├─ natural.rs          # 自然排序、排序模式、名称校验、图片/视频/音频扩展名
│     ├─ fs_ops.rs           # 目录列表（并行 stat + 缓存，含视频/音频）、重命名、回收站、长路径、MIME
│     ├─ image_meta.rs       # 图片头尺寸解析
│     ├─ audio_meta.rs       # 音频元数据/封面（ID3v2、FLAC、WAV、MPEG 头）
│     ├─ codec_sniff.rs      # ISO-BMFF 编码嗅探（mp4/mov 的 stsd fourcc：HEVC 不直连）
│     ├─ imgserver.rs        # 127.0.0.1 本地 HTTP（/img 图片、/video Range 视频/音频）
│     ├─ video.rs            # ffmpeg 运行期路径解析（env/离线/缓存）、探测、转封装/转码/音频转码任务（分片 MP4 流式 + 编码器探测 + seek 流）、字幕查找/抽取
│     ├─ runtime.rs          # 运行时资源按需下载：manifest 校验（期望文件名/sha256/size/rawSize）、curl 代理链、zstd 解压安装、进度任务
│     ├─ update.rs           # 在线更新：GitHub Release 检查、curl 代理链、下载任务（进度/取消/SHA256）、替换重启脚本
│     ├─ settings.rs（%APPDATA%\PVLOOK，含旧目录迁移读取）/ pick.rs / capture.rs
├─ scripts/                  # fixtures / fetch-ffmpeg / run-selftest / run-perf / run-persist / run-update-test / bench-startup / build-portable / build-runtime / exe-path
├─ tests/js/core.test.js     # 前端逻辑单元测试
├─ vendor/ffmpeg/            # 构建用 ffmpeg.exe（gitignore）
├─ docs/                     # perf-report.md、perf-v2.2.json、perf-v2.1.json、perf-tauri.json(v2.0.0)、startup-*.json、selftest-report.json、packaged-smoke.json
├─ test/                     # test/.data 测试数据（gitignore）
├─ dist/                     # 便携 exe（gitignore）：PVLOOK-Portable-0.0.4.exe、0.0.3/0.0.2/0.0.1、PVLOOK-Portable-3.0.0.exe、v2.12.3 及更早 exe、archive/ 旧 Electron 1.x exe；dist/runtime/（manifest.json + 4 个 zst，Release tag runtime 资产）
├─ package.json / LICENSE / README.md
```

---

## 8. 已知限制

- **启动/体积**：主 exe 4.36 MB（0.0.4 起不再内嵌 mpv/ffmpeg）；首次播放视频需下载 mpv（约 48MB，一次性，之后秒开）、首次播放音频需下载 ffmpeg（约 35MB）；离线环境可把 `PVLOOK-Runtime\` 文件夹（`mpv.exe`、`d3dcompiler_43.dll`、`mpv\fonts.conf`、`ffmpeg.exe`）放到 exe 同目录直接使用。
- **启动不自动恢复（v2.12.0）**：无参数启动不打开上次文件/文件夹，需手动打开或拖入（目录树历史根仍展示，点开即懒加载）；带命令行/文件关联路径启动仍自动打开。
- **首次打开媒体**：首次播放视频/音频会先按需下载对应运行时资源（带进度弹窗，可重试/前往 Release 页；下载到 `%LOCALAPPDATA%\PVLOOK\bin`）；就绪后视频由 mpv 直接硬解播放，不再产生转码缓存。
- **音频**：m4a/wma/ogg 等不解析内嵌标签与封面（仅 mp3 ID3v2 / flac / wav）；原始 ADTS aac / wma / alac 等需转码后播放。
- **视频**：缩略图网格中为占位卡片；视频默认由 mpv 渲染内嵌/外挂字幕（ASS/SRT/VTT 等）；mpv 子窗口覆盖 stage 视频区，使用透明鼠标穿透让 WebView 接收点击/右键/双击；窗口非激活/隐藏时画面仍由 mpv 渲染到子窗口；`POT_USE_MPV=0` 时退回旧 WebView2/ffmpeg 路径（旧路径限制见历史说明）。
- **右键菜单**：输入框（重命名/搜索）内仍使用系统编辑菜单以便剪切/粘贴；视频由 mpv 直接硬解（4K HEVC Main10 等不再转码/写缓存），mpv 不可用或 `POT_USE_MPV=0` 时才走旧 ffmpeg 转码路径。
- **硬件解码（v2.9.0）**：仅转码路径；本机 `d3d11va` 可用但 720p HEVC 转码墙钟比软件解码慢、CPU 更低；不同显卡/驱动/分辨率表现可能不同，可用 `POT_HWDEC` 切换（`0` 强制软解，指定名称强制该 hwaccel）。
- **直连失败回退**：扩展名判断为直连但实际编码不受支持（如 mp4 内 HEVC、m4a 内 ALAC）时自动回退 ffmpeg 探测并转码/转音频。
- **其他**：未实现二次启动单实例转发；拖入文件、全屏、置顶未纳入静默自动化；exe 未签名（SmartScreen 可能提示未知发布者）；依赖系统 WebView2 Runtime；>260 字符超长路径回收站删除受系统 API 限制可能失败并提示。
- **在线更新**：需要能访问 `api.github.com` 与 `github.com`（直连不通时在「更新代理设置」里填 `socks5h://127.0.0.1:10808` 等）；运行时资源下载复用同一代理链；依赖系统自带 `curl.exe`（Windows 10 1803+ / Windows 11 自带）；替换发生在程序所在目录，若该目录需要管理员权限（如 Program Files）会提示手动替换；更新提示只在有新版时出现，检查失败静默不打扰。
- **贴顶缝隙**：补偿量取自系统度量（`SM_CYSIZEFRAME + SM_CXPADDEDBORDER`，随 DPI 缩放，本机 7px）；若第三方工具修改窗口样式或极端 DPI 缩放组合仍出现 1px 级别残差，可在「检查更新」同级菜单反馈。
- **截图**：见顶部说明（本次未生成新截图）。

---

## 9. 测试辅助环境变量（可选）

| 变量 | 作用 |
| --- | --- |
| `POT_HIDE_WINDOW=1` | 启动后不显示窗口（自动化/基准/后台） |
| `POT_USER_DATA=<dir>` | 覆盖设置目录（默认 `%APPDATA%\PVLOOK`） |
| `POT_SMOKE_EXIT_MS` / `POT_SMOKE_FILE` / `POT_SMOKE_SHOT` | 等待界面就绪后延时输出快照 JSON 后退出 |
| `POT_STARTUP_OUT=<file>` | 界面就绪时写出 `{elapsedMs,...}` 并退出（启动基准） |
| `POT_SELFTEST_OUT` / `POT_SELFTEST_CONFIG` | 隐藏窗口端到端自测入口与配置 |
| `POT_PERF_OUT` / `POT_PERF_CONFIG` / `POT_PERF_LABEL` | 隐藏窗口性能基准入口与配置 |
| `POT_DEBUG_LOG=<file>` | Rust 侧阶段日志 + 前端播放器事件日志 |
| `POT_FFMPEG_PATH=<ffmpeg.exe>` | 覆盖 ffmpeg 路径（构建/运行均可用；运行时优先于离线目录与缓存） |
| `POT_MEDIA_CACHE_DIR=<dir>` | 覆盖媒体转封装/转码缓存目录（默认 `%LOCALAPPDATA%\PVLOOK\media-cache`；e2e/perf/persist/update 脚本使用临时隔离目录） |
| `POT_MEDIA_CACHE_MB=<MB>` | 覆盖媒体缓存配额（正整数 MB，默认 2048 = 2 GiB） |
| `POT_PROBE_TIMEOUT_MS=<ms>` | 媒体探测超时（默认 15000ms；夹取 1000–120000；字幕提取默认取其 2 倍即 30000ms） |
| `POT_JOB_TIMEOUT_MS=<ms>` | 转码/转封装任务总时长上限（默认 max(15min, duration_ms×30)；无进展 180s 看门狗固定生效） |
| `POT_FOLDER_ITEM_LIMIT=<n>` | 单目录媒体条目上限（默认 50000，超出截断并返回 truncated） |
| `POT_TREE_DATA_MAX_NODES=<n>` | 目录树已加载折叠节点内存上限（默认 400，钳制 5–100000；超限按最久未访问清空数据、再展开懒加载） |
| `POT_HWDEC=<auto\|0\|off\|none\|software\|d3d11va\|cuda\|qsv\|dxva2>` | 旧 ffmpeg 转码回退路径硬件解码开关（同上 auto 规则） |
| `POT_USE_MPV=0` | 禁用原生 mpv 内核，视频回退旧 ffmpeg 直连/转封装/转码路径（默认启用 mpv） |
| `POT_MPV_HWDEC=<name>` | mpv `--hwdec` 值，默认 `d3d11va`（可设 `no` 软解等） |
| `POT_MPV_PATH=<mpv.exe>` | 构建时压缩到 OUT_DIR / 运行时使用指定外置 mpv.exe（外置目录需含同目录 mpv/fonts.conf 等） |
| `POT_RUNTIME_DIR=<dir>` | 覆盖运行时资源缓存目录（默认 `%LOCALAPPDATA%\PVLOOK\bin`；测试隔离用） |
| `POT_RUNTIME_BASE=<url>` | 覆盖运行时资源下载基址（默认 `https://github.com/Mazzzor/PV-LOOK/releases/download/runtime/`） |
| `POT_UPDATE_DISABLE=1` | 禁用启动时的后台检查更新（手动「检查更新」仍可用） |
| `POT_UPDATE_API_BASE=<url>` | 覆盖 GitHub API 基址（自测 mock 用，默认 `https://api.github.com`） |
| `POT_UPDATE_CURRENT_VERSION=<ver>` | 覆盖“当前版本”用于自测/排障（默认取构建版本） |
| `POT_UPDATE_OUT` / `POT_UPDATE_TEST_CONFIG` | 在线更新自测的输出文件与阶段配置 |
| `POT_PERSIST_OUT` / `POT_PERSIST_CONFIG` | 音量持久化自测的输出文件与阶段配置 |

---

## 10. 开源协议

MIT，见 [`LICENSE`](LICENSE)。Copyright (c) 2026 Mazzzor
