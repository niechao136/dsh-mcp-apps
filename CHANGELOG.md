# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.4.3] - 2026-12-28

- Support DSH `0.4.0-rc.1` (peer range `^0.4.0-rc.1`, Cordis `^4.3.0`, React 19.3 client runtime).
- Update host contract tests for the `HostConnectionService` constructor and its required `connection:authentication` service.
- Parameterize the packaged smoke test DSH version (`DSH_VERSION`, default `0.4.0-rc.1`); verified install, tool advertisement, iframe render, reverse tool call, and restart against `0.4.0-rc.1`.
- Require Node.js `^24.22.3 || >=26.13.1`, matching DSH `0.4.0-rc.1`.

## [0.4.2] - 2026-12-23

### Changed

- **Correct npm scope:** the publishing account is npm user `nechao`, so the package is published as `@nechao/dsh-mcp-apps` (0.4.1 used the GitHub handle scope and never reached npm). README installation commands, docs, bundle id, CI/smoke scripts, and the Release workflow now use `@nechao/dsh-mcp-apps`; the README tarball example uses `nechao-dsh-mcp-apps-0.4.2.tgz`.
- Release CI can authenticate a first publish with an `NPM_TOKEN` environment secret; the normal OIDC trusted-publishing path remains the default when the secret is absent.

## [0.4.1] - 2026-12-23

### Changed

- **Scoped package rename:** published as a scoped package (renamed to `@nechao/dsh-mcp-apps` in 0.4.2 per the actual npm account) so the fork does not collide with upstream `dsh-mcp-apps` on npmjs. The Cordis plugin id remains `mcp-apps` and the bundle patch now targets `@nechao/dsh-mcp-apps`.
- **README install instructions:** both READMEs now document installing this fork from npm (`dsh@0.2.2-rc.5 plugin --profile web add @nechao/dsh-mcp-apps`), from the GitHub Release tarball, and through the DSH UI. Release/CI tarball paths now discover the scoped `pnpm pack` filename.

### Fixed

- Omit unresolved MCP App titles from presentation metadata so DSH's lossless JSON check accepts every result.
- Activate the optional sidebar integration with its actual scoped dependencies (`remote.session`, `slots`), read host-provided `useTabInfo`/`useResource` props, and rely on standard `sessionId` props.
- Pair a sidebar App's tool input with its persisted `tool/call` in the same history page.
- Smoke harness follows Turn-level App artifacts and DSH 0.2.2's settled-Turn approval constraint; all `allow`, `deny`, and `approve` runs pass locally.

## [0.4.0] - 2026-12-22

### Added

- **MCP skills auto-import (SEP-2640).** Servers advertising `io.modelcontextprotocol/skills` contribute their catalog through a per-connection DSH skill provider (source `mcp`, rank `700`, local skills keep priority). Discovery uses `skills/list` full paging, `skills/get` refresh, `resources/read` plus sha256 size/digest verification, and `resources/directory/read` for `dynamic` resource lists. Providers and catalogs are dropped with the connection.
- **MCP server instructions.** `initialize` instructions are injected as an attributed `mcp:<serverName>` system-prompt section (`MCP_SERVERS` order, literal text, max 32768 UTF-8 bytes). Over-limit instructions are not truncated or injected; the connection stays usable and a categorized diagnostic is shown. Disconnecting/removing retires the section.
- **Turn-level MCP App artifacts and right-sidebar tabs.** Successful App results in `tool/result` events become turn artifacts (rebuilt from persisted events, independent of process folding), and open in the host's own right sidebar via the canonical `dsh-resource://mcp-app/<sessionId>/<resultSeq>` address. One active bridge per result; inline cards show a placeholder while sidebar-owned.
- **Categorized diagnostics.** Server status/tool drawer shows imported skill count and concise skill/instructions errors without leaking bodies, arguments, results or tokens.

### Changed

- **FORCED-REVEAL REMOVED.** The client no longer dispatches `beforematch` or forces enclosing Turn process rows open. The regression tests now assert the host disclosure is left untouched and that visibility comes from Turn artifacts.
- **DSH baseline moved to `0.2.2-rc.5`.** Peer/dev ranges updated; `@modelcontextprotocol/core` supplies the official skills extension constants and schemas.

### Notes

- **Do not configure the same server in both `dsh-mcp-client` and `dsh-mcp-apps`.** Both publish `mcp:<serverName>` instruction sections and neither relies on host merge/override deduplication. Keep one adapter per server.

### Changed

- **The hosted demo's access tokens are stateless.** `/token` issues HMAC-signed tokens (`TOKEN_SECRET`) and stores nothing, so one visitor can no longer exhaust a shared token store; only a revoked token is recorded, in its own Durable Object, until it would have expired.

### Fixed

