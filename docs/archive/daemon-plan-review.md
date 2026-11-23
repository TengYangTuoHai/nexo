# Daemon 计划审查与实施指引

> **同日发布故障补充：** 默认 `.nsh/out/Nexo.app` 可缺少 helper，
> 此前只验证另一个完整 release 目录不能证明默认发布入口正确。
> 正式入口现为 `make package` → `dist/`，并验证实际 ZIP；离线设置保留启动原因并可恢复。
> 用户再次报告新版安装错误后，又复现并修复了 `0644` helper 在发现阶段被误判缺失、
> 无法进入已有 staging 的问题。目标机器根因仍待 Copy details 确认，不能标为已解决。
> 详见 [发布故障复核及 T3 对齐边界](macos-release-validation.md)。不能宣称所有行为与 T3 一致。

> **2026-11-11 R1–R3 实施复核：可靠性修复已落地，T7 仍有明确余项。**
> 用户已批准重构。当前 protocol v2 / schema 7 已修复投影提交污染、跨窗口与跨订阅恢复、
> 失联命令身份丢失、项目/工作目录恢复和长历史分页问题，并已运行原生双窗口、kill daemon/Pi
> 与移动 release 包的生命周期验收。当前实现与结果见
> [可靠性验收记录](daemon-reliability-acceptance.md)；基线复现保留在
> [实现审查](daemon-implementation-audit.md)。
> 下文旧任务记录的数字和“未做”描述属于当时状态，以本次验收记录为准。T8 尚未开始。

最初的设计审查结论：**方向可行，原计划需要修订后再交给实现模型。** 当时版本是架构草案，还不是可逐项执行的规格。主要缺口涉及进程生命周期、线程状态归属、异步接口、恢复协议和外部命令的一致性。

最初的审查只审核与补充设计，没有实施 daemon，也没有批准在当前代码中直接展开大规模重构。下面保留推荐实施基线、顺序及后续实施记录；当前完成程度以文首的实现复核为准。采纳本指引后，按任务逐个交给实现模型，不要一次要求完成 S0–S4。

原文：[daemon-plan.md](daemon-plan.md)。本指引中的修订优先于原文中对应的描述。

## 1. 审查依据与事实修正

已核对本仓库的 `Cargo.toml`、`nsh.json`、`src/lib.rs`、`src/threads.ts`、`src/workspace.ts`、`App.tsx` 及相关现有测试，也抽查了原文引用的本地 T3 实现。

| 原文表述 | 当前代码或依赖的实际情况 | 实施含义 |
| --- | --- | --- |
| PATH 问题是结构性的，必须靠 daemon 修复 | `src/lib.rs:119` 直接用 `PI_BINARY` / `pi` 启动；定位 executable 和为子进程设置 PATH 可以独立修复 | daemon 的理由是任务生命周期、状态归属和远端接入；不要把“拆 daemon”当作修 PATH 的唯一方法 |
| `process.spawn` 只有固定环境变量子集 | `.nsh/types/process.d.ts:57` 还明确允许 `capabilities.process.env` 授权的名称，但没有 per-spawn 自定义 env 参数 | 补全环境的逻辑仍应属于 core；“不能传自定义 env”不等于“不能继承额外变量” |
| GUI 用 `process.spawn` 启动独立 daemon | nsh-core 0.4.0 的 `src/runtime/process.rs:1–10` 明确说 VM 消失时杀掉所有子进程；`spawn` 还注册了 cleanup kill | 单纯换子进程名字不能实现 daemon 跨 GUI 热重载存活，必须改变启动方式 |
| S2 用 `nexo.threads.*` 泛称旧 Storage 键 | 当前 `src/threads.ts:127–128` 实际使用 `nexo.threads.snapshot.v1` / `nexo.threads.log.v1`；原文 §6 也列出了这两个确切名称 | 清理逻辑以实际常量为准，不能把阶段描述中的泛称当成可直接删除的键名 |
| fold 在 `src/threads.ts` | `App.tsx:801` 的 `handlePiEvent` 还负责文本增量、工具结果、队列、prompt 去重、intent 等 | 只翻译 `applyEvent` 会丢掉当前会话的主要行为 |
| 现有 epoch / seq 模型已经可以恢复 | `ingest` 自行生成新 seq，不按 `(epoch, 原始 seq)` 去重；`applyEvent` 读取当前 `activeId` | 可参考概念，不能原样移到多 runtime daemon |
| 事件不再裁剪 | 当前还有 `LOG_CAP=400`、`MESSAGES_PER_THREAD=200`，工具输出和思考分别有预览长度限制 | 区分完整持久化、分页读取、UI 预览和流缓冲；不能仅替换 Storage |
| `App.tsx` 只改连接段 | 调用方广泛依赖同步返回错误字符串，例如 `workspace.probe` 的 JSON 字符串与 `pi.availableModels() || pi.availableThinkingLevels()` | 所有受影响的调用链都要显式改成异步，不能靠兼容 facade 掩盖 |

T3 引用只用于学习具体机制。不要复制其产品功能、框架依赖或常数后宣称具有同样的保证。源码行号会变动，实施时按符号定位。

## 2. 必须先解决的问题

### P0-1：daemon 仍会被 GUI 清理

原计划 §8 采用的 nsh `process.spawn` 会把 daemon 继续放在 VM 的子进程监管下。热重载或退出时，nsh 会杀进程组。这直接破坏本次改造的核心验收。

推荐 S1 保留一层很薄的 Rust native bootstrap：定位 bundled daemon、确保本机实例存在、返回连接信息。由它通过独立于 VM 的启动机制启动 daemon。S1 的 macOS 实现采用 native `Command` 启动，并建立独立 session / process group，stdin 置空、stdout/stderr 写受限日志，不注册 VM cleanup kill；回收 child 的等待工作在线程中执行。bootstrap 的 Drop 不终止 daemon。

bootstrap 只拥有“发现/启动”的职责，不持有 Pi，不实现 WS RPC，不成为第二个 runtime manager。GUI cleanup 只关自己的连接、定时器和订阅。CLI 显式 stop / OS 终止才关闭 daemon，daemon 负责终止并回收自己的 Pi 进程树。

必须先做真实热重载、关闭 GUI、重新打开的验证。仅用 `cargo run nexo-daemon` 留在终端里，再证明 GUI 能连上，不算通过。若这种 native 启动方式在实际包中不能成立，停止实现并给出具体的 service/launcher 替代方案，不要临时换回 nsh spawn。

### P0-2：runtime 的归属互相冲突

原计划的“一 workspace 一个 Pi”与线程级状态、多个 GUI 和后台任务没有配套规则。同一个 Pi 只有一个当前 session，多个 thread 共用时，`switch_session` 会改变后续无 threadId 的事件属于谁。

推荐基线：**一个活动 thread 对应一个独立 Pi runtime，按需启动。** 相同 checkout 可以有多个 thread，但不能共享一个当前 session。是否允许在同一目录同时修改文件属于产品约束，不通过共享 Pi 进程解决。

- `RuntimeManager` 以 `threadId` 索引 runtime；每个 runtime 拥有不可变的 `threadId`、`runtimeId/epoch` 和 workspace 路径。
- 每个 runtime 的命令串行下发，RPC `id` 映射到 `{commandId, threadId, runtimeId}`；不能只凭 response 的 `command` 字段配对。
- reader 在读到事件时就附上归属；投影不读取 GUI 的 `activeThreadId`。
- 切换选中的 thread 只改变 UI 订阅，不停止或切换另一个 thread 的 runtime。
- GUI 重连不能把仍在 daemon 里运行的 thread 标成 interrupted；这只在 daemon 恢复时发现旧 runtime 已不存在，或真实进程异常退出时发生。
- S1 先设一个明确的运行进程上限（建议 `MAX_PI_RUNTIMES=4`）。达到上限时仅回收没有运行、队列、待回复对话或在途命令的空闲 runtime；没有可回收项就返回 `RUNTIME_LIMIT_REACHED`。不要静默中断任务，也不要无界启动进程。
- 回收后保留 session 文件和投影；下一次使用先恢复 session，再执行命令。

如果产品最终选择 workspace 级串行 runtime，需要重新设计 session 切换、后台运行和 busy 拒绝规则，不能让实现模型在代码中自行二选一。

### P0-3：权威状态迁移范围不足

原计划把持久化和 Rust 投影推迟到 S2，却在 S1 要求 snapshot/live、GUI 重载后续跑和可靠重连。没有 daemon 端的完整状态，S1 很难独立交付这些保证。

推荐将**最小完整投影、SQLite 和命令回执提前为本机 daemon 可发布的前提**。不用在中间维持 TS/Rust 两套业务规则。crate 提取与协议开发可以独立合并，但不是每个内部任务都可以独立发布。

状态所有权按下表执行：

| 状态 | 权威拥有者 | GUI 的职责 |
| --- | --- | --- |
| project 根路径、thread 与 session/worktree 的关系、标题、settle/pin/archive | core service + SQLite | 发命令，显示投影 |
| run 状态、消息、streaming 文本、思考、工具调用及结果、Pi 队列、pending dialog | core projector，来自 Pi 事件与 daemon 命令 | 应用实体替换/删除，渲染 |
| prompt 发送记录、intent、Pi echo 去重、队列 clear/re-send 协调、待工作树完成后的发送 | core command/runtime 层 | 发一个完整用户意图，显示结果 |
| active thread、搜索词、草稿、弹层、hover、展开状态、队列文本编辑草稿 | GUI 本地状态 | 自己管理，不写进全局 thread 投影 |
| 时间相关的纯显示，如 Working 宽限期、相对时间 | 从 daemon 时间戳派生 | 保留纯显示 selector；不改写业务状态 |

对 `App.tsx` 的迁移必须覆盖 `handlePiEvent`、`sendMessage`、`pendingLocalUserMessages`、`pendingIntents`、`queueRewrite`、`pendingSend`、`handleWorkspaceEvent`。模型目录属于响应缓存，不需要把整个目录当成 thread 持久状态；所选 model/thinking level 仍从 Pi 的确认结果更新。

旧 `loadStore()` 的“加载时把所有运行标 interrupted”规则必须删除。daemon 启动恢复才有权做这种状态转换。

### P0-4：快照恢复流程会重复应用，且可能漏并发事件

原计划 §5.3 的“先发当前快照，再重放旧 cursor 之后的事件”不正确。若快照已经包含这些事件，客户端会重复处理。T3 实际也区分 replay 与 snapshot 两条路径。

推荐协议明确分两条：

1. **首次订阅、客户端没有基线、storeId 不匹配、cursor 超前或重放超预算**：返回序号为 H 的一致快照，随后只发 `seq > H` 的事件。
2. **客户端保留了匹配 cursor 的投影基线，且可恢复**：不发快照，只补 `(cursor, H]` 引起的实体差量，然后接 `seq > H` 的 live。

推荐差量恢复包采用 `{fromSeq, throughSeq, upserts, deletions}`：从事件日志查出区间内受影响的稳定实体 id，在同一个一致性读视图中读取它们截至 H 的最终值/删除状态。这样客户端仍只应用实体更新，不处理原始 Pi delta；数据库也不用逐 token 持久化越来越长的全文替换。事件记录需要保留可查询的 affected-entity 信息。恢复差量超过事件扫描、实体数或编码字节预算时直接换快照。不要用“读取当前 H 的全文，却给它标旧事件 seq”的办法伪造逐事件 replay。

取快照或恢复差量之前，必须先建立可保留并发发布的订阅；H 与快照/差量内容必须来自同一个一致性视图。发送初始化数据后，排除已涵盖的缓冲事件，再接 live。缓冲超预算则明确要求 resync，不能掉事件后继续。

每个订阅都有 `subscriptionId` 与自己的 `{storeId, seq}` cursor。`storeId` 标识持久化数据库，不是每次 daemon 启动更换的 runtime epoch；数据库重建才换。过滤后的流中 seq 可以有空洞，不能用 `H-cursor` 代替相关事件数量，也不能用 thread A 的 cursor 推进 thread B。

`synchronized {throughSeq:H}` 表示初始化覆盖到哪里，即使没有相关事件也可推进该订阅的 watermark；它必须在这批初始化数据之后。GUI 只有在完整快照/一批更新成功应用后才推进 cursor。同一 seq 在一个订阅内的所有实体变化放在一个原子更新包中；若分成多页，整批完成后才能提交 throughSeq，不能收到同 seq 的第一条变化就丢掉其余变化。只存 cursor、重启后没有对应投影基线时，必须重新取快照。

需要用可控并发测试覆盖：取快照时恰好到达事件、replay 与 live 交界、旧订阅的迟到帧、两个 thread 交错发布、数据库更换、超预算 resync。

### P0-5：回执无法保证 Pi 副作用 exactly once

SQLite 与 Pi stdin 不是同一个事务。Pi 接收了 prompt，daemon 在落回执前崩溃时，仅靠 `commandId → receipt` 不能判断是否已执行。Pi 的 RPC `id` 用于响应关联，当前桥接没有提供持久幂等能力。

实施保证应写成：**同一 daemon 的重复请求不重复派发；跨崩溃的不确定副作用不自动重发。**

- 将 request/attempt 的 `requestId` 与稳定用户操作的 `commandId` 分开。重连时更换 requestId，保持 commandId。
- SQLite 先登记命令与规范化 payload 的 fingerprint，同 commandId 不同 payload 返回 `COMMAND_ID_CONFLICT`；并发重复通过唯一约束和原子认领合并。
- 状态至少区分 `received → dispatching → completed | failed | unknown`。`completed` 表示这次 RPC/业务命令得到确定结果，不表示整个 agent run 已结束。
- 在写入 Pi 前持久化 `dispatching`。只有仍是 `received` 的命令可以在恢复后安全认领；崩溃时留下的 `dispatching` 保守标 `unknown`。
- RPC 超时、写入后失去响应等路径不能返回“确定未执行”。read-only 查询可以重试，mutation 的未知结果必须查询回执/刷新 Pi 状态并向 UI 说明。
- GUI 断线时保留未决 mutation 的 commandId；同一次 GUI 生命周期内重连后查询/附着这条命令，不生成新 ID 盲目再发。GUI 整体重启后先读取 daemon 的命令状态，不重建一个待发送 prompt。
- 只影响 SQLite 的 rename/settle 等命令，其事件、投影和终态回执可同事务提交。Pi 派发不能宣称同样的原子性。
- `clear_queue + re-send` 和 worktree 创建同样存在外部副作用窗口。部分失败后刷新真实状态，标明 partial/unknown，不自动把整个组合命令重跑。

