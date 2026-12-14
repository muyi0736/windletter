# 月月月启动器 · 接手基线验证与代码审查报告

- 仓库：`D:\agent开发喵\CyanCraft-Launcher`（分支 `public-clean`，HEAD `1d69713 发布：0.60.80 版本与说明`）
- 版本：`0.60.80`（package.json）
- 审查日期：2026-12-13（第三轮：基线复验 + 发布链 / 更新链 / 服务端包路径安全 / 前端与数据安全审查）
- 一句话结论：**源码可类型检查、可构建、可真实启动，54 条单测全绿；本轮补上了服务端包解压的路径逃逸防护（含 17 条单测）。仍未解决的是本机无法出发布包，以及三处越界动作和测试覆盖缺口。**

---

## 1. 验证口径

| 项目 | 结果 | 依据 |
|---|---|---|
| 类型检查 | 通过 | `npm run typecheck`：`tsconfig.node.json` + `tsconfig.web.json`，0 error |
| 单元测试 | 通过 54/54 | `npm test`（vitest 5.1.2，6 个文件）：`aiThinking` 5、`configPolicy` 9、`updatePolicy` 18、`updateScript` 5、`zipPathSafety` 12、`zipExtract` 5 |
| 脚本自测 | 通过 | `npm run test:download-log` → `download-log-format: all assertions passed` |
| 发布前检查 | 通过 | `npm run release:check` 4 项全 ✓ |
| 完整发布检查 | 失败（预期） | `npm run release:check:full`：工作区不干净、`release/月月月启动器-0.60.80-setup.exe` 不存在、`release/latest.json` 不存在 |
| 构建 | 通过 | `npx electron-vite build`：main 157 ms、preload 10 ms、renderer 613 ms，无 warning |
| 真实启动 | 通过 | `node scripts/smoke-start.cjs --timeout 15000` → 退出码 0；无残留 `electron` 进程；临时数据目录自动清干净 |
| 打包 / 安装包 | **无法完成** | `release/` 为空，且 `scripts/dist.mjs` 需要 `WINDLETTER_CURSEFORGE_API_KEY` 或 `D:/WindletterOut/curseforge.key`，本机都没有 |
| 依赖漏洞扫描 | **无法完成** | 本机 npm 源是 `registry.npmmirror.com`，`npm audit` 返回 `NOT_IMPLEMENTED`（该镜像不提供安全公告接口）；换官方源即可跑 |
| UI 点击级回归 | **未做** | 本会话没有截屏/点击能力；本轮改动涉及的 `ConsoleDrawer`、`AccountModal`、`KubeJsWorkbench` 需要人工点一遍 |

冒烟脚本的判定标准：以 `node_modules/electron/dist/electron.exe out/main/index.js` 启动打包后的主进程入口，`WINDLETTER_DATA_DIR` / `WINDLETTER_CONFIG_DIR` / `WINDLETTER_GAME_DIR` 指向 `%TEMP%\windletter-smoke-*`；超时后 `taskkill` 收尾，等子进程真正退出（`exit` 事件 + 500 ms）再删目录，并对 `EPERM` 重试 5 次。

---

## 2. 工作区里已有的修复（逐条复核过，结论：都成立，保留）

这些改动属于"本轮之前就在工作区、未提交"的部分。下表是本轮对它们的复核结论，不是我新写的。

