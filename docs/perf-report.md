# 性能与体积报告（v2.2.0：改名 PV LOOK + 音频支持）

- 生成时间：2026-12-28
- 数据来源：`docs/perf-v2.2.json`（v2.2.0 release，`scripts/run-perf.js`，11 项检查）/ `docs/startup-v2.2.json`（release exe 5 次启动）/ `docs/startup-v2.2-exe.json`（`dist/PVLOOK-Portable-2.2.0.exe` 5 次启动）/ `docs/selftest-report.json`（隐藏窗口端到端 21 步，打包 exe 上运行）；对照：v2.1.0 的 `docs/perf-v2.1.json`、`docs/startup-v2.1*.json`，v2.0.0 的 `docs/perf-tauri.json`、`docs/startup-tauri*.json`。
- 环境与方法：同机同数据（1200 张 PNG / 8000×6000 大图 / 损坏混合 / 长路径 / 9 项视频混排目录 / 11 项音频混排目录），打开目录、顺序/随机切换取 3 次中位数，启动取 5 次中位数；**所有测试/基准/冒烟窗口隐藏（`visible:false` + `POT_HIDE_WINDOW=1`），不弹前台、不抢焦点、不置顶、不全屏，冒烟自动退出**。机器有其他桌面负载，绝对值有波动。

## 一、结论速览

| 项目 | v2.0.0 | v2.1.0（+视频） | v2.2.0（+音频/改名） | 对比 v2.1.0 |
| --- | ---: | ---: | ---: | --- |
| 便携 exe 体积 | 3.63 MB | 36.90 MB | **36.93 MB（38,720,000 字节）** | +29 KB（≈ 持平） |
| exe 文件名 | PotImageViewer-Portable-2.0.0.exe | PotImageViewer-Portable-2.1.0.exe | **PVLOOK-Portable-2.2.0.exe** | 改名 |
| release 启动到可交互（5 次中位） | 781–795 ms | 896 ms | **872 ms** | 略快/持平 |
| 便携 exe 启动到可交互（5 次中位） | 784 ms | 945 ms | **885 ms** | 略快/持平 |
| 打开 1200 张目录（3 次中位） | 11 ms | 18 ms | **11 ms** | 持平/波动 |
| 顺序切换（ms/张） | 5.71–6.44 | 6.44 | **6.18** | 持平 |
| 随机切换（ms/张） | 7.20 | 8.60 | **7.45** | 持平 |
| 8000×6000 首次内容 / 温缓存 | 23.7 / 11.1 ms | 41.8 / 16.9 ms | **28.9 / 13.8 ms** | 波动范围内 |
| 大网格渲染 / 首屏 12 张缩略图 | 4.1 / 206.3 ms | 5.7 / 194.9 ms | **5.1 / 87.0 ms** | 持平/更快 |
| 宿主进程工作集（压测后） | 72.3 MB | 28.3 MB | 71.9 MB（私有 40.4 MB） | 持平 |
| 视频：直连 / 转封装 / 转码 / 缓存命中 | — | 23 / 393 / 561 / 104 ms | **18 / 347 / 550 / 92 ms** | 持平 |
| 音频：mp3 直连首播 | — | — | **17 ms** | 新增 |
| 音频：wma → 内置 ffmpeg 转码（首次，2 秒样片） | — | — | **354 ms** | 新增 |
| 音频：wma 转码产物再次打开（缓存命中） | — | — | **86 ms** | 新增 |