“accepted”如果保留，必须明确只是已持久接收；业务拒绝和最终状态另行通知。不能把 socket write 成功当作 Pi 执行成功。

## 3. 其他需要纳入实施规格的缺口

### P1-1：网络接口必须显式异步

统一使用 `Promise<Result<T, DaemonError>>`，以判别联合区分成功和失败。所有发命令的调用方必须处理结果、异常和连接取消；不要继续返回空错误字符串，也不要返回假成功后等全局横幅报错。

重点改这些有顺序约束的调用链：

- 创建 thread → 获取/创建其 Pi session → 确认 get_state → 允许发送。
- 恢复 runtime → switch_session 成功 → get_messages/get_state → 后续命令。
- set_model 成功 → 重读 thinking levels/state；结果只更新发起请求的 thread/picker。
- stop 的 clear_queue → abort；队列 rewrite 的 clear 成功 → 顺序 re-send → 确认真实队列。
- worktree 准备成功 → 记录 checkout → 启动/恢复正确 runtime → 发送等待中的 prompt。当前 `agent` stage 立即标 done 的实现不能作为实际 Pi ready 的证据。

前端每次打开 thread/picker 都记录目标身份或 generation；迟到的旧响应不得覆盖新选中的 UI。只对同一在途用户操作禁用重复提交，不要锁住整个 UI。

### P1-2：不能把原始 Pi delta 当成可覆盖事件

当前 `App.tsx:923` 对 `text_delta` / `thinking_delta` 做 append。若只保留最后一个 delta，文本会丢失。T3 coalescer 合并的却是完整实体状态。

数据流固定为：

```text
Pi JSONL → 带身份的输入事件 → 串行 ingest/持久化/投影
                                  ↓ 提交成功
                         完整实体更新 → 有界订阅队列 → GUI
```

- 先按原顺序应用所有 delta，再把同一实体的完整替换更新合并到 50 ms 窗口。
- 不跨 thread/runtime/run/entity 合并，不越过创建、删除、完成、错误、queue 确认或 synchronized 边界；保留幸存更新原有 seq 和相对顺序。包含多个实体变化的原子包，只有在全部变化都被安全覆盖时才能整包丢弃，不能只根据其中的文本更新去重。
- 合并只减少网络/UI 更新，不减少持久化中已承诺保存的事件。
- `events` 明确存带版本的紧凑输入/领域事件，不能与 wire 实体替换混为同一种 payload；两者通过 committed seq 关联。对同时携带整份 message 和 delta 的 Pi 记录，应规范化为足够确定重放的增量/终态信息，不逐 token 重复落盘整个增长中的 message。

SQLite 提交前不广播。可以做有界批次事务减少逐 token 事务开销，但要测延迟与吞吐，不能为了去掉 UI 轮询而增加数百次 fsync/s。

### P1-3：需要端到端的资源上限

8 MiB 是 nsh 单条 WS 消息的上限；网络协议层的 fragmentation 通常仍会被接收方重组为一个消息，不会绕开这个限制。T3 的 `splitLargeSocketFrames` 是应用层拆分，并有对应的 client joiner，不能只抄服务端函数。

推荐 S1 采用更简单的有界消息与分页：

- wire JSON 单条 UTF-8 编码后不超过 1 MiB；shell 列表、thread 历史、长正文和工具输出分别分页/分段读取。
- thread 首次快照只带最近一个窗口及 live 状态，历史用稳定消息顺序游标读取；完整正文超过页面预算时返回 body 引用与分段读取接口。不要先构建整个历史 JSON 再切字符串。
- 每个订阅队列同时限条目与字节，每个连接限制订阅数，并设置连接级总预算，避免“每条流 8 MiB × 无限订阅”。
- 慢客户端超限或发送超时：只终止相应连接/订阅，使其恢复；不能阻塞 Pi ingest、SQLite writer 或其他 GUI。
- 客户端一次只执行一个 WS read loop；write 串行化，pending requests 有上限与超时；断线/cleanup 后清理全部回调、订阅、退避 timer。
- 原 `MAX_QUEUED_EVENTS=2000` 的 pop_front 丢事件策略不能进入新 daemon；上游通道也要有界，持续饱和时明确使 runtime 失败并报告，不能无限积压或静默截断。
- `BufRead::lines()` 在检查长度前已经读入整行。Pi reader、stderr 和 shell probe 要使用有上限的读取，stderr 保留受限尾部用于诊断；检查“行长度 <= 8 MiB”本身不能证明内存有界。

如果坚持使用应用层 chunk，必须先定义 chunkId/index/结束标记、UTF-8 规则、接收重组总量上限与超时，以及丢片/断线清理；完整重组成功前不更新 cursor。两种方案不要同时半做。

### P1-4：SQLite 规格与恢复规则不完整

推荐最小 schema 至少覆盖：

- `metadata(store_id, schema_version)`；migration 用明确的版本机制和事务执行。
- `projects(id, environment_id, workspace_root, ...)` 与 thread→project 的关系。当前 `project` 只是显示名，不能拿它当目录。
- `threads` / thread shell 投影、messages/live/queue 等投影，避免每次事件把整条历史 JSON 重写。
- `events(seq PRIMARY KEY, thread_id, runtime_id, source_seq, type, schema_version, payload_json, occurred_at, command_id)`；Pi 来源的 `(runtime_id, source_seq)` 有去重唯一约束，daemon 本地产生的事件允许没有 source_seq。另以 `event_entities(seq, entity_kind, entity_id)` 或等价结构索引受影响实体，为 §2 的差量恢复服务。
- `command_receipts(command_id PRIMARY KEY, fingerprint, thread_id, status, result/error, ...)`。
- 查询索引至少覆盖 `(thread_id, seq)` 与历史消息分页键。

`occurred_at`/消息 timestamp 和稳定 message/call/run id 在首次摄入时确定；replay 不得重新 `Date.now()` 或 `Math.random()`。重放必须确定性地重建投影，不能继续依赖 activeId、当前时间或 UI 累计计数。

SQLite 由专用 DB worker 管理同步 rusqlite，写入串行；不在 UI 或 Tokio async worker 里直接跑同步 SQL、git、wait 或 shell。短事务包含 append 与投影更新；读走分页请求，长 replay/导出不能占住 writer 做网络发送。明确 WAL、busy timeout 和持久性设置，吞吐测试需要连同事务批次策略一起报告。

旧 Storage 不迁移的既定范围保留，但只在新服务初始化并成功返回可用投影后，执行一次有记录、可重试的清理。清理上述实际键名，只有确认发布过的历史版本使用其他键时才补清理；不调用 Storage.clear，不删除 Pi session 文件、worktree 或整个 `~/.nexo`。SQLite 迁移失败时不要删除旧数据，也不要创建空库遮盖故障。

完整历史放在磁盘不等于全量载入内存。去掉旧 LOG_CAP/MESSAGES_PER_THREAD 的持久化截断，同时保留读取窗口和 UI 预览限制。

### P1-5：本机实例发现、鉴权和版本还没形成闭环

推荐本机 daemon 每个用户、每个 state directory 只有一个，服务独立于 GUI 窗口：

- daemon 持有 OS 文件锁；GUI 并发启动时只有一个实例取得锁。锁文件是否存在不代表锁已持有，不靠 PID 文件决定杀进程。
- 先拿锁，再绑定 `127.0.0.1:0`，初始化 store/token，最后原子写 descriptor。descriptor 包含 endpoint、daemonInstanceId、storeId、daemonVersion/protocolVersion；readiness 失败不能当作成功。
- state 目录 0700，token/descriptor/环境缓存等敏感文件 0600。token 在首次创建时生成，重用同一 state 下的 token，不能每次 GUI 启动轮换；日志不能打印长期 token。
- GUI 读 descriptor 后认证并校验实例/版本；旧 descriptor、端口被其他服务占用、token 不一致分别处理。不能向任意 readiness URL 发送本机 token。
- HTTP readiness 只证明 daemon 可服务；thread 的 Pi 是否 ready 是另一层状态。UI 分别呈现连接中、daemon ready、thread starting/error，不能统一叫 disconnected。
- nsh WS 接口禁止 Authorization/Cookie handshake headers，浏览器版也不支持任意 headers。统一由 HTTP Authorization 换一次性短效 WS ticket；ticket 用后失效、绑定目标服务，URL 中不放长期 token。`x-nexo-protocol` 可作为 native 客户端附加信息，版本协商本身应支持 query/hello，避免 web 客户端无法连接。
- S1 明确支持一个协议主版本。不兼容就返回可操作的 `PROTOCOL_MISMATCH`，不要笼统承诺所有旧客户端自动降级；capabilities 只能处理已经定义好的可选功能。
- 发现旧 daemon 有活动任务且不兼容时报告版本冲突，不自动杀掉它做升级。

默认只监听 loopback。S3 先通过 SSH 隧道访问远端 loopback，不同时引入公网监听/TLS。CORS、Origin 检查和 ticket 路由都需限制到支持的 GUI/web 来源，不能把本机命令服务开放给任意网页。

启动失败 3 次后停止的是**本次自动启动序列**；网络重连、Pi 懒恢复是不同状态机。GUI 消失以后，GUI supervisor 不会继续运行；daemon 自身被杀时，其 Pi 任务不保证继续，恢复后标 interrupted/unknown，不能把“GUI 退出可续跑”扩大成“daemon 崩溃也不中断”。

### P1-6：PATH、工作目录与 Pi 退出要做完整

- binary 优先级固定为：用户非空 Pi binary path 设置 → daemon 继承的非空 `PI_BINARY` → `pi` 名称查找；显式无效路径应报配置错误，不静默改用另一份 Pi。
- 路径/名字作为单个 executable 参数传入，不经 shell 拼接，不把包含空格的路径拆成参数。
- PATH 是每次 spawn 的环境快照，通过 `Command.env` 传给 Pi 和 Git；不要在多线程 daemon 中修改全局 `std::env::set_var`。
- `pi` 常是 `#!/usr/bin/env node` 脚本。解析到绝对 Pi 路径后，仍必须把可找到 Node 的 PATH 传给子进程；测试区分 Pi 不存在与 Node 缺失。
- shell PATH 探测保留 marker、超时、进程树清理、输出上限、非零退出处理。按 shell 类型选择支持的参数；探测失败仍保留可用 inherited PATH，不使用空结果覆盖缓存。
- 缓存命中先尝试启动，后台刷新；缓存无效导致找不到可执行文件或解释器时，强制一次新探测再给最终错误。路径设置变更要使相关缓存失效；失败缓存不能让用户安装完后仍固定等 30 s。
- 环境缓存只保存约定的非敏感字段；不能把完整 shell env/API keys 序列化进去。对于 provider env、SSH agent、代理/证书配置，明确支持哪些继承来源；仅 PATH 补全不等于恢复所有终端配置。
- project 必须显式持有绝对 workspaceRoot，thread 的 cwd 由 project/worktree 派生。Finder 首次启动没有 project 时进入选择目录状态；不能继续把 `/` 当工作区。
- 实际 child wait/退出状态由 runtime supervisor 管理，stdout EOF 只是信号之一；旧 runtime 的迟到退出不影响新 runtime。retire 要关闭 pipes、回收 reader/writer、终止子进程树并取消/解决全部在途请求。
- 缺 binary、启动失败、进程异常退出、workspace 不存在、当前未启动要有不同 error code；恢复 ready 后清除已解决的连接错误，不能被后续“Pi is not running”覆盖原始诊断。

原文 300 ms 的数字应当作为测量目标，而不是尚未测过的验收事实。分别量 descriptor 连接、daemon ready、缓存 PATH 解析、Pi get_state ready；Node/Pi 的冷启动不完全受本仓库控制。记录硬件、样本数和 p50/p95。

### P1-7：远端身份和凭据不能留到最后补

S1 即给 project/thread identity 预留稳定的 `environmentId`，先只有 local。S3 接远端之前完成 environment-aware 的索引、请求路由和订阅隔离；S4 只能延后视觉完善，不能延后正确性。

推荐 GUI 直接连接目标环境。远端 endpoint 列表和 token 由**本机 native config/credential adapter** 持有，不放在被连接的远端 SQLite 里，也不以“本机 daemon 存 token”暗中引入代理网关。GUI 需要连接时通过窄接口读取凭据，不把秘密放普通 thread Storage、日志或长期 URL。

SSH 必须复用用户已有配置与 host-key 校验；使用 `-N -T -L`、`ExitOnForwardFailure` 和保活参数。禁止自动接受未知 host key。安装脚本要有明确版本、os/arch 检测、校验与原子安装，不覆盖仍在运行的版本；本机本地转发端口只绑定 loopback。隧道重建后重新换 ticket、重新订阅，不能复用过期 ticket。

S3 优先实现粘贴配对地址；终端 QR 只是同一配对数据的呈现。nsh 当前没有已核实的扫码接口，不把“GUI 扫码”写成已有能力。配对地址不能使用 `0.0.0.0` 或把远端 `127.0.0.1` 当作本机可直达地址。

### P2：contracts、crate 和依赖要收窄

- 根 crate 目前有自己的 `[workspace]`；将 `crates/*` 纳入这里的 members，保留 root package。`.nsh/rust` 是另一份自动生成的 workspace，不能手改，也不能让 core 反向依赖它。
- root 的 native-only 依赖使用 target cfg；S0 保留现有 wasm stub 和 web 编译行为。S1 web 只连接显式配置的 daemon，不能启动本机进程。
- 选定 `nexo-proto` 的 Rust serde 类型为契约真源，生成提交的 TS 类型（推荐 ts-rs），用共享 JSON fixtures 验证 discriminator、camelCase、null/optional、错误结构和版本。不要手写第二套形似的 TS interface 后叫“类型化协议”。
- axum `ws` feature 已提供服务端 WS upgrade；除非有明确的 Rust WS 客户端需求，不额外直接使用 tokio-tungstenite 搭第二套服务端 WS。
- 宏观目录可保留，但 `pi_bridge`、runtime、projection、store、workspace service 要有清楚边界；不要把所有代码复制到一个新的大 `lib.rs`。

