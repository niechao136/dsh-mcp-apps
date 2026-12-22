import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { appArtifactAddress } from '../artifact'
import { openArtifactInSidebar, useArtifactNavigationAvailable } from './artifact-store'
import { SidebarOwnedPlaceholder, useArtifactOwner } from './artifacts'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { AppBridge, buildAllowAttribute } from '@modelcontextprotocol/ext-apps/app-bridge'
import { withContentSecurityPolicy } from './csp'

export type ClientConnectionRpc = Pick<ConnectionHandle, 'rpc'>

export interface UiToolInfo {
  publicName: string
  rawName: string
  resourceUri: string
  serverName?: string
}

export interface McpAppToolViewProps {
  tool: UiToolInfo
  connection: ClientConnectionRpc
  block: ToolCallViewProps['block']
  /** Session hosting this tool call (from the slot's standard props). */
  sessionId?: string
  /** Explicit artifact address (sidebar mode resolves it from its own resource). */
  artifactAddress?: string
  /** Sidebar mode: this view is itself the sidebar owner. */
  variant?: 'inline' | 'sidebar'
}

interface SettledAppCall {
  serverName: string
  rawToolName: string
  resourceUri: string
  sessionToken?: string
  arguments: Record<string, unknown>
  result: unknown
}

interface ResourceData {
  uri: string
  html: string
  csp?: Record<string, string[]>
  permissions?: Record<string, string[]>
}

/**
 * The minimal surface `ResilientPostMessageTransport` needs from the iframe's
 * `contentWindow` — just enough to send a message and to identify the sender
 * of an incoming one. Narrower than `Window` so tests can pass a plain
 * `{ postMessage }` stand-in without an unsafe cast (a real `Window` /
 * `iframe.contentWindow` already satisfies this structurally).
 */
export interface MessageTargetWindow {
  postMessage(message: unknown, targetOrigin: string): void
}

/**
 * Custom transport for AppBridge that attaches window.addEventListener('message')
 * immediately and buffers incoming messages from the target iframe until
 * bridge.connect() completes and onmessage is ready.
 */
export class ResilientPostMessageTransport {
  private targetWindow: MessageTargetWindow | null = null
  private messageListener: (event: MessageEvent) => void
  private earlyQueue: unknown[] = []
  private isStarted = false

  public onmessage?: (message: unknown) => void
  public onerror?: (error: Error) => void
  public onclose?: () => void
  public sessionId?: string

  constructor(targetWindow: MessageTargetWindow | null) {
    this.targetWindow = targetWindow

    this.messageListener = (event: MessageEvent) => {
      // If targetWindow is set, verify event.source matches the iframe
      if (this.targetWindow && event.source !== this.targetWindow) {
        return
      }

      const data = event.data
      if (typeof data !== 'object' || data === null || (data as { jsonrpc?: string }).jsonrpc !== '2.0') {
        return
      }

      if (this.isStarted && this.onmessage) {
        this.onmessage(data)
      } else {
        this.earlyQueue.push(data)
      }
    }

    window.addEventListener('message', this.messageListener)
  }

  setTarget(target: MessageTargetWindow) {
    this.targetWindow = target
  }

  async start(): Promise<void> {
    this.isStarted = true
    while (this.earlyQueue.length > 0) {
      const msg = this.earlyQueue.shift()
      if (this.onmessage) {
        this.onmessage(msg)
      }
    }
  }

  async send(message: unknown): Promise<void> {
    if (!this.targetWindow) {
      console.warn('mcp-apps: Cannot postMessage - target window is not available')
      return
    }
    this.targetWindow.postMessage(message, '*')
  }

  async close(): Promise<void> {
    this.isStarted = false
    this.earlyQueue = []
    window.removeEventListener('message', this.messageListener)
    this.onclose?.()
  }
}

export interface BridgeLifecycleOptions {
  contentWindow: MessageTargetWindow
  sessionToken: string
  serverName?: string
  hostInfo?: { name: string; version: string }
  rpcCall: ClientConnectionRpc['rpc']['call']
}

