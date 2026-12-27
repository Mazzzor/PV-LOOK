# Pot 看图 v2.0.0 —— 仿 PotPlayer 布局的 Windows 图片查看器（Tauri 2 · Rust 后端 · 资源管理器播放列表面板 · 免安装单文件）

深色主题、PotPlayer 风格布局（顶部标题/菜单栏 + 中间黑底画面区 + 右侧播放列表面板 + 底部控制条/进度条 + 状态栏）的本地图片查看器。
**v2.0.0 用 Tauri 2 重写**：Rust 后端（文件系统 / 图片头解析 / 回收站 / 设置 / 本地图片 HTTP 服务）+ 系统自带 WebView2 + 与 v1.3.0 完全同源的前端（`frontend/app.js` 直接复用），单文件 exe 仅 **3.63 MB**。

**v2.0.0 更新（Tauri 2 重写）**：
- 便携版从 117.48 MB（Electron）降到 **3.63 MB**（3,804,672 字节），单文件直接运行、无需解压；v1.3.0 的 Electron 版保留在 tag `v1.3.0` 与对应 Release 可回退。
- 功能与界面完整对齐 v1.3.0：单图/网格、缩放平移旋转、全屏、幻灯片、重命名（F2）、移入回收站（Delete）、快捷键、设置持久化、虚拟滚动、PotPlayer 风格播放列表 + 资源管理器树 + 添加/删除/排序/搜索、长列表滚动定位修复、拖入文件、命令行传路径。
- 实测对比（详见 [`docs/perf-report.md`](docs/perf-report.md)）：打开 1200 张目录 **11ms**（v1.3.0 18ms）；顺序切换 **5.71ms/张**（6.44）；随机切换 **7.2ms/张**（8.29）；8000×6000 首次内容 **23.7ms**（34.7）；便携 exe 启动到界面可交互 **784ms**（v1.3.0 二次启动 1015ms / 首次 3407ms）。**未达成项已如实记录**：启动未达 ≤300ms（WebView2 初始化约 610–670ms 是下限）；整棵进程树空闲内存 ~470MB 高于 Electron ~380MB（宿主进程 72MB 远低于 Electron 主进程 405–1347MB）。
- 测试：Rust 单元测试 21/21、前端逻辑单元测试 20/20、隐藏窗口端到端自测 14/14、性能基准检查 9/9，全部通过。

![单图视图](docs/screenshot-main.png)

![缩略图网格](docs/screenshot-grid.png)

---

## 1. 免安装便携版（推荐直接使用）

**文件**：`PotImageViewer-Portable-2.0.0.exe`（单文件，**3,804,672 字节 = 3.63 MB**，sha256 `0c17c70d1d5f6b44f218ae24920d331190cf032033c0f4e8441e223f2bf06883`）。exe 不纳入 git 版本库，随 GitHub Release 附件分发；本地构建产物位于 `dist/`（已 gitignore）。

- **双击即可运行**：不写安装目录、不写注册表，不请求管理员权限；无需解压缓存。
- **运行前提**：Windows 10/11 x64 自带的 **WebView2 Runtime**（Windows 11 预装；Windows 10 若缺失请安装微软 Evergreen Runtime）。
- **用户数据**：`%APPDATA%\PotImageViewer\settings.json`（与 Electron 版同 schema，可直接沿用旧的窗口位置、上次目录、树根目录、排序模式等设置）。WebView2 自身缓存由系统在其数据目录管理。
- **命令行传路径**：
  ```bat
  PotImageViewer-Portable-2.0.0.exe "D:\pics\photo.png"
  PotImageViewer-Portable-2.0.0.exe "D:\pics"
  ```
- **重新打包**：
  ```bash
  npm run pack:portable        # cargo build --release → 复制到 dist/PotImageViewer-Portable-<version>.exe 并打印大小/sha256
  ```
  需要 Rust 工具链（rustc/cargo，本机实测 1.100.1）与 Tauri 2 依赖（已在 cargo 缓存）。Windows 上建议设置较短的 `CARGO_TARGET_DIR`避免长路径链接失败。
