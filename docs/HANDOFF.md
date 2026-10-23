# 风信启动器 · 开发交接文档

最后更新：2026-10-23  
项目版本：0.4.1  
交接形态：源码 + Windows 安装包 + 本说明  
适用平台：Windows 10/11 x64

> 目标：换一台设备后，不依赖旧机器上的任何文件，也能在 10 分钟内跑起来并继续开发。

---

## 1. 立即开始

### 环境要求

- Windows 10/11 x64
- Node.js 22 或更高版本（旧机器实测 Node 24.20.0、npm 11.19.0）
- npm
- 可选：Git，用于后续版本管理

### 首次运行

```powershell
# 解压源码包后进入目录
npm ci
npm run dev
```

如果 `npm ci` 卡在 Electron 二进制下载，设置镜像后重新运行安装脚本：

```powershell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
node node_modules/electron/install.js
```

### 启动后的最短验证路径

1. 右上角账户 → 添加离线账户。
2. 进入「下载」→ 搜索一个版本（推荐 26.2）→ 安装。
3. 等待任务浮窗完成。首次安装会下载游戏文件，并在启动时自动准备对应 Java。
4. 进入「实例」→ 从 Modrinth 安装一个 Fabric 整合包，或导入本地 `.mrpack`。
5. 回到「启动」→ 选择实例 → 启动游戏；标题栏终端可查看实时日志。

如果只是要体验，不打算开发，可直接运行交付目录里的
`Windletter-Launcher-0.4.1-setup.exe`。

### 三个最重要的目录

| 路径 | 作用 |
| --- | --- |
| `src/main/` | Electron 主进程：下载、安装、Java、账户、启动、实例与整合包 |
| `src/preload/index.ts` | 主进程与界面之间的类型化桥接 |
| `src/renderer/src/` | React 界面、Zustand 状态、样式 |

---

## 2. 项目定位与当前状态

这是一个 PCL2 风格的 Minecraft Java 版启动器。0.2.x 同时做通了「原版游戏从下载到启动」与「整合包从导入到启动」两条链路：

- 原版版本浏览、安装、补全、Java 准备与启动；
- 本地 `.mrpack` 导入与 Modrinth 在线安装；
- Fabric / Quilt 加载器自动安装；
- 独立实例目录，模组、配置与存档互不干扰；
- 实例与原生版本统一的首页/选择器入口。

### 已完成并实际验证

- 浏览 Mojang 版本清单，按正式版/快照/远古版本分类与搜索。
- 使用 BMCLAPI 或官方源下载并安装原版，含 SHA1 校验、失败回退和补全。
- 实测安装 Minecraft 1.21.1 与 26.2。
- 自动检测 Java，并自动下载 Mojang Java 运行时；实测 Java 21 / 25。
- 离线账户添加、切换与删除。
- 使用离线账户实际启动原版 1.21.1；实测启动 Fabric 0.19.5 + Minecraft 26.2 整合包，模组加载与渲染线程正常。
- 从 Modrinth 搜索并安装 Fabulously Optimized：原版 26.2 + Fabric 0.19.5 + 49 个模组，启动成功。
- 本地 `.mrpack` 导入：`modrinth.index.json` 解析、原版/加载器补齐、`overrides` 与 `client-overrides` 解压、实例元数据写入均实测通过。
- Quilt 加载器安装实测通过（0.20.0-beta.9 + Minecraft 26.2），但启动受上游 Java 25 兼容性限制，见第 6 节。
- 实例删除、共享版本保护（正在被实例使用的原版版本不可删除）实测通过。
- 下载层用 `npm run test:download` 验证：1 MB 后强制断开，第二次请求从 `bytes=1048576-` 续传，最终 SHA1 与大小正确；删除目标文件后再次下载命中缓存、未发起网络请求，且目标与缓存 inode 相同（硬链接）；20 秒停滞会切换到备用线路；同主机并发上限为 16。
- 启动阶段与实时日志、日志文件、任务队列与进度显示。
- 0.3.0 UI 重做为「纸墨极简」：暖白/石墨双主题、细分割线、单一低饱和点缀、统一排版与克制动效；首页改为当前目标 + 资料栏 + 库列表结构。
- 自定义标题栏、浅色/深色主题、四套主题色、设置持久化。
- 构建 Windows NSIS 安装包，并验证 asar 打包后的应用可启动。
- `npm run typecheck` 与 `npm run build` 均通过。