- **The hosted demo no longer lets one visitor log everyone out.** The hosted server drops `POST /admin/revoke-tokens` (its credentials are public), and the `expire_token` tool revokes only the calling token instead of every token. Client credentials are compared in constant time.
- **Hosted demo sessions survive Durable Object eviction.** The stored `initialize` request is replayed into the rebuilt transport; before, the next call after an idle gap failed with `Server not initialized`.
- **Hosted demo tasks run at their own pace.** Each task advances only when its step is due (before, every alarm advanced every task), a session runs at most 5 tasks and holds at most 50, and a step is at least 250 ms.
- **The hosted demo cleans up after itself and follows the session rules.** Unknown session ids write no storage (`/mcp` returns `404` / `-32001`, `/connect/complete` returns `404`), the server always assigns the session id, a concurrent second `initialize` is refused, idle sessions are deleted after 30 minutes and their transport closed, task `ttl` is enforced, request bodies are really capped at 1 MiB (`413`, chunked included), and a non-object JSON body on `/connect/complete` is a `400`.
- **The hosted demo bounds what one visitor can store or hold open.** An `initialize` over 8 KiB is refused (`413`) and only the fields the replay needs are stored; an optional, approximate rate limit (`RATE_LIMITER`, 30 per minute each for `/token`, for opening a session and for `/connect/complete`, per IPv4 address or IPv6 /56); a session lasts at most two hours, also for a request that arrives before its expiry alarm; the task cap is reserved atomically and only by calls that will create a task, a slot is held until the task's progress is recorded and freed at once when the transport refuses the request, a long task's `ttl` outlasts its run, tasks past their `ttl` do not count, a cancelled task frees its slot at once, and a batch refused at the cap is answered for every request.
- **`notified` on `/connect/complete` is true only when the notification was actually sent** on an open `GET` stream. The `/connect` page refuses to be framed.

## [0.3.1] - 2026-11-29

Follow-up to the 0.3.0 review — the connectors UI no longer offers actions the host refuses, and stored headers are visible and removable while an OAuth mode is selected — plus a hostable version of the all-in-one demo server.

### Added

- **Per-header removal while an OAuth mode is selected.** A connector can carry both custom headers and OAuth (YAML import allows it), and the dialog now lists those stored headers with a `Remove`/`Keep` control. Removing one drops only that header on save; keeping it re-sends the masked value through `preserveHeaderKeys`. Previously the choice was all-or-nothing: keep every header, or switch to `none` and lose OAuth with it.
- **The all-in-one demo server can be hosted.** `deploy/cloudflare-demo` ports the bundled demo to Cloudflare Workers (a Durable Object per MCP session, an auth Durable Object for tokens, and a storage-backed task store driven by alarms), so the OAuth `client_credentials` flow, form/URL/out-of-band (`-32042`) elicitation, and task status/cancel can be tried without running anything locally. The README documents the hosted endpoint, its public-demo caveat, and both local and self-hosted options; the local demo server, its smoke test, and the screenshot capture script are now tracked.

### Changed

- **`Remove` is suppressed for a connector that still has a `cordis.patch.yml` entry**, including after import. `servers/status` reports `yamlDefined`, and the menu shows a "Remove (YAML entry first)" item that keeps the usual keyboard navigation but explains the blocker instead of removing: it opens a dialog stating the YAML entry must be deleted and disables its confirm button. Ordinary UI-managed servers behave as before.

### Fixed

- **The test suite no longer collects stale in-repo worktree copies.** `.claude/worktrees/**` held a second copy of this suite, so ~18 spec files ran twice and the reported test count was inflated; `vitest.config.ts` now excludes it.

**Known limitations:** unchanged from 0.3.0.

## [0.3.0] - 2026-11-29

Adds an **MCP Servers** management interface: remote connectors can be added, edited, and removed from DSH without editing `cordis.patch.yml`, and browser OAuth no longer requires `externalUrl`.

### Added

