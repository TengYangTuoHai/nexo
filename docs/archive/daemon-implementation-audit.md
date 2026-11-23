# Daemon 实现审查与后续实施边界

日期：2026-11-11。审查基线：`0c0c334`，开始时工作区干净。
依据：[实施指引](daemon-plan-review.md)及仓库 [AGENTS.md](../../AGENTS.md)。

当前结论：用户已批准 R1–R3，相关实现已落地。F1–F8 的故障路径已修复并增加回归覆盖，
下面保留基线复现和第一轮验证，便于区分当时的问题与当前实现。
当前协议为 **v2**、SQLite schema 为 **7**；GUI 与 helper 必须一起更新。
最终验证、真实原生截图、发布包生命周期和剩余限制见
[可靠性验收记录](daemon-reliability-acceptance.md)。

## 当前进度

| 项目 | 当前判断 |
| --- | --- |
| T0 / T1 | 既有分层继续使用；移动后的 release `.app` 已验证 bundled helper、独立生命周期与精简 PATH |
| T2 | v2：独立 requestId、稳定 commandId、storeId、订阅代次、原子 live update 和回执查询已同步 Rust/TS/fixtures |
| T3a / T3b | service 先暂存目标 thread，SQLite 去重/提交成功后才发布内存；失败、重复、并发和隐藏源记录已有回归 |
| T4 | canonical project/workspace 绑定、runtime 回收后恢复、重启的半截消息/运行状态清理已修复 |
| T5 | 多窗口隔离、snapshot XOR resume、一致 H、代次过滤、取消和有界合并均已接通 |
| T6 | 长历史/侧栏分页、项目目录、自动重新 ensure、失联动作回执对账与原生恢复已验证 |
| T7 | 已有可重复原生及 release 生命周期脚本；仍不能把所有历史性能目标和分发验收标成完成，见验收记录 |
| T8 | 未开始；不安装远端服务，不处理远端凭据 |

## 第一轮局部修复

### F1 — P1：两个 GUI 的同名订阅互相覆盖，断开还会遗留注册（已修）

原实现以客户端提供的 `subscriptionId` 作为全 daemon 的 `HashMap` key。
`App.tsx` 的每个窗口都使用 `s-shell` 和 `s-thread`，因此第二个窗口打开后会替换第一个的 sender。
此外，连接退出只停止 forwarder，没有撤销 hub 注册。

复现：两个真实 loopback WebSocket 客户端均订阅 `s-shell`，然后写入 thread；
原实现 hub 数量为 **1，预期 2**。另一个用例重复订阅后断开，
hub 遗留 **1，预期 0**。新测试在修改前均失败。

修复归属：

- `crates/nexo-daemon/src/hub.rs:36`：hub 自己分配注册 ID，句柄持有注册，
  `Drop` 只释放自己的注册。客户端 ID 仍归连接，不再用作全局 key。
- `crates/nexo-daemon/src/session.rs:255`：同一连接替换订阅时先关闭原 forwarder；
  初始化失败、取消、断线和慢客户端退出都通过同一所有权路径清理。
- 这一局部修复没有改变 wire protocol；随后的 R2 在 protocol v2 中补齐了 wire 订阅身份。

永久回归测试：

```sh
cargo test -p nexo-daemon --test daemon subscription -- --nocapture
```

覆盖两窗口各自收到事件、一个退订后另一个继续收到，以及替换/断线后注册释放。

### F2 — P1：同 commandId、同 payload、不同 method 被误当成重试（已修）

`crates/nexo-store/src/write.rs:163` 原来只调用 `receipt.replay_for(payload)`，
虽然保存了 method/fingerprint，却没有在认领重复命令时比较 method。

复现：认领 `threads.settle`，再以相同 ID 和 `{"threadId":"t-1"}` 请求
`threads.unsettle`。原实现返回 **InFlight**，而不是 Conflict；完成后会错误重放原方法的成功结果。

修复在 store 的原子认领事务内比较 method，payload 继续使用原来的比较规则。
没有新接口或错误码。测试同时覆盖在途和已完成状态：

```sh
cargo test -p nexo-store --test store the_same_id_and_payload_with_a_different_method_is_a_conflict
```

修改前失败，修改后通过。

## 基线缺陷（后续 R1–R3 已修复）

以下复现使用临时 state directory、fake Pi、真实 SQLite/loopback socket或可控 fake transport。
没有访问生产 Pi、收费模型或真实 `~/.nexo`。本机诊断材料在 `.nsh/review/`，不属于默认测试集合。

### F3 — P1：重复事件或写入失败污染内存投影，并混入之后的提交

位置：`crates/nexo-service/src/lib.rs:448`，尤其 `462` 的 `projector.apply` 与
`476` 的 `store.append`；SQLite 去重在 `crates/nexo-store/src/write.rs` 的 `append_batch`。

实际顺序是先修改内存，然后才由 SQLite 判断来源是否重复、是否能提交。
SQLite 的回滚不会回滚已经改变的内存。`fold()` 遇到错误只记录 stderr 并继续处理下一条。

两条独立复现：