- **打包后冒烟**（隐藏窗口 + `POT_SMOKE_EXIT_MS` 自退，`docs/packaged-smoke.json`）：传目录启动后 `ready=true`、`panelTitle=播放列表`、`treeRootCount=1`、`treeRowCount=13`、`count=12`、当前 `01-日落山景.png`（1280×720），自动退出无残留进程。

---

## 2. 开发模式构建与运行

环境：Windows 10/11 x64、Rust 工具链（cargo ≥ 1.80）、WebView2 Runtime、Node.js ≥ 18（仅测试/基准脚本需要）。

```bash
cd potplayer-image-viewer-tauri
export CARGO_TARGET_DIR='C:\cargo-target\pot-tauri'   # 可选：较短的构建目录，避免 Windows 260 字符链接路径限制
cargo build --manifest-path src-tauri/Cargo.toml --release
# 产物：$CARGO_TARGET_DIR/release/pot-image-viewer.exe（或 src-tauri/target/release/）
./dist/PotImageViewer-Portable-2.0.0.exe "D:\pics\photo.png"
./dist/PotImageViewer-Portable-2.0.0.exe "D:\pics"
```

环境变量 `POT_HIDE_WINDOW=1` 可让窗口保持隐藏（自动化/基准用）；`POT_USER_DATA=<目录>` 可覆盖设置目录；`POT_SMOKE_EXIT_MS`/`POT_SMOKE_FILE`/`POT_SMOKE_SHOT` 为隐藏窗口冒烟自退；`POT_STARTUP_OUT` 写出“界面就绪”探针；`POT_SELFTEST_OUT`/`POT_SELFTEST_CONFIG` 与 `POT_PERF_OUT`/`POT_PERF_CONFIG` 为隐藏端到端/性能基准入口；`POT_DEBUG_LOG=<文件>` 输出 Rust 侧阶段日志。

---

## 3. 功能清单

| 分类 | 能力 |
| --- | --- |
| 打开 | 打开单张图片 / 打开文件夹（菜单、空状态按钮、`Ctrl+O` / `Ctrl+Shift+O`）；文件/文件夹**拖进窗口**；**命令行传路径** |
| 格式 | jpg / jpeg / jpe / jfif / png / gif / bmp / webp / svg / avif / ico（WebView2 解码；样张实测 png、bmp、svg、gif、jpg、webp） |
| 切换 | 上一张/下一张（按钮、`←`/`→`、`PgUp`/`PgDn`，首尾循环）、`Home`/`End`、点击播放列表项、点击/拖动进度条跳转；相邻图片空闲预取 |
| 缩放 | 滚轮**以光标为锚点**缩放（2%–6400%）、`+`/`-`、按钮、适应窗口（`0`）、实际大小 100%（`1`）、实时比例显示；窗口变化自动重新适应 |
| 平移 | 放大后按住左键拖动平移，带边界夹取 |
| 旋转 | 向左/向右旋转 90°（`Shift+R` / `R`），适应窗口按旋转后有效尺寸计算 |
| 全屏 | `F11`、双击画面、底部按钮；`Esc` 退出；全屏时隐藏标题栏与侧栏 |
| 缩略图网格 | `G` 或按钮切换；**虚拟滚动**，缩略图后台并发队列 + LRU 缓存；方向键选择、`Enter` 打开、点击回到单图；损坏图显示“无法预览” |
| 幻灯片 | 空格/按钮播放与暂停；间隔 2/3/4/5 秒；循环；进度条融合序号与间隔进度；暂停后从剩余时间继续；进入网格自动暂停 |
| 文件操作 | `Delete` 删除当前图片：先确认弹窗，再移入 Windows 回收站（可从回收站还原）；`F2` 重命名（校验非法字符/保留名/扩展名/重名，成功后自然排序并保持当前项） |
| 播放列表面板 | PotPlayer 风格面板：标题「播放列表」+ 关闭按钮、**无专辑标签页**、底部「添加 / 删除 / 排序」+ 搜索框；**资源管理器树形目录 + 图片**（子目录在前、懒加载、三角展开/折叠、黄色文件夹图标 + 图片图标、当前图片高亮并自动展开定位、**虚拟滚动** 1200 张只渲染 ~29 行）；`Ctrl+B` 显示/隐藏（详见 §4.5） |
| 记忆 | 窗口大小/位置/最大化、上次目录与文件、幻灯片间隔、侧栏开关、滚轮模式、排序模式、树根目录、隐藏目录（`%APPDATA%\PotImageViewer\settings.json`） |
| 其他 | 窗口置顶（`Ctrl+T`）、在资源管理器中显示（`Ctrl+E`）、快捷键说明（`F1`）、关于对话框、自然排序、损坏图片错误占位、空文件夹提示、Toast 提示、中文错误提示 |

