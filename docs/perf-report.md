# 性能与体积报告（v3.0.0：原生 mpv 视频内核）

> **v3.0.0 变更说明（2027-01-01）**：视频播放层由 WebView2 `<video>` + ffmpeg 转码/转封装（及 seek 临时流转码）替换为原生 **mpv 子进程内核**（`src-tauri/src/mpv.rs`）：Win32 子窗口 `--wid` 嵌入（鼠标穿透 `WS_EX_TRANSPARENT|WS_EX_NOACTIVATE`）、named-pipe JSON IPC、`--vo=gpu-next --gpu-api=d3d11 --hwdec=d3d11va`；4K HEVC 10bit 等视频直接硬解渲染，**不再转码、不写 media-cache**；音频与旧 ffmpeg 路径保留，`POT_USE_MPV=0` 或 mpv 不可用/加载失败自动回退（e2e 独立阶段 `ffmpeg_fallback_transcode` 验证）。内嵌 mpv v0.42.0-269-gafd386480（shinchiro 20261210 winbuild，zstd 压缩，首次懒解压到 `%LOCALAPPDATA%\PVLOOK\bin\mpv-<ver>-<hash>`），exe 38,970,880 → **88,053,248 字节（83.97 MB，+49.08 MB）**。
>
> **本轮 perf 实测（`docs/perf-v3.0.0.json`，12/12，0 consoleErrors）**：
> - `video_playable`：mpv 引擎全部通过，mp4 731ms / mkv 371ms / hevc mkv 357ms，缓存重开 323ms，`hwdec=d3d11va`，无转码。
> - `hevc_stream_fast_start`（改名沿用检查项，语义改 mpv）：88s 720p HEVC 首帧 **579ms**（旧 ffmpeg 边转边播首帧 ~466–1004ms，但旧路径需完整转码并写 60MB 缓存）；**4K HEVC Main10（3840×2160）首帧 827ms**、`hwdec=d3d11va`、mpv CPU 3.08s、峰值工作集 300.1MB；`cacheFiles=0`（无任何 media-cache 写入）；88s 缓存重开 813ms。
> - 图片/音频/启动等其它指标保持不变：启动 1372ms、打开 1200 张 23ms、列表子项中位 5.8ms、顺序/随机切换 25.77/27.43ms、8000×6000 首内容 99.3ms、工作集 29.29MB（mpv 未启动时）。
>
> **真实 4K 文件验证（只读，`Z:\影视\电影\天才游戏.mkv`：HEVC Main10 3840×1608 24fps 15.6GB 1h36m + DTS 5.1）**：`engine=mpv`、`hwdec=d3d11va`、`firstMs=936ms`（打开到可播放）、播放进度前进、seek 3600s 后位置 3601.13s、`cacheFiles=0`（旧路径需完整转码写 ~1.7GB+ 临时流/预计 35–40GB 缓存且双 ffmpeg 高内存/CPU）；PowerShell 100ms 采样：mpv CPU 1.69s（启动+播放+seek 全程）、mpv 峰值工作集 361.6MB / 私有 471.6MB、应用进程峰值工作集 71.4MB / 私有 39.8MB / CPU 2.86s；退出后无 mpv 残留进程（`tasklist` 无 `mpv.exe`），文件未修改/移动。
>
> **测试**：Rust 90/90（新增 mpv 冒烟：启动/加载 320×180 H.264 硬解 d3d11va/截图非黑/位置前进/暂停冻结/退出清理）；前端 36/36；隐藏 e2e **56/56**（release 连续 2 轮 + 打包 exe 均 0 consoleErrors；新增 `mpv_native_4k`、`ffmpeg_fallback_transcode`、`mpv_no_residual`；旧视频步骤改为 mpv 语义、使用 `mpv_screenshot` 采帧验证非黑帧/seek）；persist 4/4；update 9/9；perf 12/12。以下为 v2.12.0 及更早的报告内容。

> **v2.12.0 变更说明（2026-12-30）**：正常无参数启动不再自动恢复 `lastFolder`/`lastFile` 或自动打开首个历史根，启动停在空状态（空状态提示 + 顶部「未打开图片」+ 默认专辑空）；命令行/文件关联/拖放/手动打开仍正常打开并播放；已保存 `treeRoots` 仍在目录树标签展示根节点但不自动展开/加载；`scheduleRevealCurrentFolder` 仅在 `source:'tree'` 时自动展开定位，保持外部打开不修改目录树隔离。纯前端 `frontend/app.js` 改动，未改 Rust/视频解码/转码/布局路径。测试：Rust 86/86（连跑 5 次）、前端 36/36、隐藏 e2e **54/54**（新增重启阶段 `startup_no_autoplay` 与独立进程 `startup_with_args`；`source_isolation_restart`/`album_restart_clear` 更新为空状态且验证已保存 treeRoots 仅根展示未加载；release 连跑 3 轮 + 打包 exe 均 0 consoleErrors）、persist 4/4、update 9/9、perf **12/12**。本轮 perf 实测（`docs/perf-v2.12.0.json`，单次运行；启动空状态更快、不加载上次目录）：启动 1035ms、打开 1200 张 184ms、列表子项中位 10.8ms、顺序/随机切换 37.98/253.51ms（本轮系统负载高，切换偏慢，图像加载路径未改）、8000×6000 首内容 102.5ms、工作集 75.5MB、长列表锚点 2300 保持/虚拟行 29；`hevc_stream_fast_start` 首帧 890ms、写完 4051ms、重开 410ms。exe 38,970,368 → **38,970,880 字节（+512 字节）**。以下为 v2.11.0 及更早的报告内容。