1. 对同一 thread 送入 `(epoch,1,"A")`、重复 `(epoch,1,"A")`、`(epoch,2,"B")`。
   数据库拒绝重复落盘，但第三条使用已被重复修改的内存，最终 **`AAB`，预期 `AB`**。
2. 在临时数据库增加 `BEFORE INSERT ON events` 的 `RAISE(FAIL, ...)` trigger，
   输入 `REJECTED`。确认失败后数据库仍无消息；移除 trigger，再输入 `OK`。
   最终 **`REJECTEDOK`，预期 `OK`**。

这不是给 `append` 加一次重试能解决的问题。需要统一 source 去重、状态变更、
持久提交和内存状态发布的边界；每个 token 克隆完整 thread 历史会引入计划禁止的性能代价。

### F4 — P1：恢复仍是当前 snapshot 加旧 replay，cursor 还会跨订阅推进

位置：`crates/nexo-daemon/src/session.rs:374–434`、
`crates/nexo-proto/src/subscribe.rs`、`crates/nexo-proto/src/envelope.rs`、
`src/daemonClient.ts:398–450`。

真实 socket 复现：cursor=1，服务端 H=4，实际收到：

```text
snapshot(H=4) -> replay([2, 3, 4], H=4) -> synchronized
```

这就是计划 P0-4 明确要求避免的形状。snapshot 和 events_after 又是两次独立 store 调用，
后者查询没有 `seq <= H` 上界，存在重放越过 H 的窗口；该竞态本轮为源码确认，未做受控并发注入。
当前所谓 resume 基准也包含 snapshot，不能当作计划中“保留基线、仅差量恢复”的证据。

fake transport 另行复现：A/B 两个订阅都在 cursor=12，仅向 A 发 seq=50 的 live 事件；
断线后 **B 请求恢复 cursor=50，预期仍为 12**。
客户端遍历所有订阅推进 cursor，而 wire live event 根本没有 subscriptionId。
snapshot/replay 的 cursor 也在回调成功之前推进；welcome 的 storeId 没有用于清空旧基线。

需要一起修订协议、服务端初始化一致性视图与客户端 cursor 提交，不能只在 GUI 加一层过滤。

### F5 — P1：已派发的命令失联后被报告“未发送”，命令 ID 跨窗口可重复

位置：`src/daemonClient.ts:245`、`327`，`src/daemonCommands.ts:448–463`。

复现一：fake socket 已记录 `pi.send`，在响应到达前断开。实际错误：

```json
{"sent":true,"code":"NOT_CONNECTED","outcomeUnknown":false}
```

这不能证明 Pi 没执行；用户重试会使用新的 commandId，可能重复产生副作用。
当前命令层只把 `DaemonTimeout` 标 unknown，普通断线按 notSent 处理，
并且没有保留完整用户操作的 ID 与回执查询/附着流程。

复现二：固定两窗口第一次请求处于同一毫秒，两者都生成 **`loyw3v28-1`**。
原因是 `Date.now()` 加每实例从 1 开始的计数器，没有窗口随机身份。
相同 payload 会被合并成同一操作，不同 payload 会误冲突。

需要 commandId/requestId 分离、明确在途命令生命周期及 unknown 回执处理。
仅修改错误文案不能补齐这些保证。

### F6 — P1：GUI 的项目注册在连接之前执行，runtime 回收后可能无法再发送

位置：`App.tsx:1251–1253`、`crates/nexo-service/src/commands.rs:550`、
`crates/nexo-service/src/lib.rs` 的 `runtime` / `workspace_for`。

`connect()` 在 `daemon.start()` 前执行 `projects.register`，此时没有 socket；
异常被 `.catch(() => undefined)` 吞掉。创建 thread 的 workspace 只用于首次启动，
没有保存为 thread 的路径；恢复又需要已有 project/path。

真实 socket + fake Pi 按 GUI 的 payload 创建普通 thread，不预先注册项目：

```text
created=true before_retire=true after_retire=false
error=RuntimeGone ("that thread has no running Pi process yet")
```

因此仅有“首次可聊天”不能证明 kill Pi / 回收后恢复通过。
同时 GUI 把 projectId 固定为 DEFAULT_PROJECT_ID，而注册接口默认从目录名取 ID；
修复需把注册顺序、返回的稳定 projectId 和 thread/workspace 关系一起闭环。
不能只把 register 移到 start 后面而继续忽略这条身份关系。

### F7 — P1：分页接口存在，但 GUI 不加载后续页，thread snapshot 也未限定 thread

位置：`crates/nexo-store/src/read.rs:336–353`、`src/daemonProjection.ts:372`、
`src/daemonCommands.ts:331–343`。`App.tsx` 无 `listMessages` / `listThreads` 翻页调用。

复现：建 202 个 shell，目标 thread 在第一页之外，并给目标写入 205 条消息。
订阅该 thread 后：

```text
requested_shell_present=false shells=200 messages=200 total=205 next_cursor=Some("t-1;200")
```

thread snapshot 用的是全局 shell 第一页，可能没有所请求的 thread；
transcript 从最早 rowid 开始只读 200 条，GUI 丢弃了后续分页信息。
因此重开长 thread 会漏后段消息，不能以服务端分页 benchmark 通过代替 GUI 验收。

