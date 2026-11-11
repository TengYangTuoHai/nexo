# Nexo daemon 化计划

> 审核状态：原始架构草案，尚不可直接按 S0–S4 实施。已对照当前源码、nsh 0.4 和 T3 参考实现完成审查；关键修订、推荐设计及逐项派工要求见 [Daemon 计划审查与实施指引](daemon-plan-review.md)。涉及进程生命周期、线程归属、恢复协议和阶段顺序时，以审查指引为准。

把 Nexo 从「UI 进程直接持有 pi 子进程」拆成「GUI + 独立 daemon」，为后续连接其他机器做准备。
参考实现：T3 Code（`/Volumes/T7-1T/dev/github/t3code`），下文所有 T3 文件名都相对该仓库。

## 1. 为什么要拆

现在 `src/lib.rs` 的 `PiSession` 在 nsh host 进程里直接 `Command::new("pi").arg("--mode").arg("rpc")`，
于是三个问题是结构性的，补丁解决不了：

| 问题 | 根因 |
|---|---|
| 双击 `Nexo.app` 报 `Could not start Pi using 'pi': No such file or directory (os error 2)` | GUI 由 launchd 拉起，不继承 shell 的 `PATH`，`~/.pi/agent/bin/pi` 找不到 |
| 之后每次操作变成 `Pi is not running yet.` | `start()` 失败后 `stdin` 为 `None`，后续 RPC 全部返回这句，把真实错误盖掉；红横幅 `connectionError` 不会自己清 |
| 关窗口 / 热重载会杀掉 pi | `App.tsx` 的 `cleanup(() => pi.shutdown())` 与 pi 同生命周期 |

拆完之后：pi 的父进程是 daemon，daemon 有自己的生命周期、重启策略和环境；GUI 随便重载。

一个硬约束决定了「环境补水」必须在 daemon 里做：nsh 的 `process.spawn` **不能传自定义 env**，
子进程只拿到 `PATH / HOME / TEMP / TMPDIR / LANG / LC_*` 这个固定子集（`.nsh/types/process.d.ts`）。
所以 GUI 无法把补好的 PATH 递给 daemon —— daemon 必须自己补水，这样它被 GUI 拉起、被 launchd 拉起、
被 SSH 拉起都能跑。

## 2. 目标架构

```
Nexo.app (nsh：UI + 一个 WS 客户端)
        │  ws / wss，JSON 帧，类型化方法表
        ▼
nexo-daemon (Rust：std 线程 + std net，帧层自带；不用 tokio/axum)
        ├─ pi --mode rpc 子进程（每个 workspace 一个）
        ├─ SQLite：事件日志 + 投影 + 命令回执（~/.nexo/state.sqlite）
        ├─ git / worktree 操作
        └─ 环境解析：PATH 补水 + pi 可执行文件定位
```

GUI 是薄客户端，同一套协议可以连本机 daemon，也可以连另一台机器上的 daemon。

## 3. 对照 T3 Code 的映射

| T3 Code | Nexo 对应 |
|---|---|
| `apps/desktop`（Electron GUI） | `Nexo.app`（nsh） |
| `apps/server`（Node daemon） | `crates/nexo-daemon` |
| `packages/contracts`（Schema 单一真源 + 协议版本） | `crates/nexo-proto`（serde 类型 + 版本协商） |
| `packages/client-runtime/connection` | `src/daemonClient.ts` |
| `persistence/OrchestrationEventStore`（SQLite + `Migrations`） | `nexo-core::store`（rusqlite） |
| `orchestration-v2/ProjectionStore` | `nexo-core::projection`（把 `src/threads.ts` 的 fold 搬过去） |
| `orchestration-v2/EventSink` + `ThreadLiveEventCoalescer` + `LiveStreamBudget` | `nexo-core::sink` |
| `orchestration-v2/CommandReceiptStore` | 命令幂等（`commandId` → 回执） |
| `orchestration-v2/ProviderEventIngestor` | `nexo-core::pi_bridge`（现 `src/lib.rs` 的 reader thread） |
| `shared/shell.ts` + `server/os-jank.ts` + `desktop/src/shell/DesktopShellEnvironment.ts` | `nexo-core::env` |
| `desktop/src/backend/DesktopBackendManager.ts`（fd3 bootstrap、readiness、退避重启） | `src/daemonClient.ts` 的 supervisor |
| `contracts/src/environment.ts` 的 `ExecutionEnvironment` + `server/src/cli/pair.ts`（URL + 终端 QR） | Nexo 的 Environment 列表 + 配对 |
| `POST /api/auth/websocket-ticket`（`contracts/src/environmentHttp.ts:584`） | 同 |
| `ORCHESTRATION_PROTOCOL_VERSION` + `x-t3-orchestration-protocol` + `clientCapabilities` | `NEXO_PROTOCOL_VERSION` + 握手 header + capabilities query |
| `packages/ssh/tunnel.ts`（`ssh -L` + 远端 `sh -s` 脚本） | S3 的远端接入 |

