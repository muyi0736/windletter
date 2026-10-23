# 风信启动器

Windletter Launcher 0.4.1 —— 风有信，月无边。一个受 PCL2 易用体验启发的 Minecraft Java 版启动器，使用 Electron、React 与 TypeScript 构建。

界面与视觉资产均为本项目原创，包含自定义标题栏、版本卡片、悬浮任务队列、日志控制台，以及浅色/深色主题和四套主题色。

## 当前功能

- **版本浏览**：读取 Mojang 官方版本清单，支持正式版、快照、远古版本分类、搜索与分页。
- **真实安装与补全**：下载客户端、运行库、资源文件与日志配置，支持 SHA1 校验、BMCLAPI 镜像与官方源回退；重复安装只会补齐缺失文件。
- **下载加速**：SHA1 全局内容缓存与硬链接复用、`.part` 断点续传、20 秒停滞自动切换线路、按主机名限制并发。
- **Java 自动准备**：扫描系统 Java，按游戏版本匹配运行时；缺少时从 Mojang 官方渠道自动下载并安装对应 Java（8/16/17/21/25）。
- **账户系统**：离线账户，以及微软账户设备代码登录（需要自备 Azure 应用的 Client ID）。
- **整合包实例**：导入本地 `.mrpack`，或从 Modrinth 搜索并安装整合包；自动安装 Fabric / Quilt 加载器，实例拥有独立的模组、配置与存档。
- **启动游戏**：检查文件完整性、解压 natives、拼接 classpath 与 JVM 参数、自定义内存/分辨率/JVM 参数，支持启动后隐藏启动器。
- **运行反馈**：实时启动阶段与进度、日志控制台、最近日志查看、可取消的任务队列、结束游戏进程。
- **界面设置**：浅色/深色/跟随系统、青碧/潮蓝/森绿/暖橙主题色、游戏目录与 Java 路径管理。
- **纸墨极简界面**：暖白纸面与石墨暗色双主题，细分割线、单一低饱和点缀、等宽标签与克制的动效。
- **启动动画**：线稿方块描边、字标逐字落位、进度线收束，再淡出进入主界面；尊重系统的“减少动态效果”设置。
- **外部正版登录通道（临时）**：可把 PCL2 CE / Prism 设为外部启动器，风信只负责打开它，不读取或保存其令牌。

已实际验证：下载并安装 Minecraft 1.21.1 / 26.2、自动准备 Java 运行时、使用离线账户启动原版与 Fabric 整合包、查看实时日志。

## 整合包与实例

在「实例」页可以：

- 导入本地 `.mrpack` 文件（Modrinth 整合包格式）；
- 搜索 Modrinth 整合包并安装最新稳定版本；
- 为每个实例单独启动、打开目录或删除；
- 在首页的「我的整合包」和版本选择器中切换实例。

