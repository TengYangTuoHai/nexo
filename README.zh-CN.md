# Nexo

[English](README.md) | [简体中文](README.zh-CN.md)

一个跨平台的编程 Agent 图形界面，基于 NSH TSX、Tailwind 与本地 Rust 守护进程构建。

Nexo 可以在同一个界面中并行管理本机和远程机器上的多种编程 Agent，支持浅色/深色外观以及三种语言（英文、简体中文、日文）。

## 特性

- **多 Agent 会话线程** — 在统一的对话视图中运行 Pi、DeepSeek Harness、OpenAI Codex、Claude Code、omp、ei 和 Google Antigravity，共享工具调用、权限审批、计划/待办列表与后台任务面板。
- **守护进程持有状态** — 每台机器上的 `nexo-daemon` 负责管理 Agent 进程、持久化事件日志和线程投影。UI 仅作为订阅者存在，因此窗口重启或重连后线程状态依然完整。
- **本地与远程环境** — 可同时连接本地守护进程和已保存的 SSH 主机。每个项目和线程归属于创建它的环境。
- **局域网与中继移动端配对** — 支持局域网内 6 位配对码、`nexo://pair` 链接与移动端扫码配对，也可主动连接兼容 `alma-relay` 的中继服务器，让手机无需开放端口即可随处远程访问。
- **跨平台** — 覆盖桌面端（macOS、Linux、Windows）与移动端（iOS、Android），支持签名的自动更新（`release` 与 `preview` 通道）。

## 支持的 Agent

| Agent | 协议 ID | 传输方式 | 可执行文件覆盖变量 |
| --- | --- | --- | --- |
| Pi | `pi` | `pi --mode rpc`（每线程独立进程） | `PI_BINARY` |
| DeepSeek Harness | `dsh` | `dsh web`（共享宿主） | `DSH_BINARY` |
| OpenAI Codex | `codex` | `codex app-server`（共享宿主） | `CODEX_BINARY` |
| Claude Code | `claude` | `claude -p` stream-json（每线程独立进程） | `CLAUDE_BINARY` |
| omp | `omp` | `omp --mode rpc`（每线程独立进程） | `OMP_BINARY` |
| ei | `ei` | `ei --rpc`（每线程独立进程） | `EI_BINARY` |
| Google Antigravity | `agy` | `agy acp --stdio`（每线程独立进程） | `AGY_BINARY` |

每个 Agent 使用其自身的登录与配置，Nexo 不保存任何模型服务商凭据。有关传输层、权限模式、队列和目录映射的说明，请参阅 [docs/agents.md](docs/agents.md)。

## 环境要求

- NSH CLI `>=0.11`
- Rust 工具链（edition 2024）
- 至少安装并登录一个受支持的 Agent CLI（例如 Pi 需要 Node.js `>=22.19`）

## 快速开始

安装 Pi 并完成一次登录（也可选择安装其他任意受支持的 Agent）：

```sh
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
pi
# 在 Pi 中执行 /login
```

在当前工作区启动 Nexo：

```sh
nsh run
```

如果某个 Agent 可执行文件不在 `PATH` 中，请在启动 `nsh run` 前设置对应的环境变量（例如 `PI_BINARY=/path/to/pi`）。

### 守护进程配置

默认情况下，`nexo-daemon` 监听本机回环地址的 `DEFAULT_PORT` `47821`，并将状态保存在 `~/.nexo`（可通过 `NEXO_STATE_DIR` 或 `--state-dir` 覆盖）。

端口优先级如下：

1. `nexo-daemon run --port PORT`
2. 环境变量 `NEXO_PORT`
3. `<state-dir>/config.json` 中的 `port` 字段

设为 `0` 时由操作系统分配空闲端口。

## 远程环境与局域网配对

### SSH 远程环境

在 **Settings → Environments** 中添加远程 macOS 或 Linux 主机。Nexo 会通过 SSH 端口转发（`ssh -N -T -L`）连接远端，自动部署或升级匹配版本的 `nexo-daemon`，并将远程访问令牌保留在原生进程中。

远程主机要求：

- macOS 或 Linux（`arm64` 或 `x86_64`；Linux 二进制需要 glibc `2.39` 或更高版本）
- `sha256sum` 或 `shasum`、`mktemp`、`ln` 以及 POSIX shell

### 无头局域网配对

在仅运行 `nexo-daemon` 的机器（SSH 主机、WSL 或服务器）上：

```sh
nexo-daemon lan enable     # 启用局域网监听（配置持久化在 lan.json）
nexo-daemon lan status     # 查看地址、端口、已配对设备与当前配对码
nexo-daemon pair           # 生成新的 6 位配对码、链接和二维码
```

局域网监听仅接受私有地址（回环、局域网或 Tailnet）。扫描输出的二维码或打开 `nexo://pair?host=…&port=…&code=…` 链接即可自动填充配对表单。

### 中继远程访问

