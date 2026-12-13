# 第三轮补充：安全面抽查记录（2026-12-13）

本文件记录接手审查第三轮对"渲染层被污染后能做什么"这一威胁模型的实际抽查结果，作为 `docs/handoff-review-0.60.80.md` 第 4 节的证据补充。

## 已核实的防护（现状成立）

| 面 | 现状 | 证据 |
|---|---|---|
| 渲染层 | `sandbox: false`，但 `contextIsolation: true`、`nodeIntegration: false` | `src/main/index.ts:3898` |
| 导航 | `setWindowOpenHandler` 只放行 http(s) 并用系统浏览器打开；`will-navigate` 拦截任何非当前 URL 的跳转 | `src/main/index.ts:3946-3952` |
| HTML 注入 | 全仓库无 `dangerouslySetInnerHTML` / `innerHTML =` / `srcDoc` / `webview` | `grep -r dangerouslySetInnerHTML src/renderer` → 0 命中 |
| 外链 | `app:open-external` 只接受 `^https?://` | `src/main/index.ts:1229-1231` |
| KubeJS 读写 | 相对路径校验 + `safeKubeJsPath` + `assertRealPathInside`（含符号链接解析），2 MB 上限 | `src/main/core/packWorkshop.ts:514-542` |
| KubeJS 配方读取 | 索引内的相对路径再做 `relative()` 越界判定 | `src/main/core/kubeJsIndex.ts:2100-2107` |
| 实例搬运 | 版本 id / jar 名 / 索引名都过 `VERSION_ID` 正则 | `src/main/core/instanceTransfer.ts:115,128,150` |
| 服务端包静态检查与解压 | 本轮新增 `zipPathSafety.ts` + `zipExtract.ts`，17 条单测 | 见审查报告第 3 节 |

## 本轮已收窄（同日晚间，用户确认后实施）

| 原问题 | 现在的实现 | 单测 |
|---|---|---|
| `app:open-path` / `app:reveal-path` 无路径白名单 | 新增 `core/shellPaths.ts`：`collectShellPathRoots()` 汇总配置/缓存/日志/游戏目录、各实例目录及其子目录、运行时目录；`checkShellPath()` 越界拒绝，独立文件需精确命中白名单。`index.ts` 两处 handler 先校验再调 `shell` | `shellPaths.test.ts` |
| 内存优化对全系统进程 `EmptyWorkingSet` | 新增 `core/memoryTargets.ts`：只取当前用户会话里的启动器自身、`javaw/java`、Minecraft 工具进程，跳过会话 0 与系统关键进程；快照读不到时回退到仅回收自身 | `memoryTargets.test.ts` |
| `terminateProcess` 直接 `taskkill /t /f` | 新增 `core/processGuard.ts`：先经 `runningGame.inspectProcessDetails()` 取命令行，需含本实例游戏目录或版本号，否则只认 java/java(w)；进程已退出直接返回 | `memoryTargets.test.ts` 内的 processGuard 用例 |

## 仍然敞开的（对应报告 P1/P2）

1. 渲染进程未开 `sandbox`，preload 暴露约 224 个 IPC 入口；开 sandbox 需要先审计 preload 里的 Node 能力调用。
2. 提权路径 `app:release-memory-elevated`（`index.ts:1116`）仍会清空待机/已修改列表，且需管理员权限；这是用户主动点“深度清理”才触发的显式行为，未做进一步限制。
3. `index.ts` 等其他 IPC handler 的入参仍只有零散校验，尚无统一的“入参 schema”层。

## 复核方法（可重跑）

```bash
grep -rn "dangerouslySetInnerHTML\|innerHTML\s*=\|srcDoc\|webview" src/renderer/src
grep -n "sandbox:\|contextIsolation:\|nodeIntegration:" src/main/index.ts
grep -n "ipcMain.handle('app:open-path'\|ipcMain.handle('app:reveal-path'" src/main/index.ts
grep -rn "extractAllTo\|extractEntryTo" src
npx vitest run src/main/core/shellPaths.test.ts src/main/core/memoryTargets.test.ts
```
