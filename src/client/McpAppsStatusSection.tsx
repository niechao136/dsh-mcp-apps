import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ClientConnectionRpc } from './McpAppToolView'

export type ToolVisibility = 'model' | 'app' | 'both'

export interface ToolSummary {
  rawName: string
  publicName: string
  visibility: ToolVisibility
  hasUi: boolean
}

export type OAuthState = 'unauthenticated' | 'authenticated' | 'expired'

export type OAuthGrantType = 'authorization_code' | 'client_credentials'

export type TaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled'

/** One in-flight MCP task, as served by `mcp-apps/tasks/list`. */
export interface ActiveTask {
  taskId: string
  serverName: string
  toolName: string
  rawToolName: string
  status: TaskStatus
  statusMessage?: string
  createdAt: number
  updatedAt: number
  cancellable: boolean
}

export type ServerSource = 'yaml' | 'ui'
export type AuthKind = 'oauth' | 'm2m' | 'header' | 'none'

export interface ServerStatus {
  name: string
  transport: string
  connected: boolean
  toolCount: number
  uiToolCount: number
  skillCount?: number
  skillError?: string
  instructionsError?: string
  lastError?: string
  tools?: ToolSummary[]
  source?: ServerSource
  /** YAML servers only: `null` = can be imported into the UI, a string = why it must stay in cordis.patch.yml. */
  yamlImportBlocker?: string | null
  /** True when cordis.patch.yml still defines this name, including after import: removal is refused. */
  yamlDefined?: boolean
  authKind?: AuthKind
  oauth?: { state: OAuthState; grantType?: OAuthGrantType }
}

export interface McpAppsStatusSectionProps {
  connection: ClientConnectionRpc
  /** Fires on `ui-tools/changed` and `connection/reset` so the section can refresh; optional so this can be unit-tested without a full client context. */
  on?: (event: string, listener: (...args: unknown[]) => void) => () => void
}

const VALID_VISIBILITIES = new Set<ToolVisibility>(['model', 'app', 'both'])
const VALID_OAUTH_STATES = new Set<OAuthState>(['unauthenticated', 'authenticated', 'expired'])
const VALID_TASK_STATUSES = new Set<TaskStatus>(['working', 'input_required', 'completed', 'failed', 'cancelled'])

/** How often the status section re-reads server/task state while it is mounted. */
const STATUS_POLL_INTERVAL_MS = 5000

export function parseActiveTask(value: unknown): ActiveTask | null {
  if (typeof value !== 'object' || value === null) return null
  const item = value as Record<string, unknown>
  if (
    typeof item.taskId !== 'string' ||
    typeof item.serverName !== 'string' ||
    typeof item.toolName !== 'string' ||
    typeof item.rawToolName !== 'string' ||
    typeof item.status !== 'string' ||
    !VALID_TASK_STATUSES.has(item.status as TaskStatus)
  ) {
    return null
  }
  return {
    taskId: item.taskId,
    serverName: item.serverName,
    toolName: item.toolName,
    rawToolName: item.rawToolName,
    status: item.status as TaskStatus,
    statusMessage: typeof item.statusMessage === 'string' ? item.statusMessage : undefined,
    createdAt: typeof item.createdAt === 'number' ? item.createdAt : 0,
    updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
    cancellable: item.cancellable === true,
  }
}

function parseOAuthStatus(value: unknown): { state: OAuthState; grantType?: OAuthGrantType } | null {
  if (typeof value !== 'object' || value === null) return null
  const item = value as Record<string, unknown>
  if (typeof item.state !== 'string' || !VALID_OAUTH_STATES.has(item.state as OAuthState)) return null
  const grantType = item.grantType === 'client_credentials' || item.grantType === 'authorization_code'
    ? item.grantType
    : undefined
  return { state: item.state as OAuthState, grantType }
}