守护进程也可以主动通过 WebSocket 连接兼容 `alma-relay` 的中继服务器，已配对的手机可经 `<中继地址>/c/<连接码>/…` 访问本机，无需局域网地址或开放入站端口。主机端实现中继协议 2（二进制帧、流式请求体），手机端使用相同的中继 HTTPS/WSS 入口。

如果本机 Alma 已经配置了自建中继，可以直接在 **设置 → 环境 → 中继接入** 点击 **从 Alma 导入**（或运行 `nexo-daemon relay import-alma`），读取 Alma 的中继地址与注册密钥并立即启用。

也可以在 **设置 → 环境 → 中继接入** 中填写中继服务器基础地址（`http://` 或 `https://`）并开启隧道。注册密钥是可选的：只有中继服务器要求主机注册时提供才需要填写，它会和地址一起保存，保存过的密钥也可以移除。页面会显示连接码、`nexo://pair?relay=…&code=…` 配对链接和该链接的二维码；在手机端用 **扫描二维码** 扫描，或在 **手动输入地址连接** 中填写中继服务器与连接码即可配对。重新生成连接码会让旧链接配对的手机全部断开。

没有图形界面时可用命令行完成同样操作：

```sh
nexo-daemon relay enable --url https://relay.example.com --key "$RELAY_KEY"
nexo-daemon relay import-alma   # 复用本机 Alma 已配置的中继
nexo-daemon relay status
nexo-daemon pair           # 中继接入开启时打印中继配对链接和二维码
nexo-daemon relay rotate   # 生成新的连接码，旧链接立即失效
nexo-daemon relay disable
```

中继流量在到达中继服务器这一跳使用 HTTPS/WSS 加密，但中继服务器可见隧道内的请求与 WebSocket 载荷；配对链接中的连接码就是主机的访问凭据，保存在 `relay.json`（权限 0600）。

## 架构概览

UI 不直接与 Agent CLI 通信，而是通过有类型的本地 WebSocket 协议与 `nexo-daemon` 交互；原生 Rust 层（`src/lib.rs`）负责启动本地守护进程、管理 SSH 隧道并提供平台能力。

```text
App.tsx, src/          NSH TSX 界面以及主题、动效和状态模块
crates/
  nexo-daemon/         守护进程可执行文件与 CLI
  nexo-service/        用例层、事件折叠与运行时管理
  nexo-core/           Agent 传输层、Git 工作区与 SSH 引导
  nexo-store/          持久化事件日志与投影存储
  nexo-proto/          共享协议类型与实体定义
locales/               en.json、zh.json、ja.json
assets/                应用图标与 Agent 标志
tests/                 UI/集成测试与 tests/support/ 夹具
scripts/               测试包装器、检查脚本、打包与发布脚本
docs/                  设计文档（历史记录位于 docs/archive/）
```

## 开发指南

请始终通过 `scripts/test.sh`（或 `make test`）运行测试，以使用独立的临时状态目录和本地假 Agent 夹具，避免污染你真实的 `~/.nexo` 会话：

```sh
scripts/test.sh                                              # 运行全部测试
scripts/test.sh tests/topbar-ui.test.tsx --target macos      # 运行单个测试文件
make lint                                                    # 运行架构与文档检查
```

Windows 上请使用 `scripts/test.ps1`。

> **注意：** 直接运行 `nsh test` 会连接到 `~/.nexo`，并将测试线程写入你的真实会话目录。

### 本地安装

构建并安装到本机：

```sh
make install          # macOS: /Applications/Nexo.app，Linux: ~/.local/opt/nexo
make install-android  # 构建并安装 APK 到已连接的 Android 设备
```

## 打包与发布

直接执行 `nsh package` 只会生成不含 `nexo-daemon` 的中间界面包。请使用项目提供的打包脚本，确保守护进程一并构建、校验并生成校验和：

| 平台 | 命令 |
| --- | --- |
| macOS (`arm64` / `x86_64`) | `scripts/package-macos.sh --arch <arm64\|x86_64>` |
| Linux (`arm64` / `x86_64`) | `scripts/package-linux-container.sh <arm64\|x86_64>` |
| Windows (`x86_64`) | `scripts/package-windows.ps1 -Out dist` |
| iOS | `scripts/package-ios.sh` |
| Android | `scripts/package-android.sh`（或 `make package-android`） |

正式发布通过 `.github/workflows/release.yml`（手动触发）进行，预览构建通过 `.github/workflows/preview.yml`（推送到 `main` 时触发）。更新清单（`latest.json`）使用 Ed25519 签名，公钥配置在 `nsh.json` 中。

当守护进程代码或依赖发生变化时，需要提升 `crates/nexo-daemon/Cargo.toml` 中的版本号（`make lint` 会检查），因为客户端以版本号识别守护进程协议身份。推送预览版本时，可使用 `make preview-push` 自动完成版本递增。

## 相关文档

- [DESIGN.md](DESIGN.md) — 视觉设计决策与各界面动效清单
- [docs/agents.md](docs/agents.md) — Agent 传输契约、工作模式、队列与后台任务
- [AGENTS.md](AGENTS.md) — 仓库约定与协作规范
- [docs/archive/](docs/archive/) — 历史设计记录
