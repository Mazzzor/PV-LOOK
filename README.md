# Pot 看图 v1.2.0 —— 仿 PotPlayer 布局的 Windows 图片查看器（Electron · 性能优化版 + 资源管理器播放列表面板 + 免安装便携版）

深色主题、PotPlayer 风格布局（顶部标题/菜单栏 + 中间黑底画面区 + 右侧播放列表面板 + 底部控制条/进度条 + 状态栏）的本地图片查看器。
零运行时第三方依赖，仅用 Electron 内置能力（`contextIsolation` + 同源自定义协议 + 预加载桥），核心逻辑拆成可单测的纯函数模块。

**v1.2.0 更新（右侧播放列表面板改版）**：
- 面板外观仿 PotPlayer 播放列表面板：顶部「播放列表」标题 + 关闭按钮；**无专辑标签页**；中部列表；底部工具条「添加」「删除」「排序」+ 搜索框（见 §4.5）。
- 列表改为**资源管理器树形目录 + 图片**：以目录为根（打开文件夹 / 底部「添加」加入），目录节点可展开/折叠（三角箭头，子目录懒加载），目录下直接列出图片；黄色文件夹图标 + 彩色图片小图标；点击图片即切换查看，当前图片高亮并自动展开所在目录、滚动到可见（保持虚拟滚动：1200 张只渲染 ~29 行）。
- 工具条：**添加**选择目录加入树；**删除**从列表移除选中目录（根或子目录，不删磁盘文件）；**排序**循环 名称↑ / 名称↓ / 时间新→旧 / 时间旧→新（树与当前目录图片列表同步排序，保持当前图片）；**搜索**输入即过滤目录与图片（匹配目录自动展开、未展开子目录按需自动补全，Enter 打开首个匹配图片，Esc 清空）；树根/隐藏目录/排序模式持久化。
- 全部旧功能（单图/网格、幻灯片、缩放平移旋转全屏、重命名/移回收站、快捷键、性能优化）回归通过；**新便携版**：`PotImageViewer-Portable-1.2.0.exe`（90.40 MB / 94,795,765 字节）作为 GitHub Release 附件发布；旧版 1.1.0 exe 保留本地。

**v1.1.0 更新**：
- 性能大升级：播放列表 / 缩略图网格虚拟滚动、缩略图并发队列 + LRU 缓存、原图 Blob LRU + 相邻预取 + 过期取消、大图头解析 + 渐进预览、全部 `objectURL` 回收；基准实测见 [`docs/perf-report.md`](docs/perf-report.md)。
- 稳定性加固：并发打开目录竞态、删除/重命名竞态、损坏/零字节/截断/超大图隔离、超长中文路径（>260 字符）、中文错误提示、目录/缩略图缓存上限与淘汰。

![单图视图](docs/screenshot-main.png)

![缩略图网格](docs/screenshot-grid.png)

---

## 1. 免安装便携版（推荐直接使用）

**文件**：`PotImageViewer-Portable-1.2.0.exe`（单文件，NSIS 自解压，electron-builder 26.18.0 `portable` 目标，Electron 40.10.2 x64，应用代码打入 `resources/app.asar`；**94,795,765 字节 = 90.40 MB**）。exe 不纳入 git 版本库，随 GitHub Release 附件分发（sha256 见 Release 说明与 `docs/packaged-smoke.json`）；仓库本地构建产物位于 `dist/`（已 gitignore）。

