import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ClientConnectionRpc } from './McpAppToolView'
import {
  parseActiveTask,
  parseServerStatus,
  type ActiveTask,
  type ServerStatus,
} from './McpAppsStatusSection'
import {
  AddConnectorModal,
  getFocusableElements,
  trapFocusInContainer,
  type MaskedUiServerConfig,
} from './AddConnectorModal'
import { ToolsDrawer } from './ToolsDrawer'
import { useSurfaceColors } from './surface'

export interface ConnectorsPageProps {
  connection: ClientConnectionRpc
  on?: (event: string, listener: (...args: unknown[]) => void) => () => void
  showPluginAttribution?: boolean
}

type StatusFilter = 'all' | 'connected' | 'attention'

const STATUS_POLL_INTERVAL_MS = 5000

const MONOGRAM_PALETTE = [
  '#2563eb',
  '#059669',
  '#7c3aed',
  '#d97706',
  '#db2777',
  '#0891b2',
]

function monogramColor(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  }
  return MONOGRAM_PALETTE[hash % MONOGRAM_PALETTE.length]!
}

function monogramText(name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9]/g, '')
  return (clean.slice(0, 2) || name.slice(0, 2) || '?').toUpperCase()
}

function needsAttention(server: ServerStatus): boolean {
  if (!server.connected) return true
  if (server.oauth && server.oauth.state !== 'authenticated') return true
  if (server.lastError) return true
  return false
}

function authorizationLabel(server: ServerStatus): string {
  if (server.authKind === 'oauth') return 'OAuth'
  if (server.authKind === 'm2m') return 'M2M'
  if (server.authKind === 'header') return 'Header'
  if (server.authKind === 'none') return '—'
  if (server.oauth) {
    return server.oauth.grantType === 'client_credentials' ? 'M2M' : 'OAuth'
  }
  return '—'
}

function parseMaskedConfigs(value: unknown): Record<string, MaskedUiServerConfig> {
  const map: Record<string, MaskedUiServerConfig> = {}
  if (!Array.isArray(value)) return map
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const cfg = item as Record<string, unknown>
    if (typeof cfg.name !== 'string' || typeof cfg.url !== 'string') continue
    if (cfg.transport !== 'sse' && cfg.transport !== 'streamable-http') continue
    map[cfg.name] = item as MaskedUiServerConfig
  }
  return map
}