---

## 4. 快捷键

| 按键 | 功能 |
| --- | --- |
| `←` / `→`，`PgUp` / `PgDn` | 上一张 / 下一张（循环） |
| `Home` / `End` | 第一张 / 最后一张 |
| `空格` | 幻灯片 播放 / 暂停 |
| 滚轮 | 缩放（以光标为中心）；可在「视图 → 滚轮翻页」切换为滚轮翻页 |
| `Shift + 滚轮` | 翻页（滚轮模式为翻页时则为缩放） |
| 点击 / 拖动进度条 | 跳转到对应图片 |
| `+` / `-` 或 `=` / `_` | 放大 / 缩小 |
| `0` | 适应窗口 |
| `1` | 实际大小 100% |
| 放大后按住左键拖动 | 平移图片 |
| `R` / `Shift+R` | 向右 / 向左旋转 90° |
| `F11` 或 **双击画面** | 进入 / 退出全屏（`Esc` 也可退出全屏） |
| `G` | 切换缩略图网格 / 单图视图 |
| 网格中 `←↑→↓` / `Enter` / `Esc` | 移动选择 / 打开选中缩略图 / 返回单图 |
| `Ctrl+B` | 显示 / 隐藏播放列表侧栏 |
| `Ctrl+F` | 聚焦播放列表搜索框（输入即过滤；Enter 打开首个匹配图片；Esc 清空/失焦） |
| `Ctrl+T` | 窗口置顶开关 |
| `Ctrl+O` / `Ctrl+Shift+O` | 打开图片 / 打开文件夹 |
| `F2` | 重命名当前图片 |
| `Delete` | 将当前图片移到回收站（先确认） |
| `Ctrl+E` | 在资源管理器中显示当前图片 |
| `F1` 或 `H` | 快捷键说明 |
| `Esc` | 关闭菜单 / 退出网格 / 退出全屏 / 关闭弹窗 |

---

## 4.5 播放列表面板：PotPlayer 风格 + 资源管理器树（目录 + 图片）

参考图见 [`docs/potplayer-playlist-reference.png`](docs/potplayer-playlist-reference.png)（标题「播放列表」+ 关闭按钮、深灰底细分隔线、底部「添加 / 删除 / 排序」+ 搜索框；**不显示专辑标签页**）。

- **树根 = 目录**：打开文件夹 / 命令行传路径 / 拖入 / 启动恢复时自动加入并展开；底部「添加」选择任意目录加入为根（位于已有根内部则沿路径展开定位，不重复添加）。
- **目录节点**（黄色文件夹图标 + 左侧三角箭头）：箭头 = 仅展开/折叠（首次展开懒加载子目录与图片）；点击名称/行 = 进入该目录并展开；再次点击当前目录行 = 折叠/展开。子目录排在图片之前；空文件夹显示“（空文件夹）”；无权限目录显示“无法读取：…”。
- **图片节点**（图片小图标）：点击即切换查看；当前图片浅色高亮条，自动展开所在目录并滚动到可见（保持虚拟滚动）。
- **底部工具条**：**添加**（目录选择框加入树）；**删除**（把选中目录从树中移除，**不删磁盘文件**，记入 `hiddenFolders`；当前目录被移除时回退到父目录或下一个根）；**排序**（循环 名称↑ / 名称↓ / 时间新→旧 / 时间旧→新，树与当前图片列表同步，保持当前图片）；**搜索**（输入即过滤目录与图片，匹配目录自动展开、未展开子目录按需自动补全，Enter 打开首个匹配，Esc 清空）。
- **持久化**：`treeRoots`、`hiddenFolders`、`sortMode` 写入 `settings.json`。
- **长列表滚动定位**：当前行行号按当前索引动态查表；列表重建（排序/展开折叠/改名/删除）保留滚动位置；端到端 `long_list_scroll` 与基准 `long_list_scroll_anchor` 回归覆盖。