function parseToolSummary(value: unknown): ToolSummary | null {
  if (typeof value !== 'object' || value === null) return null
  const item = value as Record<string, unknown>
  if (
    typeof item.rawName !== 'string' ||
    typeof item.publicName !== 'string' ||
    typeof item.visibility !== 'string' ||
    !VALID_VISIBILITIES.has(item.visibility as ToolVisibility) ||
    typeof item.hasUi !== 'boolean'
  ) {
    return null
  }
  return {
    rawName: item.rawName,
    publicName: item.publicName,
    visibility: item.visibility as ToolVisibility,
    hasUi: item.hasUi,
  }
}

export function parseServerStatus(value: unknown): ServerStatus | null {
  if (typeof value !== 'object' || value === null) return null
  const item = value as Record<string, unknown>
  if (
    typeof item.name !== 'string' ||
    typeof item.transport !== 'string' ||
    typeof item.connected !== 'boolean' ||
    typeof item.toolCount !== 'number' ||
    typeof item.uiToolCount !== 'number'
  ) {
    return null
  }
  // Malformed entries are dropped individually rather than rejecting the
  // whole `tools` array (and thus the whole server), since this is a
  // best-effort read-only display, not a validated protocol boundary.
  const tools = Array.isArray(item.tools)
    ? item.tools.map(parseToolSummary).filter((t): t is ToolSummary => t !== null)
    : undefined
  const oauth = item.oauth !== undefined ? parseOAuthStatus(item.oauth) ?? undefined : undefined
  const source: ServerSource | undefined = item.source === 'ui' || item.source === 'yaml' ? item.source : undefined
  const authKind: AuthKind | undefined = (
    item.authKind === 'oauth' || item.authKind === 'm2m' || item.authKind === 'header' || item.authKind === 'none'
  ) ? item.authKind : undefined
  return {
    name: item.name,
    transport: item.transport,
    connected: item.connected,
    toolCount: item.toolCount,
    uiToolCount: item.uiToolCount,
    skillCount: typeof item.skillCount === 'number' ? item.skillCount : undefined,
    skillError: typeof item.skillError === 'string' ? item.skillError : undefined,
    instructionsError: typeof item.instructionsError === 'string' ? item.instructionsError : undefined,
    lastError: typeof item.lastError === 'string' ? item.lastError : undefined,
    tools,
    source,
    ...(item.yamlImportBlocker === null || typeof item.yamlImportBlocker === 'string'
      ? { yamlImportBlocker: item.yamlImportBlocker }
      : {}),
    ...(item.yamlDefined === true ? { yamlDefined: true } : {}),
    authKind,
    oauth,
  }
}

export const VISIBILITY_GROUPS: { key: ToolVisibility; label: string }[] = [
  { key: 'model', label: 'Model' },
  { key: 'app', label: 'App-only' },
  { key: 'both', label: 'Both' },
]

/**
 * Scoped, self-contained styles for the bits inline styles can't express
 * (pseudo-classes, keyframes, media queries). Rendered once alongside the
 * section; harmless if it ends up in the DOM more than once since the rules
 * are static and idempotent.
 */
const STYLE_CSS = `
@keyframes dshMcpAppsStatusSkeletonPulse {
  0% { opacity: 1; }
  40% { opacity: 0.6; }
  80%, 100% { opacity: 1; }
}
.mcpAppsStatusSkeletonBlock {
  animation: dshMcpAppsStatusSkeletonPulse 2s cubic-bezier(0.36, 0, 0.64, 1) infinite;
}
@media (prefers-reduced-motion: reduce) {
  .mcpAppsStatusSkeletonBlock {
    animation: none;
  }
}
.mcpAppsStatusRowButton {
  all: unset;
  box-sizing: border-box;
}
.mcpAppsStatusRowButton:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, #2563eb);
  outline-offset: 1px;
}
.mcpAppsStatusChevron {
  transition: transform 150ms ease;
  transform: rotate(0deg);
}
.mcpAppsStatusChevron[data-expanded='true'] {
  transform: rotate(180deg);
}
@media (prefers-reduced-motion: reduce) {
  .mcpAppsStatusChevron {
    transition: none;
  }
}
.mcpAppsStatusFilterInput:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, #2563eb);
  outline-offset: 1px;
}
`