export function ConnectorsPage({ connection, on, showPluginAttribution }: ConnectorsPageProps) {
  const [servers, setServers] = useState<ServerStatus[] | null>(null)
  const [uiConfigs, setUiConfigs] = useState<Record<string, MaskedUiServerConfig>>({})
  const [tasks, setTasks] = useState<ActiveTask[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)

  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [openMenu, setOpenMenu] = useState<string | null>(null)

  const [modalState, setModalState] = useState<
    | { mode: 'create' }
    | { mode: 'edit'; config: MaskedUiServerConfig }
    | null
  >(null)
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const refreshSeqRef = useRef(0)

  const refresh = useCallback(async () => {
    const seq = ++refreshSeqRef.current
    try {
      const [statusRes, configRes, taskRes] = await Promise.all([
        connection.rpc.call('/api', 'mcp-apps/servers/status', null),
        connection.rpc.call('/api', 'mcp-apps/servers/config', null).catch(() => null),
        connection.rpc.call('/api', 'mcp-apps/tasks/list', null).catch(() => null),
      ])
      if (!mountedRef.current || seq !== refreshSeqRef.current) return
      if (configRes && configRes.ok) {
        setUiConfigs(parseMaskedConfigs(configRes.value))
      }
      if (taskRes && taskRes.ok && Array.isArray(taskRes.value)) {
        setTasks(taskRes.value.map(parseActiveTask).filter((t): t is ActiveTask => t !== null))
      }
      if (!statusRes.ok) {
        setLoadError(statusRes.error.message)
        return
      }
      if (!Array.isArray(statusRes.value)) return
      setServers(statusRes.value.map(parseServerStatus).filter((s): s is ServerStatus => s !== null))
      setLoadError(null)
    } catch (err) {
      if (mountedRef.current && seq === refreshSeqRef.current) {
        setLoadError(err instanceof Error ? err.message : String(err))
      }
    }
  }, [connection])

  useEffect(() => {
    mountedRef.current = true
    void refresh()
    const interval = setInterval(() => {
      if (mountedRef.current) void refresh()
    }, STATUS_POLL_INTERVAL_MS)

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

  useEffect(() => {
    if (!openMenu) return
    const handleOutside = () => setOpenMenu(null)
    window.addEventListener('click', handleOutside)
    return () => {
      window.removeEventListener('click', handleOutside)
    }
  }, [openMenu])

  const filteredServers = useMemo(() => {
    if (!servers) return []
    const needle = search.trim().toLowerCase()
    return servers.filter(server => {
      if (statusFilter === 'connected' && (!server.connected || (server.oauth && server.oauth.state !== 'authenticated'))) {
        return false
      }
      if (statusFilter === 'attention' && !needsAttention(server)) {
        return false
      }
      if (needle === '') return true
      if (server.name.toLowerCase().includes(needle)) return true
      return (server.tools ?? []).some(t => t.rawName.toLowerCase().includes(needle))
    })
  }, [servers, search, statusFilter])

  const toggleExpanded = (name: string) => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  const handleConfirmRemove = async () => {
    if (!deleteTarget || deleting) return
    setDeleting(true)
    setDeleteError(null)
    try {
      const res = await connection.rpc.call('/api', 'mcp-apps/servers/remove', { server: deleteTarget })
      if (!res.ok) {
        setDeleteError(res.error.message)
        return
      }
      setDeleteTarget(null)
      void refresh()
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err))
    } finally {
      setDeleting(false)
    }
  }

  const openEditFor = async (name: string) => {
    let config = uiConfigs[name]
    if (!config) {
      try {
        const res = await connection.rpc.call('/api', 'mcp-apps/servers/config', null)
        if (res.ok) {
          const parsed = parseMaskedConfigs(res.value)
          setUiConfigs(parsed)
          config = parsed[name]
        }
      } catch {
        // Handled below
      }
    }
    if (config) {
      setModalState({ mode: 'edit', config })
    }
  }

  return (
    <div style={PAGE_STYLE} data-mcp-apps-connectors aria-label="MCP Servers">
      <style>{CONNECTORS_STYLE_CSS}</style>
      <div style={TOOLBAR_STYLE}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: '1 1 220px', minWidth: 180, flexWrap: 'wrap' }}>
          <div style={SEARCH_WRAPPER_STYLE}>
            <svg
              aria-hidden="true"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              style={SEARCH_ICON_STYLE}
            >
              <circle cx="7" cy="7" r="4.75" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.5 10.5L13.75 13.75" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search MCP servers…"
              aria-label="Search MCP servers"
              className="mcpConnControl"
              style={SEARCH_INPUT_STYLE}
            />
          </div>
          {showPluginAttribution ? (
            <span style={ATTRIBUTION_BADGE_STYLE} data-mcp-apps-attribution>
              Provided by dsh-mcp-apps
            </span>
          ) : null}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={FILTER_GROUP_STYLE} role="group" aria-label="Filter by connection status">
            {([
              { id: 'all', label: 'All' },
              { id: 'connected', label: 'Connected' },
              { id: 'attention', label: 'Needs attention' },
            ] as const).map(opt => {
              const active = statusFilter === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(opt.id)}
                  className="mcpConnControl"
                  style={active ? FILTER_BTN_ACTIVE_STYLE : FILTER_BTN_STYLE}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            onClick={() => setModalState({ mode: 'create' })}
            className="mcpConnPrimary"
            style={ADD_BTN_STYLE}
            data-mcp-apps-add-connector
          >
            + Add
          </button>
        </div>
      </div>

      {loadError ? (
        <div style={ERROR_BANNER_STYLE} role="alert">{loadError}</div>
      ) : null}

      {!servers ? (
        <div style={TABLE_STYLE} aria-busy="true" aria-live="polite" data-mcp-apps-skeleton-table>
          <span style={VISUALLY_HIDDEN_STYLE}>Loading MCP servers…</span>
          <div style={TABLE_HEADER_STYLE} aria-hidden="true">
            <div style={COL_HEADER_STYLE}>Connector</div>
            <div style={COL_HEADER_STYLE}>Type</div>
            <div style={COL_HEADER_STYLE}>Authorization</div>
            <div style={{ ...COL_HEADER_STYLE, textAlign: 'right' }}>Status</div>
          </div>
          {[0, 1, 2].map(idx => (
            <div key={idx} style={{ ...ROW_WRAPPER_STYLE, ...(idx === 2 ? { borderBottom: 'none' } : {}) }} data-mcp-apps-skeleton-row aria-hidden="true">
              <div style={TABLE_ROW_STYLE}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span className="mcpConnSkeleton" style={{ ...SKELETON_BLOCK_STYLE, width: 28, height: 28, borderRadius: 7 }} />
                  <span className="mcpConnSkeleton" style={{ ...SKELETON_BLOCK_STYLE, width: 104, height: 12 }} />
                </div>
                <span className="mcpConnSkeleton" style={{ ...SKELETON_BLOCK_STYLE, width: 64, height: 12 }} />
                <span className="mcpConnSkeleton" style={{ ...SKELETON_BLOCK_STYLE, width: 52, height: 12 }} />
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <span className="mcpConnSkeleton" style={{ ...SKELETON_BLOCK_STYLE, width: 72, height: 12 }} />
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : filteredServers.length === 0 ? (
        <div style={EMPTY_STATE_STYLE}>
          {servers.length === 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
              <span>No MCP servers configured yet.</span>
              <button
                type="button"
                onClick={() => setModalState({ mode: 'create' })}
                className="mcpConnPrimary"
                style={ADD_BTN_STYLE}
              >
                + Add
              </button>
            </div>
          ) : (
            'No MCP servers match your search or filter.'
          )}
        </div>
      ) : (
        <div style={TABLE_STYLE} role="table" aria-label="MCP servers">
          <div style={TABLE_HEADER_STYLE} role="row">
            <div role="columnheader" style={COL_HEADER_STYLE}>Connector</div>
            <div role="columnheader" style={COL_HEADER_STYLE}>Type</div>
            <div role="columnheader" style={COL_HEADER_STYLE}>Authorization</div>
            <div role="columnheader" style={{ ...COL_HEADER_STYLE, textAlign: 'right' }}>Status</div>
          </div>

          {filteredServers.map(server => (
            <ConnectorRow
              key={server.name}
              server={server}
              tasks={tasks.filter(t => t.serverName === server.name)}
              connection={connection}
              isExpanded={expanded.has(server.name)}
              menuOpen={openMenu === server.name}
              onToggleExpand={() => toggleExpanded(server.name)}
              onToggleMenu={e => {
                e.stopPropagation()
                setOpenMenu(prev => (prev === server.name ? null : server.name))
              }}
              onCloseMenu={() => setOpenMenu(null)}
              onEdit={() => {
                setOpenMenu(null)
                void openEditFor(server.name)
              }}
              onRemove={() => {
                setOpenMenu(null)
                setDeleteError(null)
                setDeleteTarget(server.name)
              }}
              onRefresh={() => { void refresh() }}
            />
          ))}
        </div>
      )}

      {modalState ? (
        <AddConnectorModal
          connection={connection}
          mode={modalState.mode}
          initialConfig={modalState.mode === 'edit' ? modalState.config : undefined}
          onClose={() => setModalState(null)}
          onSaved={() => { void refresh() }}
        />
      ) : null}

      {deleteTarget ? (
        <DeleteConfirmDialog
          targetName={deleteTarget}
          yamlDefined={Boolean(servers?.find(s => s.name === deleteTarget)?.yamlDefined)}
          deleting={deleting}
          error={deleteError}
          onCancel={() => {
            setDeleteTarget(null)
            setDeleteError(null)
          }}
          onConfirm={() => { void handleConfirmRemove() }}
        />
      ) : null}
    </div>
  )
}

function DeleteConfirmDialog({
  targetName,
  yamlDefined,
  deleting,
  error,
  onCancel,
  onConfirm,
}: {
  targetName: string
  yamlDefined?: boolean
  deleting: boolean
  error: string | null
  onCancel: () => void
  onConfirm: () => void
}) {
  const surface = useSurfaceColors()
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
  )

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog) {
      const focusables = getFocusableElements(dialog)
      focusables[0]?.focus()
    }
    return () => {
      const prev = previousFocusRef.current
      if (prev && prev.isConnected) {
        prev.focus()
      }
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleting) {
        e.preventDefault()
        onCancel()
        return
      }
      if (e.key === 'Tab' && dialogRef.current) {
        trapFocusInContainer(e, dialogRef.current)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [deleting, onCancel])

  return (
    <div
      style={MODAL_BACKDROP_STYLE}
      data-mcp-apps-delete-modal
      onClick={e => {
        if (e.target === e.currentTarget && !deleting) onCancel()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dsh-mcp-delete-title"
        style={{ ...DELETE_DIALOG_STYLE, ...surface }}
      >
        <h3 id="dsh-mcp-delete-title" style={{ margin: '0 0 8px 0', fontSize: 15, fontWeight: 600 }}>
          Remove connector &ldquo;{targetName}&rdquo;?
        </h3>
        <p style={{ margin: '0 0 14px 0', fontSize: 12, color: 'var(--dsw-alias-label-secondary, #4b5563)', lineHeight: 1.45 }}>
          {yamlDefined
            ? 'This connector is also defined in cordis.patch.yml, so it cannot be removed here: deleting only the UI copy would bring it back as a YAML server on the next start. Delete its cordis.patch.yml entry, then remove it.'
            : 'This will disconnect the server, remove its saved configuration, and clear any stored OAuth tokens.'}
        </p>
        {error ? (
          <div style={{ ...ERROR_BANNER_STYLE, marginBottom: 12 }} role="alert">{error}</div>
        ) : null}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button
            type="button"
            onClick={onCancel}
            disabled={deleting}
            className="mcpConnControl"
            style={SECONDARY_BTN_STYLE}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={deleting || yamlDefined}
            className="mcpConnPrimary"
            style={DANGER_BTN_STYLE}
            title={yamlDefined ? 'Delete the cordis.patch.yml entry first' : undefined}
          >
            {deleting ? 'Removing…' : 'Remove'}
          </button>
        </div>
      </div>
    </div>
  )
}

function ConnectorRow({
  server,
  tasks,
  connection,
  isExpanded,
  menuOpen,
  onToggleExpand,
  onToggleMenu,
  onCloseMenu,
  onEdit,
  onRemove,
  onRefresh,
}: {
  server: ServerStatus
  tasks: ActiveTask[]
  connection: ClientConnectionRpc
  isExpanded: boolean
  menuOpen: boolean
  onToggleExpand: () => void
  onToggleMenu: (e: React.MouseEvent) => void
  onCloseMenu: () => void
  onEdit: () => void
  onRemove: () => void
  onRefresh: () => void
}) {
  const surface = useSurfaceColors()
  const [actionError, setActionError] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const [cancellingTask, setCancellingTask] = useState<string | null>(null)
  const [flipMenuUp, setFlipMenuUp] = useState(false)
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!menuOpen) {
      setFlipMenuUp(false)
      return
    }
    const triggerRect = menuTriggerRef.current?.getBoundingClientRect()
    if (triggerRect && typeof window !== 'undefined' && window.innerHeight > 0) {
      setFlipMenuUp(triggerRect.bottom + 180 > window.innerHeight)
    }
    const firstItem = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
    firstItem?.focus()
  }, [menuOpen])

  useEffect(() => {
    if (!menuOpen) return
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onCloseMenu()
        menuTriggerRef.current?.focus()
      }
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [menuOpen, onCloseMenu])

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = menuRef.current
      ? Array.from(menuRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))
      : []
    if (items.length === 0) return
    const idx = items.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      items[(idx + 1) % items.length]?.focus()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      items[(idx - 1 + items.length) % items.length]?.focus()
    } else if (e.key === 'Home') {
      e.preventDefault()
      items[0]?.focus()
    } else if (e.key === 'End') {
      e.preventDefault()
      items[items.length - 1]?.focus()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onCloseMenu()
      menuTriggerRef.current?.focus()
    }
  }

  const isUiSource = server.source === 'ui'
  const canImport = server.source === 'yaml' && server.yamlImportBlocker === null
  const importBlocker = server.source === 'yaml' && typeof server.yamlImportBlocker === 'string' ? server.yamlImportBlocker : null
  const isRemote = server.transport === 'sse' || server.transport === 'streamable-http'
  const requiresInteractiveAuth = Boolean(
    server.oauth && server.oauth.state !== 'authenticated' && server.oauth.grantType !== 'client_credentials'
  )

  const handleConnect = async () => {
    setActionError(null)
    setConnecting(true)
    try {
      const res = await connection.rpc.call('/api', 'mcp-apps/oauth/authorize', { server: server.name })
      if (!res.ok) {
        setActionError(res.error.message)
        return
      }
      const value = res.value as { authorizeUrl?: unknown } | null
      if (!value || typeof value.authorizeUrl !== 'string') {
        setActionError('Host returned an invalid authorize response')
        return
      }
      window.open(value.authorizeUrl, '_blank', 'popup,noopener,noreferrer')
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setConnecting(false)
    }
  }

  const handleImport = async () => {
    setActionError(null)
    try {
      const res = await connection.rpc.call('/api', 'mcp-apps/servers/import-yaml', { name: server.name })
      if (!res.ok) {
        setActionError(res.error.message)
        return
      }
      onRefresh()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleReconnect = async () => {
    setActionError(null)
    setRetrying(true)
    try {
      const res = await connection.rpc.call('/api', 'mcp-apps/servers/retry', { server: server.name })
      if (!res.ok) setActionError(res.error.message)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setRetrying(false)
      onRefresh()
    }
  }

  const handleDisconnect = async () => {
    onCloseMenu()
    setActionError(null)
    setDisconnecting(true)
    try {
      const res = await connection.rpc.call('/api', 'mcp-apps/oauth/disconnect', { server: server.name })
      if (!res.ok) setActionError(res.error.message)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setDisconnecting(false)
      onRefresh()
    }
  }

  const handleCancelTask = async (task: ActiveTask) => {
    setActionError(null)
    setCancellingTask(task.taskId)
    try {
      const res = await connection.rpc.call('/api', 'mcp-apps/tasks/cancel', {
        server: task.serverName,
        taskId: task.taskId,
      })
      if (!res.ok) setActionError(res.error.message)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setCancellingTask(null)
      onRefresh()
    }
  }

  return (
    <div style={ROW_WRAPPER_STYLE} className="mcpConnRow" data-mcp-apps-connector-row={server.name}>
      <div style={TABLE_ROW_STYLE} role="row">
        {/* Column 1: Connector */}
        <div role="cell" style={{ minWidth: 0 }}>
          <button
            type="button"
            onClick={onToggleExpand}
            aria-expanded={isExpanded}
            className="mcpConnRowBtn"
            style={CONNECTOR_TOGGLE_BTN_STYLE}
            title={`Toggle tools for ${server.name}`}
          >
            <span
              aria-hidden="true"
              style={{ ...MONOGRAM_STYLE, background: monogramColor(server.name) }}
            >
              {monogramText(server.name)}
            </span>
            <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {server.name}
            </span>
            {tasks.length > 0 ? (
              <span style={TASK_COUNT_PILL_STYLE}>{tasks.length} running</span>
            ) : null}
          </button>
        </div>

        {/* Column 2: Type */}
        <div role="cell" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span>{isRemote ? 'Web' : 'Local'}</span>
          <span style={isUiSource ? CUSTOM_PILL_STYLE : YAML_PILL_STYLE} title={importBlocker ?? undefined}>
            {isUiSource ? 'Custom' : importBlocker ? 'YAML (advanced)' : 'YAML'}
          </span>
        </div>

        {/* Column 3: Authorization */}
        <div role="cell" style={MUTED_CELL_STYLE}>
          {authorizationLabel(server)}
        </div>

        {/* Column 4: Status + Overflow menu */}
        <div role="cell" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, position: 'relative' }}>
          {requiresInteractiveAuth ? (
            <button
              type="button"
              onClick={() => { void handleConnect() }}
              disabled={connecting}
              className="mcpConnControl"
              style={CONNECT_ACTION_BTN_STYLE}
            >
              {connecting ? 'Connecting…' : 'Connect'}
            </button>
          ) : server.connected ? (
            <span style={CONNECTED_STATUS_STYLE}>
              <span aria-hidden="true" style={{ color: 'var(--dsw-alias-state-success-primary, #059669)' }}>✓</span>
              <span style={MUTED_CELL_STYLE}>
                {server.toolCount} {server.toolCount === 1 ? 'tool' : 'tools'}
                {server.uiToolCount > 0 ? ` (${server.uiToolCount} UI)` : ''}
                {server.skillCount !== undefined ? ` · ${server.skillCount} skills` : ''}
              </span>
              {server.skillError ? <span title={server.skillError} style={{ color: 'var(--dsw-alias-state-warning-primary, #b54708)', fontSize: 12 }}>Skill: {server.skillError}</span> : null}
              {server.instructionsError ? <span title={server.instructionsError} style={{ color: 'var(--dsw-alias-state-warning-primary, #b54708)', fontSize: 12 }}>Instructions: {server.instructionsError}</span> : null}
            </span>
          ) : (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span aria-hidden="true" style={{ color: 'var(--dsw-alias-state-warning-primary, #b54708)' }}>⚠</span>
              <button
                type="button"
                onClick={() => { void handleReconnect() }}
                disabled={retrying}
                className="mcpConnPrimary"
                style={RECONNECT_ACTION_BTN_STYLE}
              >
                {retrying ? 'Reconnecting…' : 'Reconnect'}
              </button>
            </span>
          )}

          <button
            ref={menuTriggerRef}
            type="button"
            onClick={onToggleMenu}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={`Actions for ${server.name}`}
            className="mcpConnControl"
            style={OVERFLOW_BTN_STYLE}
            data-mcp-apps-menu-trigger={server.name}
          >
            ⋯
          </button>

          {menuOpen ? (
            <div
              ref={menuRef}
              role="menu"
              onKeyDown={handleMenuKeyDown}
              style={flipMenuUp ? { ...MENU_POPOVER_STYLE, ...surface, bottom: '100%', top: 'auto', marginBottom: 4 } : { ...MENU_POPOVER_STYLE, ...surface }}
              data-mcp-apps-menu={server.name}
              data-flip-up={flipMenuUp ? 'true' : undefined}
              onClick={e => e.stopPropagation()}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onCloseMenu()
                  onToggleExpand()
                }}
                className="mcpConnMenuItem"
                style={MENU_ITEM_STYLE}
              >
                {isExpanded ? 'Hide tools' : 'View tools'}
              </button>
              {isUiSource ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    menuTriggerRef.current?.focus()
                    onEdit()
                  }}
                  className="mcpConnMenuItem"
                  style={MENU_ITEM_STYLE}
                >
                  Edit
                </button>
              ) : null}
              {server.oauth?.state === 'authenticated' ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { void handleDisconnect() }}
                  disabled={disconnecting}
                  className="mcpConnMenuItem"
                  style={MENU_ITEM_STYLE}
                >
                  {disconnecting ? 'Disconnecting…' : 'Disconnect'}
                </button>
              ) : null}
              {canImport ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onCloseMenu()
                    void handleImport()
                  }}
                  className="mcpConnMenuItem"
                  style={MENU_ITEM_STYLE}
                >
                  Import to UI
                </button>
              ) : null}
              {isUiSource && server.yamlDefined ? (
                // Stays a focusable menuitem so the roving Arrow/Home/End model
                // keeps working, and opens the confirmation dialog, which is
                // where the reason lives for keyboard and AT users.
                <button
                  type="button"
                  role="menuitem"
                  aria-disabled="true"
                  title="Defined in cordis.patch.yml — delete that entry before removing it here"
                  onClick={() => {
                    menuTriggerRef.current?.focus()
                    onRemove()
                  }}
                  className="mcpConnMenuItem"
                  style={{ ...MENU_ITEM_STYLE, opacity: 0.6 }}
                  data-mcp-apps-remove-blocked={server.name}
                >
                  Remove (YAML entry first)
                </button>
              ) : null}
              {isUiSource && !server.yamlDefined ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    menuTriggerRef.current?.focus()
                    onRemove()
                  }}
                  className="mcpConnMenuItem"
                  style={{ ...MENU_ITEM_STYLE, color: 'var(--dsw-alias-state-error-primary, #b42318)' }}
                >
                  Remove
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {actionError || (!isExpanded && server.lastError) ? (
        <div style={INLINE_ERROR_STYLE} role="status">
          {actionError ?? server.lastError}
        </div>
      ) : null}

      {isExpanded ? (
        <div style={DRAWER_STYLE} data-mcp-apps-connector-detail={server.name}>
          {server.lastError ? (
            <div style={{ ...ERROR_BANNER_STYLE, marginBottom: 8 }}>{server.lastError}</div>
          ) : null}

          {tasks.length > 0 ? (
            <div style={{ marginBottom: 10 }} data-mcp-apps-connector-tasks={server.name}>
              <div style={GROUP_LABEL_STYLE}>Active tasks ({tasks.length})</div>
              {tasks.map(task => (
                <div key={task.taskId} style={TASK_ROW_STYLE}>
                  <span style={TASK_BADGE_STYLE}>{task.status}</span>
                  <span style={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {task.rawToolName}{task.statusMessage ? ` — ${task.statusMessage}` : ''}
                  </span>
                  <button
                    type="button"
                    disabled={!task.cancellable || cancellingTask === task.taskId}
                    onClick={() => { void handleCancelTask(task) }}
                    style={SMALL_BTN_STYLE}
                  >
                    {cancellingTask === task.taskId ? 'Cancelling…' : 'Cancel'}
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <ToolsDrawer serverName={server.name} tools={server.tools ?? []} />
        </div>
      ) : null}
    </div>
  )
}

const CONNECTORS_STYLE_CSS = `
@keyframes dshMcpAppsConnSkeletonPulse {
  0% { opacity: 1; }
  40% { opacity: 0.55; }
  80%, 100% { opacity: 1; }
}
.mcpConnSkeleton {
  animation: dshMcpAppsConnSkeletonPulse 2s cubic-bezier(0.36, 0, 0.64, 1) infinite;
}
@media (prefers-reduced-motion: reduce) {
  .mcpConnSkeleton {
    animation: none;
  }
}
.mcpConnControl:focus-visible,
.mcpConnPrimary:focus-visible,
.mcpConnRowBtn:focus-visible,
.mcpConnMenuItem:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, #2563eb);
  outline-offset: 1px;
}
.mcpConnControl:hover:not(:disabled),
.mcpConnMenuItem:hover:not(:disabled) {
  background: color-mix(in srgb, currentColor 6%, transparent);
}
.mcpConnRow:hover {
  background: color-mix(in srgb, currentColor 3%, transparent);
}
.mcpConnPrimary:hover:not(:disabled) {
  filter: brightness(0.92);
}
.mcpConnControl:disabled,
.mcpConnPrimary:disabled,
.mcpConnMenuItem:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
`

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

const SKELETON_BLOCK_STYLE: React.CSSProperties = {
  display: 'inline-block',
  borderRadius: 6,
  background: 'color-mix(in srgb, currentColor 12%, transparent)',
}

const PAGE_STYLE: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
  padding: '12px 4px',
  fontSize: 13,
  color: 'var(--dsw-alias-label-primary, inherit)',
}

const TOOLBAR_STYLE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  flexWrap: 'wrap',
}

const SEARCH_WRAPPER_STYLE: React.CSSProperties = {
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  flex: '1 1 180px',
  maxWidth: 280,
}

const SEARCH_ICON_STYLE: React.CSSProperties = {
  position: 'absolute',
  left: 10,
  pointerEvents: 'none',
  color: 'var(--dsw-alias-label-tertiary, #6b7280)',
}

const SEARCH_INPUT_STYLE: React.CSSProperties = {
  font: 'inherit',
  fontSize: 12,
  padding: '6px 10px 6px 28px',
  borderRadius: 'var(--dsw-radius-sm, 8px)',
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.16))',
  background: 'transparent',
  color: 'inherit',
  width: '100%',
  boxSizing: 'border-box',
}