Nexo 现有的 `epoch` / `seq` / snapshot / cursor 模型就是 T3 的 `EventStore` + `ProjectionStore` 的雏形，
只是放错了进程，而且被 nsh `Storage` 的 5 MB 上限卡住。

## 4. 目录与 crate 布局

```
crates/
  nexo-proto/     协议类型：命令、事件、投影快照、错误；无 IO
  nexo-core/      pi bridge、projection、runtime manager、env、git/worktree（lib，不含 HTTP、不含 SQL）
  nexo-store/     SQLite：事件日志、实体投影、命令回执（native-only）
  nexo-service/   用例层：把 store + projector + runtimes 组合成方法表（daemon 调它）
  nexo-daemon/    可执行：HTTP 发现 + WS 方法表 + 订阅调度
src/
  daemonClient.ts 连接、重连退避、请求/响应配对、事件流 → 信号
  lib.rs          只保留 DaemonClient 的 nsh class 绑定（或整层删除，改走 nsh/websocket）
App.tsx           只改连接段（现 1267–1310）
```

`nexo-core` 不依赖 nsh-core，daemon 与 app 都能用同一份实现。

> T4 之后实际落成的边界：store 独立成 `nexo-store`（core 不依赖它），命令/回执/派发的用例层
> 独立成 `nexo-service`（依赖 core + store + proto）。T5 的 daemon 只需要依赖 `nexo-service`。
> 计划里写的 `nexo-core::sink`（合并与直播预算）落在 `nexo-daemon::session`：合并键是
> (订阅, 实体类型, 实体 id)，预算是每订阅的，属于连接层而不是 core。

## 5. 协议

> 当前协议为 protocol v2（2026-11-11 R2 修订，见 [验收记录](daemon-reliability-acceptance.md)）：权威定义是 `crates/nexo-proto`（类型、方法表、上限、
> fixtures）与生成的 `src/protocol.ts` / `src/protocolFixtures.ts`。本节保留的是
> 设计理由；与 crate 不一致时以 crate 为准，改协议要改 Rust 侧再重新生成。

### 5.1 方法表

照 T3 的 `ORCHESTRATION_V2_WS_METHODS`（`contracts/src/orchestrationV2.ts:3610`），
方法名带命名空间，payload / 成功值 / 错误通道都在 `nexo-proto` 里定义：

```
pi.send / pi.steer / pi.followUp / pi.abort / pi.newSession / pi.switchSession /
pi.setModel / pi.availableModels / pi.refreshState …
threads.list / threads.create / threads.rename / threads.settle / threads.archive
workspace.probe / workspace.branches / workspace.createWorktree / workspace.removeWorktree
subscribe.shell / subscribe.thread / subscribe.commandOutput
environment.info / environment.ping
```

### 5.2 命令与幂等

- 请求：`{commandId, method, payload}` → `{commandId, ok, data | error}`。
- daemon 存 `command_receipts`，同一 `commandId` 重放返回原回执（T3 的 `CommandReceiptStore`）。
  重连重发不会重复发 prompt。

### 5.3 订阅 = 先快照再 live

照 T3 的 `threadSnapshotThenLive`（`apps/server/src/ws.ts:968`）：

1. 客户端 `{method:"subscribe.thread", threadId, cursor}`；
2. daemon 推投影快照；
3. 重放 `seq > cursor` 的事件，重放窗口受 `RESUME_MAX_GAP` 与 `REPLAY_PAYLOAD_BUDGET` 限制，
   超了就回 `resync_required`，客户端重新取快照；
4. 追上后发 `{kind:"synchronized"}`，之后推 live。

### 5.4 版本与能力

握手带 `x-nexo-protocol: 1` 与 `clientCapabilities`（T3 的 `CLIENT_CAPABILITIES_QUERY_PARAM`）。
老客户端连新 daemon 时按能力降级，而不是崩。

### 5.5 鉴权

- 本机：daemon 启动时在 `~/.nexo/token`（0600）写随机 token；GUI 读它。
- 跨机器：HTTP 鉴权换短效 WS ticket，再用 ticket 开 WS（T3 的 `webSocketTicket`）。

## 6. 持久化

`~/.nexo/state.sqlite`，rusqlite + 版本化 migrations（T3 的 `persistence/Migrations.ts`）：

```sql
events(id, seq, epoch, epoch_seq, thread_id, type, payload_json, command_id, created_at)
projections(key, seq, payload_json, saved_at)
command_receipts(command_id, thread_id, ok, payload_json, created_at)
environments(id, base_url, label, platform, capabilities_json, added_at)
```