/**
 * Read-only list of the MCP servers this plugin hosts: name, transport,
 * connection state, and tool counts. Never renders `command`, `args`,
 * `env`, `headers`, or `url` — the host RPC (`servers/status`) doesn't send
 * them in the first place. Each row can be expanded to reveal the
 * individual tool names it exposes, grouped by visibility; `tools` never
 * carries a tool's `description` or `inputSchema` either.
 */
export function McpAppsStatusSection({ connection, on }: McpAppsStatusSectionProps) {
  const [servers, setServers] = useState<ServerStatus[] | null>(null)
  const [tasks, setTasks] = useState<ActiveTask[]>([])
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const mountedRef = useRef(true)
  const refreshSeqRef = useRef(0)
  const lastAppliedSeqRef = useRef(0)

  const refresh = useCallback(async () => {
    const startedAt = refreshSeqRef.current + 1
    refreshSeqRef.current = startedAt
    try {
      const [res, taskRes] = await Promise.all([
        connection.rpc.call('/api', 'mcp-apps/servers/status', null),
        connection.rpc.call('/api', 'mcp-apps/tasks/list', null).catch(() => null),
      ])
      if (!mountedRef.current || startedAt <= lastAppliedSeqRef.current) return
      if (taskRes && taskRes.ok && Array.isArray(taskRes.value)) {
        lastAppliedSeqRef.current = startedAt
        setTasks(taskRes.value.map(parseActiveTask).filter((t): t is ActiveTask => t !== null))
      }
      if (!res.ok) {
        lastAppliedSeqRef.current = startedAt
        setError(res.error.message)
        return
      }
      if (!Array.isArray(res.value)) return
      const parsed = res.value.map(parseServerStatus).filter((s): s is ServerStatus => s !== null)
      lastAppliedSeqRef.current = startedAt
      setServers(parsed)
      setError(null)
    } catch (err) {
      if (!mountedRef.current || startedAt <= lastAppliedSeqRef.current) return
      lastAppliedSeqRef.current = startedAt
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [connection])

  useEffect(() => {
    mountedRef.current = true
    void refresh()
    // Task status and connection state change host-side without any browser
    // action (poll loops, reconnects), so a bounded poll backs up the events.
    const interval = setInterval(() => { if (mountedRef.current) void refresh() }, STATUS_POLL_INTERVAL_MS)

    let unlistenReset: (() => void) | undefined
    let unlistenChanged: (() => void) | undefined
    let unlistenTasks: (() => void) | undefined
    if (typeof on === 'function') {
      unlistenReset = on('connection/reset', () => { void refresh() })
      unlistenChanged = on('ui-tools/changed', () => { void refresh() })
      unlistenTasks = on('tasks/changed', () => { void refresh() })
    }

    return () => {
      mountedRef.current = false
      clearInterval(interval)
      unlistenReset?.()
      unlistenChanged?.()
      unlistenTasks?.()
    }
  }, [refresh, on])

  const toggleExpanded = (name: string) => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  if (error) {
    return (
      <div style={{ ...SECTION_STYLE, padding: 12, color: 'var(--dsw-alias-state-error-primary, #b42318)' }} role="alert">
        {error}
      </div>
    )
  }

  if (!servers) {
    return (
      <div style={SECTION_STYLE} aria-busy="true" aria-live="polite">
        <style>{STYLE_CSS}</style>
        <span style={VISUALLY_HIDDEN_STYLE}>Loading MCP server status…</span>
        <SkeletonRow />
        <SkeletonRow />
      </div>
    )
  }

  if (servers.length === 0) {
    return <div style={SECTION_STYLE}>No MCP servers configured.</div>
  }

  return (
    <div style={SECTION_STYLE} data-mcp-apps-status>
      <style>{STYLE_CSS}</style>
      {servers.map(server => (
        <ServerRow
          key={server.name}
          server={server}
          tasks={tasks.filter(task => task.serverName === server.name)}
          connection={connection}
          onRefresh={() => { void refresh() }}
          isExpanded={expanded.has(server.name)}
          onToggle={() => toggleExpanded(server.name)}
        />
      ))}
    </div>
  )
}

function SkeletonRow() {
  return (
    <div style={SKELETON_ROW_STYLE} aria-hidden="true">
      <span className="mcpAppsStatusSkeletonBlock" style={{ ...SKELETON_BLOCK_STYLE, width: 8, height: 8, borderRadius: '50%' }} />
      <span className="mcpAppsStatusSkeletonBlock" style={{ ...SKELETON_BLOCK_STYLE, width: 96, height: 12 }} />
      <span className="mcpAppsStatusSkeletonBlock" style={{ ...SKELETON_BLOCK_STYLE, width: 48, height: 10 }} />
      <span className="mcpAppsStatusSkeletonBlock" style={{ ...SKELETON_BLOCK_STYLE, width: 64, height: 10 }} />
    </div>
  )
}

/** Splits `text` around the first case-insensitive occurrence of `needle`, highlighting the match. Plain substring search (indexOf/slice) — never a user-supplied RegExp — so pathological filter input can't cause catastrophic backtracking. */
export function highlightMatch(text: string, needle: string): React.ReactNode {
  const trimmed = needle.trim()
  if (trimmed === '') return text
  const idx = text.toLowerCase().indexOf(trimmed.toLowerCase())
  if (idx === -1) return text
  const before = text.slice(0, idx)
  const match = text.slice(idx, idx + trimmed.length)
  const after = text.slice(idx + trimmed.length)
  return (
    <>
      {before}
      <mark style={MARK_STYLE}>{match}</mark>
      {after}
    </>
  )
}

function ServerRow({ server, tasks, connection, onRefresh, isExpanded, onToggle }: { server: ServerStatus; tasks: ActiveTask[]; connection: ClientConnectionRpc; onRefresh: () => void; isExpanded: boolean; onToggle: () => void }) {
  const [filter, setFilter] = useState('')
  const [authError, setAuthError] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [cancellingTasks, setCancellingTasks] = useState<Set<string>>(() => new Set())

  const handleConnectAccount = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setAuthError(null)
    setConnecting(true)
    try {
      const res = await connection.rpc.call('/api', 'mcp-apps/oauth/authorize', { server: server.name })
      if (!res.ok) {
        setAuthError(res.error.message)
        return
      }
      const value = res.value as { authorizeUrl?: unknown } | null
      if (!value || typeof value.authorizeUrl !== 'string') {
        setAuthError('Host returned an invalid authorize response')
        return
      }
      window.open(value.authorizeUrl, '_blank', 'popup')
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err))
    } finally {
      setConnecting(false)
    }
  }

  const handleDisconnectAccount = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setAuthError(null)
    setDisconnecting(true)
    try {
      const res = await connection.rpc.call('/api', 'mcp-apps/oauth/disconnect', { server: server.name })
      if (!res.ok) {
        setAuthError(res.error.message)
        return
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err))
    } finally {
      setDisconnecting(false)
      // The connection/token state just changed host-side; re-read it now
      // instead of waiting for the next poll tick.
      onRefresh()
    }
  }

  const handleRetryServer = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setAuthError(null)
    setRetrying(true)
    try {
      const res = await connection.rpc.call('/api', 'mcp-apps/servers/retry', { server: server.name })
      if (!res.ok) {
        setAuthError(res.error.message)
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err))
    } finally {
      setRetrying(false)
      onRefresh()
    }
  }

  const handleCancelTask = async (e: React.MouseEvent, task: ActiveTask) => {
    e.stopPropagation()
    setAuthError(null)
    setCancellingTasks(prev => {
      const next = new Set(prev)
      next.add(task.taskId)
      return next
    })
    try {
      const res = await connection.rpc.call('/api', 'mcp-apps/tasks/cancel', { server: task.serverName, taskId: task.taskId })
      if (!res.ok) {
        setAuthError(res.error.message)
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err))
    } finally {
      setCancellingTasks(prev => {
        const next = new Set(prev)
        next.delete(task.taskId)
        return next
      })
      onRefresh()
    }
  }

  const groups = useMemo(() => {
    const tools = server.tools ?? []
    const normalizedFilter = filter.trim().toLowerCase()
    const matches = (tool: ToolSummary) => normalizedFilter === '' || tool.rawName.toLowerCase().includes(normalizedFilter)
    return VISIBILITY_GROUPS.map(group => ({
      ...group,
      tools: tools.filter(t => t.visibility === group.key && matches(t)),
    })).filter(group => group.tools.length > 0)
  }, [server.tools, filter])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    // Handle activation explicitly (rather than relying on the browser's
    // native Enter/Space-activates-button behavior) so this is reliably
    // testable and so Space never scrolls the page. preventDefault also
    // suppresses the native synthetic click the browser would otherwise
    // fire for these keys, avoiding a double toggle.
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onToggle()
    }
  }

  return (
    <div data-mcp-apps-status-row={server.name}>
      <button
        type="button"
        className="mcpAppsStatusRowButton"
        style={ROW_STYLE}
        onClick={onToggle}
        onKeyDown={handleKeyDown}
        aria-expanded={isExpanded}
        title="Click to expand or collapse tool list"
      >
        <ConnectionPill connected={server.connected} />
        <span style={{ fontWeight: 600 }}>{server.name}</span>
        <span style={TRANSPORT_CHIP_STYLE}>{server.transport}</span>
        <span style={MUTED_TEXT_STYLE}>
          {server.toolCount} tools ({server.uiToolCount} UI)
        </span>
        {server.skillCount !== undefined ? (
          <span style={MUTED_TEXT_STYLE} data-mcp-apps-skill-count={server.skillCount}>
            {server.skillCount} skills
          </span>
        ) : null}
        {server.skillError ? (
          <span style={ERROR_TEXT_STYLE} data-mcp-apps-skill-error title={server.skillError}>
            Skills: {server.skillError}
          </span>
        ) : null}
        {server.instructionsError ? (
          <span style={ERROR_TEXT_STYLE} data-mcp-apps-instructions-error title={server.instructionsError}>
            Instructions: {server.instructionsError}
          </span>
        ) : null}
        {tasks.length > 0 ? (
          <span style={TASK_BADGE_STYLE} data-mcp-apps-task-count={tasks.length}>
            {tasks.length} running
          </span>
        ) : null}
        {server.oauth && server.oauth.state !== 'authenticated' ? (
          <>
            <span style={OAUTH_BADGE_STYLE}>Requires Auth</span>
            {/* A `<span role="button">`, not a real nested `<button>`, since this
                already sits inside the row's own toggle `<button>` and HTML
                forbids nesting interactive elements. Machine-to-machine
                servers have no browser sign-in, so they get a badge instead. */}
            {server.oauth.grantType === 'client_credentials' ? (
              <span style={M2M_BADGE_STYLE} title="Authenticates with the OAuth client_credentials grant; no browser sign-in">
                client_credentials
              </span>
            ) : (
              <span
                role="button"
                tabIndex={connecting ? -1 : 0}
                aria-disabled={connecting}
                onClick={handleConnectAccount}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    e.stopPropagation()
                    void handleConnectAccount(e as unknown as React.MouseEvent)
                  }
                }}
                style={{ ...CONNECT_BUTTON_STYLE, opacity: connecting ? 0.6 : 1, cursor: connecting ? 'default' : 'pointer' }}
              >
                {connecting ? 'Connecting…' : 'Connect Account'}
              </span>
            )}
          </>
        ) : null}
        {server.oauth && server.oauth.state === 'authenticated' ? (
          <>
            {server.oauth.grantType === 'client_credentials' ? (
              <span style={M2M_BADGE_STYLE} title="Authenticated with the OAuth client_credentials grant">
                client_credentials
              </span>
            ) : null}
            <span
              role="button"
              tabIndex={disconnecting ? -1 : 0}
              aria-disabled={disconnecting}
              onClick={handleDisconnectAccount}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  e.stopPropagation()
                  void handleDisconnectAccount(e as unknown as React.MouseEvent)
                }
              }}
              style={{ ...DISCONNECT_BUTTON_STYLE, opacity: disconnecting ? 0.6 : 1, cursor: disconnecting ? 'default' : 'pointer' }}
              title={`Disconnect ${server.name}`}
            >
              {disconnecting ? 'Disconnecting…' : 'Disconnect'}
            </span>
          </>
        ) : null}
        {!server.connected && (!server.oauth || server.oauth.state === 'authenticated' || server.oauth.grantType === 'client_credentials') ? (
          <span
            role="button"
            tabIndex={retrying ? -1 : 0}
            aria-disabled={retrying}
            onClick={handleRetryServer}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                e.stopPropagation()
                void handleRetryServer(e as unknown as React.MouseEvent)
              }
            }}
            style={{ ...RETRY_BUTTON_STYLE, opacity: retrying ? 0.6 : 1, cursor: retrying ? 'default' : 'pointer' }}
            title={`Retry connecting to ${server.name}`}
          >
            {retrying ? 'Retrying…' : 'Retry'}
          </span>
        ) : null}
        {authError ? (
          <span style={ERROR_TEXT_STYLE} title={authError}>
            {authError}
          </span>
        ) : null}
        {server.lastError ? (
          <span style={ERROR_TEXT_STYLE} title={server.lastError}>
            {server.lastError}
          </span>
        ) : null}
        <ChevronIcon expanded={isExpanded} />
      </button>
      {isExpanded ? (
        <div style={DETAIL_STYLE} data-mcp-apps-status-detail={server.name}>
          {tasks.length > 0 ? (
            <div style={{ marginBottom: 8 }} data-mcp-apps-status-tasks={server.name}>
              <div style={GROUP_HEADER_STYLE}>Active tasks ({tasks.length})</div>
              {tasks.map(task => {
                const isCancelling = cancellingTasks.has(task.taskId)
                const canCancel = task.cancellable && !isCancelling
                return (
                <div key={task.taskId} style={TASK_ROW_STYLE} data-mcp-apps-task={task.taskId}>
                  <span style={TASK_STATUS_STYLE(task.status)}>{task.status}</span>
                  <span style={{ ...MUTED_TEXT_STYLE, flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={task.statusMessage ?? task.rawToolName}>
                    {task.rawToolName}{task.statusMessage ? ` — ${task.statusMessage}` : ''}
                  </span>
                  <span
                    role="button"
                    tabIndex={canCancel ? 0 : -1}
                    aria-disabled={!canCancel}
                    onClick={e => { if (canCancel) void handleCancelTask(e, task) }}
                    onKeyDown={e => {
                      if ((e.key === 'Enter' || e.key === ' ') && canCancel) {
                        e.preventDefault()
                        e.stopPropagation()
                        void handleCancelTask(e as unknown as React.MouseEvent, task)
                      }
                    }}
                    style={{
                      ...RETRY_BUTTON_STYLE,
                      flex: '0 0 auto',
                      opacity: task.cancellable ? (isCancelling ? 0.6 : 1) : 0.4,
                      cursor: canCancel ? 'pointer' : 'default',
                    }}
                    title={task.cancellable ? `Cancel ${task.rawToolName}` : 'This task has already finished'}
                  >
                    {isCancelling ? 'Cancelling…' : 'Cancel'}
                  </span>
                </div>
                )
              })}
            </div>
          ) : null}
          <input
            type="text"
            value={filter}
            onChange={e => setFilter(e.target.value)}
            placeholder="Filter tools…"
            style={FILTER_INPUT_STYLE}
            className="mcpAppsStatusFilterInput"
            aria-label={`Filter tools for ${server.name}`}
          />
          {groups.length === 0 ? (
            <div style={{ fontSize: 11, ...MUTED_TEXT_STYLE, padding: '4px 0' }}>No matching tools.</div>
          ) : (
            groups.map(group => (
              <div key={group.key} style={{ marginTop: 6 }}>
                <div style={GROUP_HEADER_STYLE}>
                  {group.label} ({group.tools.length})
                </div>
                <div style={CHIP_ROW_STYLE}>
                  {group.tools.map(tool => (
                    <span key={tool.publicName} style={TOOL_CHIP_STYLE}>
                      {highlightMatch(tool.rawName, filter)}
                      {tool.hasUi ? <span style={UI_BADGE_STYLE}> (UI)</span> : null}
                    </span>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      ) : null}
    </div>
  )
}

function ConnectionPill({ connected }: { connected: boolean }) {
  const color = connected
    ? 'var(--dsw-alias-state-success-primary, #059669)'
    : 'var(--dsw-alias-state-error-primary, #b42318)'
  return (
    <span style={{ ...PILL_STYLE, color }}>
      <span aria-hidden style={{ ...DOT_STYLE, background: color }} />
      {connected ? 'Connected' : 'Disconnected'}
    </span>
  )
}

function ChevronIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg
      className="mcpAppsStatusChevron"
      data-expanded={expanded}
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      aria-hidden="true"
      style={{ marginLeft: 'auto', flex: '0 0 auto', color: 'inherit' }}
    >
      <path d="M2 3.5L5 6.5L8 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

const SECTION_STYLE: React.CSSProperties = {
  overflow: 'hidden',
  width: '100%',
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12))',
  borderRadius: 'var(--dsw-radius-md, 12px)',
  background: 'color-mix(in srgb, currentColor 3%, transparent)',
  padding: 8,
  fontSize: 12,
  color: 'var(--dsw-alias-label-primary, inherit)',
}

const ROW_STYLE: React.CSSProperties = {
  display: 'flex',
  width: '100%',
  boxSizing: 'border-box',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
  padding: '6px 8px',
  borderBottom: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08))',
  cursor: 'pointer',
  userSelect: 'none',
  textAlign: 'left',
  font: 'inherit',
  color: 'inherit',
  background: 'transparent',
}

const PILL_STYLE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '2px 8px',
  borderRadius: 'var(--dsw-radius-sm, 999px)',
  fontSize: 11,
  fontWeight: 600,
  background: 'color-mix(in srgb, currentColor 10%, transparent)',
  flex: '0 0 auto',
}

const DOT_STYLE: React.CSSProperties = {
  display: 'inline-block',
  width: 8,
  height: 8,
  borderRadius: '50%',
  flex: '0 0 auto',
}

const TRANSPORT_CHIP_STYLE: React.CSSProperties = {
  fontSize: 11,
  padding: '1px 6px',
  borderRadius: 'var(--dsw-radius-sm, 6px)',
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12))',
  color: 'var(--dsw-alias-label-secondary, rgba(0, 0, 0, 0.6))',
  flex: '0 0 auto',
}