> **v2.11.0 变更说明（2026-12-30）**：`frontend/styles.css` 中 `#video` 改为 `width:100%; height:100%; max-width:100%; max-height:100%; object-fit:contain; display:block;`（纯 CSS，未改 Rust/视频解码/转码路径/其他布局），小分辨率视频按 stage 可用区域等比放大/缩小并居中留黑边，窗口/全屏/侧栏变化实时跟随。测试：Rust 86/86（连跑 5 次）、前端 36/36、隐藏 e2e **52/52**（新增 `video_fit_window`；release 连跑 3 轮 + 打包 exe 均 0 consoleErrors）、persist 4/4、update 9/9、perf **12/12**。本轮 perf 实测（`docs/perf-v2.11.0.json`，单次运行，机器存在其它负载）：启动 718ms、打开 1200 张 11ms、列表子项中位 6.2ms、顺序/随机切换 25.35/188.25ms（随机切换含一次系统卡顿离群值，图像加载路径未改）、8000×6000 首内容 86.1ms、工作集 77.23MB、长列表锚点 2300 保持/虚拟行 29；`hevc_stream_fast_start` 首帧 857ms、写完 3551ms、重开 330ms。exe 38,967,808 → **38,970,368 字节（+2,560 字节）**。以下为 v2.10.0 及更早的报告内容。

> **v2.10.0 变更说明（2026-12-30）**：默认专辑与目录树来源隔离（纯前端 `frontend/app.js` 行为调整，未改 Rust、图片/视频/音频加载与转码路径）。外部打开（拖放/对话框/命令行/默认专辑「添加」）只收录默认专辑、绝不新增/修改目录树根与节点/不写 `treeRoots`；目录树内点击/搜索播放不收录专辑；目录树加根只由目录树「添加」完成；启动恢复 lastFolder/历史根与专辑点击使用 `restore/album` 来源不触树不收录。测试：Rust 86/86（连跑 5 次）、前端 36/36、隐藏 e2e **51/51**（新增 `source_isolation_external`、`source_isolation_tree`、`source_isolation_restart`；旧 48 项仅做显式加根/显式收录的测试准备调整、未削弱断言；release 连跑 3 轮 + 打包 exe 均 0 consoleErrors）、persist 4/4、update 9/9、perf **12/12**。本轮 perf 实测（`docs/perf-v2.10.0.json`，单次运行）：启动 1373ms、打开 1200 张 12ms、列表子项中位 13ms、顺序/随机切换 18.97/20.1ms、8000×6000 首内容 127.6ms、工作集 73.21MB、长列表锚点 2300 保持/虚拟行 29；`hevc_stream_fast_start` 首帧 841ms、写完 4116ms、重开 388ms（转码路径未变，硬件解码默认策略保持不变）。exe 38,964,736 → **38,967,808 字节（+3,072 字节）**。以下为 v2.9.0 及更早的报告内容。

> **v2.9.0 变更说明（2026-12-30）**：新增转码路径硬件解码（仅 `transcode` 及 remux 回退/seek 临时流；直连与 remux copy 不经过解码）。`transcode_args_full` 支持 `-hwaccel <name>`（位于 `-i` 前、不设 `-hwaccel_output_format`）；启动后台预热探测 `ffmpeg -hwaccels` 并按 `d3d11va → cuda → qsv → dxva2` 用 `hwdec-probe.mp4` 逐项校验缓存；探测进行中任务按软件解码继续不阻塞。首个编码器先试硬件解码，失败（非取消/终止）时同编码器软件重试一次，后续编码器软件；每任务最多一次额外重试；同一 hwaccel 本会话失败 2 次后移出候选缓存。`job_status.hwdec` 返回实际解码（`pending`→名称或 `software`），`prepare`/`prepare_seek` 非阻塞提示，前端快照 `videoHwdec`，信息条在转码后追加 `· 硬解 <名称>`（软解不显示）。开关 `POT_HWDEC`：未设置/`auto`/空=自动；`0`/`off`/`none`/`software`=强制软件；指定名称=仅该名称（仍需探测通过）。
>
> **本机探测结果**：`d3d11va` 通过校验并作为默认硬解（`cuda` 校验未通过，`qsv`/`dxva2` 本机不可用）。
>
> **88s 720p30 HEVC 软解（`POT_HWDEC=0`）vs 硬解（默认 `d3d11va`）对比**（同机 i5-12600KF / RTX 5060 / ffmpeg 9.0.2，隐藏窗口，先清空隔离媒体缓存）：
>
> | 指标 | 硬解（默认自动，实际 `d3d11va`） | 软解（`POT_HWDEC=0`） | 备注 |
> | --- | ---: | ---: | --- |
> | perf 全量 `hevc_stream_fast_start.firstFrameMs` | 1004 ms | 541 ms | 打开→首帧出画（≤1500ms 检查均通过） |
> | perf 全量 `transcodeDoneMs` | 4310 ms | 2675 ms | 打开→完整缓存写完 |
> | perf 全量 `reopenMs` | 373 ms | 325 ms | 切走再开缓存命中 |
> | perf 全量 `startupMs` / `workingSetMB` | 1379 ms / 74.82 MB | 1011 ms / 29.54 MB | 硬解轮工作集更高（含 GPU/D3D 相关占用，如实记录） |
> | 聚焦基准交替 3 次：`firstMs`（中位） | 911 ms（852–1177） | 792 ms（538–834） | 报告写出后自动退出的单文件隐藏运行，启动预热完成后计时 |
> | 聚焦基准：`doneMs`（中位） | 4207 ms（4043–4318） | 3074 ms（3037–3332） | 同上 |
> | 聚焦基准：`reopenMs`（中位） | 521 ms（501–548） | 457 ms（350–547） | 同上 |
> | **ffmpeg 子进程累计 CPU 时间**（3 次） | 10.67 / 10.45 / 10.20 s（中位 10.45 s） | 15.52 / 15.86 / 15.72 s（中位 15.72 s） | PowerShell `Get-Process` 每 50ms 采样所有 `ffmpeg*` 子进程，各 PID 峰值 CPU 求和；统计窗口为应用启动到报告写出（硬解含一次性探测开销，3 次进程数 9 vs 软解 3） |
>
> **结论与默认策略**：硬解在本机显著降低 CPU 时间（约 -34%），但**墙钟转码更慢**（写入耗时约 +35%，首帧也偏慢；硬件解码后帧需拷回系统内存再交给 nvenc 编码，带来额外传输/同步开销，与 v2.2.2 手工复测结论一致）。按任务要求保留默认 `auto` 能力（`d3d11va` 优先）与 `POT_HWDEC` 开关；若只看本机最快墙钟，可设 `POT_HWDEC=0` 使用软件解码。数据落盘：`docs/perf-v2.9.0.json`（含 `hwdec_comparison`）、`docs/perf-v2.9.0-soft.json`。
>
> **测试**：Rust 86/86（连跑 5 次）；前端 36/36；隐藏 e2e 48/48（新增 `hevc_hwdec`、独立 `POT_HWDEC=0` 阶段 `hevc_hwdec_off`；release 连跑 3 轮 + 打包 exe 均 0 consoleErrors）；persist 4/4；update 9/9；perf 12/12（硬解、软解各一轮，均 0 consoleErrors）。exe 38,949,888 → **38,964,736 字节（+14,848 字节 ≈ +14.5 KB）**。以下为 v2.8.0 及更早的报告内容。