const ATTRIBUTION_BADGE_STYLE: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary, #6b7280)',
  whiteSpace: 'nowrap',
}

const FILTER_GROUP_STYLE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: 2,
  borderRadius: 'var(--dsw-radius-sm, 8px)',
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.14))',
  gap: 2,
}

const FILTER_BTN_STYLE: React.CSSProperties = {
  font: 'inherit',
  fontSize: 11,
  fontWeight: 500,
  padding: '4px 8px',
  borderRadius: 6,
  border: 'none',
  background: 'transparent',
  color: 'var(--dsw-alias-label-secondary, #4b5563)',
  cursor: 'pointer',
}

const FILTER_BTN_ACTIVE_STYLE: React.CSSProperties = {
  ...FILTER_BTN_STYLE,
  fontWeight: 600,
  background: 'color-mix(in srgb, currentColor 10%, transparent)',
  color: 'var(--dsw-alias-label-primary, inherit)',
}

const ADD_BTN_STYLE: React.CSSProperties = {
  font: 'inherit',
  fontSize: 12,
  fontWeight: 600,
  padding: '6px 12px',
  borderRadius: 'var(--dsw-radius-sm, 8px)',
  border: '1px solid transparent',
  background: 'var(--dsw-alias-state-info-primary, #2563eb)',
  color: '#ffffff',
  cursor: 'pointer',
}