- **MCP Servers UI: add, edit, and remove remote connectors from DSH.** A connector table (search, connection-status filter, per-row actions menu, delete confirmation) renders in `plugins.bundle.config` on this plugin's own page and in a new top-level **MCP Servers** tab (`plugins.tab`, with `dsh-mcp-apps` attribution). Server status, retry, OAuth Connect/Disconnect, per-connector settings, and the tool list are reached from the same row.
- **Add custom connector with probe-based detection.** A two-step dialog takes a name and URL, then probes the endpoint (`mcp-apps/servers/probe`): an SSRF-guarded `initialize` over streamable HTTP with an SSE `GET` fallback and a 5s timeout, resolving both transport and auth requirement. Servers needing no auth save directly, as do OAuth dynamic-registration servers on a host with `externalUrl` configured; anything else opens a configure step, which is also where a host without `externalUrl` is told that browser sign-in must happen on this machine.
- **Five authentication modes in the UI.** None; bearer token or custom headers (secret values masked and preserved across edits through `preserveHeaderKeys`); OAuth dynamic client registration; OAuth static client; and OAuth `client_credentials` (M2M), whose secret is kept only while the URL origin is unchanged.
- **UI-managed servers persist to `$DSH_HOME/mcp-apps/servers.json`.** Entries merge with `cordis.patch.yml` servers at startup, capped at 25, with slug-validated names and reserved-name rejection. `mcp-apps/servers/config` returns them masked: header and client secrets never leave the host, only their key names.
- **Connector changes apply live.** `servers/upsert` and `servers/remove` start, stop, and re-register a server's connection in the running host, so adding, editing, or removing a connector needs no DSH restart or config reload.
- **Per-connector settings, editable in the dialog.** App tool calls (`deny`/`approve`), app messages to the agent (`deny`/`approve`), server questions (`deny`/`form`), reconnect attempts, and `enableTasks` are stored and clamped on read; privileged values are rejected on write. A stored `maxMessageBytes` is preserved and clamped but has no dialog control.
- **YAML import: move eligible servers into the UI store.** `servers/import-yaml` migrates a `cordis.patch.yml` server that uses no privileged setting. Ineligible servers stay listed as **YAML (advanced)** with the reason (stdio, `allowedVars`, `allowedPermissions`, `allow`-level app policies, URL elicitation, `${VAR}` references, or a URL the SSRF guard refuses).
- **Removal is refused while a `cordis.patch.yml` entry still exists.** Import does not delete the YAML definition, so deleting only the UI copy would resurrect the server as a YAML server on the next start; `servers/remove` reports that the YAML entry must go first. Servers with no YAML entry are removed live.
- **Browser OAuth without `externalUrl`.** A host-owned loopback listener (`src/transports/oauth-loopback.ts`) binds `127.0.0.1:53682` — falling back to an ephemeral port — and supplies the `redirect_uri` when `externalUrl` is unset. The authorization provider resolves that base lazily, so a provider created before the listener starts still works, and a stored registration for a different callback address is re-registered.
- **Namespace-grouped tools drawer.** Tool lists group by dotted prefix (`spark.get_kpis` → `spark`) or shared underscore prefix (`powerhive_dashboard`, `powerhive_map` → `powerhive`), each collapsible, with a filter box.
- **Host-theme-aware chrome.** Menu popovers and dialogs sample the host's computed text colour and pick between a light and a dark surface pair instead of hardcoding light values, so the connectors UI stays readable in dark mode. OAuth popups open with `noopener,noreferrer`, so a hostile authorize page cannot reach `window.opener`.

### Changed

- **Server status moved from the read-only detail section to the management UI.** The previous `plugins.detail.section` section is replaced by `plugins.bundle.config` plus the `plugins.tab` entry; the same server actions are now reachable there.
- **`externalUrl` is optional for browser OAuth.** It still wins when configured — use it when DSH is served on a fixed public address — but the loopback listener covers the default local case. Because `127.0.0.1` resolves on the browser's own machine, the Add/Edit dialog now states that remote sign-in needs `externalUrl`, and `servers/config`/`servers/probe` report `hasExternalUrl` from the config rather than assuming it. It remains configurable only in `cordis.patch.yml`, since the callback address is fixed at client registration.

### Security

- **UI-managed servers are clamped to the safer policy set.** `allowAppToolCalls` and `allowAppMessages` top out at `'approve'`, `elicitation` at `'form'`, and `servers/upsert` rejects `allowAppToolCalls: 'allow'`, `allowAppMessages: 'allow'`, URL/all elicitation, `allowedVars`, `allowedPermissions`, stdio transports, and `externalUrl`. Those stay `cordis.patch.yml`-only.
- **The redirect URI is never derived from an inbound request.** The loopback listener binds `127.0.0.1` only and supplies the redirect base itself, preserving the anti-spoofing property `externalUrl` enforced; `state` and PKCE are validated by the callback handler.
- **Connector URLs are SSRF-checked at save, probe, and import.** `http://` is accepted on loopback only, URLs with embedded credentials are rejected, cloud-metadata hostnames are blocked, and resolved IPs are checked against private ranges. Import blocker messages never echo the URL.
- **Editing a server's URL origin clears its credentials.** Stored headers, client secret, and OAuth tokens are dropped when the origin changes; unrelated edits keep masked secrets instead of requiring them to be re-entered.
- **Header values reject control characters.** Header names and values containing CR, LF, or NUL are refused rather than reaching a transport.

### Fixed

- **Masked secrets survive unrelated edits.** Changing a timeout, policy, or reconnect count no longer requires re-entering a masked header or client secret.
- **Reconnect no longer renders light-on-white in dark mode.** Action buttons and popovers inherit host surfaces.