## 4. 给实现模型的固定接口要求

不要保留“当前会话”这一隐式远端状态。以下是方法职责；最终 payload/返回值应在协议任务中逐一形成可编译类型与示例。

| 方法组 | 必须覆盖的现有行为/约束 |
| --- | --- |
| `projects.register/list` | 显式 workspaceRoot、environmentId，非 Git 目录仍可聊天；根路径缺失明确报错 |
| `threads.create/rename/setSettled/setPinned/archive` | title 空白/不变规则、自动取消 settled、pin 与 auto-settle；archive 不自动删 worktree |
| `threads.sendPrompt` | 显式 threadId、稳定 commandId、intent；保留 send / steer / followUp 的不同语义 |
| `threads.stop` | clear_queue 后 abort，返回被清掉的文本供发起 GUI 放回草稿；其他 GUI 不应被动覆盖自己的草稿 |
| `threads.replaceQueue` | 带 expectedQueueRevision，拒绝另一 GUI 已修改的旧版本；clear/re-send 和确认在 core 内完成；失败返回真实队列及确定/未知状态 |
| `threads.availableModels/availableThinkingLevels/setModel/setThinkingLevel/refresh` | 显式 thread 归属，匹配 Pi RPC id，超时与进程退出解决请求；UI 不推测 Pi 接受的模型 |
| `workspace.probe/branches/createWorktree/removeWorktree` | 全部异步；长作业有可查询 operationId 与 threadId；创建结果和继续发送不依赖某个 GUI 在线 |
| `subscribe.shell/subscribe.thread/unsubscribe` | 两条恢复路径、subscriptionId、storeId/cursor、synchronized、resync；断开和取消释放缓冲 |
| `threads.history/readBody` | 分页、字节预算、稳定 message/call id；不一次返回完整历史或工具输出 |
| `commands.get` | 重连附着原 commandId，区分 pending/completed/failed/unknown |
| `environment.info/ping` + HTTP readiness/ticket | 版本能力、认证、连接可用与 thread ready 分离 |

`PiSession::new_session/switch_session/get_messages/queue_steer` 可以作为 core 内部桥接操作；GUI 的 openThread 只选择/订阅 thread，不能公开操作另一线程的进程内部 session。

worktree 删除的“最后引用者”“受管路径”“正在运行/准备中的 runtime”都由 daemon 检查；不能信任 GUI 当前拿到的线程列表。创建/删除对同一 repo 的并发修改需要串行化，命令不能在 Tokio async worker 上同步等待 Git。保留现有工作树命名、已有分支和无 origin 的规则，不借本次迁移加入新的 Git 产品行为。

## 5. 推荐派工顺序

每次只给实现模型一项任务，并附上 AGENTS.md、本指引、它依赖的上一项接口。发现前置接口缺失时明确报告，不靠空实现、全局单例或返回假成功绕过。下表中的依赖是实施顺序，不表示要求同时派多个模型。

### T0 — 先验证独立进程与打包边界

**结果：通过。** 实测记录、复现命令与未验证项见 [daemon-bootstrap.md](../daemon-bootstrap.md)。它给后续任务加了三条原计划没有的约束：helper 不能靠 nsh 的 `assets/` 进包（`nsh package` 只带可识别的资源类型，实测无扩展名、`.bin`、`.dat`、`.txt` 都被跳过），必须由发布脚本在 `nsh package` 之后放进 `Contents/Resources/` 并按「先签 helper、再签 bundle」的顺序重签；单实例的保证是 flock 而不是 descriptor 文件，descriptor 缺失时 GUI 侧会发现不到活着的 daemon（T5 要补重发布或按锁判定）；nsh 会复用 `./target` 里旧的 host / describe 二进制，改完 Rust 可能出现「代码里有、包里没」，构建脚本要强制刷新。native 启动不吃 capabilities，JS 侧 WS 与 fetch 走 `capabilities.network.hosts`，handshake 拒绝 credentials 头 —— 原计划的 ticket 路线成立。

**范围：** 小型可运行生命周期验证、native bootstrap 方案、实际 `.app` helper 定位/打包方式，记录在 `../daemon-bootstrap.md`。

**要求：** 使用当前 nsh 0.4 和实际 macOS 包，证明辅助进程跨热重载和 GUI 退出存活，GUI 重新打开能复用；证明两 GUI 同时启动不会起两个实例。检查 helper 架构、可执行权限、签名顺序、移动包后相对定位，以及 stdout/stderr 不依赖已关闭 GUI pipes。开发和测试使用独立 state directory，不碰真实 `~/.nexo`。

**验收：** 有可复现命令、PID/instanceId 证据和清理办法。不允许留下自动登录启动项或要求修改 nsh 源码来让验证成立。失败则提交具体阻碍和推荐替代方案，先不继续 transport 实现。

### T1 — 提取 core，保持当前行为

**结果：通过，行为未变。** 根 `Cargo.toml` 现在是 workspace：`nexo-nsh`（只有 nsh 绑定）+ `crates/nexo-core`（`events` / `pi` / `workspace` / `bootstrap` 四个模块）。core 不依赖 nsh，只依赖 `serde_json` 与（非 wasm）`libc`；`src/lib.rs` 只剩把 core 的返回值编成 TSX 现在解析的字符串（命令：空串或可读错误；批量：JSON 数组；描述：JSON 对象）和 wasm 占位类。core 的接口形状是 `Result<(), String>` / `Vec<Value>` / `Value`，字符串编码不在 core 里。生成的 TS 声明除 T0 新增的 `Bootstrap` 与成员顺序外与重构前一致。

明确保留、不在本项修的旧行为（均在代码里标了位置）：事件队列超 2000 静默丢旧记录；Pi 随拥有者退出并补一条合成 `process_exit`；队列规则仍分在 `src/composerQueue.ts` 与 `queue_steer`；bootstrap 阻塞等 readiness、`stop` 从 GUI 调用；spawn lock 3 s 短于 readiness 5 s。它们分别归 T3a/T5、T4、T7。

新增一条对 T4 的硬约束（实测得到）：fork→exec 的窗口内，正在启动子进程的线程会短暂持有它打开的 lock fd，直到 exec 时 close-on-exec 生效。所以 daemon 的实例锁 fd 必须保持 CLOEXEC（std 默认如此），否则它启动的 Pi 会替它持有实例锁；同理，“释放后立即可重新获取”不是瞬时保证，相关测试只能断言“最终可获取”。

验证：`cargo check --workspace`（native 与 `wasm32-unknown-unknown` 均无 warning，web target 不拉入 native 依赖）、`cargo test --workspace` 25 项 core 测试（含用真 git 仓库跑 worktree 阶段序列、用假 Pi 脚本跑 RPC 读写 / 错误记录 / 退出记录）、`cargo clippy --workspace --all-targets` 0 warning、`nsh check`、`nsh test` 98 项：77 通过 / 19 失败（全部是“screenshot needs a real platform”的环境性失败，与重构前同一集合）/ 2 跳过（T0 探针，无 spike 环境变量时自动 skip）；真实 macOS target 下重跑 message-ui 8、model-ui 3、queue-ui 1、composer-ui 2、topbar-ui 6 全通过（这些走真实 Pi 与真实 git）。改 Rust 后仍需先删 `./target` 里旧的 host / describe 二进制（T0 发现 F7）。

**原范围：** 根 `Cargo.toml`、`crates/nexo-core`、root `src/lib.rs` 薄 binding。

**依赖：** T0 的启动边界结论；具体 bootstrap 接入留到 T7。

**范围：** 根 `Cargo.toml`、`crates/nexo-core`、root `src/lib.rs` 薄 binding。

**要求：** 从 native 宏中分离 Pi/Git 业务实现，保留当前同步 binding 与 wasm stub；不改变默认 runtime 数量、不修改 UI、不接 WS、不趁机移动业务规则。core 不依赖 nsh。提取过程中显式保留需要在后续修复的旧队列/退出行为，不能在这一项声称已完成可靠性。

**验收：** `cargo check --workspace`、core Rust 测试、`nsh check`、适用的现有 `nsh test`；记录需要真实 Pi/图形环境的测试。如果 web target 是支持项，验证它不拉入 native-only 依赖。此项可单独合并。

### T2 — 冻结协议与数据模型（当前 v2）

**当前协议已升级为 v2，两侧共用同一批 fixture；以下模块说明源自最初 T2 记录。** 新增 `crates/nexo-proto`（不依赖 nsh，只依赖 `serde` / `serde_json` / `ts-rs`），模块为 `seq` / `entities` / `error` / `methods` / `events` / `pages` / `subscribe` / `receipt` / `envelope` / `fixtures` / `export`。

身份与序号：`ProjectId` 等身份是 `String` 别名；`Seq` 是 `u64` newtype，`new` / `next` / 序列化 / 反序列化四条路径都校验不超过 `2^53-1`，并拒绝负数、小数和数字字符串（宽松接受会让今天能跑的客户端在编码器修好后崩掉）。时间戳是 `i64` 毫秒，TS 侧映射成 `number`。

方法表 31 个，点分命名（`pi.*` / `threads.*` / `workspace.*` / `subscribe.*` / `environment.*`），`is_action` 区分读与写。`Method` 的 `Serialize`/`Deserialize` 是手写的，走 `as_str` / `FromStr`：派生 `#[serde(rename_all = "camelCase")]` 会造出 `piSend` 这种第二套拼写，实测两侧当时就不一致。

事件带整实体不带 diff，`body` 是嵌套对象而非 flatten，帧也是 `kind` + 单一 payload 键（`{"kind":"response","response":{…}}`），这样 envelope 字段永远不可能和 payload 字段撞名。`EventBody::ThreadUpsert` 的 `ThreadShell` 装箱（512 B 对次大 200 B）：事件要过队列、合并器和每个订阅者，行更新远比 message delta 稀少，一次分配换掉每次五分之三的拷贝。合并身份由 `EventBody::entity_key` 给出，`messageRemove` / `interrupted` / `bridgeError` 不可合并。

**v2 恢复规则：** storeId/代次匹配且在预算内时只发 `(cursor, H]` 的最终实体差量，再发
`synchronized(H)`；否则直接发一致视图 snapshot(H)，不叠加旧 replay。live 使用携带
storeId、订阅代次和 throughSeq 的原子 `update`，客户端完整应用后才推进该订阅 cursor。
H 与初始化数据在同一 SQLite 读事务中取得，预算计算该 scope 的相关事件数量。
请求尝试的 requestId 与动作的稳定 commandId 分离，`commands.get` 查询回执。
回执为 received / dispatching / unknown / completed / failed：仅 received 可用原 commandId
认领派发；dispatching 不重复执行；unknown 返回 OUTCOME_UNKNOWN / retry=never 并保留 commandId，
不能自动换 ID 重发。重复请求同时校验 method 和 payload。当前方法表共 40 项，由 Rust 生成。

生成链：`cargo run -p nexo-proto --bin nexo-protocol-types` 写 `src/protocol.ts`（44 个类型 + `Method` 联合 + `JsonValue`）、`src/protocolFixtures.ts`（42 个有效、9 个无效 fixture，类型是 `unknown`，逼 TS 侧真的解析）和 `crates/nexo-proto/fixtures/*.json`（含 `invalid/`）。`--check` 用于 CI。TS 侧 `src/protocolCheck.ts` 是手写的解码器（T5 的客户端会直接复用）：缺键、未知 kind、未知 method、非安全整数 seq 都是拒绝，错误带路径（`snapshot.transcript.messages[1].content`）。

给后续任务的硬约束：

- 任何进入协议的序号必须是 `Seq`，TS 侧对应 `sequence()`；不允许把裸 `u64` 交给 JS。
- 线上字段一律 camelCase，唯一例外是 Pi 自己的 `toolResult` 块（`tool_call_id` / `tool_name` / `is_error`）保持 Pi 的拼写。
- 可选值一律显式 `null`，缺键即协议错误。
- 上限由本 crate 统一定义（`MAX_FRAME_BYTES` 8 MiB、`MAX_PAGE_BYTES` 6 MiB、`MAX_PAGE_ITEMS` 200、`RESUME_MAX_GAP` 1000、`REPLAY_PAYLOAD_BUDGET` 8 MiB、`COALESCE_WINDOW_MS` 50、`MAX_PENDING_UPDATES` 512、`LIVE_STREAM_MAX_ITEMS` 1000 / `LIVE_STREAM_MAX_BYTES` 8 MiB、`TICKET_TTL_SECONDS` 30），T4/T5 不得各自另定。
- `nsh.json` 目前还没有 `capabilities`；T5 用 WebSocket 之前必须加 `capabilities.network.hosts`，且要先按 T0 的结论验证 loopback 动态端口能连通。
- ts-rs 12 的坑：`i64`/`u64` 默认映射成 `bigint`，时间戳字段要 `#[ts(type = "number")]`，`Option` 字段要写 `"number | null"`；enum 结构变体的字段需要 `rename_all_fields = "camelCase"`，否则 TS 与 serde 拼写不一致。

验证：`cargo test --workspace` 67 项（25 core + 37 proto 单元 + 5 proto 集成，集成测试从 JSON 文件读回并断言能原样写回、无效 fixture 全部被拒、生成文件与提交内容无漂移）；`cargo clippy --workspace --all-targets` 0 warning；`cargo check --workspace --target wasm32-unknown-unknown` 通过；`nsh check` 通过；`nsh test` 123 项：102 通过 / 19 失败（仍是“screenshot needs a real platform”同一集合）/ 2 跳过；`nsh test tests/protocol.test.tsx` 25 项全通过，覆盖验收要求的 string/array content、toolResult、空队列、失败响应、snapshot/resume/unknown；`tests/topbar-ui.test.tsx --target macos` 6/6。未接生产 Pi，未实现 daemon，GUI 仍走旧路径。