实例目录位于 `<数据目录>\instances\<id>\`，其中 `minecraft/` 是该实例的游戏目录。原版文件、运行库、资源与 Java 运行时继续共享全局游戏目录，避免重复下载。

安装版默认把数据目录放在安装目录旁边：`<安装目录>\..\WindletterData`。例如安装在 `D:\启动器测试\windletter-launcher` 时，数据目录是 `D:\启动器测试\WindletterData`，游戏目录是其中的 `minecraft\`。可用环境变量 `WINDLETTER_DATA_DIR` 覆盖数据目录。

当前限制：

- 仅支持 Fabric 与 Quilt；Forge / NeoForge 整合包会提示暂不支持。
- Quilt 加载器当前版本（0.20.0-beta.9）最高支持 Java 21，因此 Minecraft 26.x 的 Quilt 整合包会在导入时被阻止；Fabric 不受影响。
- 删除实例只会删除实例目录；若某个加载器配置不再被其他实例使用，也会一并清理。共享的原版文件与运行库不会删除。

## 下载与缓存

- 所有声明了 SHA1 的文件都会进入 `cache/objects`；再次安装相同文件时优先硬链接复用，跨卷时退化为复制。
- 下载中断或取消会保留 `.part` 与 `.part.json`，下次从断点继续；服务器忽略 `Range` 时会自动从头重下并重新校验。
- 单个域名最多 16 个并发，全局并发仍由设置中的下载并发数控制；20 秒没有收到数据会自动切换候选线路。
- 缓存目前没有容量上限与 LRU 清理，需要时可以手动删除 `cache/objects`。

## 尚未支持

- Forge / NeoForge 整合包与加载器安装
- CurseForge 内容源
- 整合包版本选择、更新与自定义模组管理
- 自动更新、皮肤/披风渲染、服务器管理

## 开发交接

换设备或接手后续开发时，请先阅读 [docs/HANDOFF.md](docs/HANDOFF.md)：包含环境准备、模块地图、IPC 契约、实例/整合包链路、当前验证范围、已知问题与后续路线。

## 技术栈

- Electron 45 + electron-vite 6
- React 19 + TypeScript 7 + Zustand 5
- Vite 8、lucide-react、adm-zip
- electron-builder（NSIS）

## 开始使用

环境要求：

- Windows 10/11 x64
- Node.js 22 或更高版本（开发时使用 Node.js 24）
- npm

```bash
npm install
npm run dev
```

如果 Electron 二进制下载失败，可以使用镜像：

```bash
ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" node node_modules/electron/install.js
```

### 构建

```bash
npm run typecheck
npm run test:download   # 本地 HTTP 冒烟：断点续传、SHA1、缓存硬链接、停滞切换、分主机并发
npm run build
npm run dist
```

`npm run dist` 会生成 NSIS 安装包。如果 electron-builder 的工具下载被网络阻断：

```bash
ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/" npm run dist
```

当前安装包输出：`release/Windletter-Launcher-0.4.1-setup.exe`。

## 微软正版登录配置

> 2026 年起 Minecraft Services 对第三方 Client ID 启用了 allowlist：新注册的应用即使 OAuth、Xbox Live 和 XSTS 都成功，最后调用 `login_with_xbox` 仍可能返回 403。自己的 Client ID 需要向 Mojang 提交 AppID Registration 申请并通过审核。
>
> 如果暂时不想走审批，可以在「设置 → 账户与登录 → 外部正版登录（临时）」里选择 PCL2 CE / Prism 的可执行文件，用它们完成正版登录和启动；风信继续管理实例、整合包和下载。

启动器的微软登录使用 OAuth 2.0 设备代码流，不接触密码，也不需要客户端密码。需要先准备一个自己的 Azure 应用：

1. 打开 [Azure 应用注册](https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade)，新建应用。
2. 账户类型选择支持**个人 Microsoft 账户**的类型（本启动器使用 `consumers` 租户端点）。
3. 在「身份验证」中启用 **允许公共客户端流**（Allow public client flows），无需创建客户端密码。
4. 复制「应用程序(客户端) ID」。
5. 在启动器「设置 → 账户与登录」或账户弹窗中填入 Client ID。
6. 点击「获取微软登录代码」，在浏览器中打开微软设备登录页面并输入代码。
7. 如果最后提示 403 / Invalid app registration，说明 Client ID 还不在 Minecraft allowlist 中，需要提交申请或改用外部正版启动器。

登录要求该微软账户已拥有 Minecraft Java 版。微软令牌只保存在本机配置文件中；请不要分享 `config.json`。

## 下载源

- **BMCLAPI 镜像**（默认）：加速版本元数据、游戏运行库与资源文件。
- **Mojang 官方**：直连官方服务器，适合海外网络。

BMCLAPI 目前不托管 Java 运行时的对象文件，因此 Java 运行时会优先从 Mojang 官方地址下载，镜像地址仅作为回退。Java 运行时较大，首次启动需要的版本时可能需要等待。

## 本地文件

| 内容 | 默认位置 |
| --- | --- |
| 启动器配置、账户、日志 | `<数据目录>`（安装目录旁边的 `WindletterData`） |
| 游戏目录 | `<数据目录>\minecraft`（可在设置中修改） |
| 整合包实例 | `<数据目录>\instances\<id>` |
| Java 运行时 | `<数据目录>\runtime` |
| 版本元数据缓存 | `<数据目录>\cache` |
| 下载内容缓存（SHA1） | `<数据目录>\cache\objects` |
| 启动日志 | `<数据目录>\logs` |

源码开发模式默认仍使用 `%APPDATA%\Windletter`，避免污染项目目录。

## 项目结构

```text
src/
  main/             Electron 主进程
    core/           下载、安装、Java、账户、启动、实例与整合包处理
    index.ts        IPC、窗口与生命周期
  preload/          contextBridge 类型化 API
  renderer/src/     React 界面
    components/     标题栏、控制台、任务浮窗、账户与通用组件
    pages/          启动、实例、下载、设置、更多
    styles/         主题令牌、组件与页面样式；paper.css 为纸墨极简设计层
  shared/           主进程与渲染进程共享类型
build/              应用图标
```

## 安全与声明

- 账户访问令牌与刷新令牌保存在本机配置文件中，不会上传到第三方服务器；配置文件目前未加密，请注意保护。
- 启动器不会下载或分发 Minecraft 游戏资源本体，所有资源均从官方源或公开镜像获取。
- 整合包元数据与文件来自 Modrinth 公开 API 与 CDN；整合包内容归其各自作者所有，请遵守对应项目的许可。
- 本项目是非官方第三方软件，与 Mojang Studios、Microsoft、Modrinth 无任何关联，也未被其认可或赞助。
- 在线游戏需要拥有正版 Minecraft Java 版。离线账户仅建议用于本地测试与个人存档。

## 许可证

本项目以 [MIT License](LICENSE) 开源。Minecraft、Mojang 与 Microsoft 的相关名称和资源归其各自权利人所有。

## 致谢

- 界面与交互灵感来自 [PCL2](https://github.com/Hex-Dragon/PCL2) 与 [PCL2CE](https://github.com/PCL-Community/PCL2-CE)。
- 版本元数据来自 Mojang Piston Meta，镜像加速由 [BMCLAPI](https://bmclapidoc.bangbang93.com/) 提供。
- 使用 Electron、React、TypeScript、Vite、Zustand 与 Lucide 构建。