| 文件 | 问题 | 处理 | 复核 |
|---|---|---|---|
| `src/main/index.ts` + `updater.ts` | 托盘模式下 `closeToTray` 拦下 `app.quit()` 的关窗，更新安装后旧进程残留，增量脚本超时后仍去覆盖正在使用的 `app.asar` | 新增 `registerQuitHook()`，入口注册"取消拦截 + 销毁托盘 + 销毁窗口"；`let tray` 前移到 hook 之前（否则 TDZ） | 成立 |
| `src/main/core/updater.ts` | ① 只调 `app.quit()`；② `exeAssets[0]` 兜底会把 GitHub Release 里的旧安装包当成新版本下载；③ 增量批处理等待超时后继续覆盖、回收站目录被删后又拉起 exe | ① 改走 `quitForUpdate()`；② 安装包/增量包都要求文件名含本次 tag 版本；③ `:waitfail` 分支、覆盖前校验 payload 与备份、先拉新 exe 再删暂存目录 | 成立，且有 `updatePolicy.test.ts`(18) + `updateScript.test.ts`(5) 兜住 |
| `config.ts` / `ai.ts` / `servers.ts`（另 `customSearchAliases` / `jvmPresets` / `playtime` / `presetMods` 同款） | `saveQueue = saveQueue.then(...)`：一次写盘失败后队列永久 rejected，之后所有 `persist()` 被跳过，设置/AI 配置/服务器列表静默丢失 | 统一 `saveQueue = saveQueue.catch(() => undefined).then(...)` | 成立，7 个文件已全部收敛为此写法 |
| `contentCache.ts` / `packReuse.ts` / `externalReuse.ts` / `modpacks.ts` | 复用文件时对 `mods/`、资源包也做硬链接，两个实例（或外部启动器）共享 inode，一边原地改写另一边跟着坏 | 只对 `versions/ libraries/ assets/` 这类版本清单管理的文件硬链接，其余复制；`modpacks.ts` 补传 `baseDir: minecraftDir` | 成立 |
| `src/renderer/src/store.ts` | 切换下载源时 `manifestLoading` 为真就直接 return，界面长期停在旧源的版本列表 | 去掉早退，改递增序号"最后一次写入者获胜" | 成立 |
| `AccountModal.tsx` | 弹窗卸载后设备码轮询不停，主进程会话挂到超时 | unmount 时清定时器 + `window.ccl.auth.cancelMicrosoft(sessionRef.current)` | 成立 |
| `KubeJsWorkbench.tsx` | 保存回包整条覆盖标签，等待期间的新输入丢失 | `applyFile(..., keepEdits)` 在本地已改动时保留当前 content | 成立 |
| `scripts/release-check.mjs` / `make-update-manifest.mjs` | ① 只比 SHA-256，版本/大小/URL 错也能过；② 增量包可能来自上一次构建的 `win-unpacked` | ① 增加 version/size/url 检查，声明了 incremental 却缺文件直接失败；② mtime 偏差 >30 分钟失败、`app.asar` 内版本必须等于待发布版本 | 成立 |
| `config.ts` 的 `sanitizeSettings` | 手改或损坏的 `config.json` 能让 `sanitizeSettings` 抛错 | 入参先确认真是对象，数组字段先 `Array.isArray` 再合并，坏数据回落 base；配套 `configPolicy.test.ts`(9) | 成立 |

---

## 3. 本轮新修

| 文件 | 问题 | 处理 |
|---|---|---|
| `src/main/core/zipPathSafety.ts`（新） | 服务端包来自第三方（贴吧、网盘、群文件），解压前的路径判定散落且不完整 | 纯函数模块：`zipEntryProblem` 拦绝对路径 / 盘符 / UNC / `..` 段 / 空字符 / Windows 保留名（`CON`、`NUL`、`COM1`…，带扩展名也算）/ 结尾点或空格；`planZipExtract` 产出解压计划，大小写重复条目只留第一条，文件与同名目录冲突直接拒绝；`isInsideRoot` 做落盘前的位置断言。**任一条不安全即整体拒绝**——包里有可疑路径说明打包过程本身不可信，逐条跳过只会让用户拿着半个服务端去开服 |
| `src/main/core/zipExtract.ts`（新） | 原来用 `zip.extractAllToAsync`，只依赖 adm-zip 自带"尽力而为"清洗 | `extractZipSafely` 逐条计算目标路径、断言仍在目标目录内再写盘；空目录条目单独建目录，0 字节文件照样落盘 |
| `src/main/core/serverPackCheck.ts` | 启动测试的解压改用安全实现；`inspectServerPack` 的 `zip-safety` 检查原先只拦绝对路径 / `..` / 空字符，漏掉 Windows 保留名、结尾点空格、同名冲突，且不含原因 | 改用 `extractZipSafely`，不安全时中止并给出条目名；`zip-safety` 复用 `zipEntryProblem`，详情里带上具体原因；解压阶段补进度回调 |
| `src/main/core/zipPathSafety.test.ts`、`zipExtract.test.ts`（新） | 上述规则此前零覆盖 | 17 条单测：各类恶意条目、大小写重复、文件/目录冲突、正常包结构、真实写盘后确认越界文件不存在 |
| `src/renderer/src/components/ConsoleDrawer.tsx` | 工作区里的版本把"读回上次选择"退化成了固定初值 `useState(true)` / `useState('all')`：控制台抽屉的折叠状态、筛选、自动滚动重启后全部丢失（功能回退） | 恢复为 `readConsoleFilter()` / `readConsoleToggle()` 读取 `localStorage` 的三个键，并加 `try/catch` 兜底（隐私模式、配额满时 `localStorage` 会抛错） |
| `src/main/core/config.ts` | 文件里有 6 处 GBK→UTF-8 乱码（4 处注释、1 处 `console.warn` 文案、1 处 `throw new Error('配置尚未加载')`），用户看到的报错是乱码 | 按 GBK 反解还原为正确中文，`git diff` 已确认不误伤其它中文 |
| `scripts/smoke-start.cjs` | `taskkill` 是异步的，收尾时立刻删临时目录必然 `EPERM`，且 `await` 写在了非 async 的 `setTimeout` 回调里（直接 `SyntaxError`） | `finish` 改成 async：等子进程 `exit`（最多 5 s）+ 500 ms，再 `rmSync` 重试 5 次 |

