# Pot 看图 v1.3.0 —— 仿 PotPlayer 布局的 Windows 图片查看器（Electron · 资源管理器播放列表面板 · 性能优化 · 免安装便携版）

深色主题、PotPlayer 风格布局（顶部标题/菜单栏 + 中间黑底画面区 + 右侧播放列表面板 + 底部控制条/进度条 + 状态栏）的本地图片查看器。
零运行时第三方依赖，仅用 Electron 内置能力（`contextIsolation` + 同源自定义协议 + 预加载桥），核心逻辑拆成可单测的纯函数模块。

**v1.3.0 更新（长列表滚动修复 + 全面提速）**：
- **修复 Bug**：长列表点第 90 张时播放列表跳回第一张 —— 当前行行号改为按当前索引动态查表（不再用过期的重建缓存），切换/键盘（→ / End / Home）/网格返回后选中行始终在可视区；列表重建（排序/展开折叠/改名/删除）保留滚动位置。新增端到端 `long_list_scroll` 步骤 + 单元测试 + 基准检查项 `long_list_scroll_anchor`（v1.2.0 失败 → v1.3.0 通过）。
- **打开目录大幅提速**：主进程目录列表由 1200 次串行 `stat` 改为分批并行 `stat` + 目录 mtime 缓存（LRU 48 个目录）；渲染进程复用已排序节点数组、虚拟列表重建不再重复排序全部节点。打开 1200 张目录 156→**18ms**（8.7×），目录读取 IPC 371→**4.9ms**（约 76×），子目录懒加载 486→**4.1ms**（约 118×），重复打开（缓存命中）3–7ms。
- **切换图片提速**：小图免等待尺寸探测 IPC、Blob 缓存稳定 objectURL（回看命中已解码缓存）、加载完成立即预取下一张并与切换共用请求、settings 写盘合并延迟、DOM 文本未变不重写。顺序切换 10.02→**6.44ms/张**（1.56×）。
- **启动提速**：`api.init` 与 DOM 初始化并行、历史树根首屏后后台加载、缓存复用；开发模式启动到可交互 517→**397ms**（1.30×）。**便携版 exe 改为带本地缓存的单文件自解压启动器**：首次运行解压到 `%LOCALAPPDATA%\PotImageViewer\app\<版本>-<哈希>`，之后双击直接启动（不再每次自解压约 8.5 秒）→ 二次启动约 **1.0s**（约 9×），首次冷启动约 3.4s。
- 全部测试通过：单元 36/36、端到端 19/19、性能基准 12/12；**新便携版** `PotImageViewer-Portable-1.3.0.exe`（117.48 MB / 123,184,640 字节）随 GitHub Release 附件发布；完整对比见 [`docs/perf-report.md`](docs/perf-report.md)。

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

**文件**：`PotImageViewer-Portable-1.3.0.exe`（单文件，**带本地缓存的自解压便携启动器**：.NET csc 编译，内嵌 zip 应用包；Electron 40.10.2 x64，应用代码打入 `resources/app.asar`，仅保留 zh-CN / en-US 语言包；**123,184,640 字节 = 117.48 MB**，sha256 见 Release 说明与 `docs/packaged-smoke.json`）。exe 不纳入 git 版本库，随 GitHub Release 附件分发；本地构建产物位于 `dist/`（已 gitignore）。

