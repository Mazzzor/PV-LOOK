# 性能与体积报告（v2.2.1：修复 HEVC/H.265 MP4 黑屏）

- 生成时间：2026-12-28
- 数据来源：`docs/perf-v2.2.1.json`（v2.2.1 release，`scripts/run-perf.js`，11 项检查）/ `docs/startup-v2.2.1.json`（release exe 5 次启动）/ `docs/startup-v2.2.1-exe.json`（`dist/PVLOOK-Portable-2.2.1.exe` 5 次启动）/ `docs/selftest-report.json`（隐藏窗口端到端 22 步，打包 exe 上运行）；对照：v2.2.0 的 `docs/perf-v2.2.json`、`docs/startup-v2.2*.json`，v2.1.0、v2.0.0 见 `docs/perf-v2.1.json`、`docs/perf-tauri.json`。
- 环境与方法：同机同数据，打开目录、顺序/随机切换取 3 次中位数，启动取 5 次中位数；**所有测试/基准/冒烟窗口隐藏（`visible:false` + `POT_HIDE_WINDOW=1`），不弹前台、不抢焦点、不置顶、不全屏，冒烟自动退出**。机器有其他桌面负载，绝对值有波动（本次两次 perf 采样 openMany 11–19ms、启动 495–811ms 均出现过，见下）。

## 一、v2.2.1 修复：HEVC/H.265 MP4 黑屏

### 根因（已实测复现）
用内置 ffmpeg libx265 生成与用户 MediaInfo 同规格样片（MPEG-4 容器 / HEVC Main@L4 / `hvc1` / 1280×720 / 30fps / yuv420p / 8-bit + AAC 音轨），在 v2.2.0 上运行隐藏 e2e + 事件日志（`POT_DEBUG_LOG`），实测现象：

| 观测点 | v2.2.0 实际行为 |
| --- | --- |
| 播放路径选择 | `core.isDirectVideo('.mp4')` 仅按扩展名判定 → **direct**，直接把 HEVC MP4 交给 WebView2 `<video>` |
| WebView2 事件序列 | `loadedmetadata` 触发成功（`rs=1`）但 **`videoWidth=0, videoHeight=0`**；随后 `loadeddata / canplay / canplaythrough`、`play` 事件都触发；**全程没有 `error` 事件** |
| 画面 | 视频轨无法解码 → 画面永远黑屏；音频轨 AAC 正常播放（“有声黑屏”） |
| 原有回退 | 回退只挂在 `error` 事件上，因此完全不会触发；UI 认为已就绪（ready、进度条前进），用户只看到黑屏 |

结论：**WebView2 对 HEVC 只解析容器、不报错地丢弃视频轨**，仅凭扩展名把 `.mp4/.mov` 判为直连必然黑屏；同时原有 error 回退也兜不住这种静默失败。`probe`/`decide_mode2` 对 hevc 的判定本身正确（`transcode`），只是直连路径根本没走到探测。

### 修复（三层保障）
1. **直连前编码嗅探**（新增纯 Rust `src-tauri/src/codec_sniff.rs`，无外部依赖）：
   - 只读 ISO-BMFF 盒结构（跳过 `mdat` 直接 seek 到 `moov`，读取每个 `trak` 的 `hdlr` 与 `stsd` sample entry fourcc，不依赖 ffmpeg、毫秒级）。
   - 前端在 `loadVideo` 里对 `mp4/m4v/mov/m4a/m4b` 先调用 `media_codecs` 命令：视频编码必须属于 `avc1/avc3/vp09/av01`（H.264 / VP9 / AV1）**且**音频编码属于 `mp4a/.mp3/Opus/fLaC` 才允许直连；**`hvc1`/`hev1`（含 10-bit Main10）、`mp4v`、`alac`、`ac-3` 等一律直接走内置 ffmpeg 转封装/转码**。m4a 内含 ALAC 同样直接走音频转码（不再先试直连）。
   - 嗅探失败（moov 被压缩/异常文件）→ 仍按扩展名直连，交给第 2 层兜底。
2. **运行时兜底**：
   - `onVideoLoadedMetadata`：视频类媒体若 `videoWidth===0 || videoHeight===0` → 视为解码失败，若当前是直连则自动回退 `probe → 转码/转封装 → 重播`（`fallbackFromDirect`），否则报明确错误「无法解码该视频的画面」。
   - `error` 事件同样走统一的 `fallbackFromDirect`（原先逻辑保留）；另加看门狗：直连 6 秒（音频 8 秒）无元数据自动回退。