**依赖：** T1。

**范围：** `crates/nexo-proto`、生成的 TS 类型、共享 fixtures 与方法清单。

**要求：** 定义 Project/Thread/Runtime/Message/Call/Queue/Command/Subscription 的稳定身份；请求响应、receipt 状态、错误码、两种 subscribe 路径及原子更新包、分页与字节上限、版本不兼容响应。seq 在线上统一使用 JSON 安全整数，Rust 侧生成/编码时校验不超过 `2^53-1`，TS 侧校验非负安全整数；禁止无检查地将任意 u64 转 JS number。

**验收：** Rust/TS 能消费同一批真实形状的 fixture；至少覆盖 string/array message content、空队列、toolResult、失败响应、snapshot/resume/unknown。生成类型检查无未提交漂移。不要开始连接生产 Pi。

**范围：** `crates/nexo-proto`、生成的 TS 类型、共享 fixtures 与方法清单。

**要求：** 定义 Project/Thread/Runtime/Message/Call/Queue/Command/Subscription 的稳定身份；请求响应、receipt 状态、错误码、两种 subscribe 路径及原子更新包、分页与字节上限、版本不兼容响应。seq 在线上统一使用 JSON 安全整数，Rust 侧生成/编码时校验不超过 `2^53-1`，TS 侧校验非负安全整数；禁止无检查地将任意 u64 转 JS number。

**验收：** Rust/TS 能消费同一批真实形状的 fixture；至少覆盖 string/array message content、空队列、toolResult、失败响应、snapshot/resume/unknown。生成类型检查无未提交漂移。不要开始连接生产 Pi。

### T3a — 迁移完整 projector

**依赖：** T2。

**范围：** `nexo-core::projection` 及纯 Rust 行为测试；旧 UI 此时仍可用，尚不切换生产权威状态。

**要求：** 盘点 `threads.ts` 与 `handlePiEvent` 的全部业务行为。建立显式 `apply(threadId, eventWithStableTimeAndIds)`，不依赖选中 thread；包含 streaming、工具结果、思考、session/model、queue、pending dialog 和完整状态恢复。

**验收：** 同一事件序列 live 与 replay 结果一致；两个 thread 交错事件不串；prompt echo 不重复；工具结果早晚于 message_end 都正确；完成/退出后 live 状态清理。迁移现有 `threads.test.tsx`、`model.test.tsx`、`composer-queue.test.tsx` 的业务断言，完成前不要删除旧测试或旧生产路径。

### T3b — SQLite 与命令状态存储

**依赖：** T3a。

**范围：** store worker、migrations、projections/receipts 的事务边界。

**要求：** 实现 §3 的最小 schema、source 去重、单写、分页、提交后事件输出与 affected-entity 索引；差量恢复包的实体内容与 throughSeq 来自同一读视图。异常启动恢复把失去 runtime 的运行态与 dispatching 命令转换成 interrupted/unknown。测试全部用临时 state directory。

**验收：** 重复来源事件不重复计数；append/投影失败整体回滚；提交前不会向订阅暴露事件；进程重启后序号/storeId/投影一致；migration 失败不会重置数据库；分页查询走所需索引。此时仍不删除 GUI Storage。

#### T3b 结果（已做）

`crates/nexo-store`：`worker`（单写线程）、`schema`（带版本的迁移）、`rows`（实体↔行映射）、
`write`（日志、投影、回执、恢复）、`read`（分页、快照、replay、差量包）。
31 个测试（3 迁移 + 28 行为），全部跑在临时 state directory。

**与计划不同的一处（重要）**：去重键是 **`(epoch, epoch_seq)`，不是 `(runtime_id, source_seq)`**。
runtime id 跨重启不变，而 Pi 的计数器每个进程代际从 1 重新开始——按 runtime id 去重会把
新进程的第一条记录当重复丢掉。测试 `a_new_process_generation_restarts_pi_counter_without_colliding`
就是钉这一条的。

**定下来的实现规则**：

- **单写线程**：所有 SQL（读也算）都在一个专用线程上跑，写串行由构造保证，不会有人在
  async worker 或 UI 线程上跑同步 SQL。代价是 `Store` 的 API 是同步的——**T5 必须从
  blocking 上下文调用**，且读必须是短的索引查询；网络发送留在闭包外面。
- **日志与投影同事务**，失败整体回滚。可测的不变量用 deferred FK 表达：没打开过的 thread
  挂不上 transcript 行（`DEFERRABLE INITIALLY DEFERRED`，所以一次 append 里先写行还是先写
  thread 都行）。
- **队列是实体**：`queues` 表记录"这个 thread 报过队列"这件事本身。空队列是答案，不是缺失。
- **`event_entities` 索引"事件说到哪个实体"，比 `entity_key()` 宽**：后者只为合并服务（只有
  upsert 可合并），前者必须覆盖被删掉的行——否则差量包不知道有行没了。
- **差量包读的是"截至 through 的值"**：从 `event_entities` 找 ≤through 最后一条说到该实体的
  事件，取它的 payload。不是当前值——否则给落后客户端的就是一个标了旧 seq 的新值，正是 §2
  反对的做法。
- **`message_count` 是总数，不是窗口数**：projector 内存里只留最近 200 行，行上的计数用独立
  计数器。存储不截断（旧的 LOG_CAP / MESSAGES_PER_THREAD 持久化截断去掉了），窗口只属于读。
- **`Projector::open` 改为返回 `ThreadUpsert`**：存储要先有那行，别的东西才挂得上。
- **恢复规则只写一处**：`Run::interrupted(at_ms)`（nexo-proto），projector（Pi 进程死了）和
  store（daemon 重启）都用它。恢复本身写进日志，所以当时不在场的订阅者也看得到；恢复幂等。
- **分页游标是 keyset**：threads 按 `(COALESCE(pinned_at_ms,0), updated_at_ms, id)`，索引建在
  同一个表达式上（`threads_order`）；messages 按 rowid（折叠顺序），二级索引自带 rowid 做
  tie-break。测试用 `EXPLAIN QUERY PLAN` 断言走索引，不是"应该走"。
- **WAL + `synchronous=NORMAL` + `busy_timeout=5000`**：进程崩溃安全，掉电不保证——本机
  daemon 的取舍，写在这里而不是藏在 pragma 里。
- **`schema_version` 比本 build 新 → 拒绝启动**，不猜着读；迁移失败版本不动、原文件不动。

**nexo-store 是 native-only**：wasm 回归检查的范围因此改成
`cargo check -p nexo-nsh -p nexo-core -p nexo-proto --target wasm32-unknown-unknown`。
web 构建不依赖 store，这条边界仍然成立。

**验证**：`cargo test --workspace` 133 个测试全绿（core 33+26、proto 38+5、store 3+28）；
`cargo clippy --workspace --all-targets` 0 warning；上面那条 wasm 检查通过；`nsh check` 通过；
`nsh test` 123 个：102 通过 / 19 失败（需要 `--target` 的截图测试，与 T3b 前一致）/ 2 跳过。
GUI 一行未改，没有截图。

**没做/留给后面**：吞吐与 fsync 次数随事务批次策略一起报告——批次策略要等 T5 决定谁在什么
时机攒批，现在测没有意义。旧 GUI Storage 的清理按计划在新服务可用之后做，这里没删。

### T4 — runtime manager、环境解析与完整用户命令

**依赖：** T3b。

**范围：** `runtime`、`pi_bridge`、`env`、workspace service、command service。

**要求：** 一 thread 一 runtime、资源上限、串行派发、RPC id 关联与超时、显式 cwd、Pi binary/PATH、进程树 cleanup。将 queue rewrite、worktree→prompt、发送 intent/echo 匹配移入 service。暴露 typed async service API 供 daemon 使用。

**验收：** 用 fake Pi executable 做真实进程/pipe 测试：延迟/乱序响应、进程退出、坏 JSON、超长记录、stderr 洪泛、缺 Pi、缺 Node、带空格 binary 路径、慢 shell、缓存失效；kill Pi 后下一次操作恢复原 session。通过故障注入验证 dispatch 前后崩溃的 unknown 规则；同 commandId 并发只派发一次，不同 payload 冲突；队列部分失败不丢文本或盲重发。不要依赖收费模型或外网做这些测试。

#### T4 结果（已做）

新增 `crates/nexo-core/src/{env,bridge,runtime,testkit}.rs` 与新 crate `crates/nexo-service`
（`lib` = 装载/ingest/fold，`commands` = 方法表，`error` = 失败到协议错误码的映射）。
测试 14（bridge）+ 16（runtime）+ 14（service 命令）+ 13（env 单测）。

**为什么多一个 crate**：命令服务同时持有 store、projector、runtimes，是"用例层"，不是 core 的
进程/折叠职责。`nexo-service` 依赖 core + store + proto；T5 的 daemon 只依赖它。core 不依赖 store。

**与计划不同的一处（要 T5 注意）**：service 的 API 是**同步**的，不是 async。理由与 T3b 的 store
一样：core 里不引 tokio，等待用 channel + timeout 表达。T5 从 async 侧用 `spawn_blocking` 调它，
网络发送留在外面。`execute(&Request) -> Response` 一次调用返回完整答案，不返回 future。

**T4 里发现的 T3b 缺陷（已修）**：`events` 上原来有 `UNIQUE(epoch, epoch_seq)`。一条 Pi 记录可以
说到多个实体——`agent_start` 一条就产出 run/thread/runtime 三行——第二条必然撞索引。真实
ingest 一跑就炸，store 的单 body 测试测不出来。改成 **`source_records(epoch, epoch_seq, seq)`
表**：去重键描述的是"这条 Pi 记录折过没有"，不是每条事件。`events` 上留一个非唯一索引做溯源。
测试 `one_source_record_may_speak_about_several_entities` 钉住两侧。

**定下来的实现规则**：

- **一 thread 一进程，换 checkout 就换进程**：Pi 的 RPC 不能把运行中的进程挪到别的目录，所以
  `ensure` 发现 spec.workspace 与在跑的进程不同就先把旧进程停掉再起。复用会让这个 thread 的
  下一条 prompt 跑在它已经不在的目录里（`a_thread_that_moves_checkout_gets_a_process_in_the_new_one`）。
- **启动顺序固定**：spawn → `get_state` → （要恢复时）`switch_session` → 再 `get_state`。顺序错，
  prompt 就发到 Pi 当时碰巧开着的 session；model/thinkingLevel 属于 session，切换后必须重读。
- **每 thread 串行派发**：Pi 的 RPC 不保证并发请求的顺序，不串行就没法回答"prompt 发出去时队列
  是什么"。不同 thread 互不阻塞（有测试分别钉这两条）。
- **读有界**：stdout 按块拼行、边拼边比上限（`BufRead::lines()` 那种"先读完一行再判长度"不是界）；
  stderr 只留尾部 16 KiB；shell PATH 探测用 marker + 超时 + kill(-pgid) + 输出上限，且读放在
  独立线程——否则一个不说话的 profile 会把 daemon 卡到超时之后。
- **流没人读就明确失败**：ingest 通道有界（4 000），`try_send` 满了就把 runtime 标失败并报告，
  不静默丢（旧 GUI 的 2 000 事件队列丢最老的那条就是这里要消灭的行为）。fold 线程掉了，runtime
  跟着停——记录不会在没有读者的情况下继续攒。
- **超时 ≠ 失败**：新增 `Store::mark_command_unknown`。Pi 没答时把回执写成 `unknown`，客户端重发
  同一个 id 会被拒（`Retry::NewCommand`），而不是被当成"没发生"再跑一遍。
- **id 计数器进 store**：`threads.next_message/next_run` + `Append::with_counters` +
  `Projector::hydrate(shell, counters)`。不这么做，daemon 重启后 projector 从 0 开始，会重新铸出
  `{thread}-m1` 撞已有行。store 用 `MAX()` 写，任何调用方报小值都不会把计数器拨回去。
- **环境解析三条优先级写死**：用户设置 → 继承的 `PI_BINARY` → PATH 里的 `pi`。**明确设了一个跑不
  起来的路径是错误，不静默换**；`pi` 找到了但它的 shebang 解释器找不到是另一个错误码
  （`InterpreterMissing`），因为"缺 Pi"和"缺 Node"用户能做的事不一样。PATH 是每次 spawn 传的快照，
  多线程 daemon 不 `set_var`。
- **`threads.archive` 返回 `UNSUPPORTED_CAPABILITY`**：方法表里有它，但 `ThreadShell` 没有能
  表达归档的字段，实现层不该偷偷发明字段。已定：方法**留着**，daemon 回一句用户能直接看的
  “还没实现”，原因放 `details`。形状与待办见 §8。

**验证**：`cargo test --workspace` 193 个测试全绿（core 46+14+26+16、proto 38+5、store 3+31、
service 14）；`cargo clippy --workspace --all-targets` 0 warning；
`cargo check -p nexo-nsh -p nexo-core -p nexo-proto --target wasm32-unknown-unknown` 通过（新模块
全部 native-only，web 边界不变）；`nsh check` 通过；`nsh test` 123 个：102 通过 / 19 失败（需要
`--target` 的截图测试，与 T4 前一致）/ 2 跳过；`tests/topbar-ui.test.tsx --target macos` 6/6。
GUI 一行未改，因此没有新截图。

**没做/留给后面**：

- 环境缓存的 `read_cache`/`write_cache`/`refresh_from_shell` 已实现并有测试，但**还没有人调用**——
  接线点是 T5 的 daemon 启动：detect → 探测 shell → `set_environment` → 写缓存；配置里的 Pi 路径
  变化要作废缓存。
- WS/HTTP 传输、订阅、票据仍未碰（T5）。
- 吞吐与 fsync 次数仍按计划推迟到 T5 决定攒批策略时测。
- 远端身份/凭据（P1-7）未动。

### T5 — daemon HTTP/WS 与一致订阅

**依赖：** T4。

**范围：** `crates/nexo-daemon` 的路由、方法表、认证、订阅与有界发送；业务逻辑调用 core service。

