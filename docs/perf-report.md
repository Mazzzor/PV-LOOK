# 性能与体积报告（v2.1.0：新增 PotPlayer 风格视频播放 + 内置解码器）

- 生成时间：2026-12-28
- 数据来源：`docs/perf-v2.1.json`（v2.1.0 release，`scripts/run-perf.js`，10 项检查）/ `docs/startup-v2.1.json`（release exe 5 次启动）/ `docs/startup-v2.1-exe.json`（`dist/PotImageViewer-Portable-2.1.0.exe` 5 次启动）/ `docs/selftest-report.json`（隐藏窗口端到端 18 步，打包 exe 上运行）；对照为仓库 v2.0.0 的 `docs/perf-tauri.json`、`docs/startup-tauri.json`、`docs/startup-tauri-exe.json`，以及 v1.3.0（Electron）的 `docs/perf-report.md`。
- 环境与方法同 v2.0.0：同机同数据（1200 张 PNG / 8000×6000 大图 / 损坏混合 / 长路径 / 视频混排目录），打开目录、顺序/随机切换取 3 次中位数，启动取 5 次中位数；**所有测试/基准/冒烟窗口隐藏（`visible:false` + `POT_HIDE_WINDOW=1`），不弹前台、不抢焦点、不置顶、不全屏，冒烟自动退出**。机器有其他桌面负载，绝对值有波动，看量级与方向。

## 一、结论速览

| 项目 | v2.0.0 | v2.1.0 | 变化 |
| --- | ---: | ---: | --- |
| 便携 exe 体积 | 3.63 MB（3,804,672 字节） | **36.90 MB（38,690,816 字节）** | +33.3 MB（内嵌 zstd 压缩的 ffmpeg 9.0.2 静态解码器，34.4 MB 压缩载荷） |
| exe 启动到界面可交互（release 直接运行，5 次中位） | 781–795 ms | **896 ms** | ⚠️ 慢约 100–115 ms（+13–15%） |
| 便携 exe 启动到界面可交互（5 次中位） | 784 ms | **945 ms**（min 723） | ⚠️ 慢约 160 ms（+20%），主要来自更大 exe 的加载/扫描 |
| 打开 1200 张目录（3 次中位） | 11 ms | 18 ms | ≈ 持平（量级相当；首轮含视频加载） |
| 顺序切换（ms/张） | 5.71 | 6.44 | ≈ 持平（v2.0.0 两次实测 5.71–6.44） |
| 随机切换（ms/张） | 7.20 | 8.60 | ≈ 持平（波动范围内） |
| 8000×6000 首次内容（ms） | 23.7 | 41.8 | 本次实测偏慢（受负载影响，v2.0.0 首次版本也曾 45.5 ms） |
| 大网格渲染（ms） | 4.1 | 5.7 | ≈ 持平 |
| 大网格首屏 12 张缩略图（ms） | 206.3 | 194.9 | ≈ 持平 |
| 宿主进程工作集（压测后） | 72.3 MB | 28.3 MB（私有 7.1 MB） | ✅ 更低 |
| 视频首次播放：直连 mp4（含首图元数据/字幕） | — | **23 ms** | 新增 |
| 视频首次播放：mkv 转封装（3 秒样片，未缓存） | — | **393 ms** | 新增（-c copy 不重编码） |
| 视频首次播放：hevc mkv 转码（2 秒样片，未缓存，libx264 veryfast） | — | **561 ms** | 新增 |
| 视频再次播放：转码产物命中缓存 | — | **104 ms** | 新增 |