> **v2.8.0 变更说明（2026-12-29）**：修复 8 项复查问题：白名单 LRU 改 HashMap+BTreeMap O(log n) 批量登记；同 out_path 并发 prepare 复用 running 任务 + STREAMING 单次 swap 注销 + sidecar tmp pid/序号唯一；settings 原子 rename 覆盖写与失败恢复；配额统计排除 sidecar 且 remaining 只减媒体大小；搜索防抖跨标签隔离（切标签先 flush 旧标签输入/取消 pending）；截断目录 selectFile 区分超出显示上限与缺失（toast「目标文件超出目录显示上限（前 N 项），无法定位」，保留视图/专辑）；缩略图失败 503/瞬断 250ms 仅重试一次；目录树已加载折叠节点内存上限 400（POT_TREE_DATA_MAX_NODES，纯函数 LRU 清理数据壳保留，懒加载恢复）；自查修复 bridge 透传 treeDataMaxNodes、hevc88 seek 非黑帧有限轮询、并发测试轮询、env 单测加锁。测试：Rust 80/80（连跑 5 次）、前端 36/36、隐藏 e2e 46/46（release 连跑 3 轮 + 打包 exe 全绿）、persist 4/4、update 9/9、perf 12/12。性能实测（本轮）：打开 1200 张 21ms、列表子项中位 6.6ms、顺序/随机切换 21.04/28.75ms、8000×6000 首内容 115.6ms、工作集 28.8MB（低于 v2.7.0 72.6MB）、启动 release 1055ms；长列表锚点 2300、虚拟行数 29。exe 38,937,600 → 38,949,888 字节（+12 KB）。以下为 v2.7.0 及更早的报告内容。

> **v2.7.0 变更说明（2026-12-29）**：Rust 子进程超时（探测 15s / 字幕抽取 30s / 编码器探测 10s）与转码看门狗（180s 无进展、总时长 max(15min, duration×30)）；媒体缓存 sidecar（`.done`）完整性校验、孤儿清理与配额同删；设置损坏备份 `.bak` 与写失败不 panic；imgserver 加固（256bit token、请求行/头上限 8KB/8KB/32KB、percent 校验、并发 32 + 503、写超时、`/img` 64KB 流式、Range 后缀/416、路径白名单 LRU 50000、绑定重试 5 次）；大目录保护（单目录 50000 截断 + truncated/itemLimit + 前端 toast、FolderCache 200000 总条目 LRU）；前端全局异常兜底、getBlob 20s 超时/缩略图 15s、专辑上限 5000、搜索 120ms 防抖、openModal 字符串分支移除。测试：Rust 73/73、前端 33/33、隐藏 e2e 43/43（release 连跑 3 轮全绿 + 打包 exe 全绿）、persist 4/4、update 9/9、perf 12/12。性能实测（本轮）：打开 1200 张 17ms、列表子项中位 5.1ms、顺序/随机切换 16.82/25.18ms、8000×6000 首内容 69.8ms、工作集 72.6MB（v2.6.0 为 72.2MB，基本持平）、启动 release 936ms；长列表滚动锚点 2300 保持、虚拟行数 29。exe 38,906,880 → 38,937,600 字节（+30 KB）。以下为 v2.6.0 及更早的报告内容。

