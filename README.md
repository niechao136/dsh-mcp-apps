# dsh-mcp-apps

English | [简体中文](README.zh-CN.md)

[![npm](https://img.shields.io/npm/v/@nechao/dsh-mcp-apps.svg?style=flat-square)](https://www.npmjs.com/package/@nechao/dsh-mcp-apps)
[![Downloads](https://img.shields.io/npm/dw/@nechao/dsh-mcp-apps.svg?style=flat-square)](https://www.npmjs.com/package/@nechao/dsh-mcp-apps)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-blue.svg?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18.3-61dafb.svg?style=flat-square&logo=react)](https://react.dev/)
[![Cordis](https://img.shields.io/badge/Cordis-v4.0-7952b3.svg?style=flat-square)](https://cordis.moe/)
[![CI](https://github.com/niechao136/dsh-mcp-apps/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/niechao136/dsh-mcp-apps/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square)](https://opensource.org/licenses/MIT)

**DeepSeek Harness MCP Apps plugin — renders [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) (SEP-1865) as sandboxed interactive iframes in [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) web chat, with a built-in MCP Servers UI, Elicitation, Tasks, and OAuth.**

![Rendered MCP App in DSH web chat](docs/screenshots/hero-mcp-app.png)
*Fixture MCP App rendered inline in DSH chat (**Refresh** requires `allowAppToolCalls` enabled).*

[Quickstart](#quickstart) · [Try Demo](#try-the-demo-server) · [Comparison](#comparison) · [Configuration & Recipes](docs/configuration.md) · [Security Model](docs/security.md) · [Compatibility](docs/dsh-compatibility.md) · [Troubleshooting](#troubleshooting)

---

## Features

- **Interactive MCP Apps (`ui://`)**: Renders tools declaring `_meta.ui.resourceUri` ([MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview), SEP-1865) as sandboxed iframes with auto-generated CSP and an `Interactive App` badge. In DSH `0.4.0-rc.1` each successful App result is also a Turn-level artifact entry and can be opened in the host's right sidebar; process-row folding no longer hides it.
- **MCP Skills & server instructions**: Auto-discovers the `io.modelcontextprotocol/skills` extension (SEP-2640) from connected servers as read-only DSH skills (latched to each connection), and injects each server's `initialize` instructions as an attributed system-prompt section. See [Fork enhancements](docs/configuration.md#fork-enhancements-mcp-skills-instructions-and-app-artifacts).
- **Built-in MCP Servers UI**: Add, probe, edit, hot-reload, and inspect remote MCP servers directly from **Plugins → MCP Servers** (or **Plugins → `@nechao/dsh-mcp-apps`**) without restarting DSH.
- **App actions (`tools/call` & `ui/message`)**: Gated per server via `allowAppToolCalls` (default `'deny'`) and `allowAppMessages` (default `'approve'`, with provenance stamping and rate limits).
- **MCP Elicitation (`form` + `url`)**: Supports [MCP Elicitation (`2025-11-25`)](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation) prompts in a host-wide overlay (`shell.overlay`) plus automatic single retry on `-32042` (`UrlElicitationRequired`).
- **Opt-in MCP Tasks**: Supports [MCP Tasks (`2025-11-25`)](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks) (`enableTasks: true`) with live status and a per-task **Cancel** action.
- **Native OAuth**: Browser PKCE + DCR ([MCP Authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)) and machine-to-machine [OAuth Client Credentials](https://modelcontextprotocol.io/extensions/auth/oauth-client-credentials) (`io.modelcontextprotocol/oauth-client-credentials`, `client_secret_basic`).
- **Headless-safe**: Registers host-side MCP tools on `tui`/`headless` profiles too (no hard `webServer` requirement).

## Comparison

| Capability | `@nechao/dsh-mcp-apps` (this fork) | `@deepseek-ai/dsh-mcp-client` |
| :--- | :---: | :---: |
| Interactive MCP Apps (`ui://` SEP-1865) | Yes | No |
| Built-in MCP Servers UI (hot-reload) | Yes | No |
| Native OAuth (PKCE + DCR + M2M) | Yes | No |
| MCP Elicitation (`form` + `url` + `-32042`) | Yes | No |
| MCP Tasks (`enableTasks` + cancel) | Yes | No |
| Per-server app action gating | Yes | N/A |
| Headless / `tui` profile safe | Yes | Yes |
| MCP skills auto-import (SEP-2640) | Yes | No |
| Turn-level App artifacts + right-sidebar view | Yes | No |
| Targets DSH `^0.4.0-rc.1` | Yes | Yes |

Compared against `@deepseek-ai/dsh-mcp-client` `0.4.0-rc.1`.

## Requirements

- Node.js `^24.22.3 || >=26.13.1` (the engine DSH `0.4.0-rc.1` requires) and Cordis `>= 4.3.0`
- DSH matching `^0.4.0-rc.1` (`>=0.4.0-rc.1 <0.5.0`) for this fork — web profile required for iframe UI. See [docs/dsh-compatibility.md](docs/dsh-compatibility.md).

| `@nechao/dsh-mcp-apps` | Requires DSH |
| :--- | :--- |
| `0.4.3+` (this fork) | `^0.4.0-rc.1` (`>=0.4.0-rc.1 <0.5.0`) |
| `0.2.5` – `0.4.2` (this fork) | `^0.2.2-rc.5` (`>=0.2.2-rc.5 <0.3.0`) |
| Upstream `dsh-mcp-apps` `0.2.2` – `0.2.4` | `^0.1.7-rc.2` (`>=0.1.7-rc.2 <0.2.0`) |
| Upstream `dsh-mcp-apps` `<= 0.2.1` | `0.1.5-rc.x` |

---

## Quickstart

### 1. Install this fork


> **Package name:** this fork is published as **`@nechao/dsh-mcp-apps`**. The unscoped npm package `dsh-mcp-apps` is the upstream project. Install one or the other, never both: both declare the same Cordis plugin id `mcp-apps` and register the same `/api/mcp-apps/*` routes.

**From npmjs (recommended):**

```bash
pnpm dlx @deepseek-ai/dsh@0.4.0-rc.1 plugin --profile web add @nechao/dsh-mcp-apps
```

Then restart the `web` profile (`pnpm dlx @deepseek-ai/dsh@0.4.0-rc.1 web`). Verify that **Plugins → `@nechao/dsh-mcp-apps`** contains the built-in **MCP Servers** page.

**From a downloaded release tarball (offline / pinned):**

```bash
pnpm dlx @deepseek-ai/dsh@0.4.0-rc.1 plugin --profile web add ./nechao-dsh-mcp-apps-0.4.3.tgz
```

The exact tarball name is shown on the GitHub Release; replace the version with the file you downloaded.

**In the DSH UI:** open **Plugins** → **+ Add plugin**, enter `@nechao/dsh-mcp-apps` (Official npm registry), and click **Install**:

![Plugins nav](docs/screenshots/dsh-plugins-nav.png)

![Add plugin dialog](docs/screenshots/dsh-add-plugin-dialog.png)

`@nechao/dsh-mcp-apps` is a self-activating DSH bundle (`id: mcp-apps`) — no manual `insert:` entry needed.

### 2. Add an MCP server

**Via the DSH UI (recommended for remote servers):**

1. Open **Plugins → MCP Servers** (or **Plugins → `@nechao/dsh-mcp-apps`**).
2. Click **Add server** and paste your remote MCP endpoint URL (`streamable-http` or `sse`).
3. DSH auto-probes the transport and auth mode (`None`, `Header`, `OAuth`, or `M2M`), saves to `~/.dsh/mcp-apps/servers.json`, and connects immediately — no restart needed.

**Via YAML (for local `stdio` servers or elevated policies):**

Add a bare patch targeting `id: mcp-apps` in `~/.dsh/profiles/web/cordis.patch.yml` (no `insert:`):

```yaml
- id: mcp-apps
  config:
    servers:
      my-server:
        transport: streamable-http
        url: 'https://your-mcp-server.example.com/mcp'
```

See [docs/configuration.md](docs/configuration.md) for `stdio`, `${VAR}` secrets (`allowedVars`), OAuth PKCE / `client_credentials`, Elicitation, Tasks, and the full Configuration Reference.

### 3. Run & verify

If you added servers via YAML, restart DSH (`pnpm dlx @deepseek-ai/dsh@0.4.0-rc.1 web`). Then call a tool whose definition declares `_meta.ui.resourceUri` (`ui://...`) — it renders inline with an **Interactive App** badge.

| Elicitation overlay (`form` / `url`) | Server status, tasks & OAuth |
| :---: | :---: |
| ![Elicitation overlay](docs/screenshots/elicitation-overlay.png) | ![Server status and active task](docs/screenshots/plugins-status-tasks.png) |

### Try the demo server

A hosted demo exercises all three 0.3.0 features without you writing a server: OAuth `client_credentials`, form + URL + out-of-band (-32042) elicitation, and task-augmented calls with live status and cancellation.

1. **Plugins → MCP Servers → Add server** and paste `https://dsh-demo-all-in-one.keita-atticot.workers.dev/mcp`.
2. DSH probes it as **M2M**; enter client id `demo-client` and secret `demo-secret`.
3. Call these tools from the agent:

| Tool | What it demonstrates |
| --- | --- |
| `demo_form_elicit` | Form overlay with string, email, integer, boolean, `oneOf`, `anyOf`, date and date-time fields |
| `demo_url_elicit` | In-band URL overlay; the served `/connect` page closes it |
| `demo_oob_auth` | Server responds `-32042` (URL elicitation required); authorize, then retry |
| `reset_oob_auth` | Makes `demo_oob_auth` fail with `-32042` again |
| `demo_long_task` | Task-augmented call with live `statusMessage` and a working **Cancel** |
| `demo_optional_task` | `taskSupport: optional` routing — a task when the host augments the call |
| `expire_token` | Revokes the token (every token on the local server; only the caller's on the hosted one); the next call gets `401` and DSH re-fetches one |

It is a **public demo**: the authorization server is a mock (fixed client id/secret, 300 s tokens, unauthenticated `/connect`), so do not put anything private behind it. The hosted server has no `POST /admin/revoke-tokens` (the local one does); use `expire_token` to see a revoked token. Run your own instead: `node scripts/demo-all-in-one-server.mjs` serves the same server on `127.0.0.1:4321`, or deploy [deploy/cloudflare-demo](deploy/cloudflare-demo) to your own Cloudflare account (`npx wrangler dev` locally, `npx wrangler deploy` to host).

---

## How it works

```mermaid
flowchart LR
  chat["DSH Web Chat<br/>(McpAppToolView)"] <-->|"postMessage<br/>AppBridge"| iframe["Sandboxed iframe<br/>(ui:// MCP App)"]
  chat <-->|"RPC + resource fetch<br/>(/api/mcp-apps/*)"| host["dsh-mcp-apps Host<br/>(ServerPool / Brokers)"]
  ui["Elicitation Overlay<br/>& MCP Servers UI"] <-->|"RPC + poll"| host
  host <-->|"stdio / HTTP / OAuth<br/>Elicitation / Tasks"| mcp["MCP Servers"]
```

For full internals (CSP synthesis, handshake buffering, tool fingerprinting, anti-collapse), see [docs/how-it-works.md](docs/how-it-works.md).

## Documentation

- **[Configuration & How-To Recipes](docs/configuration.md)** — UI vs YAML comparison, `stdio`, OAuth PKCE & `client_credentials`, Elicitation, Tasks, full Configuration Reference, and migrating from `<= 0.2.2`.
- **[Security Model](docs/security.md)** — Reverse tool calls, `ui/message` provenance & bounds, Elicitation validation, MCP Tasks limits, and UI `servers.json` boundaries.
- **[DSH Compatibility](docs/dsh-compatibility.md)** — Peer ranges, host service contracts, and slot requirements.
- **[How It Works](docs/how-it-works.md)** — Architecture and runtime internals.

## Troubleshooting

- **Tools show up twice**: Do not register the same MCP server in both `@deepseek-ai/dsh-mcp-client` and `dsh-mcp-apps`.
- **`${VAR}` isn't expanding**: `DSH_*`, secret-shaped names (`KEY`/`PASSWORD`/`SECRET`/`TOKEN`), and agent sockets are blocked unless listed in that server's `allowedVars` (YAML only).
- **App button does nothing**: `allowAppToolCalls` defaults to `'deny'`. Set `'approve'` (requires an active agent turn) or `'allow'` (YAML only).
- **Remote connection rejected**: Plain `http://` is loopback-only (`localhost`, `127.0.0.1`, `::1`); use `https://` elsewhere.
- **Duplicate plugin crash on load**: Remove any legacy `- insert:` block for `dsh-mcp-apps` (see [Migrating from 0.2.2 or Earlier](docs/configuration.md#migrating-from-022-or-earlier)) and verify with `pnpm dlx @deepseek-ai/dsh@0.2.1-rc.5 --profile web --dump-config`.
- **Peer incompatibility error**: `0.4.3+` requires DSH `^0.4.0-rc.1`; match your plugin and DSH versions using the table above.
- **OAuth popup fails**: sign-in completes against a loopback listener on this machine by default, so it only works from a browser on the DSH host; set `externalUrl` in YAML when using DSH from another device, and keep it reachable by that browser. PKCE verifiers expire after 10 minutes. Clear `~/.dsh/mcp-apps/oauth/<server>.json` if the callback address changed.

## Development & Testing

```bash
pnpm install
pnpm typecheck
pnpm build
pnpm test
```

`./client` is a loader-only browser bundle (no exported TypeScript declarations). See [CONTRIBUTING.md](CONTRIBUTING.md) for the release process.

## License

MIT © [katticot](https://github.com/katticot)