**要求：** 实现锁/descriptor/readiness/ticket、两条恢复路径、分页、每连接预算与慢客户端隔离。无需静态网页托管，不添加未使用的 commandOutput 订阅。

**验收：** 真实 loopback WS 测试：认证失败/票据重用、错误主版本、snapshot/live 竞态、重复与过期 cursor、断线、取消、Unicode 字节边界、长 thread、慢 reader。一个慢 GUI 不能让另一个 GUI 或 Pi ingest 停止；重连恢复结果与 store 相同。

#### T5 结果（已做）

新增 crate `crates/nexo-daemon`：`instance`（状态目录 + flock + token + descriptor）、
`tickets`（一次性票据）、`ws`（RFC 6455 帧层）、`httpd`（readiness / 票据 / upgrade）、
`hub`（订阅注册与扇出）、`session`（一条连接的生命周期）、`serve`（启动与停止）、
`main`（`run` / `stop` / `probe`）。测试 25 单测 + 20 集成。

**与计划不同（要 T6 注意）**：

- **没有 tokio/axum/tungstenite**：全仓没有 async runtime，`Service::execute` 与 `Store` 都是同步
  阻塞 API（T3b/T4 已定）。daemon 用 std 线程 + std net：每连接 reader + writer 两条线程，每订阅
  一条 forwarder。WS 帧层自己写（掩码、分片、UTF-8 校验、控制帧、上限），**tungstenite 只做测试
  客户端**——服务端帧层的 bug 必须由另一个实现发现，不能由写它的那套自证。
- **没有 `nexo-core::sink`**：合并与直播预算落在 `nexo-daemon::session`（`coalesce` / `take_batch`）。
  合并键是 (订阅, 实体类型, 实体 id)，预算是每订阅的——它们描述的是“这条连接欠这个客户端多少”，
  不是 core 的职责。计划写在 core 是因为当时还没定订阅在哪一层。
- **store 多了 commit listener**（`Store::set_listener`）：提交后在 writer 线程回调，hub 用
  `try_send` 投递。投递满就把该订阅标 overfull，**绝不在 writer 线程里等**——否则一个不读的 GUI
  会把 ingest 和所有其他 GUI 一起卡住（`a_slow_subscriber_is_marked_and_never_blocks_the_publisher`）。

**定下来的实现规则**：

- **锁是单实例保证，descriptor 只是公告**：readiness 只由活进程回答。第二个 `run` 撞 flock 就
  `ALREADY_RUNNING` 退出（exit 2），不猜、不接管。
- **订阅先注册再取 snapshot**，live 流丢弃 `seq <= snapshot floor` 的事件。这样 snapshot 与 live
  之间没有洞，重复由“整实体 upsert”吸收（`a_snapshot_and_the_live_stream_leave_no_hole`）。反过来
  会漏：注册晚于 snapshot 的那段事件永远进不来。
- **cursor 的三种失败分开答**：早于 oldest → `cursorTooOld`；gap 超过 `RESUME_MAX_GAP` →
  `gapTooWide`；比 newest 还新 → `storeReplaced`（store 被换过，不是客户端落后）。重放超过
  `REPLAY_PAYLOAD_BUDGET` → `replayTooLarge`。任何一条都不发半截历史。
- **慢订阅者**：队列（`MAX_PENDING_UPDATES`）满 → 标 overfull → 发 `resyncRequired`（这一条用阻塞
  send，保证送达）→ 取消订阅。它不能拖住别的订阅，也不能拖住 store。
- **合并窗口不额外 sleep**：窗口就是“该订阅后续帧排空”的时间，上限 `COALESCE_WINDOW_MS`。同一实体
  在窗口内只写最新状态一帧；两个订阅看同一个 thread 也不会合并成一帧。
- **直播预算按 write pass 算**：一次 pass 不超过 `LIVE_STREAM_MAX_ITEMS` / `LIVE_STREAM_MAX_BYTES`，
  超出的留在 carry 里下一轮发——不是丢掉，也不让一次 write 持有无界 batch。
- **帧超过 `MAX_FRAME_BYTES` 直接关连接**（close 1009）；解析不出协议描述的帧也关（1002）。与 TS 侧
  `protocolCheck.ts` 的严格解码一致：连接中间的未知帧不能“跳过”。
- **请求不在 reader 线程执行**：`service.execute` 会阻塞到 Pi 答完（30 s），reader 必须继续读
  close / unsubscribe / ping。请求线程回来后才对新出现的 thread 起 fold。
- **两层资源上限**：每 daemon `MAX_CONNECTIONS = 32` 条会话（超出后 upgrade 完立刻 close 1001 带
  原因，不是 reset——GUI 重连逻辑要能区分“被拒”和“网络断了”）；每连接 8 个订阅（超出 close 1008）。
  每个订阅是一条线程加一条队列，不设上限就等于让一个客户端把 daemon 长到被换出。
- **票据一次性、30 s TTL、upgrade 时消费**；WS 握手不接受 `Authorization`（浏览器做不到），所以
  鉴权走 HTTP 票据。HTTP 侧（readiness、发票据）要 bearer token。
- **环境缓存接上了**：启动时读 `environment.json`（schema 版本与配置的 Pi 路径都对才用），readiness
  之后在后台线程向 login shell 探一次 PATH，成功就 `set_environment` + 写缓存。探测放在后台是因为
  一个慢 profile 不该推迟 GUI 连上。

**验证**：

- `cargo test --workspace` 238 个测试全绿（core 46+14+26+16、daemon 25+20、proto 38+5、service 14、
  store 3+31）；`cargo clippy --workspace --all-targets` 0 warning。
- web 边界不变：`cargo check -p nexo-nsh -p nexo-core -p nexo-proto --target wasm32-unknown-unknown`
  通过（store / service / daemon 都是 native-only）。
- `nsh check` 通过；`nsh test` 123 个：102 通过 / 19 失败（需要 `--target` 的截图测试，与 T5 前一致）/
  2 跳过；`tests/topbar-ui.test.tsx --target macos` 6/6。GUI 一行未改，因此没有新截图。
- **真二进制冒烟**（不是进程内测试）：`run` → readiness 200 / 无 token 401 → 发票据 → upgrade 101 →
  welcome / snapshot / synchronized / pong / `threads.list` → `stop` 干净退出、descriptor 删除、
  `probe` 报 `NOT_RUNNING`；第二个实例 `ALREADY_RUNNING` exit=2；`environment.json` 写出。
- **独立客户端**（Python 手写 WS 帧，不是 tungstenite）连上真二进制跑通同一套流程，并确认坏字段名
  （`at_ms` 而不是 `atMs`）会被拒并干净关闭。帧层不是自洽实现这条才算验过。
- **nsh WebSocket 上限核实**（nsh-core 0.4.0 `websocket/native.rs`）：单条消息 `LIMIT = 8 MiB`，
  `max_message_size(Some(LIMIT))`——与 `MAX_FRAME_BYTES` 相等，页面预算 6 MiB 留了余量。另外 nsh 客户端
  积压 8 条或 8 MiB 未读就停止读网络，daemon 侧的合并 + 有界队列正好对上。
- **权限写法核实**（`access.rs`）：`allows_websocket` 复用 HTTP grant（`ws:` 按 `http:` 判），host grant
  的 `port` 省略即任意端口——所以 daemon 的动态 loopback 端口用一条 `capabilities.network.hosts` 就够，
  不需要 `network.sockets`。T6 加 grant 时按这个写。

**没做/留给后面**：

- GUI 侧还没连：`src/daemonClient.ts`、`nsh.json` 的 `capabilities.network.hosts`、T6 的投影替换。
- `threads.archive` 已定不删（见 §8）：方法留在表里，daemon 回 `UNSUPPORTED_CAPABILITY` +
  “archiving a thread is not implemented yet”（`retry: never`，原因在 `details`）。T6 的 GUI 要把这个
  错误码显示成“功能还没实现”，而不是通用失败提示。
- 吞吐与 fsync 攒批仍未测：store 还是每条 append 一个事务，T7 的性能验收前需要决定攒批策略。
- `nsh package --target web` 在这台机器上跑不起来：nsh 自己的 web runtime 要用 `llvm-ar` 编 zstd-sys，
  环境里没这个工具。与本次改动无关（web 依赖图里没有我们的 crate，native-only 依赖已按 cfg 隔离，
  `cargo tree --target wasm32-unknown-unknown` 里看不到 store/service/daemon），但这条打包验证没跑成。
- 远端身份与凭据（P1-7 / T8）未动。

### T6 — GUI 改为异步投影客户端

**依赖：** T5。

**范围：** `src/daemonClient.ts`、`src/threads.ts` 客户端投影缓存、`App.tsx` 所有受影响调用方、相关测试。

**要求：** 客户端只维护连接状态、请求配对、订阅/cursor、投影信号；业务状态不再通过 raw Pi event 在 GUI fold。保留 composer/timeline 的纯展示逻辑。移除 Pi/Workspace 60 ms poll、GUI shutdown Pi、旧自动 interrupted、旧持久化写路径；在新服务可用后按 §3 清理旧 Storage。draft、编辑器和 UI 展开状态仍本地拥有。

**验收：** 用可注入的 client/transport 做确定性 UI 测试，不要求 `nsh test` 的 headless VM 直接连真实网络。保留 composer、queue、model、workspace、timeline 的用户行为断言；覆盖延迟响应时切 thread、重复点击、重连后仍在运行、未知命令结果。fake transport 外，还保留 T5 的真实协议测试，避免两端 fake 自洽。bootstrap 调用接入 T7。

#### T6a 结果（连接层竖切，已做）

先不删旧路径，只把“nsh 能不能真的连上 daemon”这一层跑通。新增 `src/daemonClient.ts`（连接、
hello/welcome、请求配对与 30 s 超时、订阅、cursor 跟踪、断线重连、resync 处理）、
`Bootstrap.ticket()`（native 用 token 换一次性票据，token 不过界）、`daemon-client.test.tsx`
（7 个真 socket 测试，`NEXO_STATE_DIR` 不含 `nexo-t6` 时整块 skip），`nsh.json` 加 `capabilities`。

**capabilities 的写法要记牢**：一旦声明 `capabilities`，没列的就没了（`access.rs`：“Everything is
denied unless listed”）。app 用 `Clipboard`，所以必须同时写 `"clipboard": true`；`network.hosts`
写 `127.0.0.1`，`port` 省略即任意端口，动态端口不用改。

**`daemonClient` 不知道 thread 是什么**：它只管连接状态（订阅、cursor、重连），把事件交给调用方。
这是 UI 测试能用 fake transport 的前提，也是 T6b 把投影接上去的位置。写帧走一条 promise 链串行，
否则一个 subscribe 可能超过它前面那个请求。

**实测结论（T6b 可以直接依赖）**：

1. nsh 的 `websocket.connect` 连得上本机 daemon；握手、文本帧、`closeCode`/`closeReason` 都正常。
2. 一次性票据在 nsh 侧的表现正确：第二次握手被拒，`connect` reject 带错误信息，不会挂住。
3. 订阅模型端到端成立：同一连接上 `threads.create` 的结果作为 live 事件到达，不需要重新订阅。
4. `threads.archive` 的 `UNSUPPORTED_CAPABILITY` 与 message 原样到达 TS 侧（§8 那条约定成立）。
5. **nsh 的读背压不丢事件**：一个故意不读的客户端，恢复读之后拿到了全部 40 个 `threadUpsert`，
   之后同一条 socket 仍能 ping/pong。daemon 侧的队列溢出（`resyncRequired`）由 T5 的 Rust 测试覆盖。
6. **热重载会重挂 `App()`**：旧连接的 `cleanup` 正常发出 close 1000（daemon 日志
   `client closed 1000 the window closed`），新实例重连并重新订阅。**只改 mtime 不改内容不会重挂**
   （nsh 推了新 bundle，VM 没换），所以“reload 后连接如何”取决于改动是否落到 bundle。
7. **GUI 被 kill**：daemon 存活，下一个客户端连上同一个实例（pid 不变）。被 kill 时没有 close 帧，
   daemon 靠 EOF/keepalive 结束那条 session，正常结束不记日志。

**发现的隐患（已修）**：

- **删掉状态目录会让单实例保证失效**。flock 锁的是 inode：目录被删后新 daemon 打开新文件、拿到
  新锁，旧 daemon 仍持着已删除 inode 的锁继续跑。实测留下 6 个同时活着的 daemon（同一个
  `--state-dir`、PPID 1），而它们写的是同一个 `store.db`。用户“删 `~/.nexo` 重来”就会踩到。
  现在 daemon 有一条守卫线程：每 500 ms 用 `fstat`/`stat` 比对锁 fd 的 inode 与锁路径的 inode，
  对不上就记录一行并走正常 shutdown（停 Pi、退出）。`clear_descriptor` 本来就先比对
  `daemonInstanceId`，所以旧 daemon 不会误删后继者的 descriptor。测试：`instance` 三条（在位 /
  消失 / 被换）+ 集成一条 `a_daemon_whose_lock_file_was_replaced_stops_itself`（旧实例自己停、
  后继能接手、descriptor 归后继）。真二进制复现过：删目录 → 旧实例 1.5 s 内日志
  `the instance lock no longer names this process; stopping so one daemon owns the store` 并退出，
  新实例起来后只有一个 daemon。

**自己踩的坑（记下来免得再犯）**：`open()` 里先 `await welcome` 再起读循环是死锁——welcome 帧要
靠读循环送达。第一次跑时 5 个用例全挂在 `the JS function was not called (JS stopped)`，就是这个。

**验证**：`cargo test --workspace` 239 全绿；clippy 0 warning；wasm 边界不变；`nsh check` 通过；
`nsh test` 130：102 通过 / 19 失败（需要 `--target` 的截图测试，与之前一致）/ 9 跳过（新增 7 条
无环境时 skip）；带环境跑 `daemon-client.test.tsx` 7/7；真 macOS 宿主跑过：连接、订阅、热重载重连、
GUI 被 kill 后 daemon 存活并被下一个客户端复用。