### 已实现但未完成端到端验证

- 微软正版登录：设备代码流、Xbox Live、XSTS、Minecraft 登录、令牌刷新均已实现，但没有可用 Azure Client ID，未做真实账号端到端测试。
- 取消安装任务、取消启动、结束游戏按钮：代码已实现，但未在完整 UI 流程中逐项复测。
- Java 8/16/17 运行时下载：选择逻辑通用，实测覆盖 Java 21 / 25。
- Quilt 在 Java 21 及以下版本的启动：安装已实测，启动只验证到 Java 25 的预检拦截。
- Forge / NeoForge 整合包：未实现，会在导入时明确拒绝。
- 本地导入的超大覆盖文件、极端 zip 结构、断网中断后的重试恢复：未做压力测试。

### 明确未实现

- Forge / NeoForge 加载器与整合包。
- CurseForge 内容源。
- 整合包版本选择、更新、自定义模组管理与 CurseForge / Modrinth 模组浏览。
- 启动器自动更新、皮肤/披风渲染、服务器管理。
- macOS / Linux 打包与完整兼容。

---

## 3. 技术栈与构建

- Electron 45 / electron-vite 6 / Vite 8
- React 19 / TypeScript 7 / Zustand 5
- lucide-react、adm-zip
- electron-builder 26 + NSIS

常用命令：

```powershell
npm run dev            # 开发模式
npm run typecheck      # 主进程 + 渲染进程类型检查
npm run build          # 产出 out/
npm run dist           # 产出 NSIS 安装包
```

### 打包注意事项

`package.json` 的 `build.files` 只包含 `out/**/*`。目前主进程唯一的外部依赖 `adm-zip` 已被 Vite 打进 bundle（见 `electron.vite.config.ts` 的 `exclude: ['adm-zip']`），因此安装包不需要额外携带 `node_modules`。

**新增主进程依赖时**，要明确选择：

- 希望 bundle：加入 `externalizeDepsPlugin` 的 `exclude` 列表；
- 希望外置：保持默认，并确认 electron-builder 会把对应依赖带进安装包。

图标：

- `build/icon.png` 是由内置 Logo 渲染出的 512×512 源图。
- `build/icon.ico` 是 256/128/64/48/32/16 多尺寸 ICO，`package.json` 的 `win.icon` 指向它。
- 如需换品牌，替换这两份文件即可。

### 网络受限时的打包

electron-builder 首次构建会从 GitHub 下载 NSIS / winCodeSign 工具。常规镜像方案：

```powershell
$env:ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
npm run dist
```

旧机器上还遇到过 Windows 文件占用（`EPERM` / `EBUSY`）和工具体下载失败。可用下面两个规避手段：

1. **跳过 Electron 解压**：直接使用已安装的 Electron 目录。

```powershell
npx electron-builder --win nsis `
  --config.directories.output="C:/Temp/windletter-dist" `
  --config.electronDist="C:/path/to/project/node_modules/electron/dist"
```

2. **本地提供构建工具**：从 npmmirror 手动下载以下三个文件，用本地 HTTP 服务提供：

```text
winCodeSign-2.6.0/winCodeSign-2.6.0.7z
nsis-3.0.4.1/nsis-3.0.4.1.7z
nsis-resources-3.4.1/nsis-resources-3.4.1.7z
```

```powershell
$env:ELECTRON_BUILDER_BINARIES_DOWNLOAD_OVERRIDE_URL="http://127.0.0.1:8899/b"
$env:ELECTRON_BUILDER_BINARIES_ALLOW_HTTP="true"
npx electron-builder --win nsis --config.electronDist=".../node_modules/electron/dist"
```

> 覆盖 URL 必须带一个无冒号的路径段（示例中的 `/b`）。electron-builder 会用 URL 最后一段作为缓存目录名，如果直接用 `127.0.0.1:8899`，Windows 会因目录名含 `:` 而创建失败。

安装包未配置代码签名证书，Windows SmartScreen 可能提示未知发布者。

---

## 4. 目录与模块职责

