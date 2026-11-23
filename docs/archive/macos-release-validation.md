# macOS 缺少 helper 的发布故障复核

日期：2026-11-11。用户把打包应用放到另一台 Mac 后，启动提示
`no helper binary; tried /Applications/Nexo.app/...`，点击设置又提示
`There is no daemon to read settings from.`。

**当前状态：目标机器的问题尚未确认解决。** 用户随后再次提供
“Nexo installation is incomplete” 的新版截图。这个标题在当时只表示
`HELPER_NOT_FOUND`，不能区分文件缺失与文件存在但不可执行；不能凭截图断言
用户装错包。下面明确区分本机复现的缺陷、修复验证和仍需对方机器提供的诊断。

## 根因与此前验收的缺口

本机检查发现两份不同的产物：

- `.nsh/out/Nexo.app/Contents/Resources/` 只有 `nsh/`，没有 `nexo-daemon`。
- 先前验证的 `.nsh/review/release/Nexo.app/Contents/Resources/` 包含可执行 helper。

对第一份运行旧的 `scripts/test-release-macos.py`，在启动前即因 helper 不存在而失败。
这与用户的截图吻合，但没有读取对方机器的文件，因此不能声称已经直接检查过对方的安装。

`nsh package --target macos` 只负责 NSH 应用；原有 `scripts/package-macos.sh`
还负责注入 helper 和重签名。此前只验证了经脚本处理的另一个输出目录，没有说明
默认 NSH 产物不能分发，README 也缺少正式发布命令。更糟的是，脚本原来默认写
`.nsh/out`，随后执行 NSH 命令可能用不带 helper 的应用覆盖它。

第二个错误来自 `App.tsx:openSettings`：当 bootstrap 失败、commands 尚未建立时，
点击设置会覆盖原始启动错误并直接返回。用户既看不到根因，也得不到恢复入口。
这不是 Pi 路径或模型凭据的问题，设置 Pi 无法修复缺失的 Nexo helper。

## 修复边界

1. `make package` 是正式发布入口，默认输出独立的 `dist/`。
   原始 NSH bundle 先进入临时目录，完成 helper 注入、架构校验、签名、
   bundled helper readiness、网络权限和 ZIP 完整性检查后才发布。
   生成 `Nexo.app`、`Nexo-macos-<arch>.zip` 和 SHA-256 文件。
2. `make verify-release` 默认验证 ZIP，使用 `ditto` 解压到另一个包含空格的路径，
   检查 GUI/helper 签名和 helper 执行权限，再运行实际应用。
   不依赖构建时的 helper 路径或开发用 PATH。
3. 启动故障保留单独的 UI 状态；普通命令错误和打开设置不能覆盖其根因。
   缺失 helper 显示完整安装包的修复指引，支持复制原始错误码、尝试路径和日志位置。
4. 设置在离线时仍可打开，展示故障与重试操作；连接恢复后在同一个面板读取 daemon
   的 Pi 设置。旧面板/旧连接的异步读取结果会被丢弃。
   已存在的 daemon client 继续负责重连和未完成命令；手动启动重试不会替换它。
5. `bootstrap` 使用同一份候选路径进行定位和诊断。显式
   `NEXO_HELPER_PATH` 不存在时，会报告真正尝试的覆盖路径。
6. 后续复核修复 helper 发现与 staging 之间的断路：发现阶段接受普通文件，
   `0644` 来源由现有 staging 复制到状态目录的 `bin/nexo-daemon` 并设为 `0700`，
   不修改源 app。复制、chmod 或发布失败会清理临时文件。
   非普通文件和读取 metadata 失败使用 `HELPER_UNAVAILABLE`，真正不存在才使用
   `HELPER_NOT_FOUND`；复制详情包含每条候选的 OS 错误、当前可执行文件路径及
   是否有 `NEXO_HELPER_PATH` 覆盖。

职责保持在原有边界内：构建与分发由脚本负责，helper 发现由 core bootstrap 负责，
连接及面板交互由 App 接线，设置展示由 `settingsDialog.tsx` 负责。
`startupProblem.ts` 只把原生错误映射为可读提示，不拥有进程或配置。

## 验证命令