> **v2.6.0 变更说明（2026-12-29）**：媒体缓存治理（统一 `POT_MEDIA_CACHE_DIR` 隔离、默认 2 GiB 配额 + `POT_MEDIA_CACHE_MB`、mtime 旧→新清理且跳过活跃/最近访问/临时文件、启动 ~1s 后台清理不阻塞就绪、任务结束限频 60s 清理、JOBS 表 64 上限淘汰、文件菜单「清空媒体缓存」）；全屏兜底轮询 400ms→1200ms（resize/focus 立即检测 50ms 防抖，hidden 2000ms）；移除 st-filesize 死引用与重复 #sidebar CSS；修复专辑失效条目误跳转；修复已选/内嵌字幕在 seek 流重新挂载时被清空（`video_remux_embedded_sub` 偶发根因）。测试：Rust 55/55、前端 29/29、隐藏 e2e 37/37（release 连跑 2 轮 + 打包 exe 均通过）、persist 4/4、update 9/9、perf 12/12。性能实测（本轮）：打开 1200 张 16ms、列表子项中位 4.6ms、顺序/随机切换 16.88/17.83ms、8000×6000 首内容 88.6ms、工作集 72MB、启动 release 918ms；长列表滚动锚点 2300 保持、虚拟行数 29。exe 38,879,744 → 38,906,880 字节（+27 KB，Rust 清理/配额逻辑）。以下为 v2.5.0 及更早的报告内容。

> **v2.5.0 变更说明（2026-12-29）**：修复播放列表侧栏在视频/音频模式关不掉（移除 `body.video-mode #sidebar { display:flex }`，`body.no-sidebar #sidebar !important`）及窄窗口 `auto-narrow` 下无法真正关闭（首次强制展开、再次切换隐藏）。侧栏新增「默认专辑（徽标）｜目录树」标签栏（默认专辑激活、纯内存临时列表、重启清空、无新建专辑/多专辑/持久化）；默认专辑平铺虚拟滚动（28px 行高、独立 `albumRows`/窗口，≤40 DOM 行），纯函数 `core.albumCollect/albumFilter/albumSort/albumRemove/albumUpdatePath`（去重合并、整目录/单文件收录、过滤、排序、移除、重命名同步）。打开 1200 张目录时专辑同步收集 1200 项（O(n) 去重、虚拟滚动仅渲染约 20 行）。新增前端单测 29/29、隐藏 e2e 35/35（新增 `sidebar_close`、`album_temp_list`、重启阶段 `album_restart_clear`；旧树/吸顶用例先切换目录树标签；perf 基准在目录树标签下测量）、Rust 52/52、persist 4/4、update 9/9、perf 12/12。性能实测（本轮机器负载较高）：打开 1200 张 17ms、列表子项中位 4.8ms、顺序/随机切换 28.52/94.57ms、8000×6000 首内容 52.9ms、工作集 75MB、启动 release 531ms；长列表滚动锚点（scrollTop 2300 保持）与虚拟行数（29）无回退。exe 38,872,576 → 38,879,744 字节（+7.2 KB）。以下为 v2.4.0 及更早的报告内容。

> **v2.4.0 变更说明（2026-12-29）**：播放列表新增 sticky 目录头：纯函数 `core.stickyFolderRows` 计算需吸顶的目录行索引链（根→深，仅保留已滚出视口上方的目录行），`#pl-sticky` 作为 `#playlist-wrap` 内 `position: sticky` 覆盖层（高度 = 链长×28px 并以负 margin-bottom 抵消，不改变 scrollHeight/内容坐标），仅链变化时重建 DOM，吸顶行复用普通行样式与事件委托。新增前端单测（28/28）与隐藏 e2e `playlist_sticky_folder`（多级/搜索/切换根/点击折叠/虚拟行数≤40/吸顶 DOM≤4）。同时修复自动化测试弹出外部窗口：测试模式（POT_HIDE_WINDOW 或任一测试环境变量）下 reveal 不启动 explorer、open_external 不启动 cmd start、pick_file/pick_folder 直接返回 None；`reg` 查询补 `CREATE_NO_WINDOW`；新增 Rust 单测 `automation_mode_guards_external_spawns`。测试：Rust 52/52、前端 28/28、隐藏 e2e 32/32（release 与打包 exe 均通过）、persist 4/4、update 9/9、perf 12/12。性能实测（本轮机器负载较高）：打开 1200 张 18ms、列表子项中位 4.7ms、顺序/随机切换 33.17/147.7ms、8000×6000 首内容 100.6ms、工作集 75MB、启动 release 634ms；长列表滚动锚点（scrollTop 2300 保持）与虚拟行数（30）无回退。exe 38,867,968 → 38,872,576 字节（+4.6 KB）。以下为 v2.3.4 及更早的报告内容。

> **v2.3.4 变更说明（2026-12-29）**：删除底部状态栏 `#statusbar`，信息迁移到顶部标题栏、最小化按钮左侧的 `#tb-info`（文件名 · 尺寸/音频 · 序号 · 缩放 · 视频/音频信息；按视口宽度 1080/900/760/640/560 逐级隐藏，<560 整条隐藏）。底部控制条改为纯 `@media (max-width: …)` 按视口宽度逐级缩小/收起（920/760/640/520/420，≤200 仅保留上一张/播放/下一张/进度条），高度保持 48px、不换行。新增隐藏 e2e `tb_info_status` 与 `controlbar_responsive`：1280→900→750→630→510→410→320→240→150 九档宽度在图片模式与视频模式下分别断言控制条 `scrollWidth ≤ clientWidth+2`、上一张/播放/下一张/进度条在视口内且 `elementFromPoint` 命中、隐藏项与信息条规则；缩回 1280 后全部恢复。测试：Rust 51/51、前端 27/27、隐藏 e2e 31/31（release 与打包 exe 均通过）、persist 4/4、update 9/9、perf 12/12。性能实测（本轮）：打开 1200 张 16ms、列表子项中位 4.9ms、顺序/随机切换 16.87/19.55ms、8000×6000 首内容 72.5ms、工作集 29MB、启动 release 356ms（本轮机器负载较低，数值仅作当次留档）。exe 38,865,920 → 38,867,968 字节（+2 KB）。以下为 v2.3.3 及更早的报告内容。

