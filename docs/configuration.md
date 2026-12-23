# Configuration & How-To Recipes

`@niechao136/dsh-mcp-apps` supports two ways to configure MCP servers:

1. **In the DSH UI** (**Plugins → MCP Servers** or **Plugins → `@niechao136/dsh-mcp-apps`**): adds remote `streamable-http` / `sse` servers with automatic endpoint probing and live hot-reload (no DSH restart). Saved to `~/.dsh/mcp-apps/servers.json` (max 25 servers).
2. **In YAML** (`~/.dsh/profiles/web/cordis.patch.yml`): full configuration, required for local `stdio` servers and elevated permissions.

## UI vs YAML Capabilities

| Feature | Plugins → MCP Servers UI | `cordis.patch.yml` (YAML) |
| :--- | :--- | :--- |
| Remote `streamable-http` / `sse` | Yes (auto-probed, hot-reload) | Yes |
| Local `stdio` subprocess | No | Yes |
| OAuth (`authorization_code` DCR/static & `client_credentials`) | Yes | Yes |
| Custom headers | Yes (stored literally, masked on read) | Yes (`${VAR}` expansion + `allowedVars`) |
| `allowAppToolCalls` | `'deny'` or `'approve'` | `'deny'`, `'approve'`, or `'allow'` |
| `allowAppMessages` | Capped at `'approve'` (never `'allow'`) | `'deny'`, `'approve'`, or `'allow'` |
| `elicitation` | Capped at `'form'` (never `'url'`/`'all'`) | `'deny'`, `'form'`, `'url'`, or `'all'` |
| `enableTasks` | Yes | Yes |
| `allowedPermissions` (iframe) | Fixed at `[]` | Configurable |
| `externalUrl` | Configured in YAML (shared) | Yes |