复验：改完后 `npm run typecheck`（node + web 两套）、`npm test`(54/54)、`npm run release:check`、`npm run test:download-log`、`npx electron-vite build`、`smoke-start` 全部重跑通过。

### 3.1 后续两轮（2026-12-13 / 12-14）

| 时间 | 内容 | 结果 |
|---|---|---|
| 12-13 | 增量包缺失改为中止发布；`app:open-path` / `app:reveal-path` 加 `shellPaths.ts` 白名单；`launcher.ts` 的 `terminateProcess` 加 `processGuard.ts` 命令行校验；内存回收加 `memoryTargets.ts` 收窄 | 单测 54 → 81 例（8 文件） |
| 12-13 | asar 完整性校验与增量更新的开关收敛到 `build/update-capability.json` 的 `asarSwap` 一个来源，`dist.mjs` 生成临时 electron-builder 配置 | `release:check` 新增 3 条配对断言 |
| 12-13 | 为保住增量而尝试「增量替换后重算 asar 头哈希并写回 exe 资源」 | 链路能跑通，但实测发现当前包 asar 头部无 integrity 块、保护强度低于预期，**未采用**，改动已丢弃；最终选择保留增量、关闭全局校验 |
| 12-14 | 内存专项：最小化/隐藏时主动回收；设置页新增「查看内存构成」；`backgroundThrottling: true` | 见下条实测 |

**内存实测（2026-12-14）推翻了早期报告的一条建议。** 早期《全面审查报告》写"空闲 613 MB、重操作后 1.57 GB"，并建议"重操作结束后主动调用 `releaseMemory`"。CDP 实测显示：渲染层 JS 堆仅 **6.2 MB**、DOM 606 节点、0 canvas、WebGL 走 Intel D3D11 硬件加速；强制 GC + 内存压力 + 对自身全部进程 `EmptyWorkingSet`，合计只回收 **4 MB**。也就是说那 520–600 MB 是活跃工作集而非垃圾，"主动回收"在这个场景里最多回收个位数 MB，该建议**已证伪、未采用**。

真正有效的是窗口不可见 1.5 秒后回收：实测 521 MB → 最小化后 **10 MB** → 恢复后 124 MB（私有提交仍 314 MB，属工作集换页而非真正释放）。详见交接手册第 09 节。

---

## 4. 发现的问题（按优先级）

### P0 · 本机无法产出与 0.60.80 一致的发布物
- `release/` 目录**0 个文件**；`release-dev/`、`release-0.35.0-build/` 是历史残留。
- `scripts/dist.mjs` 需要 `WINDLETTER_CURSEFORGE_API_KEY`，否则读 `D:/WindletterOut/curseforge.key`，两者都没有就 `exit 1`（有错误提示，但没有说明下一步该怎么做）。
- 交接文档第 01 节写的"本地 latest.json 是 0.60.55"对当前机器已不成立——现在连产物都没有。
- 建议：① 出包一律走 GitHub Actions 或一台有键的机器；② `dist.mjs` 缺键时打印可执行的指引；③ `release-check` 区分"没有产物"和"产物不一致"，避免 CI 误判。

### P1 · 越界动作一：内存优化会对**全系统**进程 `EmptyWorkingSet`（已收窄，2026-12-13）
- `src/main/core/memoryOptimize.ts:50`：`Get-Process | ForEach-Object { ... EmptyWorkingSet($_.Handle) ... }`，遍历系统所有进程，拿不到的句柄被 `catch {}` 吞掉。
- 另有一条"提权深度清理"：`src/main/index.ts:1116` `app:release-memory-elevated` 会写 `%TEMP%\windletter-memory\memory-elevated.ps1` 并以管理员执行 `NtSetSystemInformation` 清 standby list / working set。
- 触发面：设置页"深度清理"（`releaseMemory('system')`）、启动前优化（`launcher.ts`，默认关闭）。
- 影响：把别的应用的工作集也清空，表现为全系统短时卡顿；用户没被告知这是"动别人内存"。
- **处理**：新增 `src/main/core/memoryTargets.ts`（`selectMemoryTargets`），只回收当前用户交互会话里的启动器自身、`javaw/java`、Minecraft 工具进程，跳过会话 0 与 `PROTECTED_NAMES` 里的系统进程；进程快照读不到时回退到仅回收自身，绝不退回全系统。设置页文案同步改为"本用户的启动器与游戏进程"。提权深度清理保留（用户显式点击才触发），未再放宽。
- 余留：`app:release-memory-elevated` 仍清 standby list，属于显式操作，未做进一步限制。