export interface BridgeLifecycleHandle {
  bridge: AppBridge
  transport: ResilientPostMessageTransport
  /**
   * Fully disposes this bridge/transport: optionally notifies the view
   * (`ui/resource-teardown`) first, then closes the transport (removing its
   * `window` message listener) and the bridge (aborting in-flight requests,
   * clearing timers). Idempotent — a second call is a no-op.
   *
   * Notifying the view (`notifyView: true`) MUST happen before the close,
   * since closing tears down the underlying transport a request would need
   * to send through. Only pass `true` once it's known the iframe will NOT
   * be immediately reused by a fresh bridge (a genuine final unmount) —
   * notifying a still-live, about-to-be-reused iframe races/corrupts the
   * next session's handshake. Pass `false` for a React StrictMode dev-mode
   * remount or any other supersession.
   */
  dispose(notifyView: boolean): void
}

/**
 * Creates a transport + `AppBridge` pair wired to forward MCP calls through
 * `rpcCall`, and connects it. Extracted from `McpAppToolView`'s bridge
 * `useLayoutEffect` so the creation/disposal lifecycle — the part
 * responsible for a past bug where a React StrictMode dev-mode remount
 * (mount → cleanup → mount) left the first bridge instance undisposed while
 * only its transport was closed — can be exercised directly in a test
 * without needing a full DOM/React render.
 */
export function createBridgeLifecycle(options: BridgeLifecycleOptions): BridgeLifecycleHandle {
  const { contentWindow, sessionToken, serverName, rpcCall } = options
  const hostInfo = options.hostInfo ?? { name: 'DeepSeek Harness', version: __PKG_VERSION__ }

  const transport = new ResilientPostMessageTransport(contentWindow)
  const bridge = new AppBridge(null, hostInfo, {
    serverTools: {},
    serverResources: {},
    message: { text: {} },
  })

  bridge.oncalltool = async (params, extra) => {
    const res = await rpcCall('/api', 'mcp-apps/tools/call', {
      sessionToken,
      server: serverName,
      name: params.name,
      arguments: params.arguments ?? {},
    }, extra?.signal)
    if (!res.ok) throw new Error(res.error.message)
    return res.value as never
  }

  bridge.onlistresources = async (_params, extra) => {
    const res = await rpcCall('/api', 'mcp-apps/resources/list', {
      server: serverName,
      sessionToken,
    }, extra?.signal)
    if (!res.ok) throw new Error(res.error.message)
    return res.value as never
  }

  bridge.onreadresource = async (params, extra) => {
    const res = await rpcCall('/api', 'mcp-apps/resources/read-raw', {
      server: serverName,
      uri: params.uri,
      sessionToken,
    }, extra?.signal)
    if (!res.ok) throw new Error(res.error.message)
    return res.value as never
  }

  bridge.onmessage = async (params, extra) => {
    const res = await rpcCall('/api', 'mcp-apps/messages', {
      sessionToken,
      server: serverName,
      role: params.role,
      content: params.content as unknown,
    }, extra?.signal)
    if (!res.ok) throw new Error(res.error.message)
    return res.value as never
  }

  void bridge.connect(transport).catch(err => {
    console.error('mcp-apps: bridge.connect failed', err)
  })

  let disposed = false
  return {
    bridge,
    transport,
    dispose(notifyView: boolean) {
      if (disposed) return
      disposed = true
      const run = async () => {
        if (notifyView) {
          await bridge.teardownResource({}).catch(() => void 0)
        }
        await bridge.close().catch(() => void 0)
      }
      void run()
    },
  }
}