**诚实结论**：
- 视频能力是懒加载的：图片流程完全不触发解码器（内置载荷只在打开非直连视频时解压到 `%LOCALAPPDATA%\PotImageViewer\bin\ffmpeg-9.0.2-<hash>.exe`，一次性约 0.6 s）；图片浏览/切换/网格/长列表指标与 v2.0.0 处于同一量级，**但 exe 从 3.63 MB 涨到 36.9 MB，导致冷启动慢约 13–20%**（约 +100–160 ms）。这是“单文件内置完整解码器”的体积代价；若后续要求启动回到 v2.0.0 水平，可把解码器改为首次使用时按需下载/独立文件。
- 视频播放路径：原生可播容器（mp4/m4v/webm/mov/ogv 且编码为 h264/vp8/vp9/av1 + aac/mp3/opus/vorbis/flac）由 WebView2 直连本地 HTTP 服务（支持 Range/seek），零转码；h264+aac/mp3 的 mkv/flv/ts 等走 `-c copy` 转封装到 mp4（或 vp9/av1+opus/vorbis 转封装到 webm）；其它（mpeg4/xvid、flv1、wmv、hevc、音频 ac3 等）走转码到 H.264/AAC mp4，优先探测 `h264_nvenc → h264_qsv → h264_amf`，不可用或失败自动回退 `libx264 -preset veryfast -crf 21`。转封装/转码产物缓存在 `%LOCALAPPDATA%\PotImageViewer\video-cache\`（按源文件路径+修改时间+大小+模式哈希，源文件不变则后续秒开）。
- 转封装/转码在后台线程执行，界面显示进度（转封装/转码百分比）；切换文件会取消未完成任务。隐藏窗口端到端测试覆盖 4 条路径：直连 mp4、mkv 转封装（含内嵌字幕抽取）、avi/flv/hevc 转码、webm 直连。

## 二、v2.1.0 视频基准明细（`docs/perf-v2.1.json` → `metrics.video`）

| 场景 | 样片 | 模式 | 首次耗时 | 结果 |
| --- | --- | --- | ---: | --- |
| 直连 mp4（h264+aac，8 秒） | 320×180 | direct | 23 ms | ✅ 播放进度前进、seek、暂停、倍速、音量、外挂字幕、续播、自动下一个全部通过 |
| mkv（h264+aac+内嵌 subrip，3 秒） | 320×180 | remux | 393 ms | ✅ 播放正常；内嵌字幕轨可用 ffmpeg 抽取显示 |
| mkv（hevc+aac，2 秒） | 320×180 | transcode | 561 ms | ✅ 转码后播放正常；外挂 srt 自动加载 |
| 转码产物二次打开 | 同上 | cached | 104 ms | ✅ 命中缓存直接播放 |
| webm（vp9+opus，2 秒） | 320×180 | direct | — | ✅ e2e 验证 |
| avi（mpeg4+mp3，2 秒） / flv（flv1+mp3，2 秒） | 320×180 | transcode | — | ✅ e2e 验证 |

## 三、功能与验证清单（v2.1.0）

- 测试：Rust 单元测试 **30/30**（新增 video probe 解析/播放模式判定/缓存键/字幕查找与 GBK 解码/HTTP Range 服务）；前端逻辑单元测试 **25/25**（新增视频扩展名与直连判定、formatTime、SRT/ASS/VTT 解析与 cueAt、视频重命名校验）；隐藏窗口端到端 **18/18**（新增 `video_mixed_list`、`video_playback_controls`、`video_remux_embedded_sub`、`video_formats_transcode`）；性能基准检查 **10/10**（新增 `video_playable`）。全部在 release 构建与打包后的 `PotImageViewer-Portable-2.1.0.exe` 上跑通。
- 打包后冒烟（`docs/packaged-smoke.json`）：传目录启动 `ready=true`、`playing` 面板标题=播放列表、树根 1、13 行、12 张图、首图 1280×720，自动退出无残留进程。

## 四、已知限制（视频）

1. 启动慢约 13–20%（exe 体积 3.63→36.90 MB），见上。
2. 首次打开非直连视频需解压内置解码器（~0.6 s，一次性）+ 转封装/转码耗时（与文件大小、编码有关；4K/长片转码会明显更久，界面有进度并可取消/切换）。
3. 直连判定按扩展名先行尝试（mp4/m4v/webm/mov/ogv），若实际编码不受支持（如 mp4 里是 HEVC）会自动回退到 ffmpeg 探测并转码。
4. 字幕支持外挂 srt/ass/ssa/vtt（UTF-8 与 GB18030 自动识别，同目录同名或 `<视频名>.xx.srt`）与 mkv 内嵌字幕轨（ffmpeg 抽成 SRT 纯文本）；ASS 特效样式不渲染，只显示文本；内嵌图形字幕（PGS/VobSub）不支持。
5. 视频缩略图在网格中为占位卡片（不逐帧解码），缩略图网格仍以图片为主。
6. 续播记忆：播放位置 > 3 秒且距结尾 > 3 秒时保存（最多 200 条），播完自动清除；打开时自动定位，阈值 ±2 秒内不续播。
7. 视频全屏/置顶沿用窗口级实现，不纳入静默自动化断言；拖入视频文件依赖 WebView2 拖放事件，未纳入自动化。
8. 高码率/4K 视频的硬件解码由 WebView2 自动决定；转码优先硬件编码器，不可用时回退 libx264（CPU）。