- **双击即可运行**：首次启动会把程序自解压到系统临时目录再运行（约几秒，之后同一版本启动更快），不写安装目录、不写注册表，不请求管理员权限（`requestExecutionLevel: user`）。
- **用户数据保存在用户目录**：`%APPDATA%\PotImageViewer\`（`settings.json` 保存窗口大小/位置、上次打开的目录与文件、幻灯片间隔、侧栏开关、排序模式、树根目录 `treeRoots`、隐藏目录 `hiddenFolders` 等；Chromium 缓存也在该目录）。程序目录外不留其他文件。
- **命令行传路径同样可用**：
  ```bat
  PotImageViewer-Portable-1.2.0.exe "D:\pics\photo.png"
  PotImageViewer-Portable-1.2.0.exe "D:\pics"
  ```
  也支持把文件/文件夹拖进窗口；无参数启动会恢复上次打开的目录与文件。
- **重新打包**：
  ```bash
  npm install
  npm run pack:portable     # electron-builder --win portable --x64 → dist/PotImageViewer-Portable-<version>.exe
  ```
  构建时 electron-builder 会从镜像下载 NSIS / 7zip 构建工具（本机已配置 `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` 环境变量；无网络时需提前准备缓存）。
- **打包后实测**（详见 `docs/packaged-smoke.json`、截图 `docs/screenshot-packaged.png`）：v1.2.0 用内置 `POT_SMOKE_EXIT_MS` 自退冒烟运行两次——① 传单张图片参数 + 独立 userData：`packaged=true`、版本 1.2.0、`panelTitle=播放列表`、`treeRootCount=1`、`treeRowCount=13`（根目录行 + 12 张图片行）、定位到该图（12 张中第 2 张，720×1080，适应 66%）、界面渲染正常（截图可见树形目录面板）、写入 `settings.json`；② 不设 userData、传文件夹参数：设置写入 `%APPDATA%\PotImageViewer\settings.json`（含 treeRoots/sortMode/hiddenFolders），正常打开文件夹第一张。
- 说明：exe 未做代码签名（无证书），首次运行 SmartScreen 可能提示“未知发布者”，选择“仍要运行”即可。

---

## 2. 开发模式安装与启动

环境：Windows 10/11 x64，Node.js ≥ 18（本机实测：Node 26.13.0 / npm 11.20.0 / Electron 40.10.2）

```bash
cd potplayer-image-viewer
npm install        # 安装 Electron 与 electron-builder（postinstall 会确保 Electron 二进制就绪）
npm start          # 启动（自动恢复上次打开的文件夹与窗口位置）
npm start -- "D:\pics\photo.png"    # 打开该图片所在文件夹并定位到它
npm start -- "D:\pics"              # 打开整个文件夹
```

> **关于 Electron 二进制（本机踩坑与兜底）**
> - 本机 npm 11 默认拦截依赖包的 install 脚本（`electron@40.10.2 postinstall` 未自动执行），且 Node 26 下 Electron 自带的 `extract-zip` 解压会不完整。
> - 本项目的 `postinstall` 会运行 `scripts/ensure-electron.js`：先尝试 `electron/install.js`，若 `node_modules/electron/dist/electron.exe` 仍缺失，则自动从本地缓存（`%LOCALAPPDATA%\electron\Cache` 等）的 `electron-v40.10.2-win32-x64.zip` 用系统自带 PowerShell `Expand-Archive` 解压并写入 `path.txt`，无需手工操作。
> - 如果安装后仍提示找不到 electron：执行 `node scripts/ensure-electron.js`；或 `npm install-scripts approve electron` 后重新 `npm install`；完全离线且无缓存时需预先准备 Electron 40.10.2 的 win32-x64 包。

---

## 3. 功能清单

| 分类 | 能力 |
| --- | --- |
| 打开 | 打开单张图片 / 打开文件夹（菜单、空状态按钮、`Ctrl+O` / `Ctrl+Shift+O`）；文件/文件夹**拖进窗口**；**命令行传路径**（含二次启动单实例转发给已开窗口） |
| 格式 | jpg / jpeg / jpe / jfif / png / gif / bmp / webp / svg / avif / ico（Chromium 解码；带样张实测 png、bmp、svg、gif、jpg、webp） |
| 切换 | 上一张/下一张（按钮、`←`/`→`、`PgUp`/`PgDn`，首尾循环）、`Home`/`End` 首尾、点击/双击播放列表项、点击/拖动进度条跳转；相邻图片空闲预取 |
| 缩放 | 滚轮**以光标为锚点**缩放（2%–6400%）、`+`/`-`、按钮放大/缩小、适应窗口（`0`）、实际大小 100%（`1`）、状态栏/控制条实时显示缩放比例；窗口尺寸变化自动重新适应 |
| 平移 | 放大后按住左键拖动平移，带边界夹取（图片不会被拖出视口） |
| 旋转 | 向左/向右旋转 90°（`Shift+R` / `R`），适应窗口时按旋转后的有效尺寸重新计算 |
| 全屏 | `F11`、双击画面、底部按钮；`Esc` 退出；全屏时隐藏标题栏与侧栏 |
| 缩略图网格 | `G` 或按钮切换；**虚拟滚动**（只渲染可视区单元格），缩略图后台并发队列 + LRU 缓存；方向键移动选择、`Enter` 打开、点击缩略图回到单图并定位；当前图片高亮；损坏图显示“无法预览” |
| 幻灯片 | 空格/按钮播放与暂停；间隔 2/3/4/5 秒（下拉框 + 播放菜单）；循环播放；进度条融合“当前序号 + 幻灯片间隔内进度”；暂停后从剩余时间继续；进入网格自动暂停；自动预取下一张 |
| 文件操作 | `Delete` 删除当前图片：**先确认弹窗，再移入 Windows 回收站**（`shell.trashItem`），可从回收站还原；`F2` 重命名（校验非法字符/保留名/扩展名/重名，实时提示，成功后重新自然排序并保持当前项） |
| 播放列表面板 | PotPlayer 风格面板：标题「播放列表」+ 关闭按钮、**无专辑标签页**、底部「添加 / 删除 / 排序」+ 搜索框；**资源管理器树形目录 + 图片**（子目录排在图片前、懒加载、三角展开/折叠、黄色文件夹图标 + 彩色图片图标、当前图片浅色选中条高亮并自动展开定位、**虚拟滚动** 1200 张只渲染 ~29 行）；`Ctrl+B` 显示/隐藏（详见 §4.5） |
| 记忆 | 窗口大小/位置/最大化状态（校验仍在某个显示器可见区域）、上次打开的目录与文件、幻灯片间隔、侧栏开关、滚轮模式、窗口置顶（保存于 `%APPDATA%\PotImageViewer\settings.json`） |
| 其他 | 窗口置顶（`Ctrl+T`）、在资源管理器中显示（`Ctrl+E`）、快捷键说明（`F1`）、关于对话框、自然排序（`img2.png` 排在 `img10.png` 前）、损坏图片错误占位、空文件夹提示、操作 Toast 提示、中文错误提示（无权限/不存在/被占用/路径过长） |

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
| `Ctrl+F` | 聚焦播放列表搜索框（输入即过滤；Enter 打开第一个匹配图片；Esc 清空/失焦） |
| `Ctrl+T` | 窗口置顶开关 |
| `Ctrl+O` / `Ctrl+Shift+O` | 打开图片 / 打开文件夹 |
| `F2` | 重命名当前图片 |
| `Delete` | 将当前图片移到回收站（先确认） |
| `Ctrl+E` | 在资源管理器中显示当前图片 |
| `F1` 或 `H` | 快捷键说明 |
| `Esc` | 关闭菜单 / 退出网格 / 退出全屏 / 关闭弹窗 |

---

## 4.5 播放列表面板：PotPlayer 风格 + 资源管理器树（目录 + 图片）

参考图见 [`docs/potplayer-playlist-reference.png`](docs/potplayer-playlist-reference.png)（外观对齐：标题「播放列表」+ 关闭按钮、深灰底细分隔线、底部「添加 / 删除 / 排序」+ 搜索框；按最终需求**不显示专辑标签页**）。

### 树的结构
- **树根 = 目录**：打开文件/文件夹（对话框、命令行、拖入、启动恢复）时，该文件夹自动作为根节点加入面板并展开；底部「添加」按钮弹出目录选择框，把任意目录加入为根（若该目录位于已有根内部，则自动沿路径展开定位，不重复添加；已在列表中的目录不会重复）。
- **目录节点**（黄色文件夹图标 + 左侧三角箭头）：三角箭头点击 = 仅**展开/折叠**（首次展开时懒加载子目录与图片，加载期间显示“正在加载…”）；点击**目录名称/行** = 进入该目录（查看器加载该目录的图片并显示第一张）并展开；再次点击**当前目录**行 = 折叠/展开（不重新加载）。子目录排在图片之前；空文件夹展开后显示“（空文件夹）”；无权限/不存在的目录显示“无法读取：…”。
- **图片行**（彩色图片小图标）：点击即切换查看该图片；若图片属于其他目录，会先进入其所在目录再定位到该图片（并自动展开该目录）。当前正在查看的图片行以**浅色选中条 + 主题色左边条**高亮，并自动展开其所在目录、滚动到可见；用键盘（←/→/PgUp/PgDn/Home/End）、幻灯片、网格、进度条切换图片时，树中高亮同步跟随。
- 树与“当前目录的图片列表”保持一致：当前目录下的图片行携带 `data-index`，键盘切换、幻灯片、缩略图网格、状态栏“序号/总数”、重命名、删除（移入回收站）都针对当前目录；重命名/删除后树中对应行的名称与顺序即时同步。
- 列表为**虚拟滚动**（行高 28px，只渲染可视区 ±6 行）：1200 张图片的目录只渲染约 29 行 DOM；所有目录节点的数据缓存与可见行渲染都很轻量，性能基准无回退。

### 底部工具条
| 控件 | 行为 |
| --- | --- |
| **添加** | 弹出目录选择框，把所选目录加入目录树（已存在则提示“已在播放列表中”；查看区为空时顺带打开该目录） |
| **删除** | 把**选中的目录**从列表移除（**不删除磁盘文件**）：选中根目录 → 移除该根；选中子目录 → 从树中隐藏该子目录（记录在 `hiddenFolders`，重新「添加」该目录或重启后仍隐藏；删除其根即彻底清除关联）。若当前查看的图片位于被移除的目录内：回退到其父目录（若仍在树中），否则回退到剩余的第一个根；若列表已空则清空查看区并提示。未选中任何节点时默认作用于当前目录。 |
| **排序** | 点击循环切换：**名称 ↑**（自然排序，默认）→ **名称 ↓** → **时间（新→旧）** → **时间（旧→新）** → 回到名称 ↑。同时作用于树中每层的子目录/图片、根的顺序以及当前目录的图片列表（键盘切换/幻灯片/网格顺序一致），排序后保持当前查看的图片不变。按钮高亮表示非默认排序，悬停提示当前模式。 |
| **搜索** | 输入即过滤（大小写不敏感的子串匹配）：只显示名称匹配的图片及其祖先目录，匹配目录自动展开；未展开的子目录会在后台按需补全数据（顺序加载，单次最多自动加载 80 个目录）以便搜到深层图片；无匹配显示“没有匹配的目录或图片”。`Enter` 打开第一个匹配图片，`Esc` 清空（再按失焦），`Ctrl+F` 聚焦搜索框。清空后恢复原树展开状态。 |

### 持久化
`settings.json` 的 `prefs` 新增 `treeRoots`（树根目录列表，≤50）、`hiddenFolders`（被移除的子目录，≤500）、`sortMode`（排序模式）；重启后恢复树根并默认展开根节点（已不存在的根自动剔除），子目录折叠状态不持久化（默认折叠，首次展开懒加载）。

---

## 5. 性能与稳定性（v1.1.0 ~ v1.2.0）

完整对比见 [`docs/perf-report.md`](docs/perf-report.md)（原始数据 `docs/perf-baseline.json` / `docs/perf-after.json`）。

### 5.1 落地优化

| 方向 | 实现 |
| --- | --- |
| 大图流畅 | `src/image-meta.js` 读文件头拿尺寸（PNG/JPEG/GIF/BMP/WebP/SVG）；>2000 万像素或 >8MB 判定大图；大图回看命中 Blob 缓存时先用 1600px 低清预览（`createImageBitmap` 后台线程缩放 + OffscreenCanvas 编码）占位再换原图，已有缩略图直接占位零解码；首次打开走协议直连（不额外拷贝 Blob），后台预热缓存；缩放/平移全程 CSS transform |
| 不经过 base64 | 图片一律用同源自定义协议 `pot://app/__img?...` 或 `Blob` 的 `objectURL` 显示，无 data URL / base64 拷贝 |
| 解码并发限制 | 缩略图解码并发上限 4（队列 + 离屏取消）；原图同一时刻只加载当前一张（token 失效过期请求） |
| 大目录 / 大网格 | 播放列表目录树虚拟滚动（可视区 ±6 行、行高 28px、事件委托、图标模板克隆；1200 张图片的根只渲染 ~29 行），子目录懒加载且节点数据按目录缓存；网格虚拟滚动（按容器宽度算列，可视区 ±2 行，增量增删单元格） |
| 缩略图队列 + 缓存 | `fetch → createImageBitmap(resize 320) → OffscreenCanvas(webp/jpeg)`（SVG 走 `<img>`+Canvas 回退）→ blob URL；LRU 上限 48MB / 400 条，淘汰即 `revokeObjectURL`；滚出视口的任务自动取消 |
| 快速切换 | 原图 Blob LRU（160MB / 16 条，单张 >48MB 不缓存），命中 `objectURL` 免磁盘 IO；切换后 140ms 空闲预取相邻 1–2 张（只取字节不解码，>24MB 跳过）；加载 token 递增，过期响应/预览解码一律丢弃 |
| 内存与泄漏 | 显示用 `objectURL`、预览 `objectURL`、缩略图 `objectURL` 全部在替换/淘汰/切换文件夹/删除重命名时 `revokeObjectURL`；切换文件夹清空缩略图缓存；缓存全部有上限；空目录/切网格/暂停时清理幻灯片计时器与 rAF |
| 稳定健壮 | `openFolder` 请求序号防竞态（以后一次为准）；删除/重命名按路径定位并处理“非当前图被删 / 已不存在 ENOENT”；错误码中文化；Windows ≥240 字符路径自动 `\\?\` 前缀（用户文件路径；asar 资源除外）；损坏图/0 字节/截断/超大图不阻塞切换；缩略图失败只标单格 |

### 5.2 关键实测数字（优化前 → 优化后，同机同数据同脚本）

| 指标 | 优化前 | 优化后（v1.2.0） |
| --- | ---: | ---: |
| 打开 1200 张目录（3 次中位数） | 406 ms | **132 ms** |
| 打开目录后 DOM 节点数 | 4961 | **431** |
| 播放列表 DOM 行数（根行 + 可视图片行） | 1200 | **29** |
| 顺序切换 60 张平均（3 次中位数） | 17.93 ms | **8.14 ms** |
| 随机切换 40 张平均 / 最差（3 次中位数） | 20.65 / 68.5 ms | **8.15 / 35.5 ms** |
| 大网格首次渲染 | 71.4 ms | **4.5 ms** |
| 大网格首屏 12 张缩略图就绪 | 902 ms | **118 ms** |
| 大网格 DOM 单元格（初始/最大） | 1200 / 1200 | **30 / 45** |
| 大网格滚动一屏渲染（扣除测量等待） | 943 ms | **4.4 ms** |
| 内存压力：每轮 80 次快速切换（第 1/2/3 轮） | 79.1 / 79.2 / 80.3 s | **0.64 / 0.70 / 0.65 s** |
| 8000×6000 首次打开 | 20.2 ms | 31.1 ms（同协议直连路径，受环境负载波动） |
| 8000×6000 回看（温缓存） | 22.6 ms | **14.9 ms** |
| 3 轮压力 JS 堆增长 / 工作集增长 | +0.03 / +48.8 MB | +0.07 / +25.3 MB（受控） |
| 稳定性检查通过 | 6 / 9 | **11 / 11** |

（打开目录 / 顺序切换 / 随机切换为 3 次运行中位数，其余为单次实测；机器同时运行其他程序时绝对值有波动，完整表格、缓存统计与复现步骤见 `docs/perf-report.md`。v1.2.0 把播放列表升级为目录树后性能与 v1.1.0 持平：打开 1200 张目录仍 ~132ms、切换 ~8ms/张。）

### 5.3 复现基准

```bash
npm run perf:gen       # 生成测试数据到 test/.perf-data（1200 张小图 + 8000x6000 等大图 + 损坏/长路径/空目录，约 3.5s）
npm run perf:run       # 跑当前代码基准 → docs/perf-latest.json（约 24s；全部检查通过退出码 0）
npm run perf:compare   # 用 docs/perf-baseline.json 与 docs/perf-after.json 生成 docs/perf-report.md
```

`docs/perf-baseline.json` 由优化前代码冻结副本（`test/.baseline-app`，同一 `scripts/perf-runner.js`）运行同一套数据得到。

---

## 6. 自测与验证

```bash
npm run samples     # 重新生成样张（PNG/BMP/SVG/GIF/JPG/WebP + 损坏图 + icon.png/icon.ico）
npm test            # 34 个单元 / 集成用例（node:test）
npm run test:e2e    # Electron 端到端自测（真实渲染进程，18 个步骤）
npm run test:perf   # 性能 / 稳定性基准（11 项检查，同时产出 docs/perf-latest.json）
npm run test:all    # 单元 + 端到端
```

- **单元 / 集成（34 项）**：core（自然排序、旋转/适应/光标锚点缩放/平移边界、翻页、进度、重命名校验、渐进预览判定、虚拟滚动窗口计算与滚动定位、**排序模式循环/名称与时间比较/搜索名称匹配**）；file-service（目录过滤排序、路径解析、重命名、删除注入回收站与错误码、中文错误翻译、长路径前缀、probeImage、**listImages/listChildren 同时返回图片与子目录（隐藏目录与系统目录跳过）**）；image-meta（各格式头解析、损坏/截断/不存在返回 null）。
- **端到端（18 步）**：就绪空状态 → 打开目录（12 样张顺序/状态栏/适应缩放/树根行+12 图片行）→ 12 张样张逐张加载 → 命令/键盘切换循环 → 缩放/滚轮/Shift+滚轮翻页/拖动平移夹取/快捷键 → 旋转 → **树形播放列表面板（新）**：面板标题/工具条「添加/删除/排序」/搜索框/无专辑标签、根目录黄色文件夹图标+三角箭头+图片图标、目录排在图片前、三角展开懒加载、点击目录内图片进入并定位高亮、键盘切换高亮跟随、点击目录行进入/折叠/展开、折叠当前目录后切换图片自动展开定位、搜索过滤（含未展开子目录自动补全、无匹配提示、清空恢复）、排序四模式循环（树与当前目录同步且保持当前图）、删除按钮移除子目录后回退父目录、移除根后回退剩余根（磁盘文件保留）、添加/重复添加、Ctrl+F 聚焦搜索框 → 网格（缩略图全部由 Blob URL 加载，统一 ≤320×480，方向键+Enter、点击打开）→ 侧栏显隐自动重新适应 → 幻灯片全流程 → 重命名（非法校验/改回/重排，树同步）→ 删除（取消/确认移回收站/删空，树同步）→ 损坏/空目录/不存在/非图片/按文件定位 → **稳定性与缓存**（并发 openFolder 后发起者胜出、损坏图片后仍可切正常图、273 字符长路径打开、缓存上限）→ 菜单/弹窗/置顶 → 全屏（双击/Esc/F11）→ 设置持久化（含 sortMode/treeRoots/hiddenFolders）→ 自动截图 `docs/screenshot-main.png` / `screenshot-grid.png`（报告 `docs/selftest-report.json`）。
- **最近一次结果**：单元 34/34；端到端 18/18，渲染进程 0 console error；性能基准 11/11 检查通过（console error 0）；`npm start` 冒烟通过；打包后的便携 exe v1.2.0 冒烟通过（见 §1、`docs/packaged-smoke.json`）。

---

## 7. 项目结构

```
potplayer-image-viewer/
├── main.js                    # 主进程：窗口/标题栏覆盖、自定义协议 pot://app（静态资源 + 同源图片入口 __img）、IPC、单实例与命令行路径、设置持久化、--selftest / --perf / POT_SMOKE_* 入口
├── preload.js                 # contextBridge 暴露 potApi（文件对话框、目录列表、probeImage、重命名/回收站、webUtils.getPathForFile、fileUrl、全屏/置顶/偏好）
├── src/
│   ├── core.js                # 纯逻辑（UMD）：格式判断、自然排序、旋转/有效尺寸、fitScale、panLimit/clampPan、zoomAt、翻页、进度、重命名校验、渐进预览判定、虚拟窗口/滚动定位、排序模式（名称/时间）、搜索名称匹配
│   ├── file-service.js        # 主进程文件服务：listFolder / listImages / listChildren（图片 + 子目录）/ resolveOpenPath / renameImage / deleteImage / probeImage / toLongPath / describeFsError
│   └── image-meta.js          # 图片文件头解析（PNG/JPEG/GIF/BMP/WebP/SVG 宽高）
├── renderer/
│   ├── index.html             # 界面骨架 + 严格 CSP（同源 + blob:）
│   ├── styles.css             # 深色主题（仿 PotPlayer 配色）
│   ├── app.js                 # 渲染进程：播放列表目录树（懒加载/展开折叠/搜索/排序/添加删除/虚拟滚动）、网格、缩略图队列+LRU、原图 Blob LRU+预取、渐进预览、加载流水线、幻灯片、弹窗、快捷键、测试钩子 window.__pot
│   ├── icon.png / icon.ico    # 应用图标（样张脚本生成，ico 内嵌 256 PNG 供打包）
├── scripts/
│   ├── png-lib.js / generate-samples.js   # 零依赖 PNG/BMP 编码与样张生成
│   ├── ensure-electron.js                 # postinstall：确保 Electron 二进制就绪
│   ├── selftest-runner.js                 # --selftest 端到端自测
│   ├── generate-perf-data.js              # 性能数据集（1200 小图 / 大图 / 损坏 / 长路径 / 空目录）
│   ├── perf-runner.js                     # --perf 性能与稳定性基准
│   └── perf-compare.js                    # baseline/after 对比 → docs/perf-report.md
├── sample-images/ + sample-images-corrupt/# 演示样张与损坏图
├── test/                      # core / file-service / image-meta 单测（.perf-data、.baseline-app 为生成物/冻结副本，已 gitignore）
├── docs/                      # 自测报告、性能报告与 JSON、截图（含打包版截图）
└── LICENSE                  # MIT License（© 2026 Mazzzor）
（dist/ 为本地构建产物，已 gitignore；便携版 exe v1.2.0 90.40 MB / 94,795,765 字节见 GitHub Release）
```

### 设计要点

- **安全**：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、严格 CSP（`img-src 'self' blob:`、`connect-src 'self'`）；渲染进程不直接碰 Node，文件操作经 `ipcRenderer.invoke` 进入主进程白名单校验；图片入口 `pot://app/__img` 只允许图片扩展名且与页面同源。
- **状态与缩放模型**：`scale` + `pan` + `rotation`；`fit` 模式下尺寸变化/旋转自动重算，`manual` 模式按 `panLimit` 夹取；缩放锚点公式 `newPan = cursor - (cursor - pan) * (newScale / scale)`。
- **加载流水线**：头解析定尺寸 → 大图走协议直连 / 中小图走 Blob LRU → 大图命中缓存或已有缩略图时先出低清预览 → 原图 `load` 后 `applyFit` 并结算；token 保证过期请求不生效。
- **幻灯片**：`setTimeout` 推进 + `requestAnimationFrame` 平滑进度；暂停按 deadline 结算 `elapsedMs`，继续只等剩余时间。
- **基准可复现**：数据生成、运行、对比三段脚本化；`docs/perf-*.json` 记录环境与每项指标。