```text
src/
  main/
    index.ts          窗口、生命周期、全部 IPC handler、关闭时的游戏提示
    core/
      config.ts       配置文件、设置默认值/清洗、账户持久化、路径
      auth.ts         离线账户、微软设备代码流、令牌刷新
      mojang.ts       版本清单/版本 JSON/Java 运行时清单与缓存
      mojangTypes.ts  Mojang 元数据类型
      source.ts       官方与 BMCLAPI URL 映射、平台键
      net.ts          fetch 封装、下载、SHA1、断点续传、分主机并发、停滞切换、取消
      contentCache.ts SHA1 内容缓存、硬链接复用、跨卷复制回退
      downloadPool.ts 并发下载、跳过已存在文件、实时进度
      progress.ts     进度比例工具
      rules.ts        库规则判断
      version.ts      版本继承合并、classpath、JVM/游戏参数
      versions.ts     已安装版本扫描、删除、detect loader
      installer.ts    原版安装/补全编排
      java.ts         Java 扫描、探测、选择、运行时安装
      launcher.ts     启动状态机、natives、进程、日志、停止
      tasks.ts        后台任务管理（install/java/modpack）
      instances.ts    实例元数据、目录、列表、删除、最近启动时间
      loaders.ts      Fabric / Quilt 加载器版本解析、profile 安装、运行库下载
      modpacks.ts     .mrpack 解析、原版/加载器编排、模组下载、overrides 解压
      modrinth.ts     Modrinth 搜索、整合包版本选择、.mrpack 下载
  preload/
    index.ts          contextBridge 暴露 window.ccl
    index.d.ts        Window 全局类型
  renderer/
    index.html        CSP 与入口
    src/
      App.tsx         启动屏、页面切换、主题应用
      store.ts        Zustand 全局状态与 IPC 事件订阅
      components/     标题栏、任务浮窗、日志控制台、账户、版本选择、通用 UI
      pages/          启动、实例、下载、设置、更多
      styles/         base.css（令牌/通用）、components.css、pages.css、instances.css、paper.css（纸墨设计层）
      lib/            format、clipboard
  shared/
    types.ts          主进程/渲染进程共享的完整契约（LauncherApi 等）
build/                应用图标
docs/                 交接与维护文档
```

### 界面系统（0.3.0）

- 设计方向：纸墨极简。暖白纸面 / 石墨暗色，细 hairline 分割线，单一低饱和青绿点缀；不使用发光、彩色渐变和厚重阴影。
- 令牌集中在 `styles/paper.css` 的 `:root` 与 `[data-theme="dark"]`；四套主题色映射为低饱和的青/蓝/绿/陶土。
- 字体：`Segoe UI Variable` 做界面，`Cascadia Mono` 做 8–9px 的标签、计数和路径；标题使用 display 字体与更紧的字距。
- 主操作使用墨色/骨白实底，行级操作使用 hairline 描边；卡片圆角 8–10px，主面板 16px。
- 启动动画在 `components/SplashScreen.tsx` + `paper.css` 的 `.splash` 段：线稿方块、逐字字标、扫描进度线；最短展示 900ms，完成后淡出。`prefers-reduced-motion` 下跳过描边与逐字动画并缩短等待。
- 上次主题/主题色缓存在 `localStorage`（`ccl-theme` / `ccl-accent`），用于在配置读取前决定启动动画首帧，避免明暗闪烁。
- 新页面优先复用 `.card`、`.button`、`.text-input`、`.badge`，避免重新引入旧的渐变和 glow 样式。

### IPC 契约

唯一权威定义：`src/shared/types.ts` 中的 `LauncherApi`。  
界面侧只通过 `window.ccl` 调用，preload 中按域组织：`window`、`app`、`settings`、`auth`、`versions`、`instances`、`modrinth`、`java`、`launch`、`tasks`、`logs`。

主进程 IPC channel 集中在 `src/main/index.ts` 的 `registerIpc()`。

事件是单向推送：

- `window:maximized`
- `auth:changed`
- `tasks:update`
- `launch:state`
- `launch:log`

渲染进程在 `store.ts` 的 `wireEvents()` 中统一订阅，只执行一次。

### 一次启动的完整链路