const MUTED_TEXT_STYLE: React.CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary, rgba(0, 0, 0, 0.6))',
  fontSize: 11,
}

const OAUTH_BADGE_STYLE: React.CSSProperties = {
  ...PILL_STYLE,
  color: 'var(--dsw-alias-state-warning-primary, #b54708)',
  flex: '0 0 auto',
}

const CONNECT_BUTTON_STYLE: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  padding: '2px 8px',
  borderRadius: 'var(--dsw-radius-sm, 6px)',
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.2))',
  color: 'inherit',
  background: 'transparent',
  flex: '0 0 auto',
}

const M2M_BADGE_STYLE: React.CSSProperties = {
  ...PILL_STYLE,
  color: 'var(--dsw-alias-label-secondary, rgba(0, 0, 0, 0.7))',
  flex: '0 0 auto',
  fontFamily: 'var(--dsw-font-mono, monospace)',
  fontSize: 10,
}

const DISCONNECT_BUTTON_STYLE: React.CSSProperties = {  ...CONNECT_BUTTON_STYLE,
  color: 'var(--dsw-alias-label-secondary, inherit)',
}

const RETRY_BUTTON_STYLE: React.CSSProperties = {
  ...CONNECT_BUTTON_STYLE,
  color: 'inherit',
}