```sh
cargo test -p nexo-core bootstrap::tests
nsh check
nsh test tests/startup-problem.test.tsx
nsh test tests/daemon-client-transport.test.tsx
nsh test tests/daemon-commands.test.tsx
python3 scripts/test-startup-macos.py
python3 scripts/test-recovery-macos.py
cargo clippy --workspace --all-targets -- -D warnings
make package
make verify-release
```

启动故障实验使用真实 macOS host、临时 SQLite 和 fake Pi：

- 显式指定一个尚不存在的 helper，确认可读的安装故障提示。
- 打开设置，确认保留根因，不能编辑尚未读取到的 Pi 配置。
- 复制诊断，确认包含 `HELPER_NOT_FOUND` 和实际 bootstrap 日志路径。
- helper 仍缺失时重试，错误保持可见，设置保持打开。
- 驱动向临时目录原子发布 helper，再点击重试；原窗口恢复并显示 daemon 的 Pi 路径。
- 另用新临时状态运行既有三个设置 UI 用例，检查读取、拒绝错误路径、保存和清除。

原生双窗口恢复实验和发布包生命周期实验沿用
[可靠性验收](daemon-reliability-acceptance.md) 的场景。
测试日志保留于本机 `shots/package-fix-*.log`、`shots/startup-*.log`，
截图为：

- [缺失 helper](../../shots/startup-01-missing-helper.png)
- [离线设置与原始故障](../../shots/startup-02-settings-unavailable.png)
- [同一窗口恢复后的设置](../../shots/startup-04-recovered-settings.png)

这些是实际更新后的原生窗口，使用临时测试数据，不是 mockup。

本次执行结果：

- Bootstrap Rust 定向测试 **6/6**；启动提示、client transport、commands
  三组 TypeScript 测试合计 **35/35**。
- 原生启动恢复 **1/1**、既有设置 **3/3**、双窗口崩溃恢复综合流程 **1/1**。
- `nsh check`、workspace/all-targets Clippy、shell 语法和 `git diff --check` 通过。
- 最终 ZIP 解压后的实际 GUI 完成项目注册、退出/重开、丢失 descriptor、
  错误凭据和 stale descriptor 冷启动验证；GUI/helper 签名检查通过。
- 无效 `--helper` 被拒绝，已发布 ZIP、helper 和 GUI bytecode 的 SHA-256 均保持不变。

上述首轮交付文件为 `dist/Nexo-macos-arm64.zip`；当时的 SHA-256：
`350233cb23463f816985af4f29b925608347427dfca2ad8b09cc4154369ac41e`。
该产物已被后续修复重建；当前校验值见 `dist/Nexo-macos-arm64.zip.sha256`。

## 新版错误仍出现后的复核

本机检查首轮 ZIP：helper 存在，记录的权限为 `0755`。将它解压到临时目录，
只改 helper 为 `0644`，保持二进制字节不变：

- 直接运行 bundle executable：bootstrap 报 `HELPER_NOT_FOUND`。
- 用 `open -n --env NEXO_STATE_DIR=…` 通过 LaunchServices 启动：
  正常权限下生命周期验收通过；改成 `0644` 后冷启动同样报缺失。
- 根因是 `helper_path()` 先调用 `is_executable()` 过滤候选，而 `stage_helper()`
  只会在找到候选后执行。原先直接调用 staging 的单元测试遗漏了实际发现链路。

修复现在覆盖发现 → staging → 实际 daemon 启动 → GUI socket 连接。发布验收脚本
用 LaunchServices 启动实际解压包，再验证退出/重开、descriptor 恢复及权限丢失场景；
直接执行的不同 cwd 冷启动仍保留。测试使用独立状态和最小环境，不更改 launchd
全局环境。LaunchServices 的输出写入临时目录后归档，避免要求 launchd 直接打开
工作区外置盘上的日志文件。

复现证据为 `shots/helper-permission-before.log` 和
`shots/helper-permission-release-before{,-bootstrap}.log`。
修复后的结果：

- Bootstrap Rust **8/8**，启动提示 TypeScript **2/2**，原生启动恢复 **1/1**，
  既有设置 UI **3/3**；`nsh check`、workspace/all-targets Clippy、
  修改文件的 Rust 格式检查、Python 语法检查和 `git diff --check` 通过。
- 新 ZIP 通过完整发布生命周期，包括 LaunchServices 正常启动、重新打开以及
  `0644` helper 冷启动恢复。source app 和 staged helper 的签名均通过 strict verify。
