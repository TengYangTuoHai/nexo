# T0：独立进程与打包边界验证

结论：**可行，daemon 化计划的进程模型成立。** 一个随 app 打包的 helper 可以脱离 nsh VM 的子进程监管启动，跨 GUI 热重载、GUI 退出、重新打开持续存活，多 GUI 并发只有一个实例，`.app` 移动后仍能定位。

代价是一条原计划没写的约束：**nsh 的打包不会带上任意二进制**，helper 必须在 `nsh package` 之后注入 bundle 并按固定顺序重签名。这条已实测通过，但它是 T7 发布链路的一部分，不是可选项。

本轮只做生命周期与打包验证：没有接 Pi，没有实现协议方法表，没有动 UI 状态，没有删除旧 Storage。

## 1. 本轮留下的代码

| 位置 | 作用 |
| --- | --- |
| `spike/nexo-daemon/` | 独立 helper 二进制（自带 `[workspace]`，不参与 app 构建）。`run` / `stop` / `probe` 三个动作：flock 单实例、`127.0.0.1:0`、原子 descriptor、带 token 的 HTTP readiness、SIGTERM 干净退出 |
| `src/lib.rs` 的 `Bootstrap` | 很薄的 native bootstrap：定位 helper、必要时 stage、`setsid` 分离启动、等 readiness、返回连接描述。不持有 daemon，不实现协议，`Drop` 不 kill，reaper 线程回收 child |
| `App.tsx` 的 `bootstrap.spikeEnabled()` 分支 | 只有 `NEXO_DAEMON_SPIKE=1` 才执行；默认对现有行为零影响。T7 用真正的 bootstrap 调用点替换它 |
| `tests/lifecycle-probe.test.tsx` | 显式运行的探针（不带 `.test.` 的目录扫描不会命中它，第一条断言拒绝在真实 `~/.nexo` 上跑） |

helper 与 GUI 之间的状态目录只用于本轮：`NEXO_STATE_DIR` 指到 `/tmp/nexo-t0-*`。真实 `~/.nexo` 未被写入（`~/.nexo/worktrees` 的时间戳仍是本轮之前的 08:48）。

## 2. 验收矩阵

| 验收项 | 怎么验的 | 结果 |
| --- | --- | --- |
| helper 跨热重载存活 | `nsh run --target macos` 起真实窗口，改 `App.tsx` 触发热更新 | daemon pid 93123 不变，`bootstrap.log` 记 `launch` → `reuse`，instanceId 一致 |
| helper 跨 GUI 退出存活 | `kill -TERM` 掉 macOS host（93085） | daemon 仍在，`ppid` 变成 1，`pgid == pid`（setsid 自成会话），readiness 仍返回 200 |
| 重新打开复用 | 再次 `nsh run` | `launched=false`，同一 `daemonInstanceId` |
| 两个 GUI 不重复起实例 | 同一 bundle 起两个窗口；另有两个并发 `nsh test` host 抢同一 state dir | 窗口 2 个 / daemon 1 个；`bootstrap.log` 只有 1 条 `launch`，其余 `reuse` |
| 单实例靠锁不靠文件 | 运行中删掉 `daemon.json`，再 `run` | 第二个实例 `ALREADY_RUNNING`（exit 2） |
| 移动 `.app` 后定位 | `mv Nexo.app` 到新路径后启动 | 从新路径的 `Contents/MacOS/../Resources/nexo-daemon` 启动成功 |
| helper 架构 / 可执行位 / 签名顺序 | `file`、`ls -l`、`codesign --verify` | helper 与 app 同为 arm64；bundle 内 0755；先签 helper 再签 bundle 后 bundle 校验通过，反序则 `a sealed resource is missing or invalid` |
| 日志不依赖 GUI pipes | bootstrap 把 helper 的 stdout/stderr 追加到 `<state>/logs/daemon.log` | GUI 退出后 `daemon.log` 仍完整，helper 未因写坏 fd 退出 |
| 最小环境能启动 | `env -i HOME=… PATH=/usr/bin:/bin` 直接跑 bundle 内二进制 | helper 正常启动并服务 readiness（helper 自身不需要 shell 环境） |
| 关闭 | `nexo-daemon stop` / `bootstrap.stop()` | SIGTERM → 删除自己的 descriptor → 退出；`probe` 变 `NOT_RUNNING` |