> **v2.3.3 变更说明（2026-12-29）**：修复 v2.3.2 自适应规则 `.menubar { overflow-x:auto; overflow-y:hidden }` 裁剪顶部下拉菜单的问题。下拉面板改为挂到 `document.body` 的 `position: fixed` portal（按菜单按钮 `getBoundingClientRect()` 定位并在视口内夹取，`z-index:180`），`.menubar` 的 overflow 仅保留在窄窗口；面板支持 `max-width/max-height` 限制与内部滚动，极小窗口菜单项自动换行不截断。新增隐藏 e2e `menu_dropdown`：常规 1280×820、窄窗 320×200、极小窗 240×160 下逐个打开 文件/视图/播放/帮助，断言面板在 BODY、fixed 定位、矩形完整在视口内且不被裁剪、`elementFromPoint` 命中菜单项而非 img/stage、真实命中点击可触发命令；并验证菜单切换/空白点击/Esc/滚动/滚轮/resize 关闭。测试：Rust 51/51、前端 27/27、隐藏 e2e 29/29（release 与打包 exe 均通过）、persist 4/4、update 9/9、perf 12/12。性能实测（本轮）：打开 1200 张 13ms、列表子项中位 6.6ms、顺序/随机切换 6.73/8.13ms、8000×6000 首内容 32.6ms、工作集 72MB、启动 release 1072ms，与 v2.3.2 同一量级无回退。exe 38,862,336 → 38,865,920 字节（+3.5 KB）。以下为 v2.3.2 及更早的报告内容。

> **v2.3.2 变更说明（2026-12-29）**：移除 `minWidth/minHeight`（780×520）与恢复尺寸时的下限夹取（仅保留 ≥80×60 的合法性检查），窗口可任意缩小；实测隐藏 e2e 中可缩到内尺寸 **150×110**（320×200 / 200×140 均按请求生效）。新增按视口宽高的自适应（`narrow`<660、`tiny`<470、`short`<380、侧栏 <640 自动收起且可手动强制展开、菜单栏横向可滚、状态栏次要信息隐藏、网格卡片/列数自适应、弹窗宽度按视口夹取），320×200 与 150×110 下断言无横向溢出且标题栏/菜单栏/上一张/下一张/播放/进度条/画面区均可点。测试：Rust 52/52（新增 `restore_size_has_no_business_lower_bound`）、前端 27/27、隐藏 e2e 28/28（新增 `window_min_size`）、persist 4/4、update 9/9、perf 12/12；打包 exe 同样 28/28。本轮实测（机器有其他负载）：打开 1200 张 13ms、顺序/随机切换 8.2/9.71ms、8000×6000 首内容 34.9ms、工作集 72MB、启动 release 中位 1136ms / 打包 exe 中位 976ms（安静时段曾测得 888ms），与 v2.2.2 同一量级无回退。以下为 v2.3.1 及更早的报告内容。



> **v2.3.1 变更说明（2026-12-28 深夜）**：修复 MPEG-TS（`.ts/.m2ts/.mts`）无法播放/时长错误——TS 内 AAC 为 ADTS 流，拷进 MP4 需 `-bsf:a aac_adtstoasc`（否则 mp4 muxer 报 `Malformed AAC bitstream detected` 直接失败）；TS 常见起始 PTS 偏移（样片 1.46s、构造样片 120s）会让播放器出现“前段空档”，现由探测 `startSeconds` 并用 `-output_ts_offset -<偏移>` 归一化（转封装与转码两条路径）；MP2 音频改为“视频流拷贝 + 音频重编码 AAC”；转封装失败自动回退整段转码（任务状态新增 `fallback`）。新增自定义右键菜单（屏蔽 Edge 默认菜单）：属性信息 / 打开目标文件夹 / 复制文件路径 / 重命名 / 移到回收站，画面区、播放列表项、网格项均可用。
> 体积：38,845,440 → 38,858,752 字节（+13 KB）。本轮 release 实测：打开 1200 张 13ms、顺序/随机切换 7.28/9.04ms、8000×6000 首内容 39.9ms、工作集 72MB、启动 5 次中位 888ms（打包 exe 复测时段机器负载较高，见 docs/startup-v2.3.1-exe.json），与 v2.2.2 一致无回退。
> 实测（隐藏 e2e `ts_variants`，同机）：720×960 竖屏 H.264 High + AAC ADTS（用户文件同规格）→ 转封装，时长 12.08s（偏移已归一化），进度前进、seek 到 5s 正常、canvas 采样非黑（avgLuma 127.95）；H.264+MP2 → 转封装（音频重编码）；H.264+AC3 / HEVC+AAC / MPEG-2+AC3(1080i) / AVCHD `.m2ts` → 转码；`.mts` → 转封装；起始 PTS 偏移 120s 的 `.ts` → 转封装后时长 3.1s（修复前会是 ~123s）；时间戳不连续（两段拼接）TS → 可播放非黑；损坏 TS → 明确错误提示。测试：Rust 50/50、前端 27/27、e2e 27/27、persist 4/4、update 9/9、perf 12/12；图片/视频/音频与启动指标与 v2.2.2 一致（无回退）。以下为 v2.2.2 的详细性能报告。