- 原生测试先故意缺失 helper，保持设置打开，补入 `0644` helper 后点击重试，
  同一窗口恢复并读取 Pi 配置；复制详情含错误原因、日志位置和显式 override。
  本次实际截图仍位于 `shots/startup-01-missing-helper.png`、
  `shots/startup-02-settings-unavailable.png`、`shots/startup-04-recovered-settings.png`。
- 发布包 bootstrap 的单次样本：原位 helper 冷启动 **61 ms**，
  staging 后冷启动 **429 ms**（含复制及进程就绪）；不是统计基准。
  普通可执行来源继续原位启动，复制仅发生于不可执行来源的冷启动，
  已在运行时仍直接复用实例。未改动流式事件或持久化热路径。
- 仓库全量 `cargo fmt --all -- --check` 检出其他文件已有的格式差异，未扩大本次修改去重排它们。
  本轮没有重跑完整 Rust workspace 测试集、全量 TypeScript 测试或吞吐基准；
  前文 317/140 等数量属于此前 R1–R3 验收。

日志：`shots/helper-permission-{core,clippy,typecheck,unit,startup,build,release}.log`。

目标机器还需点击 **Copy details** 提供原始错误及尝试路径；必要时检查其
`/Applications/Nexo.app/Contents/Resources/nexo-daemon` 的存在性和权限。
权限丢失是本机已证明的代码缺陷，尚不能认定为这台目标机器的根因。

## 与 T3 Code 的对照范围

本次读取的是本地参考仓库 `/Volumes/T7-1T/dev/github/t3code`，
commit `b8c2cfad6b`。没有把它称为最新版本，也没有运行完整的 T3/Nexo 差分验收。

| 行为 | T3 源码证据 | Nexo 状态 |
| --- | --- | --- |
| 发布包携带后端 | `scripts/build-desktop-artifact.ts` 把 `serverDist` 放入 staged app 的 `apps/server/dist`；`DesktopEnvironment.ts` 从 packaged app 解析 backend entry | 本次修复正式发布流程；直接 `nsh package` 仍是中间产物 |
| 启动失败可诊断 | `DesktopStartupRecovery.ts:buildStartupRecoveryHtml` 保留启动原因、输出、日志位置，提供 copy 和退出/修复入口 | 本次加入可读故障、复制诊断和手动启动重试；没有照搬 T3 的升级/重装机制 |
| 初次启动失败自动重试 | `DesktopBackendManager.ts` 定义 `STARTUP_FAILURE_RESTART_ATTEMPTS = 3` | Nexo 初次 bootstrap 失败后使用手动重试；已建立 client 的断线重连是另一条路径，不等于初次启动策略完全一致 |
| 整个桌面应用退出 | `DesktopApp.ts` 的 shutdown finalizer 调用 `stopAllPoolInstances`；`DesktopBackendManager.ts` 也注册 stop finalizer | **按当前 daemon 计划有意不同**：Nexo daemon/Pi 可跨 GUI 退出存活；关闭窗口与退出整个桌面应用不能混为一谈 |
| 服务连接恢复 | T3 有 client runtime、receipt store、snapshot/replay 与流量控制机制 | Nexo 已实现计划中对应机制并有自身测试；不是逐行为等价证明 |
| 产品功能与远端 | T3 还有多个 provider、SSH、更新与分发等产品能力 | Nexo 的 T8 尚未开始，不能宣称所有产品行为对齐 |

因此结论是“采用了明确列出的参考机制并验证具体场景”，不是“所有行为与 T3 一致”。
用户报告的发布缺陷也说明，某份完整产物的本机测试不能代替默认发布入口和交付文件的验证。

## 尚未覆盖

本次验证运行于本机 Apple Silicon macOS，实际交付 ZIP 仍需在用户的另一台 Mac
上复验。未执行真实模型调用、目标机器的 Pi/Node/凭据配置、Intel 构建、
Developer ID 签名/公证、完整 T3 功能等价性测试或远端 SSH。
本轮是针对性复验，没有重跑整个 Rust workspace 测试集和八项吞吐基准；
没有改流式投影/持久化关键路径，也没有据此宣称吞吐得到改善。
原计划的紧凑增量日志、大实体分块、本地效果/回执原子提交余项仍保留。