1. 原版：`window.ccl.launch.start(versionId)`；实例：`window.ccl.instances.launch(instanceId)`。
2. `launcher.ts` 进入 `preparing` 状态，创建日志文件。
3. 如果是实例，读取 `instance.json`，把 `minecraft/` 作为游戏目录，共享目录仍是设置中的游戏目录。
4. `version.ts::resolveVersion()` 从共享目录读取版本 JSON，沿 `inheritsFrom` 合并（Fabric/Quilt profile → 原版）。
5. 校验账户；微软账户必要时刷新令牌。
6. `java.ts::ensureJavaForVersion()` 扫描 Java，不够则下载运行时。
7. `prepareNatives()` 解压 natives 到共享 version 目录。
8. `version.ts::buildLaunchCommand()` 生成 classpath 与参数；`baseDir` 用于资源/运行库，`gameDir` 指向实例目录。
9. 检查 classpath 中每个文件是否存在，缺失则提示补全。
10. spawn 游戏进程，转发 stdout/stderr 到日志；进入 `running`。
11. 退出时进入 `exited`，刷新版本/实例列表，异常退出自动打开日志。

### 实例与整合包链路

- 本地导入：`instances:import-file` 打开文件选择器 → `modpacks.ts::importModpack()`。
- 在线安装：`instances:install-modrinth` → `modrinth.ts::pickModpackVersion()` 选择最新稳定版 → 下载 `.mrpack` → `importModpack()`。
- 安装顺序：解析索引 → 安装原版 → 安装加载器 profile 与运行库 → 下载模组文件（SHA1 校验）→ 解压 `overrides/` 与 `client-overrides/` → 写入 `instance.json`。
- 实例目录：`<数据目录>\instances\<id>\instance.json` 与 `minecraft/`。
- 共享内容：原版 `versions/<id>`、`libraries`、`assets`、Java runtime。一个整合包实例的模组/配置/存档不会影响另一个实例。
- 加载器 profile 也写入共享 `versions/`；UI 会隐藏被实例引用的加载器 profile，避免版本列表重复。

### 任务系统

`tasks.ts` 的 `taskManager` 负责任务生命周期。安装、Java 下载与整合包安装通过 `run()` 回调上报进度；`task.status` 只会是 `running/done/error/cancelled`。渲染进程 `store.ts` 在任务结束后 10 秒移除卡片，并用 toast 汇总结果。整合包任务完成后会刷新版本与实例列表，并自动选中新实例。

新增后台任务类型时，需要同步：

- `shared/types.ts` 的 `TaskState.kind`
- `TaskDock` 的图标与文案
- `store.ts` 的任务完成处理分支

---

## 5. 持久化数据与迁移

### 旧机器上的数据位置