- `seq` 由 daemon 单调分配（现在 per-pi 的 `seq` 降级为 `epoch_seq`）。
- 投影按 thread + shell 分层存，避免每次读全量。
- **旧数据不迁移**：`Storage` 里的 `nexo.threads.log.v1` / `nexo.threads.snapshot.v1` 在 S2 直接删除，
  `src/threads.ts` 里 UI 侧持久化整段作废。

## 7. 性能与背压

nsh 的 WebSocket 客户端：**单条消息 ≤ 8 MiB；积压 8 条或 8 MiB 未读就停止读网络**
（`.nsh/types/websocket.d.ts`）。daemon 必须主动做背压，否则远端 UI 一卡就无界堆积。

照抄 T3 的参数：

| 机制 | T3 常数 | Nexo |
|---|---|---|
| live 事件合并窗口 | `COALESCE_WINDOW = 50ms` | 50 ms |
| 待合并上限 | `MAX_PENDING_UPDATES = 512` | 512 |
| 每条 live 流条目上限 | `LIVE_STREAM_MAX_ITEMS = 1_000` | 1000 |
| 每条 live 流字节上限 | `LIVE_STREAM_MAX_SERIALIZED_BYTES = 8 MiB` | 8 MiB |
| 重放窗口 | `SHELL_RESUME_MAX_GAP = 1_000` / `REPLAY_PAYLOAD_BUDGET = 8 MiB` | 同 |
| 大帧拆分 | `splitLargeSocketFrames`（`ws.ts:3647`） | 必须做 |

合并只针对「整实体替换」类事件（streaming 的 assistant_message / reasoning / command_execution 等），
**幸存者保持原 seq** —— 否则 resume cursor 会跳过中间更新（T3 `coalesceLiveUpdatedEvents` 的注释专门强调这点）。

同时删掉现在 `App.tsx` 的 `setInterval(pi.poll, 60)` 轮询，改成推流。

## 8. 进程监管

**GUI → daemon**（照 `DesktopBackendManager.ts`）：

- 启动：`nsh/process` spawn 本机 daemon（`nsh.json` 要加 `capabilities.process.execute`），
  或连接用户自己起的 daemon（开发期）。
- readiness：`GET /.well-known/nexo/environment`（T3 的 `BACKEND_READINESS_PATH`）。
- 崩溃重启：退避，连续 3 次起不来就停止重试并在 UI 报明确原因
  （T3 的 `STARTUP_FAILURE_RESTART_ATTEMPTS = 3`，注释："Three restarts without readiness is about 2 s of backoff"）。

**daemon → pi**（照 `provider-pi/src/server/adapter.ts:2390`）：

- pi 退出 → 该 workspace 的 runtime retire，thread 标 `error`（"Pi process exited unexpectedly."），
  事件流 fail；下一条命令重新起一个 runtime。不留僵尸状态。
- 错误文案按三种分开：找不到可执行文件 / 进程中途退出 / 当前没有进程。

## 9. 环境解析（修掉当前 bug 的那一节）

`nexo-core::env`，照 `shared/shell.ts` + `server/src/os-jank.ts`：

1. `PI_BINARY`（绝对路径或名字）优先；
2. 扫进程 `PATH`；
3. 找不到 → 跑 login shell 取 PATH：候选 `$SHELL` → `getpwuid().shell` → `/bin/zsh`，
   `shell -ilc "printenv PATH"`（marker 包裹输出，5 s 超时，detached，SIGKILL）；
4. macOS 兜底：`launchctl getenv PATH`（2 s 超时）；
5. 合并：shell/launchctl 在前、继承的在后、去重；结果缓存到 `~/.nexo/shell-environment.json`（0600，
   `.tmp` + rename 原子写），下次启动先用缓存、后台再探测（T3 的 `DesktopShellEnvironment`）；
6. 可执行文件解析结果带 30 s TTL 缓存，**显式路径不进缓存**（T3：cached misses 会让新装的二进制 30 s 看不见）。

另外加设置项 **Pi binary path**（对齐 T3 的 `makeBinaryPathSetting("pi")`），空则 `pi`。

**工作区**：不再依赖 `std::env::current_dir()`（Finder 启动时是 `/`）。workspace 由 project 显式持有，
thread 的 worktree 路径挂在 thread 上（对齐 T3 的 `Project.workspaceRoot` + `ThreadEnvMode = local | worktree`）。

## 10. 多环境与远端

- `Environment { id, baseUrl, label, platform{os,arch,machine}, capabilities, addedAt }`（照 `contracts/src/environment.ts`）。
- 探活：`GET /.well-known/nexo/environment`，返回平台、版本、能力、协议版本。
- 配对：daemon 打印 URL + 终端 QR（照 `server/src/cli/pair.ts` 的 `renderTerminalQrCode` / `buildPairingUrl`），
  GUI 扫码或粘贴 → 存 token。