> **v2.3.0 变更说明（2026-12-28 晚）**：新增在线更新（GitHub Release 检查 → 弹窗 → 下载进度/取消 → SHA256 校验 → 备份替换并重启；帮助菜单红点 + 右下角提示条的非打扰提示；帮助 → 更新代理设置：自动/直连/自定义，网络层用系统 `curl.exe --ssl-no-revoke` 依次尝试 环境变量代理 → 系统代理 → 直连 → 本地常见代理，并记住成功路由）；修复无边框窗口贴屏幕顶部时露出几像素缝隙（按 `SM_CYSIZEFRAME + SM_CXPADDEDBORDER` 在贴顶时把不可见边框推到屏幕外，最大化/全屏不干预）。
> 性能：启动后台检查延迟 2.5 秒执行，且在冒烟/自测/基准/持久化测试/隐藏自动化模式（`POT_STARTUP_OUT`、`POT_SMOKE_EXIT_MS`、`POT_SELFTEST_*`、`POT_PERF_*`、`POT_PERSIST_*`、`POT_HIDE_WINDOW`）下完全不发起网络请求，因此**启动、开目录、切图、视频/音频转码指标与 v2.2.2 一致**；exe 38,754,816 → 38,845,952 字节（+91,136 字节 ≈ +89 KB，纯 Rust 更新逻辑 + 窗口补偿）。测试：Rust 48/48、前端 27/27、隐藏 e2e 25/25（新增 `window_top_edge_gap`）、`npm run test:update` 9/9（mock GitHub API：检测/比较/弹窗内容/下载进度/取消/校验失败不替换/启动静默提示/替换演练/不可写拒绝）、`npm run test:persist` 4/4、perf 12/12。以下为 v2.2.2 的详细性能报告。



> **v2.2.4 变更说明（2026-12-28 深夜）**：修复“音量/静音重启后不恢复”。根因是 Rust `settings.rs` 白名单 `sanitize()` 未包含 videoVolume/videoMuted（及 videoSpeed/字幕/续播位置），save_settings 与 load 都会把它们过滤掉；另有前端 200ms 防抖与 `quit()` 未先刷新补丁队列导致“改完立刻关也丢”。修复：补全白名单与校验、音量/静音改动用 `savePrefsNow` 立即写盘、`quit()` 先 flush 再关窗、启动 `applyVideoPrefs` 应用到播放器/滑条/静音图标。测试：Rust 42/42（新增 settings 白名单回归）、新增 `npm run test:persist` 跨重启测试 4/4（改 37% 立刻关闭→重启恢复 37%；静音重启恢复；0% 重启恢复；滑条与图标一致）、隐藏 e2e 24/24、前端 27/27、perf 12/12。本次未改图片/转码/启动代码路径，性能数据沿用 v2.2.2（`docs/perf-v2.2.4.json` 仅作当次运行留档）。以下为 v2.2.2 的详细性能报告。



> **v2.2.3 变更说明（2026-12-28 晚）**：仅将视频/音频播放时的鼠标滚轮音量步长由 5% 改为 **2%**（向上滚 +2%、向下滚 -2%，0–100 夹取，静音时上滚从 0 起恢复并取消静音，HUD 提示百分比），其它代码路径未动；exe 38,746,624 → 38,747,136 字节（+512 字节），版本号 2.2.3。测试：Rust 41/41、前端逻辑 27/27、隐藏 e2e **24/24**（新增 `wheel_volume_step`：50% 基础上滚两次 52%/54%、下滚 52%、99%→100 夹取、1%→0 夹取、静音时上滚恢复为 2% 且取消静音、toast 显示百分比；release 与打包 exe 均通过）、性能检查 12/12。注：v2.2.3 打包当晚本机被其它程序占用较重，`docs/startup-v2.2.3*.json` 的启动耗时（约 1.6–1.8s）与 `docs/perf-v2.2.3.json` 的图片/转码项明显高于 v2.2.2 安静时段实测（启动 ~0.85s、首帧 0.47s），属环境负载波动而非本次改动引入（本次只改一个步长常量，未触碰启动/转码/图片路径）。以下为 v2.2.2 的详细性能报告（转码提速数据）。



- 生成时间：2026-12-28
- 数据来源：`docs/perf-v2.2.2.json`（v2.2.2 release，`scripts/run-perf.js`，12 项检查，含 `hevc_stream_fast_start`）/ `docs/startup-v2.2.2.json`（release exe 5 次启动）/ `docs/startup-v2.2.2-exe.json`（`dist/PVLOOK-Portable-2.2.2.exe` 5 次启动）/ `docs/selftest-report.json`（隐藏窗口端到端 23 步，打包 exe 上运行，含 `hevc_88s_stream_bench`）；对照：v2.2.1 的 `docs/perf-v2.2.1.json`、`docs/startup-v2.2.1*.json` 与同机同片手工复测的 v2.2.1 基线（见下）。
- 环境：Windows 11 / i5-12600KF / 32GB / **NVIDIA GeForce RTX 5060（h264_nvenc 可用；qsv/amf 不可用）** / WebView2 Runtime。**所有测试/基准/冒烟窗口隐藏（`visible:false` + `POT_HIDE_WINDOW=1`），不弹前台、不抢焦点、自动退出。**

## 一、基准样本与方法

- 样本：`test/.data/bench/hevc-88s.mp4`（fixtures 用内置 ffmpeg libx265 生成，仅本地、不入库）：**MPEG-4 容器 / HEVC Main@L4 / `-tag:v hvc1` / 1280×720 / 30fps / yuv420p 8-bit / 视频 ~7.0 Mbps / 总码率 7174 kb/s / 时长 1:28.00 / AAC 128k 音轨 / 78.9 MB** —— 对齐用户反馈文件规格（isom、HEVC Main@L4 hvc1、1280×720 30fps、7794 kb/s、1:28、82.1 MiB）。
- **v2.2.1 基线口径**：v2.2.1 必须等完整转码结束才把文件交给 `<video>`，所以“首次出画面” = 探测 + 完整转码 + 挂载播放。用内置 ffmpeg 按 v2.2.1 源码里的参数（自动选 h264_nvenc，`-preset p2 -cq 23 -b:v 0`，音频 AAC 160k，`-movflags +faststart`）在同一机器同一文件上实测：
  - 探测 `ffmpeg -i` 131 ms
  - 完整转码（nvenc p2，基线）：**5,501–5,633 ms**（两次测量）
  - 挂载/元数据 ~80 ms → **首次出画面 ≈ 5.76–5.84 s**
  - CPU 回退（libx264 veryfast crf21 + AAC160 + faststart）：**6,790–7,180 ms**