延迟（dev 构建，warm FS cache，n=3，headless host）：

- 冷启动到 readiness 可用：`65 / 119 / 64 ms`（spawn + 等 readiness）。
- 已有实例的 `ensure`：`50–59 ms`，基本是一次 TCP 连接 + HTTP 往返。

这只是 helper 这一层。原计划的 300 ms 目标里，Pi 的 `get_state` ready 与 PATH 补水是另一层，仍未测。

## 3. 关键发现

**F1 — `process.spawn` 确实不能承载 daemon。** nsh-core 0.4.0 `src/runtime/process.rs:1–10`：VM 的 children 是一个 `Local`，"when the VM goes, every child is killed at once"；`ChildProcess.kill()` 是进程组 SIGTERM + 250 ms SIGKILL。原计划 §8 的启动方式必须换掉，这一点已被源码和实测同时确认。

**F2 — native 侧启动不受 capabilities 管。** 现在 `src/lib.rs` 直接 `Command::new("pi")`，而 `nsh.json` 没有任何 `capabilities` 块，Pi 照样能起；本轮的 helper 同样在零 capabilities 下启动成功。需要 capabilities 的是 JS 侧：`websocket.connect` 与 `fetch` 都走 `capabilities.network.hosts`（nsh-core `src/access.rs:30` 说明 WS 是 HTTP upgrade），`network.sockets` 只授权精确 `host:port` 且不吃通配。WS handshake 明确拒绝 credentials 头，所以「HTTP 换一次性 ticket」是正确路线，不是权宜。**注意**：descriptor 端口是动态的，`network.hosts` 的 pattern 是否含端口尚未实测（本轮 GUI 没有连 WS）。**T7 已实测，见下面 F9。**

**F3 — 打包不会带上任意二进制。** `nsh package --target macos` 产出的 bundle 里，`Contents/Resources/nsh/assets/` 只包含可识别的资源类型。把 helper 放进 `assets/`（无扩展名、`.bin`、`.dat`、`.txt` 四种都试过）都不会进包；TSX 里 `import` 一个 `.bin` 也没有类型声明。结论：helper 只能由**发布脚本在 `nsh package` 之后**放进 `Nexo.app/Contents/Resources/nexo-daemon`，然后按「先签 helper、再签 bundle」的顺序 ad-hoc 重签。这条顺序写反会破坏 seal。bundle 内资源是 0644 且被 seal，所以 bootstrap 里另有一条 staging 路径（把不可执行来源复制成 `<state>/bin/nexo-daemon` 0700 再执行）；本轮打包路径用的是 bundle 内 0755 的注入版本，staging 分支只在开发期用得上。

**F4 — 定位与签名都与路径无关。** 候选按 `current_exe()` 相对解析（`nexo-daemon`、`../Resources/nexo-daemon`、`../Resources/nsh/assets/nexo-daemon`、`../../nexo-daemon`），移动 bundle 后仍命中；ad-hoc 签名在 `mv` 之后仍 `valid on disk`。显式 `NEXO_HELPER_PATH` 无效时直接报 `HELPER_NOT_FOUND`，不回退到别的二进制。

**F5 — 发现协议不能只依赖 descriptor 文件。** 锁才是单实例保证：删掉 `daemon.json` 后第二个实例仍被 flock 拒绝，但 GUI 侧的 `probe` 会变成 `NOT_RUNNING`——即 daemon 活着却找不到。T5 必须补一条：daemon 在 descriptor 缺失时重发布，或 bootstrap 在「锁被持有」时把该实例视为存活并想办法取回 endpoint。