const ERROR_TEXT_STYLE: React.CSSProperties = {
  color: 'var(--dsw-alias-state-error-primary, #b42318)',
  fontSize: 11,
  maxWidth: 220,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const DETAIL_STYLE: React.CSSProperties = {
  padding: '6px 8px 8px 24px',
  borderBottom: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08))',
}

const FILTER_INPUT_STYLE: React.CSSProperties = {
  fontSize: 11,
  padding: '3px 6px',
  borderRadius: 'var(--dsw-radius-sm, 6px)',
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.2))',
  background: 'transparent',
  color: 'inherit',
  width: '100%',
  boxSizing: 'border-box',
}

const GROUP_HEADER_STYLE: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-secondary, rgba(0, 0, 0, 0.7))',
}

const CHIP_ROW_STYLE: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 4,
  margin: '2px 0 0',
  padding: 0,
}

const TOOL_CHIP_STYLE: React.CSSProperties = {
  fontSize: 11,
  padding: '2px 8px',
  borderRadius: 'var(--dsw-radius-sm, 999px)',
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12))',
  color: 'var(--dsw-alias-label-primary, inherit)',
  background: 'color-mix(in srgb, currentColor 4%, transparent)',
}

const UI_BADGE_STYLE: React.CSSProperties = {
  fontSize: 10,
  color: 'var(--dsw-alias-label-tertiary, rgba(0, 0, 0, 0.6))',
}