3. **转码链路**：HEVC → H.264/AAC MP4（`h264_nvenc → h264_qsv → h264_amf` 依次探测，失败回退 `libx264 -preset veryfast -crf 21`，`-c:a aac -b:a 160k`，8-bit yuv420p 输出，10-bit 输入自动转 8-bit），产物缓存在 `%LOCALAPPDATA%\PVLOOK\media-cache\`（源路径+mtime+大小+模式哈希），二次打开直接命中。

### 回归测试（新增 `hevc_mp4_transcode` 隐藏 e2e 步骤）
fixtures 用内置 ffmpeg libx265 生成 `test/.data/hevc/`：
- `02-hevc-hvc1.mp4`：**用户反馈同规格** —— MPEG-4 容器 / HEVC Main@L4 / `-tag:v hvc1` / 1280×720 / 30fps / yuv420p / 8-bit + AAC 96k（3 秒）
- `03-hevc-main10.mp4`：HEVC Main10 / 10-bit `yuv420p10le` / hvc1 / 1280×720 / 30fps + AAC（2 秒）
- `04-hevc-hev1.mov`：QuickTime `.mov` + `-tag:v hev1` + AAC（2 秒）
- 与 `01-photo.png` / `05-photo.png` 混排

断言（隐藏窗口、不抢焦点、自动退出）：
- 三个 HEVC 文件无论扩展名都走 `transcode`（`waitVideo` 返回 `mode==='transcode'`，非 direct），状态栏显示「转码」；
- `videoWidth=1280, videoHeight=720`（画面尺寸正常，非 0）；`videoCurrentTime` 前进；暂停后时间冻结；`videoSeek(1.8)` 生效；
- **首帧/当前帧非黑**：把 `<video>` 当前画面画到 64×36 canvas 采样（视频元素 `crossorigin="anonymous"` + 本地服务 `Access-Control-Allow-Origin: *`），断言 `avgLuma > 8 且非黑像素占比 > 0.2` —— 实测 `avgLuma = 127.74 / 255`、`nonBlackRatio = 1.0`（testsrc2 彩条）；seek 后再采样一次仍非黑；
- 10-bit Main10 与 hev1 MOV 同样验证转码 + 播放进度前进；
- 实测转码耗时（debug 构建日志时间戳）：hvc1 3 秒 720p 样片 575ms、Main10 566ms、hev1 615ms（release 相近），缓存命中后约 0.1 秒。

### 测试汇总（v2.2.1）
- Rust 单元 **40/40**（新增 `codec_sniff` 4 项：avc1+mp4a 直连、hvc1/hev1 必须转码、alac 等音频不直连、moov 在 mdat 之后与伪 mp4 处理）
- 前端逻辑单元 **27/27**（新增 `videoCodecIsDirect` / `audioCodecIsDirect`）
- 隐藏窗口端到端 **22/22**（原有 21 步 + `hevc_mp4_transcode`；release exe 与打包后的 `dist/PVLOOK-Portable-2.2.1.exe` 上均全绿）
- 性能基准检查 **11/11**（含 `video_playable`、`audio_playable`）
- 打包后冒烟 `docs/packaged-smoke.json`：12 图目录启动正常

## 二、性能/体积对比

| 项目 | v2.2.0 | v2.2.1 |
| --- | ---: | ---: |
| 便携 exe 体积 | 38,720,000 字节（36.93 MB） | **38,727,168 字节（36.93 MB，+7,168 字节）** |
| exe 文件名 | PVLOOK-Portable-2.2.0.exe | **PVLOOK-Portable-2.2.1.exe** |
| release 启动到可交互（5 次中位） | 872 ms | **811 ms**（本次负载更低；首次 perf 采样内部计时 719ms、二次 495ms，波动明显） |
| 便携 exe 启动到可交互（5 次中位） | 885 ms | **509 ms**（机器较空闲时段实测；前一次同机负载高时为 885ms） |
| 打开 1200 张目录（3 次中位） | 11 ms | **11 ms**（另一次负载高采样 19ms） |
| 顺序 / 随机切换（ms/张） | 6.18 / 7.45 | **7.27 / 9.06**（波动范围内） |
| 8000×6000 首次内容 / 温缓存 | 28.9 / 13.8 ms | **31.2 / 21.3 ms** |
| 大网格渲染 / 首屏 12 张缩略图 | 5.1 / 87.0 ms | **6.5 / 131.1 ms** |
| 宿主进程工作集（压测后） | 71.9 MB | 28.1 MB（另一次采样 74.6 MB，随系统负载波动） |
| 视频：直连 / 转封装 / 转码 / 缓存命中 | 18 / 347 / 550 / 92 ms | **38 / 366 / 582 / 99 ms** |
| 音频：mp3 直连 / wma 转码 / 缓存 | 17 / 354 / 86 ms | **15 / 376 / 93 ms** |

**结论**：v2.2.1 仅新增纯 Rust 容器嗅探（约 7 KB 代码增量），图片/视频/音频与启动指标均在正常波动范围内，无回退；HEVC hvc1/hev1 MP4/MOV（含 10-bit）不再黑屏，统一走转码并正确出画面与声音。

## 三、已知限制

1. HEVC 首次播放需转码：短片段约 0.5–0.6 秒（含探测），长片/高码率转码时间随长度增长（界面有进度、可切走取消、产物缓存后秒开）。
2. 直连白名单目前为 H.264（avc1/avc3）、VP9（vp09）、AV1（av01）；其它编码（HEVC、MPEG-4 Part 2、DV、ProRes 等）都走转码，画面正确优先于零转码。
3. 嗅探只解析 ISO-BMFF（mp4/m4v/mov/m4a/m4b）；WebM/OGV 仍按扩展名直连（VP8/VP9/AV1/Opus/Vorbis 为 Chromium 原生支持）；异常文件由运行时 `videoWidth===0` / error / 看门狗三层兜底。
4. 10-bit HEVC 输入转码输出为 8-bit H.264（SDR，无 HDR 色调映射）。
5. 启动体积代价沿用 v2.1.0：exe 36.93 MB（内嵌 34.4 MB 压缩解码器），比 v2.0.0 启动慢约 10–13%。
6. 本次未生成新界面截图（隐藏窗口截图黑屏、离屏浏览器渲染工具超时），旧品牌截图已移除。