**没做**：UI 状态仍来自旧的 GUI fold，`daemonClient` 的事件没接到任何 signal（App.tsx 里那段接线是
`NEXO_DAEMON_SPIKE=1` 下的诊断，只为观察 reload/exit），旧 Pi 路径一行未删。

#### T6b 结果（读路径的投影层，已做；App.tsx 的切换未做）

新增 `src/daemonProjection.ts`：daemon 的协议实体 → 侧栏行与 transcript 行。它只做映射与
缓存，不做业务规则——Working / Active / Settled / Pinned 四个视图仍是 `threads.ts` 的规则，
为此把那四个函数拆成"纯函数 + 读自己 records 的薄包装"（`workingFrom` / `activeFrom` /
`settledFrom` / `pinnedFrom`），两条路径共用同一判定，测试与 UI 不可能各用一套。

**映射层定下来的事**：

- `settledOverride` 由 `settledAtMs` 决定：有时间戳就是 settled，没有就不是。GUI 不再自己
  记 override，因为 auto-settle 的判定权在 daemon（`threads.settle` / `threads.unsettle`）。
- run `waiting` **不算 working**，也不算"已结束"。daemon 用它表示"卡在等人"，侧栏的既有规则
  是"等人时不 working"（进 Active，能被重新拿起）；把它当活动状态会让线程一直挂在 Working，
  把它当结束又会错误地启动 exit grace。所以 `ACTIVE_RUN` 只含 preparing/starting/running，
  另有一张 `ENDED_RUN` 表决定 `runEndedAt`。
- 词汇只翻译一次：`rolledBack` → `rolled_back`，`promotedQueuedToSteer` →
  `promoted_queued_to_steer`。app 自己的历史与 UI 用 snake_case，protocol 用 camelCase。
- **snapshot 按 scope 分别处理**（这是第一版写错的地方）：thread scope 是"这个线程的全部"，
  整份 transcript 替换；shell scope 只列行、永远不带 transcript，所以它**不能**清空正在看的
  线程的消息，且分页被 limit 截断时不能删掉它没列出的行。
- `messageRemove` 只带 `messageId`，线程来自事件信封的 `threadId`。用 messageId 去查行会删错线程。
- **snapshot 整份交给调用方**（`onSnapshot`），不再拆成伪造的 `ThreadEvent`。拆开会编造日志里
  不存在的 seq/epoch，而且第一版只投递了 shells，thread 订阅的 transcript / queue / runtime
  被读出来丢掉——表现是"打开一个线程，消息是空的，直到下一个 live 事件"。
- **resync 必须重新订阅**：daemon 发完 `resyncRequired` 就把订阅摘掉（`session.rs`
  `tell_resync` 后 `hub.remove`），客户端只清 cursor 的话 `subscribe()` 的 promise 永不 resolve。
  现在清 cursor 后重发 subscribe，连续两次被拒才失败（`MAX_RESYNC_ATTEMPTS`），避免 store 有问题时无限自旋。
- `pendingRuntimeRequest` 在 T6b 当时恒为 `null`：protocol 还没有"Pi 在等这个窗口回答"这一行，
  最接近的是 run `waiting`（见上）。缺口 3 补上 `Runtime.dialog` 之后，投影从 runtime 行填它
  （见下面"三个缺口已补齐"），线程行本身仍不存这个问题——它属于进程，不属于线程。

**测试**：`daemon-projection.test.tsx` 12 条（不连网，手工造协议实体；两处直接用 Rust 生成的
fixtures，避免两端 fake 自洽）——快照填侧栏、thread 快照带 transcript、shell 快照不清 transcript、
完整/截断页对旧行的不同处理、exit grace、waiting 不算 working、call 先到 message 后到、
messageRemove 走信封线程、thread 快照替换而非追加、pin/settled、clear、词汇翻译。
`daemon-client-transport.test.tsx` 5 条走**可注入 transport**（review 要求的确定性 UI 测试前提）：
`DaemonClient` 新增 `open?: SocketOpener`，默认仍是 nsh 的 `websocket.connect`。覆盖 snapshot 整份
交付、resync 后重发 subscribe、连续被拒会失败、请求超时是"结果未知"、帧按请求顺序发出。

**验证**：`nsh check` 通过；`nsh test` 147：119 通过 / 19 失败（composer-ui 2、message-ui 8、
model-ui 3、queue-ui 1、topbar-ui 5，全是需要 `--target` 的截图用例，与 T6a 同一批）/ 9 跳过；
`cargo test --workspace` 243 全绿；clippy 0 warning；wasm 边界不变。GUI 一行未改，无新截图。
带一次性状态目录（`mktemp -d /tmp/nexo-t6-XXXX` + `NEXO_HELPER_PATH`）重跑 T6a 的 7 条真 socket
用例仍 7/7，连接层改动没有破坏真协议；测后用 `nexo-daemon stop` 收尾，`pgrep` 只剩 0 个。

**App.tsx 的读路径切换：未做；当时卡住的三个协议缺口已全部补齐**（按 AGENTS.md 的停止条件，先说清楚再动手）：

1. **没有 `threads.pin`**。`Method` 表里没有 pin，`ThreadShell.pinnedAtMs` 只能由投影自己写。
   切到 daemon 投影后，GUI 本地改 `pinnedAt` 会在下一个 `threadUpsert` 被覆盖——同一条规则两处
   各存一份，正是"权威状态放两个地方"。要么加 `threads.pin` 方法（proto + service + 前端），
   要么明确 pin 是本机每窗口的显示偏好并换个字段存。
   → **已补**（`e496512`）：`threads.pin` 走 `Projector::toggle_pin`，权威在 daemon，同一个方法调
   两次是取消。顺带把 `settle`/`unsettle`/`pin` 对不存在线程的"答 ok 但什么都没发生"改成 `NotFound`。
2. **没有"回答 Pi 的提问"的方法**。daemon 的投影已经存了 `PendingDialog` 并把 run 置成
   `waiting`，但 31 个方法里没有 `pi.answerDialog` 之类，GUI 无法把答案送回去。现在 GUI 直连 Pi
   时也只是显示"这个客户端还不能回答"（`App.tsx` 的 `extension_ui_request` 分支），所以不是回归，
   但删掉旧 Pi 路径之前必须补，否则"等人"的线程永远解不开。
   → **已补**（见下）。
3. **worktree setup 进度没有协议事件**。`workspace.createWorktree` 在 daemon 里
   `wait_for_setup(120 s)` 同步等完才回，`worktree_setup` 的整份快照不会流到客户端。GUI 现在靠
   `workspace.poll()` 的 stage 快照渲染进度条（`workspace.test.tsx` 那几条断言），切过去就没有进度、
   只有一个最长 120 s 的请求。需要一条 setup 进度的事件（或让该方法先回执、进度走订阅）。
   → **已补**（`df76880`）：`WorktreeSetup` 成为协议实体，每次 stage 变化整份替换，thread 订阅的
   snapshot 直接带上它，中途订阅也能补齐看过的 stage。

顺带两处要对齐：
- `projectId` 现在 GUI 写 `"nexo"`、daemon 缺省 `"default"` —— **已对齐**：`nexo_proto::DEFAULT_PROJECT_ID`
  进协议，生成到 `src/protocol.ts` 的 `DEFAULT_PROJECT_ID`，daemon 的 `threads.create` 缺省、GUI 的
  `projectName`、投影的 `emptyShell` 三处都读它。同一条规则不该两边各写一份：谁先写行，侧栏就按谁的
  名字分组，会出现两个只差名字的 project。测试钉住缺省与"空白等于没命名"。
- `threads.archive` 的 `UNSUPPORTED_CAPABILITY` 要显示成"功能还没实现"（§8 那条）—— **仍是 T6c 的活**：
  GUI 现在没有任何 archive 调用点，daemon 那句 `archiving a thread is not implemented yet` 已经够直白
  （`a_method_this_build_does_not_carry_out_says_so_in_words_a_user_can_read` 钉住它不含内部词），
  接线时直接显示 `error.message` 即可，不要包装成通用失败。
  → **已按此处理**：GUI 仍然没有 archive 调用点，`DaemonCommands` 的 `reportFailure` 直接把
  `error.message` 显示出来，不包装成通用失败。§8 那条设计（加 `archived_at_ms` 而不是加枚举变体）
  仍然成立，等排期。

#### 缺口 3 结果（回答 Pi 的提问，已做）

**为什么 dialog 挂在 runtime 行上，而不是一张自己的表**：这个问题不能比问它的进程活得更久。
runtime 重启后没有待答的问题；单独一行就变成"第二件要清的东西"，而清漏一次就会留下一个
客户端能看见、但没有任何进程会读的答题框。所以 `Runtime.dialog: Dialog | null`，
`schema` v2 → v3 只加一列 `runtimes.dialog_json`。

**协议**：`Dialog { id, kind, title, message, placeholder, prefill, options, timeoutMs, askedAtMs }`，
`kind` 是 Pi 会阻塞的四种（select / confirm / input / editor）；`notify`/`setStatus` 那些不是提问，
不进协议。字段按 kind 保留，因为客户端画四种各不同：select 要 options，editor 要 prefill。
`timeoutMs` 是 Pi 自己的 deadline——到点 Pi 自己 resolve，所以 UI 可以写"Pi 马上就要自己决定了"，
而不必跟它抢。`Method` 表加 `PiAnswerDialog`（32 → 33）。

**service 的判定顺序**（`pi_answer_dialog`）：先读投影拿 `(kind, expired)`，再写 Pi。
- 没有 dialog → `NOT_FOUND`"这个线程没在等人回答"；
- `dialogId` 对不上 → `CONFLICT`"这个问题已经被回答或替换了"。**这一步不能省**：Pi 按 id 匹配
  answer，转发一个过期 id 的效果没人说得清，而 daemon 还会答"ok"；
- 已过 Pi 的 deadline → `CONFLICT`"Pi 已经自己决定了"，不往一个不再等的进程里写。
按 kind 组 `extension_ui_response`（confirm 用 `confirmed`，其余用 `value`，空串是合法答案；
取消用 `cancelled: true`），**先 `RuntimeHandle::write` 再改投影**：写失败就没有"已回答"这回事。
`write` 故意不等 reply——`extension_ui_response` 在 Pi 内部按 id 匹配，不会在 stream 上回答，
等它必然超时。

**投影**：删掉 `PendingDialog` 与 `ThreadState.pending_dialog`，改用 `state.runtime.dialog`，
`apply_ui_request` 保留 Pi 的原话（title/message/placeholder/prefill/options/timeout）。
`end_dialog_wait` 是共享的收尾：Pi 自己在 stream 上给出 answer、或客户端答了，都走同一条
（清 dialog、`waiting` → `running`）。`recover()` 与 `apply_process_exit()` 也清 dialog。
**store 的 `recover()` 同样要清**：进程随 daemon 一起死了，行上留着问题就是给客户端一个
没人会读的答题框（新增一条测试盯这个）。

**TS 侧**：`checkDialog` / `checkRuntime` 的 `dialog`；`METHODS` 到 33；新增 fixtures
`runtime-waiting-dialog`、`frame-event-runtime-dialog`（后者是"daemon 真会发的帧"直接进 UI 测试），
以及 invalid 的 `runtime-dialog-unknown-kind`（客户端不会画的 kind 要拒，不能猜）。
`ThreadShell.pendingRuntimeRequest` 从 `{id, kind, createdAt}` 放宽成 `PendingRuntimeRequest`
（带 title/message/placeholder/prefill/options/expiresAt），否则客户端画不出问题本身。
投影里 `Row.runtime` 存 runtime 行，`shellOf` 把线程行 + runtime 行合成侧栏行——
**问题只有一个来源**（runtime 行），线程行上的那个字段恒为 `null`，不会出现两份状态。
旧的 GUI fold（`threads.ts`）也从 `extension_ui_request` 原样读这些字段：Pi 的 confirm 把正文放在
`message`，而 `message` 在 stream 别处是 transcript 行，所以 dialog 字段走 raw 事件读，不塞进
`PiEvent` 的类型里。

**性能**：`Runtime` 因为带 `Dialog` 变成 304 B，`EventBody::RuntimeUpsert` 于是成了最大变体，
`ServerFrame::Event` 408 B。按仓库既有做法（`ThreadUpsert`、`Snapshot` 早就装箱）把 runtime 装箱：
实测 `EventBody` 408 → 200 B、`ServerFrame` 408 → 304 B。runtime 事件本来就少（一次提问一条），
一次分配换掉每个事件 200 B 的拷贝。

**测试**：`cargo test --workspace` 255 全绿（+7）——projection 两条（dialog 保住 Pi 的原话、
只清它当前持有的那个问题）、store 三条（dialog 随 runtime 行 round-trip 且 reopen 后还在、
daemon 重启后问题不留在行上、schema v2 → v3 升级保住旧 runtime 行）、service 两条端到端
（fake Pi 发 `.dialog` 标记 → 提问进 store 且线程读作 waiting → `pi.answerDialog` 写回 →
Pi 真收到带 id 的 answer → 问题清掉、run 跑完；过期 id 被拒且**什么都没写**）。
testkit 的 fake Pi 现在会阻塞在提问上，并把收到的 `extension_ui_response` 单独记到 `.answers.log`
（它不是一次"被要求做的事"，而且关键情形是"什么都没写"）。
TS 侧 `daemon-projection.test.tsx` +4（runtime 事件让线程读作"等你"、答案清掉后回到 working、
thread snapshot 带上重连错过的问题、真 fixture 解成真问题），`protocol.test.tsx` 覆盖新 fixture
与新 invalid 值。

**验证**：`cargo test --workspace` 255 全绿；`cargo clippy --workspace --all-targets` 0 warning；
`cargo check -p nexo-nsh -p nexo-core -p nexo-proto --target wasm32-unknown-unknown` 通过；
`nsh check` 通过；`nsh test` 155：127 通过 / 19 失败 / 9 跳过，19 个失败仍是需要 `--target` 的
截图用例（composer-ui 2、message-ui 8、model-ui 3、queue-ui 1、topbar-ui 5），与 T6a/T6b 同一批基线。
**未跑**：真 Pi 的端到端（需要模型与网络），所以"真 Pi 的 `extension_ui_request` 字段名与
`docs/rpc.md` 一致"这一条只有文档与 fake Pi 作依据；GUI 界面未改，无新截图。