const TASK_BADGE_STYLE: React.CSSProperties = {
  ...PILL_STYLE,
  color: 'var(--dsw-alias-state-info-primary, #2563eb)',
  flex: '0 0 auto',
}

const TASK_ROW_STYLE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '3px 0',
}

function TASK_STATUS_STYLE(status: TaskStatus): React.CSSProperties {
  const color = status === 'failed'
    ? 'var(--dsw-alias-state-error-primary, #b42318)'
    : status === 'completed'
      ? 'var(--dsw-alias-state-success-primary, #059669)'
      : 'var(--dsw-alias-label-secondary, inherit)'
  return { fontSize: 10, fontWeight: 700, color, textTransform: 'uppercase', flex: '0 0 auto' }
}

const MARK_STYLE: React.CSSProperties = {
  background: 'color-mix(in srgb, currentColor 25%, transparent)',
  color: 'inherit',
  fontWeight: 700,
  borderRadius: 2,
}

const SKELETON_ROW_STYLE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '6px 8px',
}

const SKELETON_BLOCK_STYLE: React.CSSProperties = {
  display: 'inline-block',
  background: 'var(--dsw-alias-bg-skeleton, rgba(0, 0, 0, 0.08))',
  borderRadius: 'var(--dsw-radius-sm, 4px)',
}

const VISUALLY_HIDDEN_STYLE: React.CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
}