const TABLE_STYLE: React.CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12))',
  borderRadius: 'var(--dsw-radius-md, 12px)',
  overflow: 'visible',
}

const GRID_COLUMNS = 'minmax(160px, 2fr) minmax(110px, 1fr) minmax(100px, 1fr) minmax(140px, 1.3fr)'

const TABLE_HEADER_STYLE: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: GRID_COLUMNS,
  alignItems: 'center',
  gap: 12,
  padding: '8px 14px',
  borderBottom: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.1))',
  background: 'color-mix(in srgb, currentColor 3%, transparent)',
}

const COL_HEADER_STYLE: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-tertiary, #6b7280)',
}

const ROW_WRAPPER_STYLE: React.CSSProperties = {
  borderBottom: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08))',
}

const TABLE_ROW_STYLE: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: GRID_COLUMNS,
  alignItems: 'center',
  gap: 12,
  padding: '10px 14px',
}

const CONNECTOR_TOGGLE_BTN_STYLE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 10,
  maxWidth: '100%',
  padding: 0,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
}

const MONOGRAM_STYLE: React.CSSProperties = {
  width: 28,
  height: 28,
  borderRadius: 7,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: '#ffffff',
  fontSize: 11,
  fontWeight: 700,
  flex: '0 0 auto',
}