### F8 — P1：连接生命周期没有覆盖取消和 daemon 重新启动

位置：`src/daemonClient.ts:165`、`270`、`src/daemonClient.ts` 的 `reconnect`，
以及 `App.tsx:1216–1224`。

可控复现：ticket promise 尚未返回时调用 stop；随后 ticket 与 welcome 到达，
**connectionState 重新变成 live，预期保持 down**。
`open` 的异步阶段没有取消代次检查，停止的连接能重新被安装。

源码另确认：`ensure()` 只在初次连接调用；自动重连只取 ticket，
不会在 daemon 被杀后再次 ensure。`crates/nexo-core/src/bootstrap.rs` 的
3s spawn lock / 5s readiness 窗口仍在，`crates/nexo-daemon/src/serve.rs` 的
lock guard 也没有补 descriptor 丢失时的重发布。
本轮没有把这些源码观察宣称为真实 `.app` 生命周期验收。

## 第一轮验证结果与边界（历史记录）

环境：Apple M2 / arm64，macOS 27.3（26C5035r），debug profile。

- 原基线：`cargo test --workspace`，301 passed / 0 failed / 9 ignored。
- 修改后：同命令 **304 passed / 0 failed / 9 ignored**，新增三条针对可观察行为的回归测试。
- `cargo clippy --workspace --all-targets -- -D warnings`：通过。
- `cargo check -p nexo-nsh -p nexo-core -p nexo-proto --target wasm32-unknown-unknown`：通过。
- `nsh check`：通过。
- 四组相关 TS 测试：transport 5、commands 20、projection 31、protocol 28，合计 **84 passed**。
- 诊断用 TS 探针：**4 failed**，分别稳定暴露 F5 两项、F4 跨订阅 cursor、F8 stop 竞态。
  这些是未修复问题的证据，不能混入上面的通过计数或称为验收成功。
- `git diff --check`：通过。

本机复现命令（诊断材料保存在被忽略的 `.nsh/review/` 下）：

```sh
cargo run --offline --manifest-path .nsh/review/Cargo.toml
nsh test .nsh/review/client-review.test.tsx
```

聚焦性能/隔离检查：

```sh
cargo test -p nexo-daemon --test bench bench_every_allowed_thread_streaming_at_once -- --ignored --nocapture
cargo test -p nexo-daemon --test bench bench_a_slow_window_is_dropped_without_hurting_the_other -- --ignored --nocapture
```

- 16 runtime × 200 delta：3424 commits / 867ms，3949 events/s，16/16 完成，0 resync；
  commit→client p50 38ms / p95 50ms，测试进程峰值 RSS 18.4MiB。
- 慢窗口：3072 commits / 416ms，7378 events/s；慢客户端在约 1477ms 被要求 resync，
  快客户端继续服务，commit→frame p50 258ms / p95 399ms。
- 都只测协议层，不含 GUI 渲染；没有宣称整体恢复 <100ms，也没有证明单条长回复的复杂度问题已解决。

未运行：完整 headless/UI 测试集、真实 socket 的 `daemon-client.test.tsx`、
实际 `.app` 发布矩阵与四组截图、真实 Pi 模型 turn、全部九项 benchmark、
远端环境/SSH、Developer ID 公证、非 macOS 发布。
本轮没有 UI 修改，未新拍截图；计划 T7 的视觉验收仍待完成。

## 已获确认的实施方向

AGENTS.md 要求遇到 “Redefining module responsibilities, dependency direction, or state ownership”
先停止，并且 “Do not undertake a broad refactor without the user's agreement”。
F3 的提交边界以及 F4/F5 的协议、在途状态归属触发该要求。

建议先完成下面三个范围，再回到 T7；不趁机加入远端或归档功能：

1. **R1：统一 service 的状态提交边界。** 明确 source 去重、待提交的受影响状态、
   store 事务、成功后的内存发布顺序，失败不得污染下一条命令。
   Pi/stdin 等外部等待留在边界之外；不逐 token 复制全量历史。
   让 F3 两条故障注入成为跨 service/store 的永久回归，并验证并发顺序及批次性能。
2. **R2：按计划修正恢复与命令协议。** 恢复请求带 storeId/订阅代次，
   snapshot 与差量恢复二选一，H 来自一致性读视图，客户端完整应用后才推进该订阅 cursor；
   commandId 与 requestId 分离，保留在途操作并查询回执，断线不能报确定未发送。
   同步 Rust/TS 类型、fixtures、server/client 和连接取消逻辑。
3. **R3：接通 GUI 的完整恢复读写路径。** 项目注册返回稳定身份并绑定 thread/workspace，
   thread snapshot 精确读取目标，接通历史/侧栏分页与重连后的 bootstrap；
   然后做真 `.app` 的双窗口、重载、kill Pi/daemon、移动包、失效凭据和四组截图。

用户回复“按你说的来”后已实施这三个范围。验收证据以文首链接为准；剩余性能与分发条件单列，不宣称整个 T7/T8 完成。
