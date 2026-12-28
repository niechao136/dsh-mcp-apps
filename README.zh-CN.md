# dsh-mcp-apps

[English](README.md) | 简体中文

[![npm](https://img.shields.io/npm/v/@nechao/dsh-mcp-apps.svg?style=flat-square)](https://www.npmjs.com/package/@nechao/dsh-mcp-apps)
[![Downloads](https://img.shields.io/npm/dw/@nechao/dsh-mcp-apps.svg?style=flat-square)](https://www.npmjs.com/package/@nechao/dsh-mcp-apps)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-blue.svg?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18.3-61dafb.svg?style=flat-square&logo=react)](https://react.dev/)
[![Cordis](https://img.shields.io/badge/Cordis-v4.0-7952b3.svg?style=flat-square)](https://cordis.moe/)
[![CI](https://github.com/niechao136/dsh-mcp-apps/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/niechao136/dsh-mcp-apps/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square)](https://opensource.org/licenses/MIT)

**DeepSeek Harness MCP Apps 插件 —— 在 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) Web 对话中，以沙箱 iframe 渲染交互式 [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)（SEP-1865），并内置 MCP Servers 管理界面、Elicitation、Tasks 与 OAuth。**

![DSH Web 对话中渲染的 MCP App](docs/screenshots/hero-mcp-app.png)
*在 DSH 对话中内联渲染的示例（fixture）MCP App（**Refresh** 需先启用 `allowAppToolCalls`）。*

[快速开始](#快速开始) · [体验 Demo](#体验-demo-服务器) · [功能对比](#功能对比) · [配置与使用示例](docs/configuration.md) · [安全模型](docs/security.md) · [兼容性](docs/dsh-compatibility.md) · [故障排查](#故障排查)

---

## 核心特性

- **交互式 MCP Apps（`ui://`）**：渲染声明了 `_meta.ui.resourceUri` 的工具（[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)，SEP-1865），以沙箱 iframe 呈现，自动生成 CSP，带 `Interactive App` 标识与防折叠处理。
- **内置 MCP Servers 管理界面**：在 **Plugins → MCP Servers**（或 **Plugins → `@nechao/dsh-mcp-apps`**）中直接添加、探测、编辑、热重载与查看远程 MCP 服务器，无需重启 DSH。
- **应用操作（`tools/call` 与 `ui/message`）**：通过 `allowAppToolCalls`（默认 `'deny'`）与 `allowAppMessages`（默认 `'approve'`，附带来源标记与限流）按服务器分别管控。
- **MCP Elicitation（`form` + `url`）**：以全局浮层（`shell.overlay`）支持 [MCP Elicitation（`2025-11-25`）](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation) 请求，并在收到 `-32042`（`UrlElicitationRequired`）时自动重试一次。
- **需显式启用的 MCP Tasks**：支持 [MCP Tasks（`2025-11-25`）](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks)（`enableTasks: true`），实时显示任务状态，每个任务均可 **Cancel**。
- **原生 OAuth**：浏览器 PKCE + DCR（[MCP Authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)），以及机器对机器（M2M）的 [OAuth Client Credentials](https://modelcontextprotocol.io/extensions/auth/oauth-client-credentials)（`io.modelcontextprotocol/oauth-client-credentials`、`client_secret_basic`）。
- **无头环境安全**：在 `tui`/`headless` profile 下同样注册宿主侧 MCP 工具（不强制要求 `webServer`）。

## 功能对比

| 能力 | `@nechao/dsh-mcp-apps`（本 fork） | `@deepseek-ai/dsh-mcp-client` |
| :--- | :---: | :---: |
| 交互式 MCP Apps（`ui://` SEP-1865） | 支持 | 不支持 |
| 内置 MCP Servers 管理界面（热重载） | 支持 | 不支持 |
| 原生 OAuth（PKCE + DCR + M2M） | 支持 | 不支持 |
| MCP Elicitation（`form` + `url` + `-32042`） | 支持 | 不支持 |
| MCP Tasks（`enableTasks` + 取消） | 支持 | 不支持 |
| 按服务器管控应用操作 | 支持 | 不适用 |
| Headless / `tui` profile 安全 | 支持 | 支持 |
| 适配 DSH `^0.4.0-rc.1` | 支持 | 支持 |

对比对象为 `@deepseek-ai/dsh-mcp-client` `0.4.0-rc.1`，即与本插件 DSH peer 版本范围相匹配的版本。核对日期 2026-12-28。

## 环境要求

- Node.js `^24.22.3 || >=26.13.1`（DSH `0.4.0-rc.1` 要求的引擎版本），Cordis `>= 4.3.0`
- `0.4.3+` 需要 DSH `^0.4.0-rc.1`（`>=0.4.0-rc.1 <0.5.0`）；iframe UI 需使用 `web` profile。详见 [docs/dsh-compatibility.md](docs/dsh-compatibility.md)。

| `@nechao/dsh-mcp-apps` | 所需 DSH 版本 |
| :--- | :--- |
| `0.4.3+`（本 fork） | `^0.4.0-rc.1`（`>=0.4.0-rc.1 <0.5.0`） |
| `0.2.5` – `0.4.2`（本 fork） | `^0.2.2-rc.5`（`>=0.2.2-rc.5 <0.3.0`） |
| 上游 `dsh-mcp-apps` `0.2.2` – `0.2.4` | `^0.1.7-rc.2`（`>=0.1.7-rc.2 <0.2.0`） |
| 上游 `dsh-mcp-apps` `<= 0.2.1` | `0.1.5-rc.x` |

---

## 快速开始

### 1. 安装本 fork

> **包名说明：** 本 fork 发布为 **`@nechao/dsh-mcp-apps`**；不带作用域的 npm 包 `dsh-mcp-apps` 是上游项目。二者只能安装一个，不要同时安装：它们声明同一个 Cordis 插件 id `mcp-apps`，会注册相同的 `/api/mcp-apps/*` 路由。

**从 npmjs 安装（推荐）：**

```bash
pnpm dlx @deepseek-ai/dsh@0.4.0-rc.1 plugin --profile web add @nechao/dsh-mcp-apps
```

安装后重启 `web` profile（`pnpm dlx @deepseek-ai/dsh@0.4.0-rc.1 web`），在 **Plugins → `@nechao/dsh-mcp-apps`** 下应看到内置的 **MCP Servers** 页面。

**从 Release tarball 安装（离线 / 固定版本）：**

```bash
pnpm dlx @deepseek-ai/dsh@0.4.0-rc.1 plugin --profile web add ./nechao-dsh-mcp-apps-0.4.3.tgz
```

发布包附件位于对应 GitHub Release；具体 tarball 文件名以 Release 附件为准，请替换版本号。

**在 DSH 界面安装：** 打开 **Plugins** → **+ Add plugin**，输入 `@nechao/dsh-mcp-apps`（Official npm registry），点击 **Install**：

![Plugins 导航](docs/screenshots/dsh-plugins-nav.png)

![Add plugin 对话框](docs/screenshots/dsh-add-plugin-dialog.png)

`@nechao/dsh-mcp-apps` 是自激活的 DSH bundle（`id: mcp-apps`），无需手动添加 `insert:` 条目。

### 2. 添加 MCP 服务器

**通过 DSH 界面（推荐用于远程服务器）：**

1. 打开 **Plugins → MCP Servers**（或 **Plugins → `@nechao/dsh-mcp-apps`**）。
2. 点击 **Add server**，粘贴远程 MCP 端点 URL（`streamable-http` 或 `sse`）。
3. DSH 自动探测传输方式与鉴权模式（`None`、`Header`、`OAuth` 或 `M2M`），保存到 `~/.dsh/mcp-apps/servers.json` 并立即连接，无需重启。

**通过 YAML（用于本地 `stdio` 服务器或更高权限的策略）：**

在 `~/.dsh/profiles/web/cordis.patch.yml` 中添加一个指向 `id: mcp-apps` 的纯补丁（不要写 `insert:`）：

```yaml
- id: mcp-apps
  config:
    servers:
      my-server:
        transport: streamable-http
        url: 'https://your-mcp-server.example.com/mcp'
```

`stdio`、`${VAR}` 密钥（`allowedVars`）、OAuth PKCE / `client_credentials`、Elicitation、Tasks 以及完整配置参考，见 [docs/configuration.md](docs/configuration.md)。

### 3. 运行与验证

如果通过 YAML 添加了服务器，请重启 DSH（`pnpm dlx @deepseek-ai/dsh@0.4.0-rc.1 web`）。然后调用一个在定义中声明了 `_meta.ui.resourceUri`（`ui://...`）的工具，它会以 **Interactive App** 标识内联渲染。

| Elicitation 浮层（`form` / `url`） | 服务器状态、任务与 OAuth |
| :---: | :---: |
| ![Elicitation 浮层](docs/screenshots/elicitation-overlay.png) | ![服务器状态与进行中的任务](docs/screenshots/plugins-status-tasks.png) |

### 体验 Demo 服务器

托管的 Demo 服务器覆盖 0.3.0 的全部三项新特性，无需自己编写服务器：OAuth `client_credentials`、表单 + URL + 带外（-32042）Elicitation，以及带实时状态和取消功能的任务增强调用。

1. **Plugins → MCP Servers → Add server**，粘贴 `https://dsh-demo-all-in-one.keita-atticot.workers.dev/mcp`。
2. DSH 会将其探测为 **M2M**；输入 client id `demo-client` 与 secret `demo-secret`。
3. 让 Agent 调用以下工具：

| 工具 | 演示内容 |
| --- | --- |
| `demo_form_elicit` | 表单浮层，包含 string、email、integer、boolean、`oneOf`、`anyOf`、date 与 date-time 字段 |
| `demo_url_elicit` | 带内 URL 浮层；由服务器提供的 `/connect` 页面关闭 |
| `demo_oob_auth` | 服务器返回 `-32042`（需要 URL elicitation）；完成授权后重试 |
| `reset_oob_auth` | 让 `demo_oob_auth` 再次以 `-32042` 失败 |
| `demo_long_task` | 任务增强调用，带实时 `statusMessage` 与可用的 **Cancel** |
| `demo_optional_task` | `taskSupport: optional` 路由 —— 宿主对调用做任务增强时即作为任务执行 |
| `expire_token` | 吊销令牌（本地服务器吊销全部令牌；托管服务器仅吊销调用者的令牌）；下一次调用返回 `401`，DSH 会重新获取令牌 |

这是一个**公开 Demo**：授权服务器是模拟实现（固定 client id/secret、300 秒令牌、`/connect` 无需认证），请勿用于任何私密数据。托管服务器没有 `POST /admin/revoke-tokens`（本地服务器有）；可用 `expire_token` 体验令牌被吊销的效果。也可以自行运行：`node scripts/demo-all-in-one-server.mjs` 会在 `127.0.0.1:4321` 上启动同一服务器；或将 [deploy/cloudflare-demo](deploy/cloudflare-demo) 部署到你自己的 Cloudflare 账号（本地用 `npx wrangler dev`，托管用 `npx wrangler deploy`）。

---

## 工作原理

```mermaid
flowchart LR
  chat["DSH Web Chat<br/>(McpAppToolView)"] <-->|"postMessage<br/>AppBridge"| iframe["Sandboxed iframe<br/>(ui:// MCP App)"]
  chat <-->|"RPC + resource fetch<br/>(/api/mcp-apps/*)"| host["dsh-mcp-apps Host<br/>(ServerPool / Brokers)"]
  ui["Elicitation Overlay<br/>& MCP Servers UI"] <-->|"RPC + poll"| host
  host <-->|"stdio / HTTP / OAuth<br/>Elicitation / Tasks"| mcp["MCP Servers"]
```

完整内部实现（CSP 生成、握手缓冲、工具指纹、防折叠）见 [docs/how-it-works.md](docs/how-it-works.md)。

## 文档

- **[配置与使用示例](docs/configuration.md)**（英文）—— UI 与 YAML 对比、`stdio`、OAuth PKCE 与 `client_credentials`、Elicitation、Tasks、完整配置参考，以及从 `<= 0.2.2` 迁移。
- **[安全模型](docs/security.md)**（英文）—— 反向工具调用、`ui/message` 来源标记与限制、Elicitation 校验、MCP Tasks 限制，以及 UI `servers.json` 的边界。
- **[DSH 兼容性](docs/dsh-compatibility.md)**（英文）—— peer 版本范围、宿主服务契约与 slot 要求。
- **[工作原理](docs/how-it-works.md)**（英文）—— 架构与运行时内部实现。

## 故障排查

- **工具出现两次**：不要在 `@deepseek-ai/dsh-mcp-client` 和 `dsh-mcp-apps` 中同时注册同一个 MCP 服务器。
- **`${VAR}` 没有展开**：`DSH_*`、形似密钥的变量名（`KEY`/`PASSWORD`/`SECRET`/`TOKEN`）以及 agent socket 默认被拦截，除非列在该服务器的 `allowedVars` 中（仅限 YAML）。
- **应用按钮无反应**：`allowAppToolCalls` 默认为 `'deny'`。设为 `'approve'`（需要有进行中的 agent 回合）或 `'allow'`（仅限 YAML）。
- **远程连接被拒绝**：明文 `http://` 仅允许回环地址（`localhost`、`127.0.0.1`、`::1`）；其他地址请使用 `https://`。
- **加载时插件重复导致崩溃**：删除 `dsh-mcp-apps` 遗留的 `- insert:` 块（见[从 0.2.2 或更早版本迁移](docs/configuration.md#migrating-from-022-or-earlier)，英文），并用 `pnpm dlx @deepseek-ai/dsh@0.2.1-rc.5 --profile web --dump-config` 验证。
- **peer 不兼容错误**：`0.4.3+` 需要 DSH `^0.4.0-rc.1`；请按上方表格匹配插件与 DSH 版本。
- **OAuth 弹窗失败**：默认情况下登录回调由本机的回环监听器完成，因此只有在 DSH 主机上的浏览器中才能成功；从其他设备使用 DSH 时，请在 YAML 中设置 `externalUrl`，并确保该浏览器能访问它。PKCE verifier 10 分钟后过期。如果回调地址变了，请清除 `~/.dsh/mcp-apps/oauth/<server>.json`。

## 开发与测试

```bash
pnpm install
pnpm typecheck
pnpm build
pnpm test
```

`./client` 是仅用于加载的浏览器 bundle（不导出 TypeScript 类型声明）。发布流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

MIT © [katticot](https://github.com/katticot)