- **双击即可运行**：不写安装目录、不写注册表，不请求管理员权限。
- **首次运行**：把内嵌应用包解压到用户缓存目录 `%LOCALAPPDATA%\PotImageViewer\app\1.3.0-<载荷哈希前 8 位>\`（约 286 MB，一次性，约 2–4 秒）；之后每次双击只需几百毫秒检查缓存并直接启动该目录（旧版每次启动都要自解压约 8.5 秒）。升级到新版本后旧缓存目录在首次启动时自动清理。
- **用户数据保存在用户目录**：`%APPDATA%\PotImageViewer\`（`settings.json` 保存窗口大小/位置、上次打开的目录与文件、幻灯片间隔、侧栏开关、排序模式、树根目录 `treeRoots`、隐藏目录 `hiddenFolders` 等；Chromium 缓存也在该目录）。程序目录外不留其他文件。
- **命令行传路径同样可用**：
  ```bat
  PotImageViewer-Portable-1.3.0.exe "D:\pics\photo.png"
  PotImageViewer-Portable-1.3.0.exe "D:\pics"
  ```
  也支持把文件/文件夹拖进窗口；无参数启动会恢复上次打开的目录与文件。
- **重新打包**：
  ```bash
  npm install
  npm run pack:portable        # 新方式：electron-builder dir + 7za 载荷 + csc 启动器 → dist/PotImageViewer-Portable-<version>.exe
  npm run pack:portable-nsis   # 旧方式（保留）：electron-builder NSIS portable，每次启动重新自解压
  ```
  新方式构建需要本机 .NET Framework 4 `csc.exe`（Windows 自带）与 electron-builder 的 7za 缓存；不需要联网下载 NSIS。
- **打包后实测**（详见 `docs/packaged-smoke.json`、截图 `docs/screenshot-packaged.png`）：v1.3.0 用内置 `POT_SMOKE_EXIT_MS` 自退冒烟运行两次——① 清空缓存后首次运行 + 独立 userData + 传单张图片：`packaged=true`、版本 1.3.0、`panelTitle=播放列表`、`treeRootCount=1`、`treeRowCount=13`（根目录行 + 12 张图片行）、定位到 02-竖图-海报.png（720×1080）、界面渲染正常、自动创建解压缓存目录；② 二次启动（复用缓存）+ 默认用户目录 + 传文件夹：正常打开第一张 1280×720，设置写入 `%APPDATA%\PotImageViewer\settings.json`（含 treeRoots/sortMode/hiddenFolders）。
- **启动耗时实测**（`scripts/bench-startup.js`，隐藏窗口模式，详见 `docs/perf-report.md` §2.4）：同口径 smoke-1500 冒烟墙钟旧版 10757ms → 新版 **2541ms**（4.2×）；二次启动到界面可交互 **1015ms**（旧版估算约 9.2s，约 9×）；清空缓存后首次启动 3407ms。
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

## 5. 性能与稳定性（v1.3.0）

完整对比、目标达成说明与局限见 [`docs/perf-report.md`](docs/perf-report.md)（原始数据 `docs/perf-before.json`（v1.2.0 基线）/ `docs/perf-after.json`（v1.3.0）/ `docs/startup-*.json`（启动基准））。

### 5.1 v1.3.0 落地优化

| 方向 | 实现 |
| --- | --- |
| 长列表滚动（Bug 修复） | 当前行行号按 `state.index` 通过 `dataIndex → flatRowIndex` 映射动态查表（O(1)），不再依赖重建时缓存的旧行号；`resetPlaylistWindow(keepScroll)` 先保存 `scrollTop` 再清空/恢复高度并还原滚动位置；点击/键盘（←→/PgUp/PgDn/Home/End）/幻灯片/网格返回都会把选中行滚入可视区 |
| 打开目录（主进程） | 目录列表由逐文件串行 `await stat` 改为**分批（64）并行 stat**（1200 次 41ms→12–15ms）；**目录列表缓存**（key=绝对路径，命中条件=目录 mtime 未变，LRU 48 个目录；rename/delete/trash 主动失效）；一次 IPC 同时返回图片与子目录 |
| 打开目录（渲染进程） | 树节点与当前目录图片数组复用（`slice`，不再对 1200 项二次排序；name-asc 时主进程已自然排序）；虚拟列表重建只过滤不排序（节点数组在加载/排序/增删时维护有序）；图标 `<template>` 克隆代替逐行 `innerHTML` |
| 切换图片 | <1.5MB 小图不再等待 `probeImage` IPC；Blob LRU 条目自带稳定 `objectURL`（淘汰/清空/失效时才 revoke，回看可命中已解码缓存）；图片 `load` 后立即预取下一张（+1）并与切换共用 inflight 请求（±2/前一张仍在 140ms 空闲后预取）；`settings.json` 写盘 150ms 合并延迟（退出/关闭/显式 flush 立即写）；状态栏/进度条/按钮文本内容未变不写 DOM |
| 启动 | `api.init()` 与 DOM 初始化并行；恢复历史树根先建节点，启动目标目录一次读盘填充，其余根在首屏就绪后后台加载并静默剔除失效根；结合目录缓存启动恢复与树加载合并为一次读取 |
| 便携版 exe 启动 | 旧版 NSIS portable 每次启动都重新自解压约 8.5s；v1.3.0 改为**缓存式单文件自解压启动器**（`scripts/build-portable.js` + `scripts/launcher-template.cs`）：首次解压到 `%LOCALAPPDATA%\PotImageViewer\app\<版本>-<哈希>`，之后直接启动（热启动启动器开销约 0.3s）；打包仅保留 zh-CN/en-US 语言包（应用目录 331→286MB） |
| 尝试并回退 | 图片协议流式 `ReadableStream` 响应：A/B 实测取数耗时无差异（29–36ms 重叠）且复杂度更高，已回退为整文件读取 |
| 其它保留项（v1.1/v1.2） | 播放列表目录树 + 网格虚拟滚动、缩略图并发队列 + LRU、原图 Blob LRU + 相邻预取、大图渐进预览、objectURL 全量回收、并发打开/删除/重命名竞态修复、中文错误提示、>260 字符长路径、损坏文件隔离 |

### 5.2 关键实测数字（同机同数据同脚本；测量时机器有其他程序占用，取多次中位数）

| 指标 | v1.2.0 | v1.3.0 | 变化 |
| --- | ---: | ---: | --- |
| 打开 1200 张目录（3 次中位数） | 156 ms | **18 ms** | 提速 8.7× |
| ↳ 主进程目录列表 IPC `listImages`（5 次中位数） | 371.3 ms | **4.9 ms** | 约 76× |
| ↳ 目录树子目录懒加载 `listChildren`（3 次中位数） | 485.6 ms | **4.1 ms** | 约 118× |
| 目录重复打开（缓存命中） | ~150 ms | **3–7 ms** | 约 25–40× |
| 顺序切换 60 张平均 | 10.02 ms/张 | **6.44 ms/张** | 1.56× |
| 随机切换 40 张平均 | 9.61 ms/张 | **8.29 ms/张** | 1.16× |
| 8000×6000 首次 / 回看 | 38.1 / 16.8 ms | 34.7 / 19.8 ms | ≈ 持平（解码主导） |
| 大网格首次渲染 / 首屏缩略图 | 4.7 / 110.3 ms | 6.6 / 119.8 ms | ≈ 持平（波动内） |
| 开发模式启动到界面可交互（5 次中位数） | 517 ms | **397 ms** | 1.30× |
| 便携版 exe 同口径 smoke-1500 墙钟（中位数） | 10757 ms | **2541 ms** | 4.23× |
| 便携版 exe 二次启动到界面可交互（估算/实测） | ~9257 ms | **1015 ms** | ≈ 9.1× |
| 便携版 exe 清空缓存后首次启动 | 10757 ms | **3407 ms** | 3.16× |
| 内存压力 3 轮总耗时 / 3 轮 JS 堆增长 | 7990 ms / 0.09 MB | 7155 ms / 0.03 MB | 持平/受控 |
| 长列表点第 90 张后 scrollTop（点击前 2304） | 506 ❌ 跳顶 | **2304 ✅ 不动** | 修复 |
| 稳定性/正确性检查通过 | 11 / 12 | **12 / 12** | +1（`long_list_scroll_anchor`） |

**关于“提速百倍”**：仅在目录读取 / 子目录加载这类 I/O 环节达到 75–118×；端到端打开目录 8.7×、便携版启动 1.2–8×、切换 1.2–1.6×。Electron 运行时初始化（约 300–600ms）、图片解码与绘制（约 3–6ms/张）、8000×6000 PNG 解码（约 15–25ms）属于固有下限，业务代码无法把整体端到端提升 100 倍——报告如实列出达成与未达成项。

### 5.3 复现基准

```bash
npm run perf:gen            # 生成测试数据到 test/.perf-data（约 53MB，3.5s 可重建）
npm run perf:run            # 运行当前代码基准 → docs/perf-latest.json（12 项检查，含 long_list_scroll_anchor）
node scripts/bench-startup.js --mode dev --runs 5 --folder sample-images --label dev-after
node scripts/bench-startup.js --mode exe --exe dist/PotImageViewer-Portable-1.3.0.exe --runs 5 --folder sample-images --label exe-after
node scripts/bench-startup.js --mode exe --exe dist/PotImageViewer-Portable-1.2.0.exe --runs 5 --smoke-ms 1500 --label exe-before
npm run perf:compare        # 用 docs/perf-before.json 与 docs/perf-after.json 生成 docs/perf-report.md
```

`docs/perf-before.json` 由 v1.2.0 提交的冻结副本（`git archive HEAD` 到 `test/.v12-app`，仅追加同一 `app:ready` 启动探针）运行同一 `scripts/perf-runner.js` 与同一数据集得到。

---

## 6. 自测与验证

```bash
npm run samples     # 重新生成样张（PNG/BMP/SVG/GIF/JPG/WebP + 损坏图 + icon.png/icon.ico）
npm test            # 36 个单元 / 集成用例（node:test）
npm run test:e2e    # Electron 端到端自测（真实渲染进程，19 个步骤）
npm run test:perf   # 性能 / 稳定性基准（12 项检查，同时产出 docs/perf-latest.json）
npm run test:all    # 单元 + 端到端
```

> **静默测试约定**：自测 / 端到端 / 基准 / 冒烟全程使用隐藏窗口（`show:false`，基准与烟测通过 `POT_HIDE_WINDOW=1`；截图只用 `capturePage()`，不 `show`/`focus`/`maximize`），默认跳过真实全屏与窗口置顶切换（需要完整验证时设 `POT_TEST_ALLOW_DESKTOP=1`），不移动鼠标、不模拟全局键盘；测试结束自动退出并清理进程与临时目录。

- **单元 / 集成（36 项）**：core（自然排序、旋转/适应/光标锚点缩放/平移边界、翻页、进度、重命名校验、渐进预览判定、虚拟滚动窗口计算与滚动定位、排序模式、搜索匹配、**长列表第 90 项不改变滚动位置/End/Home 边界**）；file-service（目录过滤排序、路径解析、重命名、删除注入回收站与错误码、中文错误翻译、长路径前缀、probeImage、listImages/listChildren 同时返回图片与子目录、**目录列表缓存命中与重命名/删除/手动失效**）；image-meta（各格式头解析、损坏/截断/不存在返回 null）。
- **端到端（19 步）**：就绪空状态 → 打开目录（12 样张顺序/状态栏/适应缩放/树根行+12 图片行）→ 12 张样张逐张加载 → 命令/键盘切换循环 → 缩放/滚轮/Shift+滚轮翻页/拖动平移夹取/快捷键 → 旋转 → **树形播放列表面板**（面板标题/工具条/无专辑标签、根目录黄色文件夹图标+箭头+图片图标、目录在图片前、箭头展开懒加载、点击目录内图片进入并高亮定位、键盘切换高亮跟随、点击目录行进入/折叠/展开、折叠当前目录后切换图片自动重新展开定位、搜索过滤含未展开子目录自动补全、排序四模式循环、删除子目录/移根回退、添加/重复添加、Ctrl+F）→ **长列表滚动回归**（150 张列表：滚动后点击第 90 张/第 120 张、→ / End / Home、切换排序重建、网格视图点回，断言 scrollTop 与选中行保持可视不跳顶）→ 网格（缩略图 Blob URL、320×480 内、方向键+Enter、点击打开）→ 侧栏显隐自动重新适应 → 幻灯片全流程 → 重命名（非法校验/改回/重排，树同步）→ 删除（取消/确认移回收站/删空，树同步）→ 损坏/空目录/不存在/非图片/按文件定位 → **稳定性与缓存**（并发 openFolder 后发起者胜出、损坏图片后仍可切正常图、273 字符长路径打开、缓存上限）→ 菜单/弹窗/置顶 → 全屏（双击/Esc/F11）→ 设置持久化（含 sortMode/treeRoots/hiddenFolders）→ 自动截图 `docs/screenshot-main.png` / `screenshot-grid.png`（报告 `docs/selftest-report.json`）。
- **最近一次结果**：单元 36/36；端到端 19/19，渲染进程 0 console error；性能基准 12/12 检查通过（console error 0）；启动基准与便携版 exe 冒烟通过（见 §1、`docs/packaged-smoke.json`、`docs/startup-*.json`）。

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
│   ├── perf-runner.js                     # --perf 性能与稳定性基准（含长列表滚动回归检查）
│   ├── perf-compare.js                    # before/after 对比 + 启动基准 → docs/perf-report.md
│   ├── bench-startup.js                   # 启动耗时基准（开发模式 / 便携版 exe，5 次中位数）
│   ├── build-portable.js                  # 构建 v1.3+ 缓存式自解压便携版单文件 exe（electron-builder dir + 7za + csc）
│   └── launcher-template.cs               # 便携版自解压启动器源码模板（C#）
├── sample-images/ + sample-images-corrupt/# 演示样张与损坏图
├── test/                      # core / file-service / image-meta 单测（.perf-data、.baseline-app 为生成物/冻结副本，已 gitignore）
├── docs/                      # 自测报告、性能报告与 perf-before/after/startup JSON、packaged-smoke、截图
└── LICENSE                  # MIT License（© 2026 Mazzzor）
（dist/ 为本地构建产物，已 gitignore；便携版 exe v1.3.0 117.48 MB / 123,184,640 字节见 GitHub Release；旧版 1.1.0/1.2.0 exe 仅本地保留）
```