**建议的下一步**：三个缺口都补齐了，剩下的是 T6c——一次性把 App.tsx 的读路径切到投影
（约 40 处 `pi.*`、60 ms 的 `pi.poll()` / `workspace.poll()`、`pi.start()/shutdown()`），
删掉旧 fold 与旧 Pi 路径，并把 `App.tsx` 的 `extension_ui_request` 分支从"这个客户端还不能回答"
换成真的答题框（`pi.answerDialog`）。反过来做会先制造双实现开关，而 T7 明确要求最后不能留。

#### 接线前的其余缺口（A–F 与投影的队列镜像，已做）

上面三个缺口是"方法表缺行"。真去接线时又发现六个**行为**缺口：GUI 现在自己做的事，daemon
没有等价物，删掉旧路径就会丢功能。每个都单独提交，判定权一律归 daemon：

| 缺口 | 补法 | commit |
| --- | --- | --- |
| A：project 的 checkout 路径没有地方存 | `projects.register/list`，`Project { projectId, name, workspaceRoot, environmentId }` 进协议；非 Git 目录仍可聊天，根路径缺失明确报错 | `8132662` |
| B：GUI 启动时把每个线程的 Pi 都拉起来 | runtime 惰性启动（首次要发话才起进程）+ 到上限回收空闲进程 + 代际守卫，回收与用户操作竞态时不复活死进程 | `7bd8941` |
| C：Esc 清空队列后要把话放回草稿 | `pi.clearQueue` 返回被清掉的文本，GUI 不必自己留一份副本（那是第二份权威状态） | `557fbd3` |
| D：编辑队列（改/删/重发）没有方法 | `threads.replaceQueue` 带 `expectedQueueRevision`，另一个 GUI 已改过就拒；返回真实队列 + 是否已重发 | `5f6c73a` |
| E：auto-settle 由 GUI 的 60 ms 轮询判定 | 判定权归 daemon：启动即扫一次，之后按周期扫；`auto_settle` 只报告真变了的线程，否则每个客户端都会重画侧栏。顺带修 `hydrate` 漏维护 `order`（重启后侧栏顺序错） | `89a4d0f` |
| F：删 worktree 后线程行还指着它 | `workspace.removeWorktree` 同一步清 thread 行的 worktree 字段，否则侧栏继续显示一个不存在的路径 | `a06eba4` |
| 队列 UI 的数据源 | `src/daemonProjection.ts` 镜像 `Row.queue`（`applySnapshot` / `queueReplace` + `projectedQueue`），队列不再需要 GUI 自己 fold；+5 条测试 | `d256e92` |

`Method` 表因此是 36 个，`protocol.test.tsx` 的 `METHODS.length` 钉住这个数。

#### 缺口 G 结果（一行是否还在写入，已做）

T6c 切读路径前必须补的最后一个协议缺口。GUI 的 transcript 现在靠 `handlePiEvent` 自己知道
"哪一行还在流式写入"（`streaming` / `live` / `LIVE_ROW_ID = "streaming"`）；daemon 的投影会把
这行整份发出来（`message_update`、`tool_start` 每次都发 `MessageUpsert{draft}`），但协议里没有任何
字段说明它还没写完，客户端只能猜，而猜不出来：

- **`stop_reason` 推不出来**。Pi 在 toolUse 之后发的 `message_end` 带 `stopReason: "toolUse"`；
  daemon 因为 settle / abort 收尾的行 `stop_reason` 为 `None`。两者在客户端眼里一模一样，
  但一个已经写完、一个还要继续长。
- **UI 依赖它**：`timeline.ts` 的 `live`（shimmer、不显示时间戳与 meta 行、不显示 copy 按钮、
  `"(empty response)"` 的判定）、`workRow(..., live)`、`message-ui.test.tsx` 断言
  `id:assistant-text-streaming` / `id:work:streaming` 先存在后消失。缺了它，半句话会被画成一轮完整回复。

**协议**：`Message.streaming: bool`（`serde(default)`）。字段用 default 不是为了容忍脏数据，而是因为
事件日志存的是整份 payload——早于该字段写入的事件仍要能 replay。`protocolCheck.ts` 因此新增
`optionalBoolean`：**只允许"缺 key 用默认值"**，key 在而类型不对照样拒绝（`message.streaming = "yes"`
是一条测试）。`Message.streaming` 同时进 store（schema v3 → v4，`messages` 加一列
`streaming INTEGER NOT NULL DEFAULT 0`）：一页历史不能为了这个布尔去 fold 事件日志，
而旧行读回即"已写完"，正是它当时的样子。

**投影**：`draft()` 为 `true`；`push_message`、`message_end` 的 assistant 行、`finalize_draft`
为 `false`——发布即结束流式态，所以 `agent_settled` / abort 收尾的行也一定带着 `false` 发出去。

**顺带修掉一个幽灵行 bug**：draft 已经发给客户端之后被丢弃时，投影原来只把 `state.live.draft`
置空，**不发删除**，store 与客户端会永久留下一行没有回复支撑的文本。四处都会走到这个分支：
`message_end` 内容为空、`prompt` 失败、`bridge_error`、runtime 被回收（`apply_process_exit` 的
stopped 分支）。现在统一走 `drop_draft()`：take 掉 draft，只要这行曾经显示过（有文本或有 blocks）
就补发 `MessageRemove{messageId}`——删除带走它的 calls，这正是 `MessageRemove` 的语义。
TS 投影原来就处理 `messageRemove`，所以客户端不需要新代码。

**测试**：`cargo test --workspace` 283 全绿（+4）——projection 两条（流式中的 upsert 带
`streaming: true`；`message_end` 与 `agent_settled` 两条收尾路径的**事件**里就是 `false`，不只是
投影内部状态）、store 一条（streaming 随行 round-trip、reopen 后还在、发布为完成是替换而非新增行）、
schema 一条（v3 → v4 保住旧 message 行且读回为"已写完"）。TS 侧 `protocol.test.tsx` 27 全绿（+2：
真 fixture 里三行分别是 null/true/false；非布尔被拒、缺 key 读成 false）。

**验证**：`cargo test --workspace` 283 全绿；`cargo clippy --workspace --all-targets` 0 warning；
`cargo check -p nexo-nsh -p nexo-core -p nexo-proto --target wasm32-unknown-unknown` 通过；
`nsh check` 通过；`protocol.test.tsx` 27、`daemon-projection.test.tsx` 25 全绿。
**未跑**：GUI 界面未改（`streaming` 仍由旧的 `handlePiEvent` 喂），无新截图；真 Pi 端到端未跑。

#### T6c 结果（App.tsx 切到 daemon，旧 fold 与旧 Pi 路径删除，已做）

分三个提交，顺序是"先切、再验、最后删"，反过来做会先制造双实现开关，而 T7 明确禁止最后留着它。

**读路径（`9fe1c72`）**：`busy` / `queue` / `setup` / `runStartedAt` / `liveRow` / `thinkingNow` 全部
变成读投影的 `computed`，`transcript` 与四个 shelf 读 `projectedRows()`。`connect()` 是
`bootstrap.ensure()`（async，不在 UI 线程等 daemon ready）→ `DaemonClient` → `projects.register` →
`subscribe(SHELL_SUBSCRIPTION)`；`openThread` 先 unsubscribe 再订 `THREAD_SUBSCRIPTION`，一个窗口
同一时刻只订一个线程。删掉 60 ms 的 `pi.poll()` / `workspace.poll()`：轮询是"客户端自己猜状态"的
形状，投影推整实体之后它没有存在理由，而且它每秒重扫 transcript 正是 AGENTS.md 要防的那类开销。

**写路径**：全部走 `DaemonCommands`。因此删掉三处客户端记账——`pendingLocalUserMessages`（乐观插入
自己的话）、`pendingIntents`（intent 记账，`ec6727c` 已在 daemon）、两阶段 `queueRewrite`（等
`queue_update` 确认才提交）。三份都是同一条规则的第二份权威，且都只在单窗口下才对。

**答题框**：`RuntimeDialogCard` 画 `pendingRuntimeRequest` 的四种 kind（confirm → Cancel/Confirm，
select → 每个 option 一个按钮，input/editor → 输入框 + Answer），testID `runtime-dialog` /
`runtime-dialog-answer` / `runtime-dialog-cancel|confirm|answer`，并显示 Pi 自己的 deadline
（`answering itself in Ns`）。Esc 的顺序改成"按人想撤销的东西一层层退"：rename → model menu →
正在编辑的队列行 → **待答的问题（Esc 就是 Pi 的 cancelled）** → 才是停 run。

**一处性能判定要写清**：live 行上"哪些调用还在跑"改成 `runningCalls()`——扫已发布的行加流式行里
`running` 的调用，**故意不读 `busy()`**。`busy()` 跟着 1 s ticker 变，把它接进 transcript 会让每秒
重扫一遍行；调用是否在跑这件事本来就写在行上，不需要问时钟。

**删除（`9ef6bb5`）**：`src/lib.rs` 363 行 → 只剩 `Bootstrap` 一个 native class（core 的 `pi.rs` /
`workspace.rs` 不动，daemon 在用）；`src/threads.ts` 900 → 235 行，留 types、两个常量、把行列表变成
三个 shelf 的纯函数、和本窗口的 `activeThread`，删掉 snapshot+游标、事件日志、整个 fold、
`record*` / `content*` / `isExtensionDialog`；`src/composer.ts` 删 intent 记账；`src/workspace.ts` 删
`setupSnapshotFromEvent`（native 事件路由没了）与 `orphanedWorktreePath`（orphan 规则归 daemon，
`removing_a_worktree_another_thread_is_using_is_refused_and_deletes_nothing` 已锁）。README 是这次删除
的连带文档：开头、Session state、Esc、队列、model picker、Workspaces、Message content 都还在写
`PiSession`、native `Workspace`、`Storage` 里的 snapshot+日志、"dialog 显示但不能回答"。

**为什么这一步值得单独做**：接线过程中那个"工具开始把调用挪到后开的草稿行上"的真 bug（`56be1c4`）
之所以存在，就是因为 GUI 的 fold 与 daemon 的 projector 对同一件事各有一套写法。留着两份实现不是
多一条退路，是留着那个 bug 的成因。

**测试跟着改，不是删掉就算**：`threads.test.tsx` 从"测旧 fold"重写成 8 条纯选择器用例（exit grace、
blocked 既不算 working 也不算 active、settled 压过 grace、shelf 排序按 `latestUserAuthoredMessageAt`
而不是行的 `updatedAt`、settled 分页计数、pinned、`lastActivityMs`、activeThread 是窗口自己的）；
模型归属那 3 条从 `model.test.tsx` 迁到 `daemon-projection.test.tsx`，测的是"投影发来的行"而不是
"客户端记的状态"；`workspace.test.tsx` 的 setup 三条改走 `setupSnapshotFromProtocol`，并补
`setupStageLabel` 对未知 stage id 落在开放 id 上（stage id 由 daemon 定）。

**五组截图用例接上真 daemon（`02c56a5`）**：五个文件都改成 `network: "live"`，读 transcript 的用例先
`press("label:New thread")`——一个 daemon 服务所有窗口，窗口默认开在 daemon 列表的第一行，不新建就会
读到别的用例留下的线程。断言只钉与模型输出无关的部分：copy 按钮从 `=== 2` 放宽成
`toBeGreaterThanOrEqual(2)`；"tool calls read as work rows" 的 prompt 换成 `sleep 6 && ls`；
topbar 的 breadcrumb 那条改成 `launchWithThread()` 并断 hover 后 `id:thread-title-menu` **为 true**
（原来断的是"没有菜单"，那是窗口开在空列表上的假象）。

**验证**：`nsh check` 通过；`cargo test --workspace` 294 全绿；`cargo clippy --workspace --all-targets`
0 warning；`cargo check -p nexo-nsh -p nexo-core -p nexo-proto --target wasm32-unknown-unknown` 通过；
`nsh test` 176 条：147 passed / 20 failed / 9 skipped。20 个失败恰好是那五个截图文件
（composer-ui 2、message-ui 8、model-ui 3、queue-ui 1、topbar-ui 6），headless 下报
`no helper binary; tried .nsh/rust/target/debug/nexo-daemon…`——它们需要 `--target`，不是回归
（旧基线 19，topbar 当时 5 条、现在 6 条）。带 `NEXO_STATE_DIR=$(mktemp -d)` + `NEXO_HELPER_PATH`
重跑：composer-ui 2/2、queue-ui 1/1、topbar-ui 6/6、model-ui 3/3、message-ui 8/8 全绿。答题框用
testkit 的假 Pi 跑通并截了真图：卡片"Allow dangerous command?" + Allow/Block + Cancel、侧栏
`waiting`；答完卡片消失、Pi 接着输出、侧栏 `completed`。
**未跑**：真 socket 的 `daemon-client.test.tsx` 7 条本轮未重跑（headless 下自动 skip，T6b 时 7/7）；
真 Pi 的端到端（要模型与网络），所以"真 Pi 的 `extension_ui_request` 字段名与 `docs/rpc.md` 一致"
仍只有文档与假 Pi 作依据；性能压测属 T7，未做。

### T7 — 真实发布链路与性能验收

**依赖：** T0、T6。

**范围：** root native bootstrap、daemon bundle/build 脚本、`nsh.json` 的确切权限、Pi binary path 设置、README 与真实截图。

**要求：** 用 T0 已验证机制接入；只授予实际使用的 network/fs/native 能力，不为了套原计划强加 `process.execute`。包内 helper 路径相对于实际 executable/bundle 定位；开发模式显式配置，不猜 cwd。使用 native async 返回方式，不在 UI 线程等待 daemon readiness。

**验收：** 双击实际 `.app`，包括精简 PATH、从不同目录启动、移动包、两个 GUI、GUI 重载/退出后 reopen、kill Pi、kill daemon、token/descriptor 失效、版本不兼容。提供实际更新应用截图：连接中/正常聊天/错误与恢复/Pi binary path 设置；记录环境无法验证的项。