**F6 — 并发启动的窗口要收掉。** 两个 host 同时 `ensure` 最终只有一个 daemon，但 bootstrap 的 spawn lock 超时（3 s）短于 readiness 等待（5 s）：慢的那台可能等不到锁就自己 spawn 一个注定 `ALREADY_RUNNING` 的 helper。无害但会产生垃圾进程和噪声日志。T4/T5 里把 spawn lock 等待设成 ≥ readiness 超时，并把 child 以 2 退出当作「别人赢了，重新 probe」而不是失败。

**F7 — nsh 的构建缓存会静默留下旧的原生模块。** 改完 Rust 后，`nsh check` / `nsh test` / `nsh run` 可能继续用 `./target` 里旧的 `nsh-app-nexo-nsh-macos-host`、`…-macos-app`、`…-describe`：运行时表现为 `Could not find export 'Bootstrap' in module 'nexo/native'`，同时 `.nsh/types/nexo/native.d.ts` 不刷新。删掉对应旧二进制即可强制重建。T7 的构建脚本必须显式处理，否则会出现「代码里有、包里没」的故障。

**F8 — helper 自身不依赖 shell 环境。** 在 `PATH=/usr/bin:/bin` 的最小环境下正常启动并服务 readiness。Pi 的 PATH 补水、Node 解释器定位仍是 T4 的范围。

**F9 — `network.hosts` 按 host 授权，端口无关，所以动态端口可用（T7 实测）。** daemon 绑 `127.0.0.1:0`，descriptor 里的端口每次不同；打包后的 app 仍连得上。机制在 nsh-core `src/access.rs`：`allows_websocket` 把 `ws://` 改写成 `http://` 后走 `allows_http`，`allows_http` 只用 `HostPattern::matches(&url.host)`，而 `parse_url` 明确把端口从 host 里剥掉（`UrlParts.port` 是独立字段，`hosts` 分支不读它）。`HostPattern::new` 也不接受带端口的写法（字符集含 `:`，但 `matches` 是整串比较，写 `127.0.0.1:57633` 只会匹配那个拼错的 host）。

实测（打包 bundle，`open -n --env NEXO_STATE_DIR=…` 经 LaunchServices 启动）：

- `hosts: ["127.0.0.1"]`：daemon 起在 `127.0.0.1:57633`，`lsof` 看到 `Nexo → nexo-daemon` 的 ESTABLISHED，20 s 后仍在。
- `hosts: ["127.0.0.2"]`（其余不变，重新打包）：daemon 照样被 native 侧启动（`bootstrap.log` 有 `launch`、`ok=true`、endpoint `127.0.0.1:57249`），但 `lsof` 上那个端口只有 `LISTEN`，没有任何 ESTABLISHED——GUI 连不上。

这条对照同时说明两件事：`hosts` 确实是 GUI 连 daemon 的闸（不是装饰），而 native bootstrap 不受它管（F2 的前半句在打包路径上成立）。**`nsh test` 的 headless runner 不应用 network capabilities**：把 `hosts` 改成 `127.0.0.2` 后 `tests/daemon-client.test.tsx` 仍 7/7 全过，`ws://example.com:1` 在 headless 下得到 `ETIMEDOUT` 而不是 `ERR_ACCESS_DENIED`。所以这条只能在打包 app 上验，`scripts/package-macos.sh` 里有一道对应的检查。

## 4. 对后续任务的直接影响