- 隧道：**SSH `-L`**（照 `packages/ssh/tunnel.ts`：`ssh -L <local>:127.0.0.1:<port> host` + 远端 `sh -s` 脚本装/起 daemon）。
  Tailscale serve 以后再说。
- project / thread 都带 `environmentId`，顶栏切环境。

## 11. 分阶段

每阶段都可发布，都有明确验收。

### S0 — 拆 crate，行为不变

- `src/lib.rs` → `crates/nexo-core`（lib）+ nsh 绑定层；`nexo-proto` 先放 pi RPC 的事件类型。
- 验收：`nsh test` 全部现有测试绿；`nsh check`（含 `cargo check`）无新警告；行为零变化。

### S1 — daemon 化（本机）+ 修当前 bug

- `crates/nexo-daemon`：std 线程 + std net，方法表、snapshot-then-live、分帧、流预算（已做，见
  `docs/daemon-plan-review.md` 的 T5 结果）。
- `src/daemonClient.ts`：保持与现在 `PiSession` / `Workspace` 相同的方法面，`App.tsx` 只改连接段。
- 同时做：`nexo-core::env` 的 PATH 补水与 binary 定位、pi 死了 retire + 下次命令重启、错误文案分开、
  Pi binary path 设置项。
- 验收：
  - 双击 `.nsh/out/Nexo.app` 能起 pi 并出 `get_state` 响应；
  - `kill` 掉 pi 后 UI 自动恢复，横幅文案准确；
  - `nsh test` 用假 daemon 全绿；
  - 记录一次冷启动到 `ready` 的耗时（PATH 探测走缓存路径时不应超过 300 ms）。

### S2 — 存储搬到 daemon

- rusqlite + migrations；`EventStore` / `ProjectionStore` / `CommandReceiptStore`；
  `src/threads.ts` 的 fold 搬到 Rust，UI 只渲染投影快照。
- 删除 `Storage` 的 `nexo.threads.*` 键（旧数据不迁移）。
- 验收：断线重连只补 delta；事件不再被裁剪；5 MB 上限不再是约束；
  1000 条事件的 thread，重连重放 < 100 ms（本机 loopback）。

### S3 — 多环境

- Environment 存储与探活、配对 URL + QR、SSH `-L` 隧道、远端 daemon 的安装/启动脚本。
- 验收：从本机 GUI 连到另一台机器上的 daemon，能开 thread、发消息、看 transcript；
  隧道断开后自动重连并 resume。

### S4 — 环境维度 UI

- project / thread 带 `environmentId`；顶栏环境切换；远端环境显示平台 / 版本 / 能力。

## 12. 明确不做（至少现在不抄）

cloud relay、boot service 自更新、mobile device 管理、guest share、checkpoint / rollback、
PR review guides、Tailscale serve。这些是 T3 Code 的产品面，不是 Nexo 的骨架。

## 13. 依赖

| 依赖 | 用途 |
|---|---|
| `tokio` | 异步运行时（定时器、任务、channel） |
| `axum` | HTTP 路由（readiness、ticket、静态探活） |
| `tokio-tungstenite` | WS upgrade 与帧 |
| `rusqlite` | 事件日志 / 投影 / 回执 / 环境 |
| `serde` / `serde_json` | 协议编解码 |
| `thiserror` | 错误分层 |

`nexo-core` 里 pi 的 reader 保持 `std::process` + 线程，用 `tokio::sync::mpsc` 接进 async 侧，
现有 RPC 读取逻辑不重写。

## 14. 风险与待确认

1. nsh 的 WS 客户端需要 `nsh.json` 里 `capabilities.network.hosts` 授权；spawn daemon 需要
   `capabilities.process.execute`。S1 开工前先确认这两项在 nsh 0.4 的确切写法。
   已核实（nsh-core 0.4.0 `access.rs`）：`allows_websocket` 复用 HTTP grant（`ws:` 按 `http:` 判），
   host grant 的 `port` 省略即任意端口——所以 daemon 的动态 loopback 端口一条 host grant 就够。
   消息上限也已核实为 8 MiB（`websocket/native.rs` 的 `LIMIT`），与 `MAX_FRAME_BYTES` 相等。
2. daemon 的打包与分发：本机由 GUI 带一个二进制；远端由 SSH 脚本装。版本协商（协议版本 + daemon 版本）
   要在 S3 前定死策略。
3. SQLite 并发：单写多读，写全部串行到一个任务；投影更新与事件 append 同事务。
4. 远端 token 的存储位置（GUI 侧 `Storage` 还是 daemon 侧）—— 倾向 daemon 侧，GUI 只存「连哪个环境」。