### P1 · 越界动作二：结束游戏按 PID 直接 `taskkill /t /f`
- 现状：`running-game:stop` → `runningGame.ts` 的 `stopRunningGame()`，先用 `matchesGame()` 校验（命令行含 gameDir 或 versionId，或镜像名是 `java(w).exe`）再杀；`launcher.ts:722` 的 `terminateProcess` 则直接对会话里的 pid 执行 `taskkill /t /f`，没有任何校验。
- 风险：主进程内会话的 pid 失效（进程已退出、pid 被系统复用）时，直接杀可能命中无关进程。
- 建议：会话结束路径也先走一次 `inspectProcess`，确认命令行属于本次启动再杀。

### P1 · 越界动作三：`app:open-path` / `app:reveal-path` 无路径白名单
- `src/main/index.ts:1234` 与 `:1240`：只校验"是非空字符串"，随后 `shell.openPath(path)` / `shell.showItemInFolder(path)`。`app:open-external` 有 `^https?://` 校验，这两条没有。
- 当前渲染层只加载本地页面（`nodeIntegration:false`、`contextIsolation:true`），所以不是远程代码执行；但一旦渲染层被 XSS 或第三方内容污染，就能让系统执行任意路径。
- 建议：限制在数据根 / 游戏目录 / 实例目录 / 日志目录之内，与 `zipPathSafety.isInsideRoot` 共用同一套工具函数。

### P1 · 自动化测试仍有大量空白（88,661 行源码 / 54 条用例）
- 已覆盖：思考参数映射、配置清洗与令牌封装、更新策略、增量脚本结构、服务端包 ZIP 路径安全与解压。
- 完全没覆盖的大文件：`src/main/index.ts`(3,849)、`translation.ts`(2,587)、`kubeJsIndex.ts`(2,131)、`net.ts`(1,598)、`contentLedger.ts`(1,535)、`updater.ts`(1,530)、`serverPackCheck.ts`(1,558)。
- 交接文档第 12 节点名要补的：外部实例删除边界、汉化保护标记、模组依赖判定——仍无样本。
- 建议顺序：`make-update-manifest.mjs` / `release-check.mjs`（纯 node，最容易）→ `packReuse` 的可链接判定 → `serverPackCheck` 的 jar 读取与分类器 → 汉化受保护标记。

### P2 · 渲染进程未开 sandbox
- `src/main/index.ts:3898`：`sandbox: false, contextIsolation: true, nodeIntegration: false`。preload 暴露了约 224 个 IPC 入口。
- 建议评估开 sandbox 的可行性（preload 里不能再用 `require('fs')` 一类能力，需要先审计 preload）。

### P2 · 令牌明文回退无提示
- `config.ts` 的 `sealToken`：`safeStorage.isEncryptionAvailable()` 为假时**回退成明文写入**，不留任何提示；`openToken` 在同情况下返回空串，用户表现为"微软账户突然掉登录"。
- 建议：写盘前 `console.warn` + 设置页提示，或直接拒绝写明文。

### P2 · 字节级编码卫生
- 本轮修了 `config.ts` 的 6 处乱码。建议加一条 `release:check` 断言：`src/**` 与 `scripts/**` 里不得出现 U+FFFD 或 GBK 反解得出的乱码片段。

### P3 · 单文件过大
- `src/main/index.ts` 3,849 行（窗口 + 托盘 + IPC + 生命周期全在里面）、`translation.ts` 2,587、`kubeJsIndex.ts` 2,131、`SettingsPage.tsx` 1,986、`KubeJsRecipeBuilder.tsx` 1,996。
- 托盘/退出竞态就是这类结构的典型后果。建议 `index.ts` 至少拆成"窗口与托盘 / IPC 注册 / 生命周期"，IPC 注册按域分模块，只搬代码不改行为。

---

## 5. 可复验的操作顺序

```bash
cd /d/agent开发喵/CyanCraft-Launcher
npm run typecheck
npm test
npm run test:download-log
npm run release:check
npx electron-vite build
node scripts/smoke-start.cjs --timeout 15000
```

需要"完整发布检查"时，必须在有产物、有键、工作区干净的机器上跑；本机跑的 `release:check:full` 只能证明"文件不存在"。

---

## 6. 尚需人工确认

1. 0.60.80 的公开 Release 是否需要重新出？本机无法产出。
2. 增量包缺失时"报错停止"还是"只发整包"——交接文档第 12 节要求定，代码目前是跳过并 warning。
3. `optimizeMemoryBeforeLaunch` / 深度清理是否保留"动全系统"的语义。
4. UI 点击级回归（`ConsoleDrawer`、`AccountModal`、`KubeJsWorkbench`、设置页）需要在能截图的会话里补做。