For why UI-managed configs enforce these boundaries on both write and read, see [Security Model](security.md#ui-managed-server-boundaries).

---

## YAML Basics

`@niechao136/dsh-mcp-apps` ships as a DSH bundle that automatically inserts an `id: mcp-apps` row with `servers: {}`. To configure servers in YAML, add a bare top-level patch entry (no `insert:`) in your profile's `cordis.patch.yml`:

```yaml
- id: mcp-apps
  config:
    servers:
      my-server:
        transport: streamable-http
        url: 'https://your-mcp-server.example.com/mcp'
```

> **Note:** A patch replaces the targeted row's whole `config` (it does not merge), so restate every YAML key you want (`defaultTimeoutMs`, `externalUrl`, and all YAML servers). UI-managed servers in `~/.dsh/mcp-apps/servers.json` are merged separately at runtime.

---

## How-To Recipes

Each recipe below is either a **full patch** (`- id: mcp-apps`) or a **server fragment** nested under `config.servers:`.

### Local `stdio` server with `${VAR}` secrets (server fragment)

```yaml
      local-tool:
        transport: stdio
        command: go
        args: ['run', 'main.go']
        cwd: '/path/to/mcp-server'
        env:
          DB_PASSWORD: '${DB_PASSWORD}'
        allowedVars: [DB_PASSWORD]          # secret-shaped names are blocked unless allow-listed
        elicitation: deny                   # required if you want toolCallTimeoutMs < 300000 ms to apply to tool calls
        toolCallTimeoutMs: 45000
        allowAppToolCalls: approve
```

- `env` applies to `stdio` servers; `headers` applies to remote (`streamable-http` / `sse`) servers.
- `DSH_*`, secret-shaped names (`KEY`/`PASSWORD`/`SECRET`/`TOKEN`), `SSH_AUTH_SOCK`, and `GPG_AGENT_INFO` expand to `""` unless listed in `allowedVars`.

### HTTPS server with a bearer header (server fragment)

```yaml
      remote-analytics:
        transport: streamable-http
        url: 'https://mcp.example.com/mcp'
        headers:
          Authorization: 'Bearer ${MCP_TOKEN}'
        allowedVars: [MCP_TOKEN]
        reconnectOptions:
          maxRetries: 10
```

Plain `http://` is only allowed on loopback hosts (`localhost`, `127.0.0.1`, `::1`); all other remote endpoints must use `https://`.

### Remote OAuth — browser PKCE (full patch)

Browser sign-in completes against a host-owned loopback listener (`127.0.0.1:53682`, ephemeral port fallback) by default. Set top-level `externalUrl` when the browser runs on another machine — it is never inferred from inbound `Host` headers, and it is what DSH uses to construct the OAuth `redirect_uri`:

```yaml
- id: mcp-apps
  config:
    externalUrl: 'http://localhost:5140'    # adjust to match how your browser reaches DSH
    servers:
      # Dynamic Client Registration (RFC 7591) + PKCE
      my-native-oauth-server:
        transport: streamable-http
        url: 'https://your-mcp-server.example.com/mcp'
        oauth: true

      # Static OAuth client (providing `clientId` selects static registration)
      my-static-oauth-server:
        transport: streamable-http
        url: 'https://your-mcp-server.example.com/mcp'
        allowedVars: [OAUTH_CLIENT_SECRET]  # required so ${OAUTH_CLIENT_SECRET} expands
        oauth:
          clientId: 'my-client-id'          # literal (not ${VAR}-expanded)
          clientSecret: '${OAUTH_CLIENT_SECRET}'
          scopes: [read, write]
```

Tokens and DCR client records are stored per server in `~/.dsh/mcp-apps/oauth/<server-name>.json` (`0600`/`0700`).

### Remote OAuth — machine-to-machine `client_credentials` (server fragment)

Supports the `client_secret_basic` flow of the Stable [OAuth Client Credentials](https://modelcontextprotocol.io/extensions/auth/oauth-client-credentials) extension (`io.modelcontextprotocol/oauth-client-credentials`) — no browser, no `externalUrl`, no callback (JWT bearer assertions are not yet supported):

```yaml
      my-m2m-server:
        transport: streamable-http
        url: 'https://your-mcp-server.example.com/mcp'
        allowedVars: [M2M_CLIENT_SECRET]
        oauth:
          grantType: client_credentials
          clientId: 'my-client-id'
          clientSecret: '${M2M_CLIENT_SECRET}'
          scopes: [reporting]
```

Both `clientId` and `clientSecret` are required; an empty expanded `clientSecret` counts as missing.

### MCP Elicitation & MCP Tasks (server fragment)

```yaml
      workflow-server:
        transport: streamable-http
        url: 'https://workflows.example.com/mcp'
        elicitation: all                    # 'deny' | 'form' (default) | 'url' | 'all'
        enableTasks: true                   # opt in to SDK experimental task-augmented tools/call
```

### App reverse tool calls & form submissions (server fragment)

```yaml
      dashboard-server:
        transport: streamable-http
        url: 'https://dashboard.example.com/mcp'
        allowAppToolCalls: approve          # 'deny' (default) | 'approve' | 'allow'
        allowAppMessages: approve           # 'deny' | 'approve' (default) | 'allow'
```

---

## Configuration Reference

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `servers` | `Record<string, ServerConfig>` | `{}` | Map of server identifiers to transport configs. Names cannot contain `__` or end with `_`. |
| `defaultTimeoutMs` | `number` | `30000` | Fallback timeout in ms (`>= 1`). Unless `elicitation: 'deny'` and `enableTasks: false`, tool calls get at least `300000` ms (5 min); the shorter timeout still applies to `tasks/cancel` and resource reads. |
| `externalUrl` | `string` | — | Externally reachable DSH base URL (`http(s)://...`) used for the OAuth `authorization_code` `redirect_uri` when the browser runs on another machine; without it a host-owned loopback listener (`127.0.0.1:53682`, ephemeral fallback) supplies the callback. Never needed for `grantType: client_credentials`. |
| `servers.<id>.transport` | `'stdio' \| 'sse' \| 'streamable-http'` | *(Required)* | MCP transport (`sse` kept for older servers). |
| `servers.<id>.command` | `string` | — | Executable binary path (`stdio`). |
| `servers.<id>.args` | `string[]` | `[]` | Command arguments (`stdio`). |
| `servers.<id>.cwd` | `string` | — | Working directory (`stdio`). |
| `servers.<id>.env` | `Record<string, string>` | `{}` | Subprocess env vars (`stdio`), with `${VAR}` / `${VAR:-default}` expansion. |
| `servers.<id>.url` | `string` | — | Remote endpoint URL (`sse`, `streamable-http`). `http://` is loopback-only. |
| `servers.<id>.headers` | `Record<string, string>` | `{}` | Custom HTTP headers (`sse`, `streamable-http`), with `${VAR}` expansion in YAML. |
| `servers.<id>.toolCallTimeoutMs` | `number` | `30000` | Per-server timeout in ms (`>= 1`). Tool calls get `max(timeout, 300000)` unless `elicitation: 'deny'` and `enableTasks: false`; `tasks/cancel` and resource reads always use this timeout. |
| `servers.<id>.reconnectOptions` | `{ maxRetries?, initialDelayMs?, maxDelayMs?, backoffFactor? }` | `{5, 1000, 30000, 1.5}` | Exponential-backoff reconnect tuning (`stdio` and remote). |
| `servers.<id>.allowAppToolCalls` | `'deny' \| 'approve' \| 'allow' \| boolean` | `'deny'` | Reverse tool-call policy (`true` = `'allow'`, `false` = `'deny'`). See [Security](security.md#reverse-tool-call-security-model). |
| `servers.<id>.allowAppMessages` | `'deny' \| 'approve' \| 'allow' \| boolean` | `'approve'` | `ui/message` policy (`true` = `'allow'`, `false` = `'deny'`). See [Security](security.md#app-message-uimessage-security-model). |
| `servers.<id>.elicitation` | `'deny' \| 'form' \| 'url' \| 'all'` | `'form'` | Allowed [MCP Elicitation (`2025-11-25`)](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation) modes. See [Security](security.md#elicitation-security-model). |
| `servers.<id>.enableTasks` | `boolean` | `false` | Opt in to the SDK's experimental tasks API (`2025-11-25` tasks utility). See [Security](security.md#mcp-tasks-experimental-opt-in). |
| `servers.<id>.allowedPermissions` | `string[]` | `[]` | Allowlist for `camera`, `microphone`, and `geolocation` iframe permissions. |
| `servers.<id>.allowedVars` | `string[]` | `[]` | Blocked env var names (`DSH_*`, secret-shaped, agent sockets) this server may expand in YAML `env`, `headers`, or `oauth.clientSecret`. |
| `servers.<id>.maxMessageBytes` | `number` | `16777216` | Max incoming message size in bytes (`>= 1`, default 16 MB). |
| `servers.<id>.oauth` | `true \| { grantType?, clientId?, clientSecret?, scopes?: string[] }` | — | Native OAuth (`sse`, `streamable-http`). `true` = DCR + PKCE; object with `clientId` = static client; `grantType: 'client_credentials'` = M2M (`client_secret_basic`). `clientSecret` supports `${VAR}` expansion. |

`${VAR}` / `${VAR:-default}` expansion applies to YAML `env`, `headers`, and `oauth.clientSecret` — not `url`, `args`, `cwd`, or `oauth.clientId`. `$$` escapes a literal `$`. Nested defaults (e.g. `${A:-${B}}`) are not expanded recursively.

---

## Migrating from 0.2.2 or Earlier

Before `0.2.3`, `dsh-mcp-apps` was not a self-activating bundle, so configs used an `- insert:` block:

```yaml
# Old (<= 0.2.2) — remove this block:
- insert:
    - id: my-mcp-apps
      name: dsh-mcp-apps
      config: ...
```

Because `0.2.3+` automatically inserts `id: mcp-apps`, keeping an old `- insert:` creates a duplicate plugin instance and crashes on load (`exact Fetch route "..." is already registered`):

1. Delete the old `- insert:` block for `dsh-mcp-apps` from `cordis.patch.yml`.
2. Replace it with a bare `- id: mcp-apps` patch (or add remote servers via **Plugins → MCP Servers**).
3. Verify exactly one `dsh-mcp-apps` row is composed:
   ```bash
   pnpm dlx @deepseek-ai/dsh@0.2.1-rc.5 --profile web --dump-config
   ```


---

## Fork enhancements: MCP skills, instructions, and App artifacts

Target baseline: DSH `0.2.2-rc.5`.

### MCP skills auto-import (SEP-2640)

A connected server that advertises `capabilities.extensions["io.modelcontextprotocol/skills"]` is exposed as a DSH skill provider named `mcp-apps:<serverName>`. Candidates use source `mcp`, rank `700` (lower-priority than local sources; local skills with the same name win), an invocation policy allowing model and user invocation, and an opaque resource base. Only protocol calls are used: `skills/list` (all pages; cursor cycles/duplicates reject the whole catalog), `skills/get`, `resources/read`, and `resources/directory/read` for `dynamic` skill resources. Skill bodies are never written to disk or injected into every prompt; they load when the skill is invoked. The catalog and provider belong to one connection generation and are dropped on reconnect/disable/remove/unload. Servers without the extension are never queried.

### MCP server instructions

`initialize` instructions are rendered literally (no interpolation) as a `mcp:<serverName>` system-prompt section in `MCP_SERVERS` order, prefixed with `### MCP server: <serverName>` and separated by a blank line. Empty/whitespace instructions produce no section. The attributed text is limited to 32768 UTF-8 bytes. **Difference from the official client:** over-limit instructions are not truncated or injected and do not reject the connection; the server remains usable and the status view reports `Instructions: instructions 超过长度上限` (English: limit exceeded). On disconnect/remove the section is retired (no stale text), and reconnecting uses only the new connection's instructions.

**Do not configure the same MCP server in both `@deepseek-ai/dsh-mcp-client` and `@niechao136/dsh-mcp-apps`.** Both register `mcp:<serverName>`. The plugin does not inspect, copy, or delete another plugin's section, and it cannot reliably verify duplicate configuration; keep one adapter per server. Existing tools/resources/UI are unaffected.

### Turn-level App artifacts and right-sidebar view

Every successful `tool/result` event carrying `_meta.mcpApp` metadata (server, raw tool, UI resource URI) contributes one Turn artifact entry; failed, text-only and non-UI results contribute none. Entries are rebuilt from persisted session events, survive process-row folding in every Work details mode, and are ordered by result sequence.

Addresses have the canonical form `dsh-resource://mcp-app/<encodeURIComponent(sessionId)>/<resultSeq>` and contain no tokens, arguments, titles, results or tool names. Inline card and Turn entry produce the same address for the same result; opening the sidebar transfers ownership of that address to the sidebar tab and leaves an in-place placeholder in the inline card, so at most one interactive bridge is active. Closing the tab releases ownership. Historical or restored tabs resolve the exact event from session history; a missing result, expired App session, removed server or unavailable host capability shows an unavailable message and does not replay tool calls or create tokens.

**Host capability degradation:** when the host lacks `sidebarRight`, `sidebarRightTabs`, `resources`, `remote`, `uiConversation` or the corresponding slots, the plugin logs/records one categorized diagnostic and keeps inline cards working; the sidebar button is hidden. No private DOM structure is used.