### 设计要点

- **安全**：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、严格 CSP（`img-src 'self' blob:`、`connect-src 'self'`）；渲染进程不直接碰 Node，文件操作经 `ipcRenderer.invoke` 进入主进程白名单校验；图片入口 `pot://app/__img` 只允许图片扩展名且与页面同源。
- **状态与缩放模型**：`scale` + `pan` + `rotation`；`fit` 模式下尺寸变化/旋转自动重算，`manual` 模式按 `panLimit` 夹取；缩放锚点公式 `newPan = cursor - (cursor - pan) * (newScale / scale)`。
- **加载流水线**：头解析定尺寸 → 大图走协议直连 / 中小图走 Blob LRU → 大图命中缓存或已有缩略图时先出低清预览 → 原图 `load` 后 `applyFit` 并结算；token 保证过期请求不生效。
- **幻灯片**：`setTimeout` 推进 + `requestAnimationFrame` 平滑进度；暂停按 deadline 结算 `elapsedMs`，继续只等剩余时间。
- **基准可复现**：数据生成、运行、对比三段脚本化；`docs/perf-*.json` 记录环境与每项指标。

---

## 8. 已知限制

- **便携版**：v1.3.0 起为缓存式自解压启动器——首次运行解压到 `%LOCALAPPDATA%\PotImageViewer\app\<版本>-<载荷哈希>`（约 286MB，一次性，约 2–4 秒），之后每次启动直接运行该目录（不再重复解压）；删除该缓存目录后下次启动会重新解压；exe 未签名，SmartScreen 可能提示未知发布者；打包产物仅面向 Windows x64。旧 NSIS portable 方式保留为 `npm run pack:portable-nsis`（每次启动均重新解压）。
- **目录列表缓存**：以目录自身 mtime 为缓存键；外部程序**原地改写**同名文件内容（目录 mtime 不变）时，列表中的文件大小/修改时间可能滞后到目录变化或重新打开；本程序内的重命名/删除/移回收站会立即失效缓存。
- **启动与“百倍提速”**：开发模式启动受机器负载影响大（安静 1.30×，忙时交错 1.16×），Electron 运行时初始化约 300–600ms 为下限；图片切换与 8000×6000 解码受解码/绘制下限约束（切换 1.2–1.6×、大图基本持平）；仅目录读取/子目录加载等 I/O 环节达到 75–118×，整体端到端未达到 100×（详见 `docs/perf-report.md` §三）。
- **切换预取**：图片加载完成会立即预取下一张（+1），随机切换时每张约多 0.6 次冗余 Blob 读取（受 LRU 上限约束，实测随机切换仍更快）。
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
| `POT_STARTUP_OUT=<path>` | 启动基准探针：渲染进程首屏可交互（app:ready）时写出 elapsedMs 并退出（`scripts/bench-startup.js` 使用） |
| `POT_HIDE_WINDOW=1` | 窗口保持隐藏（不显示、不抢焦点）：基准 / 冒烟 / 自动化验证使用 |
| `POT_TEST_ALLOW_DESKTOP=1` | 仅端到端自测：允许执行真实全屏与置顶切换断言（默认静默跳过，避免干扰桌面） |
| `POT_PERF_LABEL=<label>` | 性能基准输出名：`docs/perf-<label>.json`（默认 `latest`） |
| `POT_PERF_GROUPS=a,b` | 只运行性能基准中的指定分组（调试用） |
| `POT_PERF_DIR=<dir>` | 指定性能数据集目录（默认 `test/.perf-data`） |
| `--selftest` / `--perf` | 端到端自测 / 性能基准模式 |

---

## 10. 开源协议

本项目基于 [MIT License](LICENSE) 开源，© 2026 Mazzzor。