const CUSTOM_PILL_STYLE: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  padding: '1px 6px',
  borderRadius: 999,
  background: 'color-mix(in srgb, var(--dsw-alias-state-info-primary, #2563eb) 14%, transparent)',
  color: 'var(--dsw-alias-state-info-primary, #2563eb)',
}

const YAML_PILL_STYLE: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  padding: '1px 6px',
  borderRadius: 999,
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.14))',
  color: 'var(--dsw-alias-label-secondary, #6b7280)',
}

const MUTED_CELL_STYLE: React.CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary, #6b7280)',
}

const CONNECTED_STATUS_STYLE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  fontSize: 12,
}

const CONNECT_ACTION_BTN_STYLE: React.CSSProperties = {
  font: 'inherit',
  fontSize: 11,
  fontWeight: 600,
  padding: '4px 10px',
  borderRadius: 6,
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.2))',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
}

const RECONNECT_ACTION_BTN_STYLE: React.CSSProperties = {
  ...CONNECT_ACTION_BTN_STYLE,
  border: '1px solid transparent',
  background: 'var(--dsw-alias-state-info-primary, #2563eb)',
  color: '#ffffff',
}

const OVERFLOW_BTN_STYLE: React.CSSProperties = {
  font: 'inherit',
  fontSize: 14,
  lineHeight: 1,
  padding: '3px 7px',
  borderRadius: 6,
  border: '1px solid transparent',
  background: 'transparent',
  color: 'var(--dsw-alias-label-secondary, #6b7280)',
  cursor: 'pointer',
}