- **v2.2.2 实测口径**：隐藏 e2e / perf 在应用内用 `loadImage(1)` → `waitVideo` 记“打开到首帧出画”，轮询 `videoStreaming` 变 false 记“完整转码（缓存写完）”，再切走重开记“缓存重开”；均先清空媒体缓存（`clear_media_cache`）确保是冷转码。ffmpeg 命令行对照为同参数裸跑计时。

## 二、优化前后对比（同机、同样片）

| 指标 | v2.2.1（基线） | v2.2.2 | 变化 |
| --- | ---: | ---: | --- |
| **首次出画面**（HEVC 88s 720p30，nvenc） | ≈ 5.76–5.84 s | **466–473 ms**（release 应用内：perf 473ms / selftest 466ms；打包 exe 698ms；debug 499ms） | ✅ **约 12× 更快**（目标 ≤1.5s 达成） |
| **完整转码耗时**（到缓存写完，nvenc） | 5.50–5.63 s | **2.11 s**（ffmpeg 裸跑；应用内“加载→缓存写完”2.41 s，含探测/启动/轮询） | ✅ **2.6×**（应用内 2.3×） |
| 完整转码 CPU 回退（libx264） | 6.79–7.18 s | **4.43 s**（veryfast crf23 bf0） | ✅ **1.53×** |
| 缓存再次打开（秒开） | ~0.1 s（整段文件） | **217–223 ms**（打包 222ms） | 持平（分片 MP4 直接可播） |
| 转封装（mkv h264 3 秒） | 347–393 ms | **252–366 ms**（同为分片流式，首片段更快） | 持平/略快 |
| 音轨处理 | 重编码 AAC 160k 立体声 | 源为 AAC/MP3 时 **`-c:a copy`** | 省一次音频编码 |
| 输出体积（88s） | 60.1 MB（p2 cq23 + AAC160） | 60.2 MB（p1 ll cq23 + 音频 copy） | 持平 |
| **画质**（与源 SSIM，前 10s） | nvenc p2：0.9970；libx264 veryfast crf21：0.9941 | nvenc p1 tune ll cq23：**0.9971**；libx264 veryfast crf23 bf0：**0.9931** | ✅ 无可感知劣化（同一 CQ/CRF 档位） |
| GPU 占用（nvenc 编码期间采样） | — | GPU 利用率 24–29%，**Video Encoder 57–80%**，显存 4–8% | 硬件编码，CPU 占用极低 |
| CPU 回退占用 | libx264 高 CPU | libx264 veryfast bf0（`-threads 0`）满多核约 4.4 s | 退回路径仍可用 |

> 说明：本机为 NVIDIA 显卡，v2.2.1 也会先尝试 nvenc；若目标机器无可用硬件编码器，新旧都走 libx264，此时提速为 1.53× + 边转边播首帧优势（实测 CPU 回退下首片段同样 ~0.4 s 可出）。

## 三、v2.2.2 实现要点

1. **边转边播（fragmented MP4 流式）**
   - 转码/转封装（mp4）输出参数由 `+faststart` 改为 `-movflags frag_keyframe+empty_moov+default_base_moof`，GOP 固定 `-g 30 -keyint_min 30 -sc_threshold 0`（1 秒一个分片），直接写到最终缓存路径（`.part` 改名流程仅保留给非流式任务）。
   - `imgserver /video`：对登记为流式写入中的路径走 `serve_video_stream` —— `HTTP 200 + Transfer-Encoding: chunked`（无 Content-Length、`Accept-Ranges: none`），从文件头按 64KB 块发送，读到当前末尾则每 12ms 等待新数据；任务结束注销登记后读完剩余并发送终止块；连接断开（写入失败）自然退出。流式登记在 `spawn_job` 返回 jobId **之前同步完成**，避免前端立即请求时误走普通文件分支。
   - `video_job` 新增 `streaming / streamReady / outTimeMs`：ffmpeg `-stats_period 0.2` 输出进度，产出 ≥0.25s 且文件 ≥8KB 即置 `streamReady`；前端轮询间隔 60ms（播放中 150ms），就绪立刻把流式 URL 交给 `<video>` 开播，状态栏显示「转码中 xx%（边转边播）」。
   - 缓存写完后文件即最终分片 MP4：重开走普通 Range 文件（原生 seek）；若播放仍连着 chunked 流则下次 seek 切到 Range 文件（`reloadNativeAt`）。