export function McpAppToolView({ tool, connection, block, sessionId, artifactAddress: explicitAddress, variant = 'inline' }: McpAppToolViewProps) {
  const [localExpanded, setLocalExpanded] = useState(true)
  const navigationAvailable = useArtifactNavigationAvailable()
  const isExpanded = localExpanded

  const toggleExpanded = () => {
    setLocalExpanded(!localExpanded)
  }

  const settledBlock = 'phase' in block ? undefined : block
  const call = useMemo(() => settledBlock ? resolveSettledAppCall(settledBlock, tool) : null, [settledBlock, tool])
  const sessionToken = call?.sessionToken
  const resourceUri = call?.resourceUri
  const argsRaw = settledBlock?.call?.argsRaw
  const serverName = call?.serverName
  const blockSeq = settledBlock && 'seq' in settledBlock && typeof (settledBlock as { seq?: unknown }).seq === 'number'
    ? (settledBlock as { seq: number }).seq
    : undefined
  const artifactAddress = explicitAddress ?? (sessionId && blockSeq !== undefined ? appArtifactAddress(sessionId, blockSeq) : undefined)
  const ownership = useArtifactOwner(artifactAddress, variant)
  const sidebarHasOwnership = variant === 'inline' && ownership.sidebarOwns

  const [resource, setResource] = useState<ResourceData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [height, setHeight] = useState<number>(360)
  const [activeSrcDoc, setActiveSrcDoc] = useState<string | null>(null)
  const [navCount, setNavCount] = useState<number>(0)
  const iframeRef = useRef<HTMLIFrameElement>(null)

  const connectionRef = useRef(connection)
  connectionRef.current = connection

  const bridgeRef = useRef<AppBridge | null>(null)
  const transportRef = useRef<ResilientPostMessageTransport | null>(null)
  const isInitializedRef = useRef(false)

  // Sliding window resize tracking
  const resizeTimestampsRef = useRef<number[]>([])
  const pendingHeightRef = useRef<number | null>(null)
  const resetTimerRef = useRef<NodeJS.Timeout | null>(null)

  // Clear error and reset navigation counter when call targets change
  useEffect(() => {
    setError(null)
    setNavCount(0)
  }, [sessionToken, resourceUri, argsRaw])

  // 1. Fetch UI HTML resource once settled call parameters are available
  useEffect(() => {
    if (!sessionToken || !resourceUri) return
    const controller = new AbortController()

    connectionRef.current.rpc.call(
      '/api',
      'mcp-apps/resources/read',
      { uri: resourceUri, server: serverName, sessionToken },
      controller.signal
    ).then((res) => {
      if (!res.ok) throw new Error(res.error.message)
      setResource(res.value as ResourceData)
    }).catch((err) => {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : String(err))
      }
    })

    return () => controller.abort()
  }, [sessionToken, resourceUri, serverName])

  const htmlWithCsp = useMemo(() => {
    if (!resource) return null
    return withContentSecurityPolicy(resource.html, resource.csp, resource.permissions)
  }, [resource])

  // 2. Establish bridge and transport via useLayoutEffect, delaying srcDoc assignment until ready.
  //
  // Cleanup always fully disposes the bridge/transport THIS invocation created
  // (closed over locally, never read back off the shared refs) so a React
  // StrictMode dev-mode remount (mount -> cleanup -> mount) can't leave a
  // stale bridge undisposed. Disposal itself never sends `ui/resource-teardown`
  // to the view (that would race a reused iframe's next handshake) — that
  // notification is deferred one macrotask so we can tell a StrictMode/
  // dependency-change remount (a fresh bridge attaches to the refs before the
  // timer fires) apart from a genuine final unmount (nothing does, so the
  // timer proceeds and notifies the view before disposing for good).
  useLayoutEffect(() => {
    if (!sessionToken || !htmlWithCsp) return
    const iframe = iframeRef.current
    if (!iframe) return

    const contentWindow = iframe.contentWindow
    if (!contentWindow) return

    const handle = createBridgeLifecycle({
      contentWindow,
      sessionToken,
      serverName,
      rpcCall: (channel, endpoint, payload, signal) => connectionRef.current.rpc.call(channel, endpoint, payload, signal),
    })
    const { bridge, transport } = handle
    bridgeRef.current = bridge
    transportRef.current = transport
    isInitializedRef.current = false

    let lastHeight = 360
    let disposed = false

    // Sliding-window resize defense: 1000ms window, max 10 events, flushes final height on unlock
    bridge.onsizechange = (params) => {
      if (typeof params.height !== 'number') return
      const now = Date.now()
      const windowMs = 1000
      const maxEvents = 10

      resizeTimestampsRef.current = resizeTimestampsRef.current.filter(t => now - t < windowMs)
      const clamped = Math.max(160, Math.min(Math.round(params.height), 1200))
      pendingHeightRef.current = clamped

      if (resizeTimestampsRef.current.length >= maxEvents) {
        if (!resetTimerRef.current) {
          const oldest = resizeTimestampsRef.current[0] ?? now
          const waitTime = Math.max(50, windowMs - (now - oldest))
          resetTimerRef.current = setTimeout(() => {
            resetTimerRef.current = null
            if (pendingHeightRef.current !== null && !disposed) {
              lastHeight = pendingHeightRef.current
              setHeight(pendingHeightRef.current)
            }
          }, waitTime)
        }
        return
      }

      resizeTimestampsRef.current.push(now)
      if (Math.abs(clamped - lastHeight) >= 6) {
        lastHeight = clamped
        requestAnimationFrame(() => {
          if (!disposed) setHeight(clamped)
        })
      }
    }

    bridge.oninitialized = () => {
      if (disposed) return
      isInitializedRef.current = true
      bridge.sendToolInput({ arguments: call?.arguments ?? {} })
        .then(() => {
          if (call?.result) {
            const resPayload = (typeof call.result === 'object' && call.result !== null)
              ? (call.result as Record<string, unknown>)
              : { content: [{ type: 'text', text: String(call.result ?? '') }] }
            void bridge.sendToolResult(resPayload as never)
          }
        })
        .catch((err) => console.warn('mcp-apps: error sending tool input/result', err))
    }

    // Assign srcDoc only once listener and bridge are ready
    setActiveSrcDoc(htmlWithCsp)

    return () => {
      disposed = true
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current)
        resetTimerRef.current = null
      }

      // Detach this bridge/transport pair from the shared refs immediately,
      // so a subsequent (re)mount's effect body doesn't have to fight over
      // ownership of them.
      if (bridgeRef.current === bridge) bridgeRef.current = null
      if (transportRef.current === transport) transportRef.current = null

      // Defer the actual disposal by one macrotask so we can tell a
      // StrictMode dev-mode remount (or a dependency change reusing the same
      // iframe) apart from a genuine final unmount: if a fresh bridge has
      // attached to the refs by the time this runs, the iframe is being
      // reused, and we must NOT send `ui/resource-teardown` to it (that would
      // race the new session's handshake) — just close this one quietly.
      // Otherwise nothing replaced it: notify the view for real, then close.
      // (The notification has to happen before the close, since closing
      // tears down the transport a request would need to send through — so
      // this can't be "close now, decide whether to notify later".)
      setTimeout(() => {
        const wasReused = Boolean(bridgeRef.current || transportRef.current)
        handle.dispose(!wasReused)
      }, 0)
    }
  }, [sessionToken, resourceUri, htmlWithCsp])

  // Send tool result if result arrives after initialization
  useEffect(() => {
    if (isInitializedRef.current && bridgeRef.current && call?.result) {
      const resPayload = (typeof call.result === 'object' && call.result !== null)
        ? (call.result as Record<string, unknown>)
        : { content: [{ type: 'text', text: String(call.result ?? '') }] }
      void bridgeRef.current.sendToolResult(resPayload as never)
    }
  }, [call?.result])

  // Navigation tripwire: disallow navigation away from synthetic srcDoc
  const handleIframeLoad = () => {
    setNavCount(c => {
      const next = c + 1
      if (next > 1) {
        setError('Navigation within MCP App iframe is disabled')
        bridgeRef.current?.teardownResource({}).catch(() => void 0)
      }
      return next
    })
  }

  if (!call) {
    return (
      <div style={CARD_STYLE} data-mcp-app-tool={tool.rawName}>
        Waiting for MCP App result…
      </div>
    )
  }

  if (error) {
    return (
      <div style={{ ...CARD_STYLE, padding: 12, color: '#b42318' }} role="alert">
        {error}
      </div>
    )
  }

  if (variant === 'inline' && sidebarHasOwnership && artifactAddress) {
    return <SidebarOwnedPlaceholder address={artifactAddress} />
  }

  if (!resource) {
    return (
      <div style={CARD_STYLE} data-mcp-app-tool={tool.rawName}>
        Loading MCP App…
      </div>
    )
  }

  const allowAttr = typeof buildAllowAttribute === 'function' ? buildAllowAttribute(resource.permissions) : undefined

  return (
    <div style={CARD_STYLE} data-mcp-app-tool={tool.rawName}>
      <div
        style={{
          ...TITLE_STYLE,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          cursor: 'pointer',
          userSelect: 'none',
        }}
        onClick={toggleExpanded}
        title="Click to expand or collapse MCP App"
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span>{tool.rawName}</span>
          <span
            style={{
              fontSize: 10,
              padding: '1px 6px',
              borderRadius: 8,
              background: 'rgba(16, 185, 129, 0.15)',
              color: '#059669',
              fontWeight: 500,
            }}
          >
            Interactive App
          </span>
        </div>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {navigationAvailable && variant === 'inline' && artifactAddress && !sidebarHasOwnership ? (
            <button
              type="button"
              className="mcp-apps-open-sidebar"
              data-mcp-app-open-sidebar={artifactAddress}
              onClick={(event) => { event.stopPropagation(); openArtifactInSidebar(artifactAddress) }}
            >
              在侧边栏打开
            </button>
          ) : null}
          <span style={{ fontSize: 11, opacity: 0.6 }}>
            {isExpanded ? 'Collapse ▲' : 'Expand ▼'}
          </span>
        </span>
      </div>
      <div
        style={{
          height: isExpanded ? `${height}px` : '0px',
          visibility: isExpanded ? 'visible' : 'hidden',
          contain: 'strict',
          overflow: 'hidden',
          transition: 'height 0.15s ease',
        }}
      >
        <iframe
          ref={iframeRef}
          title={`${tool.rawName} MCP App`}
          sandbox="allow-scripts allow-forms allow-downloads"
          allow={allowAttr || undefined}
          srcDoc={activeSrcDoc ?? undefined}
          onLoad={handleIframeLoad}
          style={{
            display: 'block',
            width: '100%',
            minHeight: '160px',
            height: `${height}px`,
            border: 0,
            background: 'transparent',
          }}
        />
      </div>
    </div>
  )
}