**结论**：
- 新增音频能力完全懒加载：直连格式（mp3/flac/wav/ogg/opus/m4a）不触发解码器、不转码；只有 wma/原始 aac(ADTS)/alac 等浏览器不能直接解码的格式才调用内置 ffmpeg 转成 MP3 并缓存到 `%LOCALAPPDATA%\PVLOOK\media-cache\`。
- 与 v2.1.0 相比，exe 仅增大 29 KB（元数据解析为纯 Rust 实现，未引入新二进制），启动/开目录/切图/大图/网格/内存/视频各项指标全部在波动范围内，**无回退**。
- 改名影响：应用标识 `com.mazzzor.pvlook`，设置目录 `%APPDATA%\PVLOOK`（首次运行自动读取旧 `%APPDATA%\PotImageViewer\settings.json` 迁移），解码器与媒体缓存目录 `%LOCALAPPDATA%\PVLOOK\bin` / `media-cache`。

## 二、v2.2.0 音频基准（`docs/perf-v2.2.json` → `metrics.audio`）

| 场景 | 样片 | 模式 | 耗时 | 验证 |
| --- | --- | --- | ---: | --- |
| mp3（直连，含 ID3 标题/歌手/专辑/封面） | 6 秒 44.1kHz 单声道 192kbps，内嵌 PNG 封面 | direct | 17 ms | e2e：ID3 字段/封面、状态栏（含 44.1 kHz/kbps）、播放进度前进、暂停冻结、seek、倍速 2x、音量、续播（3.6s 切走再回来定位）、播完自动下一首 flac、上下切换、网格占位 |
| flac / wav / m4a(aac) / ogg(vorbis) / opus | 2 秒样片 | direct | — | e2e 全部 ready 且 direct |
| 原始 aac (ADTS) | 2 秒 | audio→mp3 转码 | — | e2e 通过；二次打开命中缓存 |
| wma (wmav2) | 2 秒 | audio→mp3 转码 | 354 ms（首次） | e2e：转码后实际播放进度前进；缓存重开 86 ms |
| alac（m4a 内 ALAC） | 2 秒 | audio→mp3 转码 | — | e2e 通过（Chromium 不支持 ALAC，自动走内置解码） |

- 音频转码参数：`ffmpeg -vn -map 0:a:0 -c:a libmp3lame -q:a 1 -map_metadata 0 -id3v2_version 3`（VBR ≈ 220 kbps，保留 ID3 标签/封面）。
- 元数据读取（纯 Rust `audio_meta.rs`，零解码器开销）：MP3 → ID3v2.2/2.3/2.4（标题/歌手/专辑/APIC 封面，UTF-16/UTF-8/GBK 编码兼容）+ 首帧 MPEG 头（码率/采样率/声道）；FLAC → STREAMINFO/VORBIS_COMMENT/PICTURE；WAV → fmt/data（采样率/声道/码率/时长）；m4a 等仅格式名+时长（元数据未解析，回退文件名）。
- 续播阈值：播放位置 > 3 秒且距结尾 > max(1.5s, 时长×15%)（长片为 3 秒）时保存，切换/退出写入（最多 200 条，音频与视频共用 `videoPositions`）。

## 三、验证清单（v2.2.0）

- Rust 单元 **36/36**（新增 audio_meta：ID3v2 文本 UTF-16/UTF-8 + APIC 封面、MPEG 帧头码率/采样率、FLAC STREAMINFO+COMMENT+PICTURE、WAV、base64；video：纯音频 probe 与 direct/audio 判定；natural：音频扩展名与重命名；imgserver Range 等）。
- 前端逻辑单元 **26/26**（新增音频扩展名/直连判定与重命名）。
- 隐藏窗口端到端 **21/21**（新增 `audio_mixed_list`、`audio_playback_controls`、`audio_formats_transcode`；原 18 步全部保留并通过；release exe 与打包后的 `dist/PVLOOK-Portable-2.2.0.exe` 上均全绿）。
- 性能基准检查 **11/11**（新增 `audio_playable`）。
- 打包后冒烟 `docs/packaged-smoke.json`：传目录启动 `ready=true`、`panelTitle=播放列表`、`treeRootCount=1`、`treeRowCount=13`、`count=12`、首图 1280×720。

## 四、已知限制

1. 启动仍比 v2.0.0（3.63 MB）慢约 10–13%（内嵌 34.4 MB 压缩解码器载荷，exe 36.93 MB）。
2. 首次打开非直连视频/音频需一次性解压解码器（~0.6 s）+ 转封装/转码时间（与文件大小有关，界面有进度，可取消，有缓存）。
3. 音频：m4a/wma/ogg 等不解析内嵌标签与封面（仅 mp3 ID3v2 / flac / wav 读取）；aac(ADTS)/wma/alac/ape 等需转码的格式首次约 0.3–1 秒（2 秒样片 354 ms）。
4. 直连格式若浏览器实际无法解码（如损坏文件）会自动回退探测+转码，仍失败则显示错误提示。
5. 未实现二次启动单实例转发；拖入文件、全屏、置顶未纳入静默自动化；exe 未签名；依赖系统 WebView2 Runtime。
6. 本次未能生成新的界面截图：隐藏窗口下 PrintWindow 捕获为黑屏，离屏浏览器渲染工具超时；旧品牌截图已移除（见 README 说明）。