性能用固定 fake Pi 流量与真实 Pi 启动分别测：1000 与 10000 个事件、长 thread 多页历史、多个 thread、慢 GUI，记录吞吐、端到端延迟、DB 批次策略、队列峰值与 RSS。重连 `<100 ms` 必须标明 payload 大小、是否命中 resume、是否含渲染和 p50/p95；不只用 tiny 1000-event 单样本宣称达标。

T0–T7 完成后才算“本机 daemon 可发布”，对应修订后的 S1+必要 S2。确认没有 GUI 权威业务状态或第二条旧 Pi 路径后，删除迁移过程中未使用的旧模块；不要长期保留双实现开关。
—— **旧模块已删**（`9ef6bb5`，见上面 T6c 结果）：GUI 侧不再有 fold、事件日志、`PiSession` / `Workspace`
的 native 暴露，也没有双实现开关。T7 剩下的就是发布链路与性能验收本身。

#### T7 结果（性能验收已做；发布矩阵与截图未做）

**基准怎么跑**：`crates/nexo-daemon/tests/bench.rs`，9 条 `#[ignore]`，
`cargo test -p nexo-daemon --test bench -- --ignored --nocapture [名字]`。真 daemon、真 socket、
真 store，只有 Pi 是 fake（`nexo_core::testkit` 的 fake Pi，`.stream` 文件写 `<deltas> <width>`
就能要多少 delta 有多少）。脚手架在 `crates/nexo-daemon/tests/harness/mod.rs`，与 `daemon.rs` 共用。
全部数字是 debug profile，未优化。

**压测测出两个真 bug，都已修根因并加测试锁住**：

1. `b87092a` — 写循环对**每一帧**都先进 50ms 合并窗口，包括 response / snapshot / replay 收尾帧
   这种"后面来什么都折叠不了它"的帧。等于每次点击都付一次固定 50ms。改动前后同一 bench：
   `environment.ping` 往返 p50（n=40）60.58ms → **0.15ms**；resume gap=1 的 subscribe→synchronized
   p50 62.09ms → **0.74ms**；gap=100（52KB payload）82.85ms → **6.77ms**；gap=1000（370KB payload）
   127.39ms → **44.81ms**；`threads.messages` 2000 行翻页 p50 75.70ms → **6.11ms**（同页直读 store 1.86ms）。
   翻页那条最能说明问题：store 自己 4ms 读出来，多出来的 70ms 全是窗口。
2. `39e225a` — bridge 的 record channel 有界（`MAX_BUFFERED_RECORDS=4000`），而**流终止记录
   `process_exit` 走的是同一个 sink**。洪峰填满队列的那一刻进程正好退出，`process_exit` 就永远进不了
   fold，投影器无从得知这一轮结束。10000 delta 的实测：改动前只提交 4214 events、123s 未 settle、
   `runtime state Running`、`last error: none`、Pi 进程不退出——用户看到的是"永远转圈且不报错"；
   改动后 3.46s 内 interrupted、committed 4218、`runtime state Gone`、last error 有值。
   修法是终止记录有界等待空位（`FINAL_DELIVERY_WAIT=5s`，依据是 fold 排空 4000 条约 0.5s、16 个
   runtime 同时流式约 1s，5s 是余量；代价是一个完全不读的消费者最多拖住 reader 线程 5s）。
   本 toolchain 的 `SyncSender::send_timeout` 不可用（`std_internals`），阻塞 `send` 会永久挂住
   reader，所以手写了 2ms 轮询的有界等待。顺带删掉饱和分支里那条 `bridge_error` 标记：队列满意味着
   它也塞不进去，那次 `try_send` 本来就是空操作。

**流式吞吐（fake Pi，WIDTH=8）**：250 deltas 2395 ev/s；500 2405 ev/s；1000 2427 ev/s；
2000 **2079 ev/s**（开始下降）；10000 在修复前只有 34 ev/s 且不 settle。1000 deltas 时合并窗口
把 1014 events 折成 15 帧（99%）。**单条 answer 的成本是超线性的**：事件 payload 从 276B 涨到
34KB，因为每个 `text_delta` 事件带整个 draft。这是设计代价，本轮未改。

**多 thread**：16 个 runtime 同时流式（各 200 deltas）3424 events / 872ms = **3925 ev/s 聚合**，
16/16 completed，0 resync，commit→client p50 38ms，`pi.send` ack p50 50.6ms，RSS 18.6MiB。

**慢 GUI**：3072 commits / 458ms（6702 ev/s），快的客户端收到 2750，慢的 1535ms 后被
`ResyncRequired`，daemon 继续服务其余窗口。

**长 thread 多页**：2000 行翻页 p50 6.11ms（见上）。

**DB 批次策略（5000 events）**：1 条/事务 7490 ev/s、10 条 14816、100 条 17507、500 条 18297。
**fold 现在仍是逐条 `store.append`，比 `append_all` 慢约 2.2–2.4×**。这是现状，本轮只把代价测出来，
没有改 fold——改它要动 `ingest()` 与 store writer 的边界，属于要先商定方向的重构。

**真实 Pi 启动**（`~/.local/bin/pi`，未跑模型 turn 以避免费用/网络）：thread+runtime 启动
476–594ms（3 次）；`get_state` 往返 60.85/60.96/60.94ms。**这 60ms 是 Pi 自己启动慢，不是 daemon**。

**重连 `<100 ms` 这条要按验收要求标清楚**：上面的 resume 数字是**协议层**（subscribe →
synchronized），不含渲染；GUI 的重连退避是 `min(250 * 2**attempt, 4000)`（`src/daemonClient.ts:338`），
所以"从掉线到重新可用"的实际下界由退避决定，不是由 resume 决定。gap=1 命中 resume 时协议层 0.74ms，
gap=1000（370KB payload，`RESUME_MAX_GAP=1000` 的上界）44.81ms，p50/p95 见 bench 输出。

**验证**：`cargo test --workspace` 301 passed / 21 套件；`cargo clippy --workspace --all-targets`
0 warning；`cargo check -p nexo-nsh -p nexo-core -p nexo-proto --target wasm32-unknown-unknown` 通过；
`nsh check` 通过。偶发 flaky：`instance::tests::one_daemon_per_state_dir_until_the_holder_dies`
（单跑必过）。

**当前 T7 状态（2026-11-11）**：R1–R3 已修复此前的 T2–T6 前置缺陷。
原生双窗口、分页、daemon/Pi 故障恢复及 release 包的精简 PATH、移动路径、退出/reopen、
失效 token/descriptor 已有可重复脚本和日志。原始基准结果保留在上文，当前测量、截图、
尚未满足的长回复持久化成本及未跑的分发检查见
[可靠性验收记录](daemon-reliability-acceptance.md)。不把这一状态宣称为全部发布条件已满足。

### T8 — 远端环境与 SSH

**依赖：** 本机发布验收通过。

**范围：** 本机环境/凭据 adapter、environment-aware 客户端与 UI、SSH tunnel/远端 install/start、配对。

**要求：** 先打通 endpoint 切换和身份隔离，再接 SSH 安装/隧道，再做 QR/外观完善。切环境不销毁目标 daemon 的任务；不让一个环境的同名 thread 覆盖另一个。

**验收：** 两个环境使用相同本地 thread id 仍不串数据；本机 daemon 不在线时仍能读取本机配置并直连远端；隧道断开/端口变化后重新认证和 resume；凭据失效不无限重试；安装失败保留原版本。跨机器真实验证和 UI 截图单独报告。

## 6. 每项任务统一交付格式

实现模型交付时必须提供：

1. 改了哪些模块，以及新的状态/资源归属。
2. 完成了哪些验收，给出实际命令和结果；明确哪些没运行及原因。
3. 新增/改变的接口、错误码、fixture 和调用方。
4. 异常与取消路径如何释放进程、通道、订阅与 pending requests。
5. 性能关键路径的实测证据；没有测的不要宣称性能达标。
6. UI 变化的真实应用截图。只改契约/内部实现而未改变 UI 的任务不要求另造截图。

不得靠删除断言、增加任意 sleep、吞错误、返回空数组/假 ready 或扩大队列为无界来使验收通过。每项完成后先审核，再给下一项。

首轮可直接发送给实现模型的提示词：

```text
阅读仓库 AGENTS.md、daemon-plan.md 和 daemon-plan-review.md。
以审查指引中的修订为实施基线，本轮只执行 T0：验证独立进程与打包边界。
先查看当前 nsh 0.4 的实际进程生命周期和打包接口，再做最小可运行验证。
验证采用 Rust native bootstrap 启动独立 helper；不得用 nsh process.spawn
作为长期 daemon 的启动方式，不得通过修改 nsh 源码或保留终端进程绕过验证。
使用独立临时 state directory，不接生产 Pi，不修改真实 ~/.nexo 数据。
必须验证热重载、GUI 退出后存活、重新打开复用、并发启动单实例，以及移动 .app 后定位。
记录实际命令、instanceId/PID、打包与签名方式、日志/管道处理和清理步骤，
把结论写入 ../daemon-bootstrap.md；未能验证的项明确列出。
本轮不执行 T1 及之后的任务，不迁移 UI 状态、不实现业务 WS、不删除旧 Storage。
如发现 native 启动或 helper 打包不能成立，报告具体证据和替代设计后停止，
不要临时换方案并继续实现。
交付按审查指引第 6 节列出改动、验证结果、资源清理与剩余问题。
```

## 7. 本次审查的验证边界

本次为文档审查：核对了当前源码、生成的 nsh API 类型、安装的 nsh-core 0.4.0 runtime 实现，以及 T3 的 `ThreadLiveEventCoalescer`、`CommandReceiptStore`、WS snapshot/replay 分支、`socketFrameParts`、环境解析实现；检查了 `nsh` 与 `nsh package` 的 CLI 帮助。

已完成两份文档的本地链接、代码块配对、尾随空白与任务编号顺序校验；`git diff --check` 无报错。

未运行 `cargo check`、`nsh check/test`、性能测试、打包或 UI 截图；未执行 daemon 生命周期实验、远端安装或真实网络验证。本次没有运行时代码/UI 改动，上述项目已写入后续任务验收，不能视为已经通过。

T0 已按本指引单独执行：生命周期、单实例、跨 GUI 存活、移动 bundle、签名顺序都做了真实验证，`nsh test` 的失败集与改动前一致（19 项：18 条需要 `--target` 的截图测试，1 条驱动真实 Pi 的用例）。结果、复现命令和仍未验证的项见 [daemon-bootstrap.md](../daemon-bootstrap.md)。T1（提取 core）也已执行，结论写在上面 T1 小节。

## 8. 暂缓实现的功能（形状已定，等排期）

### threads.archive —— 归档 thread

**当前行为（已实现的部分）**：方法留在协议表里，`nexo-service` 不执行它，回
`UNSUPPORTED_CAPABILITY` + `message: "archiving a thread is not implemented yet"` +
`retry: never`，内部原因放 `details.reason`。GUI 拿到后直接显示这句话即可，不要包装成通用失败。
钉住这个行为的是 `crates/nexo-service/tests/commands.rs` 里的
`a_method_this_build_does_not_carry_out_says_so_in_words_a_user_can_read`——它同时断言
message 里不出现 `ThreadShell` / `protocol` / `field` 这类内部词。

**为什么先留着不删**：动作本身是想要的（"眼不见但留档"），缺的只是承载它的字段。删掉方法会让
以后加回来变成"新增方法"，而保留它 + 一个可选字段是兼容演进。

**实现时要动的地方**（按依赖顺序）：

1. `ThreadShell.archived_at_ms: Option<i64>`（`#[ts(type = "number | null")]`）。**不要**做成
   `ThreadStatus::Archived` 变体——未知枚举变体必须拒，那是不兼容变更；可选时间戳是兼容的。
2. `crates/nexo-proto`：加字段 + `threads.unarchive` 方法 + fixtures，然后
   `cargo run -q -p nexo-proto --bin nexo-protocol-types` 重生成 `src/protocol.ts` /
   `src/protocolFixtures.ts` / `crates/nexo-proto/fixtures/**`，并同步 `src/protocolCheck.ts` 的字段表。
3. `welcome.capabilities` 加 `threadArchive`，让旧客户端能提前知道对端有没有这个能力（现在已广告
   `snapshot/resume/coalesce/commandReceipts/pagedTranscript`）。
4. `nexo-store`：`threads` 加列；`threads_order` 索引要不要把 archived 排到最后，取决于第 6 条。
5. `nexo-core::projection`：archive/unarchive 规则，产出整实体 `EventBody::ThreadUpsert`。
6. **列表语义（最难的一条，先定再写）**：`threads.list` 与 shell snapshot 返回的都是**页**
   （`MAX_PAGE_ITEMS = 200` / 6 MiB + `next_cursor`），GUI 不会自动拿到全部 shell。归档行若不在查询侧
   过滤掉，就会占满侧栏第一页。所以要么给 `PageRequest{cursor, limit, max_bytes}` 加 include/filter
   （这会改 T2 冻结的类型），要么把 archived 排到排序末尾并让 GUI 翻页时停下。
7. **与现有规则的交叉（产品决定，别在实现时顺手发明）**：
   - auto-settle（`AUTO_SETTLE_AFTER_DAYS`）要不要跳过已归档的？
   - prompt 发进 archived thread 要不要自动 un-archive？（settle 是会自动取消的）
   - pinned 的 thread 能不能 archive？要不要先 un-pin 或明确拒绝？
   - 已定：archive **不删 worktree**（§4）。那它的 runtime 留不留、Pi 进程要不要停？
   - 归档 thread 的历史要不要仍可 `threads.messages` 读取？（默认应是可读）

**触发条件**：产品上真出现"归档"这个动作时。它不解决侧栏现在的真实缺口——settled shelf 现在
`SETTLED_SHELF_LIMIT = 25`，超出只显示 "N older settled threads" 且无法翻页；那是 T6 要接的
`next_cursor`，跟归档是两件事，别混着做。