function resolveSettledAppCall(block: { meta?: unknown; call: { argsRaw: string } | null }, tool: UiToolInfo): SettledAppCall | null {
  const meta = block.meta
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return null
  const app = (meta as { mcpApp?: unknown }).mcpApp
  if (typeof app !== 'object' || app === null || Array.isArray(app)) return null

  const info = app as {
    serverName?: string
    rawToolName?: string
    resourceUri?: string
    sessionToken?: string
    result?: unknown
  }

  if (info.rawToolName !== tool.rawName || info.resourceUri !== tool.resourceUri) return null

  let args: Record<string, unknown> = {}
  try {
    const raw = block.call?.argsRaw
    if (raw) {
      args = JSON.parse(raw) as Record<string, unknown>
    }
  } catch {
  }

  return {
    serverName: info.serverName ?? tool.serverName ?? '',
    rawToolName: info.rawToolName,
    resourceUri: info.resourceUri,
    sessionToken: info.sessionToken,
    arguments: args,
    result: info.result,
  }
}

const CARD_STYLE: React.CSSProperties = {
  overflow: 'hidden',
  width: '100%',
  border: '1px solid color-mix(in srgb, currentColor 16%, transparent)',
  borderRadius: 12,
  background: 'color-mix(in srgb, currentColor 3%, transparent)',
}

const TITLE_STYLE: React.CSSProperties = {
  padding: '8px 12px',
  borderBottom: '1px solid color-mix(in srgb, currentColor 12%, transparent)',
  font: '600 12px/1.4 system-ui, sans-serif',
  opacity: 0.72,
}