---

## 5. 性能与稳定性（v2.0.0 Tauri 2）

完整对照表与口径说明见 [`docs/perf-report.md`](docs/perf-report.md)。

| 指标 | v1.3.0 Electron | v2.0.0 Tauri 2 |
| --- | ---: | ---: |
| 便携 exe 体积 | 117.48 MB | **3.63 MB** |
| 便携 exe 启动到界面可交互（5 次中位） | 二次 1015ms / 首次 3407ms | **784ms** |
| 打开 1200 张目录（3 次中位） | 18ms | **11ms** |
| 顺序切换（ms/张） | 6.44 | **5.71** |
| 随机切换（ms/张） | 8.29 | **7.20** |
| 8000×6000 首次内容 / 温缓存 | 34.7 / 19.8ms | **23.7 / 11.1ms** |
| 大网格渲染 | 6.6ms | **4.1ms** |
| 宿主进程工作集（压测后） | 404.7–1346.8MB | **72.3MB** |
| 整棵进程树工作集（空闲） | ~380MB | ~470MB（宿主 70.7 + WebView2 ~400） |

**未达目标（如实说明）**：① 启动 784ms 未达 ≤300ms，WebView2 环境与窗口创建占 610–670ms；② 整树内存未下降，WebView2 多进程合计高于 Electron 空闲态；③ 缩略图首屏就绪 206ms 慢于 Electron 的 120ms。