- **T1**：`crates/*` 进根 `[workspace]` 时，helper 作为独立 `[[bin]]` 存在，但它的构建产物不会自动进 app；crate 拆分不解决打包，只解决复用。
- **T4**：daemon 必须自己维护 descriptor（见 F5），并把 spawn 竞争按 F6 收口。
- **T5**：发现协议要能处理 descriptor 缺失/陈旧与锁存在的组合；`network.hosts` 的授权写法要在接 WS 之前实测（F2）。
- **T7**：发布脚本 = `nsh package` → 复制 helper 到 `Contents/Resources/` → `codesign -s -` helper → `codesign -s -` bundle → 校验。helper 架构必须与 app 一致（本轮都是 arm64；出 universal 包要 lipo 或双 bundle）。构建脚本还要强制刷新 host/describe（F7）。
- **清理入口**：本轮用 `nexo-daemon stop` 和 `bootstrap.stop()`。正式设计需要一个 CLI（`nexo-daemon stop/status`），否则 descriptor 丢失时无法优雅停止（本轮实测只能 `kill`）。

## 5. 复现命令

```bash
# helper
cd spike/nexo-daemon && cargo build
BIN=$PWD/target/debug/nexo-daemon
S=$(mktemp -d /tmp/nexo-t0-smoke.XXXX)

"$BIN" run   --state-dir "$S" &      # 前台只是冒烟；GUI 路径由 bootstrap 分离启动
"$BIN" probe --state-dir "$S"        # {"ok":true,"live":true,…}
"$BIN" run   --state-dir "$S"; echo $?   # ALREADY_RUNNING, exit 2
"$BIN" stop  --state-dir "$S"

# 探针（headless host，独立 state dir）
NEXO_STATE_DIR=/tmp/nexo-t0-probe NEXO_HELPER_PATH=$BIN nsh test tests/lifecycle-probe.test.tsx

# 真实 GUI：热重载 / 退出 / 重开 / 双实例
NEXO_STATE_DIR=/tmp/nexo-t0-gui NEXO_HELPER_PATH=$BIN NEXO_DAEMON_SPIKE=1 nsh run --target macos

# 打包链路
nsh package --target macos -o /tmp/nexo-t0-pkg
cp "$BIN" /tmp/nexo-t0-pkg/Nexo.app/Contents/Resources/nexo-daemon && chmod 755 $_
codesign --force --sign - /tmp/nexo-t0-pkg/Nexo.app/Contents/Resources/nexo-daemon
codesign --force --sign - /tmp/nexo-t0-pkg/Nexo.app
codesign --verify --verbose /tmp/nexo-t0-pkg/Nexo.app
NEXO_STATE_DIR=/tmp/nexo-t0-packaged NEXO_DAEMON_SPIKE=1 /tmp/nexo-t0-pkg/Nexo.app/Contents/MacOS/Nexo
```

清理：`"$BIN" stop --state-dir <每个用过的目录>`，然后 `rm -rf /tmp/nexo-t0-*`。本轮结束时没有残留 daemon 进程，没有登录启动项，`~/.nexo` 未被写入。

## 6. 未验证的项

- **真实双击 / launchd 拉起**：本轮用直接执行 bundle 内二进制近似。直接执行时 nsh 会打一条 `sandbox_extension_issue_file_to_process failed … Operation not permitted` 警告（不经 LaunchServices 的后果，app 仍能跑），Finder 启动下这条路径是否不同没有测。T7 必须用真实 `.app` 双击重测。
- **Developer ID 签名与公证**：只测了 ad-hoc。真实分发下注入 helper 后能否保持 notarization 有效，未测。
- **universal binary**：只测了 arm64。
- **daemon 被杀后它的 Pi 子进程归属**：本轮 daemon 没有子进程，孤儿 Pi 的回收属于 T4。
- **Windows / Linux**：全部未测；`setsid`、`flock`、bundle 布局都是 macOS/POSIX 特定实现。
- **`capabilities.network.hosts` 的实际写法与 loopback 动态端口**：T7 已测（见 F9）。
- **性能**：只测了 helper 启动与 `ensure` 往返（n=3，dev 构建）。事件吞吐、SQLite、慢客户端不在本轮范围。