| 数据 | 路径 |
| --- | --- |
| 启动器配置、账户令牌 | `<数据目录>\config.json` |
| 缓存（版本清单等） | `<数据目录>\cache\` |
| 启动日志 | `<数据目录>\logs\` |
| Java 运行时 | `<数据目录>\runtime\` |
| 整合包实例 | `<数据目录>\instances\` |
| 游戏目录（共享资源） | 默认 `<数据目录>\minecraft`，可在设置中修改 |

安装版的数据目录跟随安装盘：`join(dirname(process.execPath), '..', 'WindletterData')`。例如程序在 `D:\启动器测试\windletter-launcher`，数据在 `D:\启动器测试\WindletterData`。可用 `WINDLETTER_DATA_DIR` 覆盖；源码开发模式仍使用 `%APPDATA%\Windletter`。

### 新设备不会自动带走

- 账户（包括旧机器上的测试账户 `CyanTester`）
- 已安装版本、整合包实例、Java 运行时、存档
- Azure Client ID（保存在配置里，不在源码里）

根据合规和体积考虑，交接压缩包**不包含** `config.json`、游戏目录或 Java 运行时。新设备请重新添加账户、下载版本即可；也可以手动复制 `.minecraft` 后再用「补全文件」校验。

### 安全说明

- 微软 access token / refresh token 目前以明文保存在 `config.json`。
- 交接或备份时不要携带 `config.json`。
- 后续建议接入 Electron `safeStorage` 加密令牌，或抽取到系统凭据管理器。

---

## 6. 已知问题与技术债

按优先级排列：

1. **微软正版登录受 allowlist 限制**。Minecraft Services 目前只放行白名单内的 Entra Client ID；新注册应用在最后一步会返回 403。临时方案是设置外部启动器（PCL2 CE / Prism），由外部程序完成登录与启动；风信不读取其令牌。长期方案是提交 Minecraft AppID Registration 申请。
2. **Forge / NeoForge 未实现**。导入相关整合包会在解析阶段明确拒绝。Forge 安装器包含 processors（下载、解压、打补丁），需要真实运行安装器或重放 processors，复杂度显著高于 Fabric/Quilt。
3. **Quilt 在 Java 25 上不可用**。Quilt Loader 0.20.0-beta.9 仍使用 ASM 9.5，无法读取 Java 25 的 class 文件（major 69）。`modpacks.ts` 会在导入 26.x 的 Quilt 整合包时提前拦截；等 Quilt 上游升级 ASM 后需要移除该限制并回归测试。
4. **在线安装只能选最新稳定版**。`pickModpackVersion()` 优先选择最新 `release`，尚不能在 UI 中选择历史版本或指定游戏版本。更新已有整合包也未实现。
5. **Windows 专用代码**：classpath 用 `;` 拼接；停止进程使用 `taskkill`；打包目标只有 NSIS。移植到 macOS/Linux 需要改用 `path.delimiter`、进程组 kill，并补充平台打包配置。
6. **启动器重启后失去正在运行的游戏句柄**。关闭启动器时游戏会继续运行，但新开的启动器不知道旧 PID，无法从界面结束它。
7. **下载层已支持缓存与续传，但仍有边界**：缓存没有容量上限/LRU，长期使用会积累对象；跨卷缓存会复制文件；服务器忽略 `Range` 时只能从头重下；没有跨进程下载锁；也没有自动源测速与动态并发。真实 CDN 的长时间中断恢复仍需回归。
8. **切换游戏目录会让已有实例失效**。实例只保存实例目录，启动时仍从设置中的共享游戏目录读取 `versions/libraries/assets`；切换 `gameDir` 后需要重新安装原版/加载器，或把旧目录的资源迁移过去。后续应把共享资源根目录与实例绑定或做迁移提示。
9. **Natives 仍按加载器 profile 共享**。同一 profile 的多个实例共用 `versions/<profile>/natives`，当前单实例运行没有问题；将来支持多开时需要按实例隔离。
10. **Java 运行时官方下载较慢**。BMCLAPI 不镜像 runtime 对象文件，所以 `runtimeFileCandidates()` 让官方地址优先；国内网络首次准备 Java 可能需要等待。
11. **配置与缓存错误大多静默处理**，排查问题时应优先看用户数据目录和主进程控制台。
12. **测试覆盖仍然很少**。`npm run test:download` 已覆盖中断续传、SHA1、缓存硬链接、停滞切换和分主机并发，但还没有统一测试运行器；`.mrpack` 校验、路径安全、加载器 profile 合并仍依赖人工回归。建议后续把这些逻辑抽成纯函数并接入 Vitest。
13. **未启用代码签名**，安装包可能触发 SmartScreen。
14. **`.mrpack` 安全边界**：路径做了越界与盘符检查，下载只允许 HTTPS 公网地址，覆盖文件有单文件/总量上限；但尚未做完整 fuzzing，也未接入杀毒扫描。
15. **样式分层较多**：`base/components/pages/instances/paper` 五层 CSS 叠加，新增组件时容易发生覆盖冲突。后续可在稳定后合并为基础令牌 + 组件样式两层，并把 `paper.css` 中的设计令牌抽成独立主题文件。
16. `tasks.ts` 中 `updateStatus()` 当前未使用，可删除或接入任务状态变更。
---

## 7. 后续路线

整合包首期（本地 `.mrpack`、Modrinth、Fabric/Quilt、实例）已经落地。下一步建议按以下顺序推进：

### 7.1 Forge / NeoForge 支持

- 优先接入 Modrinth 的 Forge / NeoForge 整合包。
- 需要新增 `loaders/forge.ts`：获取 installer、在准备好的 Java 环境中运行 installer、解析安装日志与生成的 profile。
- 处理 installer processors：下载、解压、打补丁；失败时保留 installer 日志。
- UI 上把 `supported` 判断从「Fabric / Quilt」扩展到 Forge / NeoForge，并显示加载器类型。

### 7.2 整合包版本与更新

- 在发现页点击安装前弹出可用版本列表（游戏版本、加载器版本、发布时间、版本类型）。
- 支持「检查更新」：对比实例记录的 projectId / versionId 与 Modrinth 最新版本。
- 更新时保留用户配置与存档，只替换索引文件、模组与 `overrides`；需要定义冲突策略。
- 支持在实例中启停单个模组（`.jar` ↔ `.jar.disabled`）与打开模组目录。

### 7.3 可靠性

- HTTP Range 断点续传，尤其是原版资源与 Java runtime。
- 安装事务化：共享文件可以复用，但实例目录应在失败/取消时完整回滚（当前已回滚实例目录）。
- 记录并恢复正在运行的游戏 PID，或至少在重启后提示「上次游戏可能仍在运行」。
- 切换游戏目录时迁移/校验已有实例的共享资源依赖。

### 7.4 测试

- 纯逻辑单元测试：`.mrpack` 索引校验、路径安全、版本继承、参数占位符、加载器选择。
- 集成测试：本地 HTTP 模拟 Modrinth API 与文件下载，覆盖成功、校验失败、取消、404。
- 人工回归：原版安装/启动、Fabric 整合包、Quilt 1.21.x、Forge/NeoForge、含 `client-overrides` 的包、实例删除与共享版本保护。
- 为 ES/类 Linux 保留 `path.delimiter` 与进程组终止的测试位。

### 7.5 安全

- 使用 `safeStorage` 加密微软令牌。
- 对 `.mrpack` 做 fuzzing；限制索引文件数量/大小与 URL 域名策略。
- 发布前接入代码签名。

---

## 8. 新设备接手检查清单

- [ ] 解压源码包，确认目录包含 `src/`、`package.json`、`package-lock.json`、`docs/`、`build/`。
- [ ] Node.js ≥ 22，执行 `npm ci`。
- [ ] `npm run typecheck` 通过。
- [ ] `npm run dev` 能打开启动器。
- [ ] 添加离线账户并安装一个原版版本。
- [ ] 实际启动成功、日志控制台有输出。
- [ ] 进入「实例」→ 从 Modrinth 安装一个 Fabric 整合包并启动成功。
- [ ] 导入一个本地 `.mrpack`，确认 `overrides` 与 `client-overrides` 已写入实例目录。
- [ ] 删除测试实例，确认共享原版文件/运行库仍在。
- [ ] 如需微软登录，按 `README.md` 配置 Azure Client ID。
- [ ] 如需打包，先试 `npm run dist`，失败再看第 3 节镜像/占用规避方案。
- [ ] 不要复制旧机器的 `config.json`，除非明确需要迁移微软登录凭据。
- [ ] 旧机器如仍有 `javaw.exe`（验证时启动的实例），在游戏内正常退出即可。

---

## 9. 快速索引

| 想改什么 | 从哪里开始 |
| --- | --- |
| 新增设置项 | `shared/types.ts` → `config.ts` 默认值/清洗 → `store.ts` → 设置页 |
| 新增页面 | `PageKey` → `TitleBar` 导航 → `App.tsx` → 新页面 + CSS |
| 调整下载源 | `core/source.ts`、`core/mojang.ts`、`network` 相关 |
| 调整下载缓存/续传 | `core/contentCache.ts`、`core/net.ts` |
| 清理内容缓存 | 删除 `<数据目录>\cache\objects` |
| 调整启动参数 | `core/version.ts::buildLaunchCommand()` |
| 改启动状态/日志 | `core/launcher.ts` + `store.ts::wireEvents()` |
| 改 Java 匹配 | `core/java.ts` + `selectJavaRuntime()` |
| 改整合包导入 | `core/modpacks.ts`、`core/instances.ts`、`pages/InstancesPage.tsx` |
| 改 Modrinth 搜索/安装 | `core/modrinth.ts`、`main/index.ts` 的 `instances:*` / `modrinth:*` |
| 加 Forge 加载器 | 新建 `core/loaders/forge.ts`，接 `modpacks.ts` 的加载器分支 |
| 改实例启动目录 | `core/launcher.ts` 的 `gameDir` / `baseDir`，`core/version.ts` 的 `BuildCommandOptions` |
| 安装包配置 | `package.json` 的 `build` 字段 |
| 品牌图标 | `build/icon.png` / `build/icon.ico`、`components/visuals.tsx` |

有疑问时优先阅读：`src/shared/types.ts`、`src/main/index.ts`、`src/renderer/src/store.ts`。这三个文件能还原大部分系统行为。