Rust 后端要点：`list_folder` 分批并行 stat（每批 64）+ 目录 mtime 键 LRU 缓存（48 个目录）；`probe_image` 只读文件头 ≤256KB 解析 PNG/JPEG/GIF/BMP/WebP/SVG 尺寸；本地图片 HTTP 服务（127.0.0.1 随机端口 + 会话 token，阻塞 accept）；`trash_image` 在专用 STA 线程初始化 COM 后调用 `SHFileOperationW`（`FOF_ALLOWUNDO`）确保进回收站；`long_path` 对 ≥240 字符路径自动加 `\\?\` 前缀；设置写盘与 Electron 同 schema。

---

## 6. 自测与验证

```bash
npm test               # 前端逻辑单元测试（node --test tests/js/core.test.js）→ 20/20
npm run test:rust      # Rust 单元测试（cargo test --lib）→ 21/21
npm run test:e2e       # 隐藏窗口端到端自测（scripts/run-selftest.js --full）→ 14/14
npm run test:perf      # 隐藏窗口性能基准（scripts/run-perf.js）→ 9/9 检查项
npm run bench:startup  # 启动耗时基准（scripts/bench-startup.js --runs 5）
```

- 端到端 14 步：`app_ready`、`open_folder`、`all_formats_load`、`navigation`、`zoom_pan_rotate`、`tree_panel`、`long_list_scroll`（150 张点第 90 张、End/Home 不跳顶、选中行可见）、`grid_view`、`slideshow`、`rename_delete`（重命名校验与写盘、删除确认/取消/回收站）、`robustness`（损坏图错误态、不存在目录提示、273 字符长路径、并发打开后发起者胜出）、`menus_dialogs`、`settings_persistence`、`cleanup`。报告写入 `docs/selftest-report.json`。
- **静默测试约定**：窗口创建为 `visible:false`，测试/基准再加 `POT_HIDE_WINDOW=1`，脚本不调用 show/focus/maximize/全屏/置顶，不移动鼠标不模拟全局键盘；冒烟用 `POT_SMOKE_EXIT_MS` 自动退出。全屏、置顶、桌面截图等会干扰用户的操作不纳入自动 e2e。
- 测试数据由 `scripts/fixtures.js` 生成（`test/.data/`，已 gitignore）：12 张多格式样张、损坏目录（垃圾字节/零字节/截断 PNG）、273 字符中文长路径、目录树样例、150 张长列表、删除用例、1200 张小图、8000×6000 等大图。

---

## 7. 项目结构

```
potplayer-image-viewer-tauri/
├─ frontend/                 # 与 Electron 版同源的渲染层（纯静态，被打包进 exe）
│  ├─ index.html / styles.css
│  ├─ core.js                # 纯逻辑（自然排序/缩放/虚拟窗口/滚动定位/排序模式）
│  ├─ bridge.js              # window.potApi → Tauri invoke / 窗口 API / 本地图片 HTTP 地址
│  ├─ app.js                 # 主界面逻辑（单图/网格/树形播放列表/幻灯片/重命名/删除…）
│  ├─ selftest.js / perf.js  # 隐藏窗口 e2e 与性能基准
├─ src-tauri/
│  ├─ Cargo.toml / build.rs / tauri.conf.json
│  ├─ capabilities/default.json
│  ├─ icons/icon.ico
│  └─ src/
│     ├─ main.rs             # 入口（release 隐藏控制台）
│     ├─ lib.rs              # Tauri 命令、AppState、启动/冒烟/selftest/perf 流程
│     ├─ natural.rs          # 自然排序、排序模式、文件名合法性、图片扩展名
│     ├─ fs_ops.rs           # 目录列表（并行 stat + 缓存）、重命名、回收站、长路径
│     ├─ image_meta.rs       # 只读文件头的尺寸解析
│     ├─ imgserver.rs        # 127.0.0.1 本地图片 HTTP 服务（token）
│     ├─ settings.rs         # settings.json（与 Electron 同 schema）
│     ├─ pick.rs             # 文件/文件夹选择对话框（PowerShell WinForms）
│     └─ capture.rs          # 隐藏窗口截图（PrintWindow → BMP → PNG）
├─ scripts/                  # fixtures / run-selftest / run-perf / bench-startup / build-portable
├─ tests/js/core.test.js     # 前端逻辑单元测试
├─ docs/                     # perf-report.md、perf-tauri.json、startup-*.json、selftest-report.json、packaged-smoke.json、截图
├─ dist/                     # 便携 exe（gitignore）
├─ package.json / LICENSE / README.md
```

---

## 8. 已知限制

- 启动受 WebView2 初始化制约（~610–670ms），未达 ≤300ms 目标；整树内存未下降。
- 未实现“二次启动单实例转发”：重复启动会打开新窗口。
- 拖入文件依赖 WebView2 拖放事件，未纳入自动化 e2e；全屏/置顶不纳入静默自动化。
- 回收站删除依赖 `SHFileOperationW`：>260 字符超长路径在系统 API 限制下可能失败并提示；普通路径正常。
- exe 未签名，首次运行 SmartScreen 可能提示“未知发布者”，选择“仍要运行”即可。
- 文件/文件夹选择对话框调用系统 PowerShell WinForms，非原生 IFileDialog；取消返回 null。

---

## 9. 测试辅助环境变量（可选）

| 变量 | 作用 |
| --- | --- |
| `POT_HIDE_WINDOW=1` | 启动后不显示窗口（自动化/基准/后台） |
| `POT_USER_DATA=<dir>` | 覆盖设置目录（默认 `%APPDATA%\PotImageViewer`） |
| `POT_SMOKE_EXIT_MS` / `POT_SMOKE_FILE` / `POT_SMOKE_SHOT` | 等待界面就绪后延时输出快照 JSON（并可选截图）后退出 |
| `POT_STARTUP_OUT=<file>` | 界面就绪时写出 `{elapsedMs,...}` 并退出（启动基准） |
| `POT_SELFTEST_OUT` / `POT_SELFTEST_CONFIG` | 隐藏窗口端到端自测入口与配置 |
| `POT_PERF_OUT` / `POT_PERF_CONFIG` / `POT_PERF_LABEL` | 隐藏窗口性能基准入口与配置 |
| `POT_DEBUG_LOG=<file>` | Rust 侧阶段日志（启动各阶段耗时等） |

---

## 10. 开源协议

MIT，见 [`LICENSE`](LICENSE)。Copyright (c) 2026 Mazzzor
