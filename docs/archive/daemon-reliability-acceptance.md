# Daemon R1–R3 可靠性验收

> 同日用户报告默认打包产物缺少 helper。此前移动 `.app` 的验收只覆盖
> `.nsh/review/release` 中的完整包，不能覆盖裸 `nsh package` 产物或另一台机器。
> 正式发布入口已修复为 `make package` → `dist/`，详见
> [发布故障复核](macos-release-validation.md)。以下 R1–R3 测试数量保留当时口径，
> 本次针对性复验另记于该文档。

日期：2026-11-11。审查基线：`0c0c334`。用户批准了
[实现审查中的 R1–R3](daemon-implementation-audit.md#已获确认的实施方向)。
本文件描述当前实现；旧计划里的历史结果不作为本次通过证据。

结论：R1–R3 的提交边界、恢复协议和 GUI 接线已实现，并完成本机功能验证。
**整个 daemon 计划尚未完成发布验收**：后面的持久化成本、大实体分页和分发限制仍需处理；
T8 远端接入没有开始。

## 实现与归属

| 范围 | 当前行为与负责模块 |
| --- | --- |
| R1 提交边界 | `nexo-service::mutation` 暂存目标 thread，SQLite 完成来源去重、实体/事件/counter 提交后才发布内存。失败或重复不会污染下一次操作。外部 Pi/Git 等待不在该锁内 |
| R1 历史成本 | `nexo-core::projection` 的已完成 messages/calls 使用 `Arc<Vec<_>>`，流式暂存共享历史；真正改历史时才 copy on write。没有每 token 深拷贝全会话 |
| R2 初始化 | `nexo-store::subscription` 在一个读事务中决定 H 和初始化结果；有效 resume 只发最终实体差量，否则直接 snapshot。注册 live 在读视图之前，H 以内的缓冲更新不重复发送 |
| R2 live | `nexo-daemon::hub/session` 使用内部注册句柄隔离窗口，wire 使用每次订阅的代次；一次提交形成一个 update。不可合并帧和多实体提交是合并屏障，积压有明确上限 |
| R2 命令 | commandId 是动作身份，requestId 是一次请求尝试。received 先持久化，再 CAS 认领 dispatching；重启把 dispatching 变 unknown，received 仍可认领。`commands.get` 可查询回执 |
| R2 客户端 | `daemonClient.ts` 保留已发动作，重连后查回执；只有 received 才按原 commandId 重发。未知结果保留 ID，返回 OUTCOME_UNKNOWN/retry=never；取消、超时、旧代次都不会变成静默重复执行 |
| R3 项目/目录 | store 按 canonical path 返回稳定 projectId；同名目录不碰撞，符号链接回到同一身份。service 保存 thread 的 project/workspace，runtime 回收后可重建 |
| R3 分页 | store 精确读取目标 thread，消息从最新 200 条向前翻，线程列表按稳定元组排序。TS 投影用代次/cursor/H 和实体版本防止迟到页覆盖 live 或复活 tombstone |
| R3 GUI | `App.tsx` 在 daemon 连通后注册项目；选中线程的目录用于显示、Git 查询和新建线程。目录查询拒绝迟到结果；新建响应先于 shell 推送时也能打开 thread snapshot |
| R3 恢复 | 每次重连重新 ensure；descriptor 丢失时由仍持锁的实例重发布。daemon 重启结束旧的半截消息、清理 dialog/runtime 状态；Pi 崩溃后下一次发送重新建立 runtime |
| R3 视觉 | 初次打开长对话和发送成功时定位末尾；“Load older messages”和“Load more threads”接通真实分页，分页不会强制跳回末尾 |

协议升级为 **v2**，最低支持版本也是 2；schema 升级为 **7**。
schema 迁移保留旧数据和回执，但 v1 GUI/helper 不能和 v2 混用；
更新时应重启旧 helper 并使用配套 GUI。生成入口仍是
`cargo run -p nexo-proto --bin nexo-protocol-types`。

## 行为回归

- Rust workspace：**317 passed / 0 failed / 9 ignored**。ignored 是手动性能实验，另外执行。
- 故障注入：拒绝写入后的下一条消息不包含被拒绝内容；失败 pin 不混入后续 rename；
  并发重复 source 只生效一次，没有公开事件的 source 也被消费。
- 订阅：两窗口同名订阅各收自己的事件，退订和断开释放注册；snapshot/resume 互斥，
  无关 scope 的全局 seq 空洞不误判为超限；多实体 live 不能被跨事务合并。
- 命令：同 ID 不同 method 冲突；新 requestId 重放旧结果；received 单次认领；
  断线、store 更换、stop 和应用回调失败均保留正确的未知结果/游标语义。
- 恢复/分页：相同时间戳的 205 个线程不漏页；第一页以外的目标可直接快照；
  迟到页不覆盖新消息、不复活删除行；重新快照后仍可重新读取旧页。
- 静态检查：`nsh check`、生成文件 `--check`、Rust clippy `-D warnings`、
  core/proto/native 的 wasm 编译，以及 `git diff --check`。

TypeScript：9 个 headless 文件 **133 passed / 0 failed**，另用隔离状态目录运行
`daemon-client.test.tsx`，真实 native bootstrap/loopback WebSocket **7 passed / 0 failed**，
合计 **140 passed**。原生 GUI 综合流程 1/1 通过，release 脚本中的 runtime 请求 1/1 通过；
这两项单列，不混入 headless 数量。

## 可重复的原生与发布验证

```sh
python3 scripts/test-recovery-macos.py
python3 scripts/test-startup-macos.py
make package
make verify-release
```

验证脚本都创建临时状态目录，结束后关闭自己的进程并清理目录。
不需要生产 Pi 或模型调用。脚本及其 Rust fixture 是仓库源码，截图、日志和 bundle
位于被忽略的 `shots/` / `dist/`，其他机器需运行脚本重新生成。

原生脚本通过真实 macOS host 打开两个窗口，种入 205 个线程和 450 条消息，执行：

1. 冷启动连接状态、最新消息定位，向前加载两页历史、加载其余线程。
2. 两窗口改名同步；SIGKILL 临时 daemon 后自动重启，两窗口继续同步。
3. 在 Pi 等待 dialog 时 SIGKILL 那个 fake Pi；dialog 和 busy 状态消失，再发送得到完整响应。
4. 打开 Pi 设置；在选中项目中新建线程并发送，最后从 SQLite 校验新 thread 的项目身份。

release 脚本解压实际 **release ZIP** 到包含空格的新位置（也兼容显式传入 `.app`），清除 helper override，
用系统最小 PATH 经 LaunchServices 启动，并保留直接执行时不同 cwd 的场景，验证：

- GUI 确实自行启动 bundled helper，且完成真实协议上的项目注册。
- 有 Pi runtime 等待时退出 GUI 进程，daemon 与该 Pi 的 PID 均继续存活；reopen 复用相同实例。
- 删除 descriptor 后仍是同一 daemon 重发布；错误 token 被拒绝。
- 等待旧 daemon 完整退出后留下 stale descriptor，换 cwd 冷启动，实例更新而 storeId 保持。
- bundled helper/runner 架构一致、签名 strict verify、bootstrap 符号和网络权限检查通过。
- helper 被改成 `0644` 后，经 LaunchServices 冷启动会 stage 为 `0700`，
  原 app 未被修改且签名仍有效，GUI 完成真实项目注册。

退出测试关闭的是 GUI 进程；LaunchServices 启动不冒充开发期 VM 热重载或 Finder 手动双击视觉检查。
桌面控制工具选取发布应用时曾自动启动默认目录实例并返回 `cgWindowNotFound`；
该实例已停止，确认新建数据库有 0 个 thread / 0 条 message 后，仅清理了这次生成的空 SQLite 文件。
原有默认目录文件未删除，未发生产 Pi 命令。正式验收脚本均显式隔离状态目录。

## 真实截图

以下为运行更新后的应用所得，不是 mockup。截图来自原生测试 host；
release bundle 的生命周期另由上面的脚本验证，不混称为同一取证来源。

| 状态 | 本机产物 |
| --- | --- |
| 冷启动连接中 | [00 connecting](../../shots/daemon-r3-00-connecting.png) |
| 首次定位最新消息 | [01 latest](../../shots/daemon-r3-01-latest.png) |
| 加载历史与更多线程 | [02 older](../../shots/daemon-r3-02-older.png) |
| 双窗口同步 | [03 synchronized](../../shots/daemon-r3-03-synchronized.png) |
| daemon 恢复 | [05 recovered](../../shots/daemon-r3-05-recovered.png) |
| Pi 异常退出、dialog 已清理 | [07 interrupted](../../shots/daemon-r3-07-pi-interrupted.png) |
| 再次发送并完成 | [08 resumed](../../shots/daemon-r3-08-resumed.png) |
| Pi path 设置 | [09 settings](../../shots/daemon-r3-09-settings.png) |
| 选中项目中新建线程 | [10 new thread](../../shots/daemon-r3-10-new-thread.png) |

## 性能口径

```sh
cargo test -p nexo-daemon --test bench -- \
  --ignored --nocapture --test-threads=1 \
  --skip bench_a_real_pi_starts_and_confirms_its_session
```

这是 debug profile、真实 socket/store、fake Pi，不包含真实模型或 UI 绘制。
运行环境为 Apple M2 / arm64、macOS 27.3。
resume 测量的是 subscribe 到 synchronized；GUI 还有退避、bootstrap 和渲染，
因此不能据此声称从掉线到恢复 `<100 ms`。

基准断言也有修订：v2 resume 必须没有 snapshot，payload 字节逐次重置；
慢窗口测试让快窗口与写入同时运行，并要求其 **3072/3072** 个独立实体更新完整到达，
不能仅凭“收到了一部分、ping 仍成功”宣称隔离通过。

最终 8 项 fake-Pi 基准全部执行通过（15.01 s），真实 Pi 启动实验显式跳过。
硬性行为断言通过与“吞吐目标全部达标”是两回事，10000 delta 用例的结果是有界中断。
原始日志保存在本机 `shots/daemon-r3-bench.log`；测试、静态检查和打包日志使用同目录的 `daemon-r3-*.log`。

| 负载 | 本次实测 |
| --- | --- |
| 2000 条历史、10 页 | socket 翻页 p50 6.12 ms / p95 6.44 ms；同页 store p50 1.91 ms |
| resume gap=1 / 100 / 1000 | 每档 10/10 真 resume；p95 0.82 / 5.86 / 48.68 ms；payload 452 / 32807 / 331126 B |
| ping，40 次 | p50 0.17 ms / p95 0.22 ms |
| 慢窗口隔离，3072 commits | 写入 438.91 ms，6999 events/s；快窗口完整收到 3072/3072，事件时间戳到客户端 p95 67 ms；慢窗口得到 resync |
| 16 runtimes × 200 deltas | 3424 events / 983.20 ms，3483 events/s；16/16 完成、0 resync；事件时间戳到客户端 p95 61 ms |
| 1000 deltas × 8 字符 | 378.45 ms 完成，1014 个提交事件，2679 events/s |
| 10000 deltas × 8 字符 | 3.40 s 后 interrupted，4214 个提交事件；runtime Gone，明确终止而非永久 busy；并未完整处理 10000 个增量 |
| store 每事务 1 / 10 / 100 / 500 append | 5000 events，7628 / 14673 / 17491 / 18296 events/s；生产 fold 仍逐条提交 |

内存读的是进程生命周期峰值：整组串行实验累计峰值 RSS **43.6 MiB**，不能当作每一项独立峰值。
延迟字段用事件自带的 `atMs`，不是另行采样的 fsync 完成时间；日志原来的 “commit → client”
标签已修正。收到的 wire payload 吞吐也不冒充 durable log 写入吞吐。

## 尚未完成

1. **长回复的 durable event 成本。** 当前每个 delta 仍序列化完整活动 draft，
   fold 仍逐源记录提交；历史共享解决了整会话拷贝，不代表已完成紧凑输入日志和有界批次持久化。
   这仍是原计划 P1 的性能余项，应先设计 journal/投影/批次边界再改，不添加临时阈值掩盖。
2. **超大单实体和工具集合。** 消息页的预算尚未完整覆盖关联 calls；
   单条消息/工具集合超过 frame 上限时，仍缺少可分块读取的协议。正常多页历史通过不代表此项通过。
3. **纯本地效果与最终回执的同事务提交。** 当前 effect 和 finish_receipt 是两个事务；
   中间崩溃会留下 unknown。不会自动重发，但还不等于计划要求的本地动作/回执原子完成。
4. **未运行的检查。** 真实模型 turn、真实 Pi 启动 benchmark、本次默认全部旧 UI 测试、
   Finder 双击视觉检查、开发 VM 热重载、Developer ID 公证、Intel/非 macOS 发布、远端/SSH。
   ad-hoc 签名检查不能替代分发公证。

因此本次交付是已批准的 R1–R3 修复及明确的验证证据；
下一阶段应先完成持久化/大实体协议余项，再关闭 T7，随后才进入 T8。