const MENU_POPOVER_STYLE: React.CSSProperties = {
  position: 'absolute',
  top: 'calc(100% + 4px)',
  right: 0,
  minWidth: 140,
  padding: 4,
  borderRadius: 'var(--dsw-radius-sm, 8px)',
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.14))',
  background: 'var(--dsw-alias-bg-elevated, Canvas)',
  color: 'var(--dsw-alias-label-primary, CanvasText)',
  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.14)',
  display: 'flex',
  flexDirection: 'column',
  zIndex: 50,
}

const MENU_ITEM_STYLE: React.CSSProperties = {
  font: 'inherit',
  fontSize: 12,
  textAlign: 'left',
  padding: '6px 10px',
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
}

const INLINE_ERROR_STYLE: React.CSSProperties = {
  padding: '0 14px 8px 52px',
  fontSize: 11,
  color: 'var(--dsw-alias-state-error-primary, #b42318)',
}

const DRAWER_STYLE: React.CSSProperties = {
  padding: '10px 14px 12px 52px',
  borderTop: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.06))',
  background: 'color-mix(in srgb, currentColor 2%, transparent)',
}

const GROUP_LABEL_STYLE: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: 0.4,
  color: 'var(--dsw-alias-label-tertiary, #6b7280)',
  marginBottom: 4,
}