---

## 8. 已知限制

- **便携版**：首次启动需自解压（数秒，视磁盘/杀毒软件而定）；exe 未签名，SmartScreen 可能提示未知发布者；打包产物仅面向 Windows x64；每次启动的临时解压目录由 NSIS 管理（退出后由系统清理）。
- **播放列表目录树**：只列出常规子目录（跳过以 `.` 开头的隐藏目录、`$RECYCLE.BIN`、`System Volume Information` 与符号链接目录以避免循环）；搜索自动补全只针对树中已出现的子目录（每次最多 80 个，更深层目录需先展开再搜索）；被「删除」的子目录以路径记录在 `hiddenFolders` 中隐藏（不删磁盘），重新添加其根目录不会自动恢复已隐藏子目录（需在设置文件里删除对应条目或换一个根）；子目录折叠状态不持久化（重启后根展开、子目录折叠）；树的排序时间使用文件/目录的修改时间；点击目录名称会切换“当前目录”（一张图片也没有的目录会显示空状态提示），只想看子目录而不切换查看时请点击三角箭头。
- **大图渐进预览**：当前机器对 8000×6000 PNG 解码极快（约 20–30ms），冷启动时原图往往先于低清预览就绪（预览被取消）；渐进预览在回看/已有缩略图/慢机器场景更有意义。首次打开大图与基线同为协议直连路径，冷启动耗时基本持平。
- **截断 PNG**：Chromium 对头部完好但数据截断的 PNG 会宽容解码出部分画面而不报错，因此“损坏隔离”对乱码与 0 字节文件断言错误占位，对截断文件只保证不崩溃、可继续切换；如需更严格校验需额外 CRC 校验（未做）。
- **拖放进窗口**已实现（`webUtils.getPathForFile`），但脚本无法伪造系统级文件拖放，未纳入自动化端到端，需真机手测。
- 仅面向 Windows（标题栏 `titleBarStyle: 'hidden'` + `titleBarOverlay`；`Alt+F4` 等为 Windows 习惯）；未适配 macOS 菜单栏。
- 未提供 avif / ico 样张，这两种格式依赖 Chromium 内置解码，未实测。
- 重命名仅针对当前图片；不监视外部程序对文件夹的改动（外部新增/删除文件后需重新打开文件夹或重启）。
- 删除仅支持移到回收站（不提供 Shift+Delete 永久删除）；不读取 EXIF 方向信息。
- 网格视图/播放列表虚拟滚动在窗口尺寸变化或侧栏切换时会重新计算布局（重新渲染可见单元格）；极端频繁缩放窗口时可能出现一次重排。
- 全屏时隐藏标题栏与侧栏，底部控制条与状态栏保留。
- 基准在隐藏窗口下测量（rAF 限频 ~1–2fps），缩放/拖动指标只反映主线程成本（<0.1ms/次），不代表可见窗口帧率；数字为单次实测，存在波动（见 `docs/perf-report.md` 第六节）。
- 设置文件位于 `%APPDATA%\PotImageViewer\settings.json`（开发与便携版一致）；测试模式与 `POT_USER_DATA` 指定的目录相互隔离。

---

## 9. 测试辅助环境变量（可选）

| 变量 | 作用 |
| --- | --- |
| `POT_USER_DATA=<dir>` | 使用独立的 userData 目录（不影响真实设置） |
| `POT_SMOKE_EXIT_MS=<ms>` | 启动后等待指定毫秒，输出渲染进程 `SMOKE_SNAPSHOT` 并自动退出（用于真实启动链路 / 打包版冒烟） |
| `POT_SMOKE_FILE=<path>` | 冒烟快照同时写入 JSON 文件（便携版无控制台时使用） |
| `POT_SMOKE_SHOT=<path>` | 冒烟时保存一张窗口截图 PNG |
| `POT_PERF_LABEL=<label>` | 性能基准输出名：`docs/perf-<label>.json`（默认 `latest`） |
| `POT_PERF_GROUPS=a,b` | 只运行性能基准中的指定分组（调试用） |
| `POT_PERF_DIR=<dir>` | 指定性能数据集目录（默认 `test/.perf-data`） |
| `--selftest` / `--perf` | 端到端自测 / 性能基准模式 |

---

## 10. 开源协议

本项目基于 [MIT License](LICENSE) 开源，© 2026 Mazzzor。
