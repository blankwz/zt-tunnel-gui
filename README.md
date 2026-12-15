# ZT Tunnel GUI (`zt-tunnel-gui`)

> [!IMPORTANT]
> **项目已合并升级并归档**：本仓库已与 [`sb-tunnel-gui`](https://github.com/blankwz/sb-tunnel-gui) 融合升级为全新统一项目 👉 **[`blankwz/tunnel-gui`](https://github.com/blankwz/tunnel-gui)**。
>
> 新版 `tunnel-gui` 完整保留本项目的 Cloudflare Quick Tunnel / Zero Trust、`cloudflared` 自动下载与进程守卫能力，并新增自建 FRP (HTTPS/TCP) 支持、多端口节点可视化拓扑图/列表双视图切换、默认 HTTP/2 稳定性加固与 QUIC 超时自动降级。本仓库将保持归档只读状态，请前往新仓库使用与跟进更新。

[![Go](https://img.shields.io/badge/Go-1.21%2B-00ADD8?logo=go&logoColor=white)](https://go.dev/)
[![Wails](https://img.shields.io/badge/Wails-v2.9-DF0000)](https://wails.io/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Platform](https://img.shields.io/badge/Platform-Windows-0078D6?logo=windows&logoColor=white)](#)
[![License](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

极简 Windows 桌面小工具，基于 **Go + Wails v2 + React + TypeScript + Tailwind CSS** 构建，编译为单个 `.exe` 文件。无需记忆命令行参数，一键即可将本机端口安全暴露为 Cloudflare HTTPS 公网地址（支持免账号快速隧道与 Zero Trust 固定域名隧道）。

---

## 核心特性

- **极简聚焦主界面（480 × 620，支持缩放）**：端口输入 + 一键启停大按钮 + 公网 URL 一键复制与浏览器打开（支持 `/mcp` 等可选路径后缀拼接）。
- **双模式隧道支持**：
  - **快速隧道（Quick Tunnel，免账号）**：输入本机端口即可生成随机 `https://*.trycloudflare.com` 公网地址。
  - **Zero Trust 隧道（固定域名）**：填入 Cloudflare Zero Trust Tunnel Token 一键连接，支持直接粘贴整条 `cloudflared service install ...` 或 `cloudflared tunnel run --token ...` 命令，自动提取 Token 并在日志中自动脱敏（`--token ***`）。
- **开箱即用自动下载**：启动时自动检测程序同级目录、`%LocalAppData%\zt-tunnel-gui\bin\` 或系统 `PATH` 中的 `cloudflared.exe`；缺失时一键从 Cloudflare GitHub Releases 下载并实时展示进度，采用 `.tmp` 原子重命名，支持 `amd64` / `arm64`（404 自动回退 `amd64`）/ `386`。
- **零黑框 & 进程零残留**：Windows 下通过 `CREATE_NO_WINDOW` 彻底隐藏控制台黑框，并结合 **Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`)** 与 `taskkill /F /T` 兜底，即使 GUI 异常崩溃也能确保 `cloudflared.exe` 子进程树自动退出。
- **实时日志与智能故障诊断**：流式捕获 `stdout` / `stderr`（内存环形缓冲保留最近 500 行），内置 6 类常见错误实时识别与一键修复建议（如 429 限流、QUIC/UDP 被拦截切换 HTTP/2、自签证书跳过校验等）。
- **进阶配置与系统集成**：
  - 默认开启 `--http-host-header <host>:<port>`，原生兼容 MCP 等防 DNS Rebinding 的本地服务。
  - 支持 `--no-tls-verify`、传输协议切换（`auto` / `http2` / `quic`）、自定义额外 CLI 参数。
  - 原生 Win32 系统托盘（零 CGO，支持关闭最小化到托盘、右键一键复制公网 URL 与退出）与开机自启（`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`）。
  - 配置自动原子持久化至 `%AppData%\zt-tunnel-gui\config.json`。

---

## 系统架构图

```mermaid
flowchart TB
    subgraph UI["前端界面 (React 18 + TypeScript + Tailwind CSS)"]
        Panel["主控制面板<br/>模式切换 / 端口 / URL 复制"]
        Adv["高级配置与实时日志<br/>协议 / Host Header / 诊断提示"]
    end

    subgraph Bridge["Wails v2 通信层"]
        RPC["Go 方法绑定 (IPC Calls)<br/>StartTunnel / StopTunnel / DownloadCloudflared"]
        Events["实时事件总线 (EventsEmit)<br/>tunnel:status / tunnel:url / tunnel:log / downloader:progress"]
    end

    subgraph Backend["Go 后端核心 (app.go & internal/)"]
        Cfg["internal/config<br/>config.json 原子读写与参数校验"]
        DL["internal/downloader<br/>二进制检测与 GitHub Releases 原子下载"]
        Mgr["internal/tunnel<br/>参数组装 / 日志流解析 / 错误诊断 / 进程守卫"]
        Sys["internal/system<br/>零 CGO Win32 系统托盘 / 窗口图标 / 开机自启"]
    end

    subgraph OS["Windows 系统与外部网络"]
        Job["Windows Job Object<br/>CREATE_NO_WINDOW + KILL_ON_JOB_CLOSE"]
        CFD["cloudflared.exe 子进程"]
        Local["本机目标服务<br/>http(s)://127.0.0.1:8787"]
        Edge["Cloudflare Edge<br/>trycloudflare.com / Zero Trust"]
    end

    Panel <--> RPC
    Adv <--> Events
    RPC --> Backend
    Backend --> Events

    Mgr --> Job
    Job --> CFD
    CFD <--> Local
    CFD <--> Edge
    DL -.->|"下载二进制"| CFD
    Sys -.->|"托盘菜单 / 注册表"| OS
```

---

## 核心流程图

### 1. `cloudflared.exe` 自动检测与下载流程

```mermaid
flowchart TD
    Start(["应用启动 / 点击检测"]) --> Check1{"1. 程序同级目录<br/>存在 cloudflared.exe?"}
    Check1 -- "是" --> Ready(["状态: 已就绪"])
    Check1 -- "否" --> Check2{"2. %LocalAppData%\zt-tunnel-gui\bin\<br/>存在 cloudflared.exe?"}
    Check2 -- "是" --> Ready
    Check2 -- "否" --> Check3{"3. 系统 PATH 中<br/>存在 cloudflared?"}
    Check3 -- "是" --> Ready
    Check3 -- "否" --> Missing["顶部显示: 未下载 · 点击获取"]

    Missing --> ClickDL["用户点击一键下载"]
    ClickDL --> Arch{"检测 CPU 架构"}
    Arch -- "arm64" --> UrlArm["候选列表: arm64 -> amd64 (回退)"]
    Arch -- "386" --> Url386["候选列表: 386"]
    Arch -- "amd64 / 其他" --> UrlAmd["候选列表: amd64"]

    UrlArm --> Fetch["HTTP GET GitHub Releases<br/>流式写入 .tmp 并每 100ms 推送进度"]
    Url386 --> Fetch
    UrlAmd --> Fetch

    Fetch --> Res{"下载结果?"}
    Res -- "HTTP 404 且有回退候选" --> Fetch
    Res -- "成功" --> Rename["Sync + Close + 原子重命名为<br/>cloudflared.exe"]
    Rename --> Ready
    Res -- "网络错误 / 取消" --> Cleanup["清理 .tmp 并提示手动放置路径"]
```

### 2. 隧道启动、日志解析与进程清理生命周期

```mermaid
sequenceDiagram
    autonumber
    actor User as 用户
    participant UI as React 前端
    participant App as Go App 控制器
    participant Mgr as tunnel.Manager
    participant Win as Windows Job Object
    participant CFD as cloudflared.exe

    User->>UI: 配置端口/Token 并点击「启动隧道」
    UI->>App: StartTunnel(cfg)
    App->>App: 校验并原子保存 config.json
    App->>Mgr: Start(binaryPath, cfg)
    Mgr->>Mgr: BuildArgs() 组装参数 & 清洗 Token
    Mgr->>CFD: 启动子进程 (HideWindow + CREATE_NO_WINDOW)
    Mgr->>Win: 创建 Job Object 并绑定 PID (KILL_ON_JOB_CLOSE)
    Mgr-->>UI: Emit("tunnel:status", starting)

    par 并发读取 stdout 与 stderr
        CFD->>Mgr: 输出日志流
        Mgr-->>UI: Emit("tunnel:log", entry)
        alt 匹配 trycloudflare.com URL
            Mgr-->>UI: Emit("tunnel:url", url)
            Mgr-->>UI: Emit("tunnel:status", running)
        else 匹配 Registered tunnel connection (Zero Trust)
            Mgr-->>UI: Emit("tunnel:status", running)
        else 匹配已知错误模式 (DiagnoseError)
            Mgr-->>UI: Emit("tunnel:status", errorHint)
        end
    end

    User->>UI: 点击「停止隧道」或退出程序
    UI->>App: StopTunnel() / ForceQuit()
    App->>Mgr: Stop()
    Mgr->>Win: 关闭 Job Handle 触发进程树终止
    Mgr->>CFD: taskkill /F /T 兜底清理 + proc.Kill()
    Mgr-->>UI: Emit("tunnel:status", stopped)
```

---

## 使用说明

1. **运行程序**：双击 `zt-tunnel-gui.exe`。
2. **获取 `cloudflared.exe`**：若顶部徽章显示 **「未下载 · 点击获取」**，点击即可自动下载到 `%LocalAppData%\zt-tunnel-gui\bin\cloudflared.exe`。若处于离线或网络受限环境，也可手动从 [Cloudflare Releases](https://github.com/cloudflare/cloudflared/releases) 下载并放入该目录或 `zt-tunnel-gui.exe` 同级目录。
3. **快速隧道模式（Quick Tunnel）**：
   - 输入本机服务端口（默认 `8787`，主机默认 `127.0.0.1`），点击 **「启动隧道」**。
   - 几秒后界面将显示生成的 `https://*.trycloudflare.com` 地址，支持一键复制与浏览器打开。
   - 如需暴露特定路径（例如 `/mcp`），在下方路径后缀框填入后即可一键复制完整 URL。
4. **Zero Trust 模式（固定域名）**：
   - 切换至 **「Zero Trust（固定域名）」**。
   - 在 Cloudflare Zero Trust 控制台创建 Tunnel 后，直接粘贴 Token（或粘贴整条 `cloudflared service install eyJ...` 命令，程序会自动提取 Token），点击 **「启动隧道」** 即可。

---

## 智能故障诊断支持

程序在运行过程中会实时分析 `cloudflared` 输出日志，命中常见问题时直接在界面给出中文排查指引与一键修复操作：

| 错误代码 | 触发场景 | 内置一键修复 |
| --- | --- | --- |
| `rate_limit_429` | Quick Tunnel 触发 Cloudflare 限流 (HTTP 429) | 一键切换至 Zero Trust 模式 |
| `network_quic` | 当前网络/防火墙拦截 QUIC (UDP 7844) 导致超时 | 一键切换传输协议为 `http2` |
| `tls_verify` | 本地 HTTPS 自签证书校验失败或协议不匹配 | 一键开启 `--no-tls-verify` |
| `invalid_token` | Zero Trust Tunnel Token 无效、格式错误或已删除 | 提示检查控制台 Token |
| `dns_error` | 无法解析 `trycloudflare.com` / Cloudflare 域名 | 提示检查网络与 DNS/代理 |
| `origin_refused` | 隧道已连通，但本机目标端口未监听或拒绝连接 | 提示确认本地服务已启动 |

---

## 本地存储与系统路径

| 用途 | Windows 默认路径 |
| --- | --- |
| 用户配置文件 | `%AppData%\zt-tunnel-gui\config.json` |
| 自动下载的 `cloudflared` | `%LocalAppData%\zt-tunnel-gui\bin\cloudflared.exe` |
| 开机自启注册表项 | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` |

---

## 项目结构

```text
zt-tunnel-gui/
├── main.go                       # Wails v2 窗口入口（480×620，嵌入 frontend/dist）
├── app.go                        # Go 后端控制器、方法绑定与事件推送
├── wails.json                    # Wails v2 项目配置
├── rsrc_windows_amd64.syso       # Windows 可执行文件图标与资源清单（供 go build 直接嵌入）
├── internal/
│   ├── config/                   # config.json 原子读写、字段归一化与单元测试
│   ├── downloader/               # cloudflared.exe 多路径检测、架构回退与带进度下载
│   ├── tunnel/                   # CLI 参数组装、Token 提取脱敏、日志解析、错误诊断、Job Object 进程清理
│   └── system/                   # 零 CGO Win32 系统托盘、窗口图标与注册表开机自启
├── frontend/                     # React 18 + TypeScript + Tailwind CSS + Vite 前端
├── build/                        # 应用图标与 Windows 清单资源
└── scripts/
    ├── build.ps1                 # PowerShell 测试与单文件构建脚本
    └── build.bat                 # CMD 单文件构建脚本
```

---

## 从源码构建与测试

### 环境要求

- **Windows 10 / 11**（需已安装 WebView2 Runtime，Win11 默认自带）
- **Go 1.21+**
- **Node.js 18+**
- **Wails v2 CLI**（可选，仅使用 `-UseWailsCli` 时需要）：
  ```powershell
  go install github.com/wailsapp/wails/v2/cmd/wails@latest
  ```

### 运行单元测试

```powershell
go mod tidy
go test -v ./internal/...
```

### 构建 Windows 单文件 `.exe`

```powershell
# 方式 A：使用 PowerShell 构建脚本（自动跑单测、构建前端并编译带图标的单文件 exe）
.\scripts\build.ps1 -RebuildFrontend

# 方式 B：通过 Wails CLI 构建
.\scripts\build.ps1 -RebuildFrontend -UseWailsCli

# 或直接使用 Wails 命令
wails build -clean -skipbindings -platform windows/amd64 -ldflags "-s -w"
```

构建产物输出至：`build\bin\zt-tunnel-gui.exe`。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