const TASK_COUNT_PILL_STYLE: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  padding: '1px 6px',
  borderRadius: 999,
  background: 'color-mix(in srgb, var(--dsw-alias-state-info-primary, #2563eb) 14%, transparent)',
  color: 'var(--dsw-alias-state-info-primary, #2563eb)',
  flex: '0 0 auto',
}

const TASK_ROW_STYLE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '4px 0',
  fontSize: 12,
}

const TASK_BADGE_STYLE: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  padding: '1px 6px',
  borderRadius: 999,
  background: 'color-mix(in srgb, var(--dsw-alias-state-info-primary, #2563eb) 14%, transparent)',
  color: 'var(--dsw-alias-state-info-primary, #2563eb)',
}

const SMALL_BTN_STYLE: React.CSSProperties = {
  font: 'inherit',
  fontSize: 11,
  padding: '2px 8px',
  borderRadius: 6,
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.16))',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
}

const EMPTY_STATE_STYLE: React.CSSProperties = {
  padding: 24,
  textAlign: 'center',
  fontSize: 13,
  color: 'var(--dsw-alias-label-secondary, #6b7280)',
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12))',
  borderRadius: 'var(--dsw-radius-md, 12px)',
}

const ERROR_BANNER_STYLE: React.CSSProperties = {
  padding: '8px 12px',
  borderRadius: 8,
  fontSize: 12,
  background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #b42318) 10%, transparent)',
  color: 'var(--dsw-alias-state-error-primary, #b42318)',
}

const MODAL_BACKDROP_STYLE: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  background: 'rgba(0, 0, 0, 0.45)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 16,
  zIndex: 9999,
}

const DELETE_DIALOG_STYLE: React.CSSProperties = {
  width: '100%',
  maxWidth: 380,
  borderRadius: 'var(--dsw-radius-lg, 14px)',
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.16))',
  background: 'var(--dsw-alias-bg-elevated, Canvas)',
  color: 'var(--dsw-alias-label-primary, CanvasText)',
  boxShadow: '0 16px 40px rgba(0, 0, 0, 0.2)',
  padding: 18,
}

const SECONDARY_BTN_STYLE: React.CSSProperties = {
  font: 'inherit',
  fontSize: 12,
  fontWeight: 600,
  padding: '6px 12px',
  borderRadius: 8,
  border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.2))',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
}

const DANGER_BTN_STYLE: React.CSSProperties = {
  font: 'inherit',
  fontSize: 12,
  fontWeight: 600,
  padding: '6px 14px',
  borderRadius: 8,
  border: '1px solid transparent',
  background: 'var(--dsw-alias-state-error-primary, #b42318)',
  color: '#ffffff',
  cursor: 'pointer',
}