**Known limitations:** The connectors UI is host-local and shares the `/api` trust boundary. It deliberately cannot express `allow`-level app policies, URL elicitation, `allowedVars`, `allowedPermissions`, or stdio servers. UI-managed servers cannot reach private-network hosts at all — the SSRF guard runs per request — so intranet MCP servers must stay in YAML. A connector imported from YAML cannot be removed from the UI until its `cordis.patch.yml` entry is deleted. If port `53682` is occupied, the listener falls back to an ephemeral port, which changes the redirect URI and forces re-registration of the OAuth client. With no `externalUrl`, browser OAuth only completes for a browser on the DSH host. `enableTasks` still uses the SDK's experimental tasks API. `servers.json` stores header values and OAuth client secrets in plaintext, protected by `0700`/`0600` permissions.

## [0.2.7] - 2026-11-29

Adds [MCP Elicitation](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation) (`form` + `url` modes), opt-in [MCP Tasks](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks), and [OAuth Client Credentials](https://modelcontextprotocol.io/extensions/auth/oauth-client-credentials) from [MCP Extensions](https://modelcontextprotocol.io/extensions/overview).

### Added

- **MCP Elicitation: servers can request form input and URL authorization.** Supports form and URL prompts from [MCP Elicitation (`2025-11-25`)](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation) in a host-wide overlay. Pending prompts settle on user action, server completion (`notifications/elicitation/complete`), a 5-minute timeout, disconnect, retry, or plugin unload.
- **MCP Elicitation: per-server policy controls allowed prompt modes.** Set `elicitation` to `'deny'`, `'form'`, `'url'`, or `'all'` (default `'form'`); only allowed modes are advertised in client capabilities, so server-chosen URL prompts require opt-in.
- **MCP Elicitation: tool calls retry once after URL authorization (`-32042`).** Calls returning `UrlElicitationRequired` present the requested URLs in the overlay for user action and retry once after every URL is accepted (both model-facing and reverse app calls). A decline, cancellation, timeout, or disallowed policy returns the original error and cancels sibling prompts.
- **MCP Tasks: opt-in tracking and cancellation for long-running tool calls.** Supports outgoing tool tasks from [MCP Tasks (`2025-11-25`)](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks) via `@modelcontextprotocol/sdk`'s experimental tasks API (declared range `^1.29.0`; lockfile resolves `1.30.0`). Set `enableTasks: true` per server (default `false`) to run `execution.taskSupport: 'required' | 'optional'` tools with live status and a Cancel action in the Plugins UI; calling a `required`-task tool with `enableTasks: false` returns an actionable error.
- **OAuth `client_credentials`: machine-to-machine authentication without a browser.** Supports the `client_secret_basic` flow of the Stable [OAuth Client Credentials](https://modelcontextprotocol.io/extensions/auth/oauth-client-credentials) extension (`io.modelcontextprotocol/oauth-client-credentials`, [MCP Extensions](https://modelcontextprotocol.io/extensions/overview)). Set `oauth.grantType: 'client_credentials'`, `clientId`, and `clientSecret` (`${VAR}` expansion supported) to fetch and persist tokens automatically on `401` without a browser redirect or `externalUrl`; server status shows a `client_credentials` badge.

### Security

- **Elicitation prompts reject unsafe forms and URLs.** Form schemas are validated before rendering. URL prompts allow HTTPS and loopback HTTP only, without embedded credentials.
- **Server-authored prompts and task status resist text spoofing.** Non-whitespace C0 control characters (preserving tab, LF, and CR), C1 controls, bidi controls/isolates, and Unicode tag characters (`U+E0000–U+E007F`) are stripped from display text, and schema property names containing them are rejected.
- **OAuth credentials stay out of connection errors.** HTTP Basic credentials are redacted alongside secrets and tokens. A failed `client_credentials` exchange reports `expired` when a token is stored, or `unauthenticated` when no token is stored.

### Fixed

- **Form input survives overlay refreshes.** Polling previously wiped in-progress typing, and submission could lose its follow-up refresh. Forms retain input for the active request, and stale responses no longer replace newer overlay or server status data.
- **Eligible tool calls get a five-minute minimum timeout.** Tool calls previously hit `toolCallTimeoutMs` while a prompt or task was waiting on user input. Calls on servers allowing elicitation or `enableTasks` now get a five-minute minimum call timeout (remaining time when a prompt appears can be less); cancellation retains the shorter `toolCallTimeoutMs`.
- **Finished tasks stay cleared after cancellation failures.** Tasks could remain visible during URL authorization or reappear after a failed cancellation. Settled tasks clear, and a failed cancellation cannot restore a finished task.
- **Date-time, whitespace, and option-only form inputs validate correctly.** Missing timezone offsets, whitespace parsed as zero, and option-only schemas caused invalid or rejected values. Date-times include an offset, whitespace counts as empty, and option-only fields validate as string enums. Completion IDs also match after trimming whitespace.
- **Keyboard focus reaches URL prompts and multi-select fields.** URL prompts previously lacked dialog focus, and multi-select fields did not receive initial focus. Escape cancels when no response is in flight, and the first checkbox receives focus.

**Known limitations:** Elicitation and tasks share the host-local `/api` trust boundary; no separate host-UI capability token exists yet. `enableTasks` uses the SDK's experimental tasks API, not the full [MCP Tasks](https://modelcontextprotocol.io/extensions/tasks/overview) Beta extension, so incoming task-augmented requests are not accepted. OAuth `client_credentials` supports `client_secret_basic` only; JWT bearer assertions are not supported.

## [0.2.6] - 2026-11-05

### Added

- **`ui/message` form submissions (SEP-1865)**: forms inside rendered MCP Apps now reach the agent. The client bridge registers a `ui/message` handler and declares the `message: { text: {} }` host capability; a new `mcp-apps/messages` endpoint resolves the session's bound agent and delivers validated text as a user-role turn via `agent.followup()` — the same path as typed input. Fixes #11.
- **`allowAppMessages` (per server, default `'approve'`)**: a `'deny' | 'approve' | 'allow'` setting (a plain `boolean` is accepted as legacy shorthand for `'deny'`/`'allow'`) gating form-submission delivery. Under `'approve'`, the first message of each app session asks the human through DSH's approval prompt (server, tool, and an 80-character preview are shown); once granted, further messages from the same session flow without prompting. Every outcome other than `'allowed-once'` fails closed. The approval service is injected whenever any server's effective messages policy is `'approve'`, not only for `allowAppToolCalls: 'approve'` configs.
- **Provenance on delivered messages**: every delivered message carries the source `{ kind: 'mcp-apps', server, tool }` and a visible prefix, `[Submitted via MCP App "<server>" / "<tool>" — app-controlled content, not typed by the user]`, so the model and the transcript reader can tell app-submitted text from typed input (the DSH UI does not yet render unknown source kinds). Server and tool names are sanitized before interpolation — invisible or bidirectional control characters stripped, whitespace collapsed, quotes neutralized, length capped — so a crafted tool name cannot smuggle hidden characters or spoof the marker; the raw names remain in the durable source kind and the host-side delivery log (server, tool, agent, size; never message text or the session token).
- **Content bounds**: text-only delivery (non-text blocks rejected with an explicit error instead of silently dropped), max 32,768 characters and 32 blocks per message, whitespace-only content rejected (matching the human prompt path), and text containing Unicode tag characters (U+E0000–U+E007F) or bidirectional controls (U+061C, U+202A–U+202E, U+2066–U+2069) rejected — characters that render as nothing in a transcript while the model reads them.
- **Per-session rate limit**: max 6 delivered messages per 60-second sliding window per app session, rejected with a `too-many-requests` failure; the counter lives on the session and dies with its 1-hour TTL.
- **Tests**: server coverage for the policy gate, consent-once semantics, fail-closed approval outcomes, boolean shorthand, approval-service injection, every content bound, the rate limit and its sliding window, provenance stamping, and app-facing error hygiene (no agent identifiers); client coverage for `bridge.onmessage` forwarding, the `message` capability declaration, and endpoint-failure surfacing. The smoke fixture renders a real form that submits via `app.sendMessage(...)`, and `scripts/smoke-dsh.mjs` gains a `--messages-policy=` flag; the end-to-end run verifies the approval prompt appears while the agent is idle and the delivered message lands with visible provenance.
- **README**: new "App Message (ui/message) Security Model" section and a config reference row for `allowAppMessages`.

### Changed

- `@deepseek-ai/dsh-llm` (`^0.2.1-rc.5`) is now a required peer: the host bundle imports `createUserMessage` at runtime to build delivered messages. Optional peers are unchanged.

## [0.2.5] - 2026-11-05

### Changed

- **DSH `0.2.1-rc.5` compatibility**: all `@deepseek-ai/dsh-*` peer ranges bumped from `^0.1.7-rc.2` to `^0.2.1-rc.5`, and the matching devDependencies from the exact `0.1.7-rc.2` to the exact `0.2.1-rc.5`. DSH's `evaluatePluginCompatibility` checker rejects plugins whose dsh peers don't satisfy the running version, so `0.2.4` and earlier refuse to load on the `0.2.1-rc.5` runtime (the version now shipped inside the DeepSeek Harness desktop application).
- Cordis devDependency repinned to the exact `4.0.5` the `0.2.1-rc.5` runtime ships; the `^4.0.2` peer range is unchanged (cordis is not covered by the DSH checker).
- `scripts/smoke-dsh.mjs` now installs and runs `@deepseek-ai/dsh@0.2.1-rc.5` for the packaged smoke test.
- `docs/dsh-compatibility.md` and the README compatibility table updated to the new baseline.

### Removed

- **`@deepseek-ai/dsh-client-ui-slots` peer**: the package no longer exists in the DSH `0.2.1-rc.5` runtime; the browser `slots` service is now provided by `@deepseek-ai/dsh-client-ui-renderer`. This plugin never imported the package (the client code injects the `slots` service by name only), so the peer was dropped rather than retargeted. The `tool.call.toolview` and `plugins.detail.section` slot names this plugin registers against are unchanged.

### Fixed

- **Client: app views no longer silently disappear when the turn folds.** The `McpAppToolView` reveal loop bound its MutationObserver target — and the user-gesture listeners that make a manual collapse stick — eagerly, on the first React commit where the iframe exists. The chat host commits the turn-process disclosure around the tool block on a later commit, so that eager binding watched a node too deep to ever observe the host's fold mutations; only the one-shot 300–2500 ms reveal timers defended the view, and a fold landing after they expired was final. The binding is now self-healing: every reveal pass re-resolves the target from the live iframe and re-binds the observer and listeners when it changes, and the effect cleanup removes listeners from the currently-bound node. Adds `tests/client-plugin-race.spec.ts`, which reproduces the real host commit order (the view mounts outside the disclosure, which is committed around the block afterwards) and fails against the old eager binding.
- `tests/dsh-host-contract.spec.ts` now passes an owner `PeerScope` to `ConnectionFetchHandler.fetch`: under DSH `0.2.1-rc.5` the shared-channel fetch handler takes a required `peer` argument and answers `403` for exact routes when the dispatching peer's principal is not `owner` (the plugin's own registered routes are unaffected — the dispatcher invokes them with the request only).

## [0.2.4] - 2026-09-30

### Added

- **Remote MCP Server OAuth 2.0 / PKCE Support**:
  - Secure file-backed OAuth token store (`~/.dsh/mcp-apps/oauth/<server>.json`) with restricted filesystem permissions (`0700` directory, `0600` token file) persisting access tokens, refresh tokens, and dynamic client registration records across DSH restarts.
  - Full OAuth 2.0 authorization code flow with PKCE (RFC 7636) and metadata discovery (RFC 8414 / RFC 9728).
  - Dynamic client registration (RFC 7591) support alongside pre-configured static client credentials.
  - Dedicated `/api/mcp-apps/oauth/callback` web route with popup authentication window coordination via `window.opener.postMessage`.
  - Disconnect / logout endpoint (`/api/mcp-apps/oauth/disconnect`) and "Disconnect" button in the Plugins UI status section to cleanly revoke tokens and unregister tools.
  - `externalUrl` configuration setting for deployments behind reverse proxies or external URLs to ensure accurate OAuth redirect URIs.
- **Resilient Remote Server Lifecycle & Error Handling**:
  - Concise single-line network error reporting: unwraps nested Node.js/Undici causes (`ConnectTimeoutError`, `UND_ERR_CONNECT_TIMEOUT`, `ECONNREFUSED`) instead of printing raw multi-line stack traces to stdout/stderr.
  - Exponential backoff with jitter for automatic server reconnection on connection drop or startup failure.
  - Manual retry RPC endpoint (`/api/mcp-apps/servers/retry`) and interactive "Retry" button on disconnected server rows in the Plugins UI.
  - Immediate lifecycle shutdown: forwards `lifecycleController.signal` into remote transports so pressing `^C` or shutting down DSH aborts in-flight requests immediately without waiting for HTTP socket timeouts.
- **UI & Client Status Enhancements**:
  - Detailed server connection states: "Needs Authorization", "Authenticated", "Connected", and "Disconnected".
  - Interactive "Connect Account", "Disconnect", and "Retry" buttons on server cards with accessible ARIA semantics and responsive design.

[Compare v0.2.3...v0.2.4](https://github.com/katticot/dsh-mcp-apps/compare/v0.2.3...v0.2.4)

## [0.2.3] - 2026-09-28

### Added

- Config schema metadata: every field in `Config` now carries a human-readable `.description()`, timeout fields carry `.role('ms')`, and `env`/`headers` dict values carry `.role('secret')` — DSH's schema-driven settings forms now show documentation and redact secrets before they reach the browser, without changing any validation, default, or type.
- A read-only `servers/status` endpoint and a matching status section on the plugin's page in DSH's Plugins UI: per-server connection state, tool counts, and an expandable, filterable list of individual tool names grouped by visibility (model-visible / app-only / both). Never exposes `command`, `args`, `env`, `headers`, or `url`.
- The package now self-activates as a DSH **bundle**: `dsh plugin add dsh-mcp-apps` inserts its `mcp-apps` row automatically (via `dsh/cordis.patch.yml`), giving it a card and detail page — with the official MCP mark as its icon — in DSH's Plugins UI. Previously it had to be wired in by hand with an `insert:` patch entry and had no presence in that UI at all.

### Changed

- README's Install and Configure sections rewritten for the bundle flow: install via the DSH Harness UI or CLI, then configure by *patching* (not `insert:`-ing) the `mcp-apps` row in your profile's `cordis.patch.yml`. Added a "Migrating from 0.2.x" section for existing `insert:`-based configs.
- Peer ranges bumped to `^0.1.7-rc.2` to match the latest DSH; added `@deepseek-ai/dsh-client-ui-plugin-manager` as an *optional* peer, deliberately left out of `dsh.client.inject` so a deployment without the plugin manager doesn't gate this plugin's own tool-view loading on it.
- `scripts/smoke-dsh.mjs` now patches the bundle's own `mcp-apps` row instead of inserting a second one.
- Common transitive dependencies routed through `@socketregistry` drop-in replacements via pnpm `overrides`.

### Security

- Connection-error messages surfaced through `servers/status` are sanitized before storage: URL userinfo/query/fragment are stripped, any configured secret value (plus `Bearer <token>`-style sub-tokens and percent-encoded variants of it) is redacted, and the result is truncated to 300 characters. Configured secrets under 3 characters are not redacted, to avoid collateral redaction of common short substrings — documented as a known limitation.

[Compare v0.2.2...v0.2.3](https://github.com/katticot/dsh-mcp-apps/compare/v0.2.2...v0.2.3)

## [0.2.2] - 2026-09-27

**Requires DSH >= 0.1.7-rc.2** (this release is incompatible with DSH `0.1.5-rc.x`; see [Compatibility](#compatibility)).

### Fixed

- Restored compatibility with DSH `0.1.7-rc.2`. `0.2.1`'s `@deepseek-ai/dsh-*` peer ranges were pinned to an exact `0.1.5-rc.3`; DSH's `evaluatePluginCompatibility` checker treats an exact version string (no range operator) as equality-only, so it rejected `0.1.7-rc.2` outright with `Plugin dsh-mcp-apps@0.2.1 is incompatible with dsh 0.1.7-rc.2`. Peers are now caret ranges, `^0.1.7-rc.2`.
- Tools failed to register on headless DSH hosts. `src/index.ts` required `webServer` in its Cordis `inject` list even though its host routes go through the public `ctx.connection.fetch.register` contract, which never touches `ctx.webServer`. Since every Cordis 4.x `inject` entry is a hard requirement, this left the plugin's fiber permanently `PENDING` on a host with no web server, so none of its tools registered. `inject` is now `['tools', 'connection']`.
- The plugin now registers its `/api/mcp-apps/*` endpoints through the public `HostConnectionFetch.register(route)` contract instead of a fabricated `Context.connection` shape, returning the public `ConnectionRpcResult` envelope. Shutdown awaits every route's unregister call before tearing down the tool pool and session store.
- `approval` and `agents` are now only injected when a server config actually sets `allowAppToolCalls: 'approve'`, instead of being unconditional hard requirements. An in-flight approval call re-checks that the captured service reference is still current after the request resolves, failing with `unavailable` instead of using a stale reference if the service was swapped or torn down underneath it.
- The client re-discovers MCP app tools after a host reconnect, not just on initial load.
- Two release-pipeline bugs that blocked the first two publish attempts of this version: a bare relative tarball path being misparsed as a hosted-git shorthand by `npm-package-arg` (fixed with a leading `./`), and the npm CLI bundled with `actions/setup-node`'s Node 22 being too old for OIDC trusted publishing (fixed by pinning `npm@11.20.0`, which requires `>= 11.5.1`).

### Added

- A headless-host regression test asserting the plugin's fiber still activates without a `webServer` provider.
- `docs/diagrams/plugin-architecture.html` / `.json`, an architecture diagram of the plugin's Cordis service and lifecycle wiring.
- A no-auth `npm publish --dry-run` guard in `ci.yml` to catch tarball-path regressions on every PR.

### Compatibility

| `dsh-mcp-apps` | Requires DSH |
| :--- | :--- |
| `0.2.2`+ | `>= 0.1.7-rc.2` |
| `0.2.1` and earlier | `0.1.5-rc.x` |

[Compare v0.2.1...v0.2.2](https://github.com/katticot/dsh-mcp-apps/compare/v0.2.1...v0.2.2)

## [0.2.1] - 2026-09-27

Security fixes for two unbounded-memory paths, plus CI hardening. No breaking changes.

### Fixed

- **Stdio memory exhaustion**: a stdio MCP server could send an arbitrarily large unterminated JSON-RPC line and the SDK's `ReadBuffer` would buffer it without limit. `maxMessageBytes` is now passed through as `StdioClientTransport`'s own `maxBufferSize` option, so an oversized line now throws and closes the connection (picked up by the existing reconnect/backoff logic) instead of growing memory unbounded. `maxMessageBytes` now applies to `stdio` servers as well as remote transports, sharing the same 16MB `DEFAULT_MAX_MESSAGE_BYTES` default.
- **Unchecked raw resource reads**: `readResourceRaw` returned `client.readResource()` with no size check, while `readResource` enforced `MAX_RESOURCE_SIZE_BYTES` but measured length in UTF-16 code units and fully base64-decoded blobs just to measure them. Both paths now sum content sizes in UTF-8 bytes for text and in bytes derived algebraically from the base64 length for blobs (no decoding needed), summed across all content items.

### Changed

- Removed the unreachable no-`serverName` fallback branches in `ServerPool.listResources`/`readResourceRaw`/`readResource`, making `serverName` a required parameter (internal; `ServerPool` isn't exported, no user-facing effect).
- Pinned `actions/checkout`, `pnpm/action-setup`, and `actions/setup-node` in `ci.yml` to the same commit SHAs `release.yml` already used.

[Compare v0.2.0...v0.2.1](https://github.com/katticot/dsh-mcp-apps/compare/v0.2.0...v0.2.1)

## [0.2.0] - 2026-09-27

### Breaking

- **Transport removal**: the `ipc` and `websocket` transports were removed. Migrate an `ipc` server to `stdio`, or put it behind an HTTP endpoint (`streamable-http` or `sse`); replace `websocket` with `streamable-http` or `sse`. Remote `url`s must now be `http(s)://`; a config with `transport: 'ipc'` or `'websocket'` now fails validation at startup.
- **`allowAppToolCalls` now defaults to `deny`**, so reverse tool calls from apps are blocked until a server explicitly sets `'deny'` (blocked, default), `'approve'` (routed through the approval handler), or `'allow'` (permitted).
- **`${VAR}` expansion allowlisting**: expansion in `env` and `headers` no longer reads `DSH_*`, secret-like names (`*KEY*`, `*TOKEN*`, `*SECRET*`, `*PASSWORD*`), `SSH_AUTH_SOCK`, or `GPG_AGENT_INFO` unless the server lists them in `allowedVars` — otherwise they expand to an empty string (or the `:-default`).
- **`engines.node` is now `>=22`.** Older Node versions are no longer supported.
- **`./client` no longer exports types**; it is loaded only by the DSH module loader.
- Null servers (`servers.<id>: null`), non-positive timeouts, and malformed remote URLs are now rejected at startup.

### Security

- Session-bound RPC: `tools/call`, `resources/read`, `resources/read-raw`, and `resources/list` now require a valid session token bound to the server that issued it; the unauthenticated fallback was removed.
- CSP hardening: the CSP `<meta>` tag is placed first using `DOMParser`, with a safe fallback; private IP ranges, link-local addresses, and the blanket `img-src https:` rule were removed.
- Remote plain `http://` is now allowed only to loopback addresses (`localhost`, `127.0.0.1`, `[::1]`).
- Incoming messages are capped per server with `maxMessageBytes` to prevent memory exhaustion (remote transports only in this release; extended to `stdio` in 0.2.1).

### Changed

- Published via npm trusted publishing (OIDC), eliminating static tokens and adding cryptographic provenance verification. Release workflow runs on a dedicated `release` environment with minimal permissions and SHA-pinned actions.
- Package contents verified: no dangling source maps, `.npmignore` removed, `packageManager` field added.

[Compare v0.1.0...v0.2.0](https://github.com/katticot/dsh-mcp-apps/compare/v0.1.0...v0.2.0)

## [0.1.0] - 2026-09-23

Initial release: Universal MCP Apps (SEP-1865) host & UI plugin for DeepSeek Harness.

### Added

- Multi-transport server pool (`stdio`, unix domain sockets/`ipc`, remote `sse` & `streamable-http`) — `ipc` and `websocket` were later removed in 0.2.0.
- Dynamic tool synchronization and LLM API schema sanitization (`^[a-zA-Z0-9_-]+$`).
- Sandboxed iframe container with a dynamically synthesized Content Security Policy.
- Resilient PostMessage transport with early handshake buffering.
- Bidirectional AppBridge reverse tool calling and live data refresh fallback.
- Auto-reveal lifecycle coordinator preventing premature DSH turn/process collapse.
- Full unit test suite and automated CI/CD workflows.

[v0.1.0](https://github.com/katticot/dsh-mcp-apps/releases/tag/v0.1.0)

[Unreleased]: https://github.com/katticot/dsh-mcp-apps/compare/v0.3.1...HEAD
[0.3.1]: https://github.com/katticot/dsh-mcp-apps/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/katticot/dsh-mcp-apps/compare/v0.2.7...v0.3.0
[0.2.7]: https://github.com/katticot/dsh-mcp-apps/compare/v0.2.6...v0.2.7
[0.2.6]: https://github.com/katticot/dsh-mcp-apps/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/katticot/dsh-mcp-apps/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/katticot/dsh-mcp-apps/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/katticot/dsh-mcp-apps/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/katticot/dsh-mcp-apps/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/katticot/dsh-mcp-apps/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/katticot/dsh-mcp-apps/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/katticot/dsh-mcp-apps/releases/tag/v0.1.0