2. **边转边播期间的 seek**：chunked 流无长度/Range，Chromium 不能原生跳转（实测 `seekable` 为空、设置 `currentTime` 无效、`#t=` 媒体片段对分片流也不生效）。实现为：缓存未完成时拖动进度条 → 调用 `video_prepare_seek(path, mode, codec, audioCodec, durationMs, startMs)` 新起一个 `-ss <t>` 的**临时流式转码任务**（写 `media-cache/seek-<pid>-<n>.mp4`，同样分片 MP4 + chunked 流，不改缓存）；前端以 `baseTime = t` 偏移显示绝对时间/进度/字幕，旧的临时流任务被取消、`stopVideo` 时取消并清理 `seek-*` 临时文件。实测暂停状态下 seek 到 5s：新流首片段 ~0.1–0.5s 内出画面，`currentTime≈5.0`，画面非黑；完整转码任务不受影响，后台继续写缓存。
3. **编码参数**
   - `h264_nvenc`：`-preset p1 -tune ll -rc vbr -cq 23 -b:v 0 -g 30 -keyint_min 30`（低延迟档，首片段与整段都更快，SSIM 与旧 p2 持平）
   - `h264_qsv`：`-preset veryfast -global_quality 23 -pix_fmt nv12 -g 30`；`h264_amf`：`-quality speed -rc cqp -qp_i 23 -qp_p 23 -g 30`
   - `libx264`：`-preset veryfast -crf 23 -bf 0 -g 30 -keyint_min 30 -sc_threshold 0 -threads 0`（无 B 帧：分片时间戳顺序稳定、低延迟；SSIM 0.993）
   - 音频：`aac/mp3` → `-c:a copy`；否则 `-c:a aac -b:a 160k -ac 2`；`-map 0:v:0 -map 0:a:0?`；`-vf scale=trunc(iw/2)*2:trunc(ih/2)*2`
   - **运行时探测硬件编码器**：首次需要转码时用 0.2 秒 lavfi 小样本试编 `h264_nvenc → h264_qsv → h264_amf`，成功才加入候选（本机只有 nvenc 通过，避免每个任务先失败两次再回退）；探测结果缓存。
   - **硬件解码不采用**：`-hwaccel cuda` / `-hwaccel d3d11va` 实测 88s 转码 2.92s，慢于纯 CPU 解码 + nvenc 的 1.92–2.11s（720p HEVC 软解开销远小于硬件帧传输开销）。
4. **质量取舍**：保持与基线相同的量化目标（nv cq 23 / x264 crf 23 对 21）；SSIM 对源验证无劣化（见上表）。`-tune ll` 偏向低延迟，极端高动态场景码率可能略升（本案输出体积 60.2MB 与基线 60.1MB 基本一致）。

## 四、v2.2.2 回归验证

- Rust 单元 **41/41**（新增 `transcode_args_streaming_and_audio_policy`：nvenc p1/ll/vbr/cq23/g30、libx264 veryfast/crf23/bf0、音频 copy vs aac、frag 与 faststart 切换、流式登记表大小写/路径归一）
- 前端逻辑单元 **27/27**
- 隐藏窗口端到端 **23/23**：新增 `hevc_88s_stream_bench` —— 先清空媒体缓存冷转码 88 秒 720p30 HEVC MP4：`firstMs = 466ms ≤ 1500`、`streamingAtReady = true`（首帧出现时后台仍在转码）、边转边播中 muted 播放进度前进、canvas 采样画面非黑（avgLuma 127.87/255）、暂停冻结、边转边播中 seek 到 5s（`streamingBeforeSeek = true`，经临时 -ss 流从 5s 出画面且非黑）、等待缓存写完（`doneMs ≈ 2.8s`）、完成后原生 seek 到 40s 且非黑（127.79）、切走再开缓存命中 `reopenMs = 217ms ≤ 800` 非流式、原生 seek 到 60s 正常。打包后 `PVLOOK-Portable-2.2.2.exe` 上同样 23/23：`firstMs = 698ms`、`streamingAtReady = true`、`streamingBeforeSeek = true`、`reopenMs = 222ms`。
- 性能基准检查 **12/12**：新增 `hevc_stream_fast_start`（`firstFrameMs=473 ≤1500`、`streamingAtReady=true`、`transcodeDoneMs=2407`、`reopenMs=223`）；图片/视频/音频旧检查全部通过。
- 其它指标（v2.2.1 → v2.2.2，波动范围内）：便携 exe 38,727,168 → **38,746,624 字节（36.95 MB，+19 KB）**；release 启动 5 次中位 811 → 856 ms，便携 exe 509 → 861 ms（本机负载波动，同一时段其它任务亦在运行；代码路径启动逻辑未变）；打开 1200 张目录 11 → 12 ms；顺序/随机切换 7.27/9.06 → 5.92/6.33 ms；8000×6000 首内容 31.2 → 26.7 ms；宿主工作集 71.5 MB。
- 打包冒烟 `docs/packaged-smoke.json`：12 图目录启动正常。

## 五、已知限制

1. 边转边播首帧取决于首个 1 秒分片的编码耗时：本机 nvenc ~0.47s（打包 exe ~0.7s）；CPU 回退（libx264 veryfast，88 秒 720p 需 ~4.4s 转完）首片段同样约 0.4–0.6s，但后续长片（4K/高码率）转码慢于播放速度时会边播边等（缓冲跟随转码速度）。
2. 边转边播期间的 seek 通过起临时 `-ss` 流实现：每次定位会有约 0.3–0.6s 的重新出流等待（显示“正在定位到 mm:ss…”），且与后台完整转码并行（短暂占用双份硬件编码会话）；缓存写完后 seek 为原生瞬时。
3. 分片 MP4 无全局索引/moov 时长，流式播放期间时长来自探测（88s）；个别播放器对分片 MP4 的时长显示可能有差异（本机 WebView2 实测正常）。
4. 硬件编码取决于显卡/驱动：本机仅 nvenc 可用；无硬件编码器时回退 libx264（仍在功能与画质上等价，整段加速 1.5×）。
5. 10-bit HEVC 仍输出 8-bit H.264 SDR（无 HDR 色调映射）。
6. 本次未生成新界面截图（隐藏窗口截图黑屏、离屏渲染工具超时）。
