/**
 * Right-sidebar rendering of an MCP App artifact.
 *
 * Uses only the public DSH extension points: one resource protocol provider
 * (`dsh-resource://mcp-app/...`), the tab registry, a pane tab slot, and the
 * host resource model. Opening/closing/docking/restoring the tab is entirely
 * the host's job; the plugin only resolves the address to an App result.
 */
import React from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import type { ClientConnectionRpc } from './McpAppToolView'
import { McpAppToolView } from './McpAppToolView'
import { ARTIFACT_PROTOCOL, parseAppArtifactAddress, type AppArtifact } from '../artifact'
import { setArtifactOpener } from './artifact-store'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface ResourceProtocolMap {
    /** One successful MCP App result in a Session, addressed by sessionId/resultSeq. */
    'mcp-app': AppArtifactResource
  }
}

export interface AppArtifactResource {
  artifact: AppArtifact
  sessionToken?: string
  result: unknown
  toolInput?: unknown
  toolCallId?: string
  found: boolean
  reason?: string
}

const failure = (code: string, message: string): { ok: false; error: { code: string; message: string; details: Record<string, unknown> } } =>
  ({ ok: false, error: { code, message, details: {} } })

interface RemoteLike {
  events: (args: { address: { kind: 'session'; sessionId: string } }, signal?: AbortSignal) => Promise<
    | { ok: true; value: { cursor: unknown; records: Array<{ event: { seq?: number; type?: string; data?: any } }>; hasMore: boolean } }
    | { ok: false; error: unknown }
  >
  page: (args: { address: { kind: 'session'; sessionId: string }; throughSeq: unknown; beforeSeq: number }, signal?: AbortSignal) => Promise<
    | { ok: true; value: { records: Array<{ event: { seq?: number; type?: string; data?: any } }>; hasMore: boolean } }
    | { ok: false; error: unknown }
  >
}

function readAppMeta(event: { type?: string; data?: any }): { serverName: string; rawToolName: string; resourceUri: string; sessionToken?: string; result: unknown; title?: string } | undefined {
  if (event.type !== 'tool/result') return undefined
  const data = event.data ?? {}
  if (data.surfaceOp !== undefined && data.surfaceOp !== 'append') return undefined
  if (data.message?.isError === true || data.isError === true) return undefined
  const app = data.meta?.mcpApp
  if (!app || typeof app !== 'object') return undefined
  if (typeof app.serverName !== 'string' || typeof app.rawToolName !== 'string' || typeof app.resourceUri !== 'string') return undefined
  if (!app.resourceUri.startsWith('ui://')) return undefined
  return {
    serverName: app.serverName,
    rawToolName: app.rawToolName,
    resourceUri: app.resourceUri,
    sessionToken: typeof app.sessionToken === 'string' ? app.sessionToken : undefined,
    result: app.result,
    title: typeof app.title === 'string' && app.title.trim() ? app.title.trim() : undefined,
  }
}

function toolCallIdOf(event: { data?: any }): string | undefined {
  const id = event.data?.callId ?? event.data?.toolCallId ?? event.data?.message?.toolCallId ?? event.data?.message?.callId ?? event.data?.message?.source?.callId
  return typeof id === 'string' ? id : undefined
}

function argsOf(event: { type?: string; data?: any }, callId: string | undefined): unknown {
  if (callId === undefined) return undefined
  if (event.type !== 'tool/call') return undefined
  const id = toolCallIdOf(event)
  if (id !== callId) return undefined
  const raw = event.data?.arguments ?? event.data?.args ?? event.data?.input
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) } catch { return undefined }
  }
  return raw
}

/** Resource provider: read exact successful event from persistent session history. */
export function mcpAppResourceProvider(remote: RemoteLike): ResourceProvider<'mcp-app'> {
  return {
    protocol: 'mcp-app',
    async *open(address, { signal }): AsyncIterable<{ ok: true; value: AppArtifactResource } | { ok: false; error: any }> {
      try {
        if (signal.aborted) return
        const parsed = parseAppArtifactAddress(address)
        if (!parsed) {
          try { console.warn('mcp-apps: [artifact] category=invalid-address') } catch { /* ignore */ }
          yield failure('mcp-apps/invalid-address', '无效的 MCP App 地址')
          return
        }
        const { sessionId, resultSeq, address: canonical } = parsed
        const sessionAddress = { kind: 'session' as const, sessionId }
        const first = await remote.events({ address: sessionAddress }, signal)
        if (signal.aborted) return
        if (!first.ok) { yield { ok: false, error: first.error as any }; return }
        const throughSeq = first.value.cursor
        let page: { records: Array<{ event: { seq?: number; type?: string; data?: any } }>; hasMore: boolean } =
          { records: first.value.records, hasMore: first.value.hasMore }
        const seen = new Set<number>()
        let toolInput: unknown
        let targetCallId: string | undefined
        let targetMeta: ReturnType<typeof readAppMeta> | undefined
        let targetSeq: number | undefined
        let targetFound = false
        while (true) {
          let firstSeq: number | undefined
          for (const record of page.records) {
            const event = record.event
            if (firstSeq === undefined) firstSeq = event.seq
            if (event.seq !== undefined) seen.add(event.seq)
            if (!targetFound) {
              const meta = readAppMeta(event)
              if (meta && event.seq === resultSeq) {
                targetFound = true
                targetMeta = meta
                targetSeq = event.seq
                targetCallId = toolCallIdOf(event)
              }
            }
          }
          if (targetCallId !== undefined && toolInput === undefined) {
            for (const record of page.records) {
              const args = argsOf(record.event, targetCallId)
              if (args !== undefined) { toolInput = args; break }
            }
          }
          // Stop once the target and its paired call arguments were seen, or
          // once history is exhausted. Paging stays strictly backwards.
          if (targetFound && (targetCallId === undefined || toolInput !== undefined)) break
          if (!page.hasMore || firstSeq === undefined) break
          const next = await remote.page({ address: sessionAddress, throughSeq, beforeSeq: firstSeq }, signal)
          if (signal.aborted) return
          if (!next.ok) { yield { ok: false, error: next.error as any }; return }
          page = next.value
          if (seen.size > 200_000) break
        }
        if (targetFound && targetMeta) {
          yield {
            ok: true,
            value: {
              artifact: {
                sessionId,
                resultSeq,
                serverName: targetMeta.serverName,
                rawToolName: targetMeta.rawToolName,
                resourceUri: targetMeta.resourceUri,
                title: targetMeta.title,
                address: canonical,
              },
              sessionToken: targetMeta.sessionToken,
              result: targetMeta.result,
              toolInput,
              toolCallId: targetCallId,
              found: true,
            },
          }
          return
        }
        yield failure('mcp-apps/result-not-found', '该结果不存在或当前不可用')
      } catch (err) {
        if (!signal.aborted) yield failure('mcp-apps/read-failed', err instanceof Error ? err.message : String(err))
      }
    },
  }
}

const PaneContext = React.createContext<ClientConnectionRpc | undefined>(undefined)

/** Tab pane body: `useResource` comes from the host's global standard props. */
export function McpAppArtifactTab(props: {
  sessionId?: string
  useTabInfo?: () => { tab?: { contentId?: string; address?: string; navigation?: { address?: string } } }
  useResource?: <P extends string>(address: string) => { status?: string; value?: AppArtifactResource; failure?: { message?: string } }
}): React.ReactElement {
  const info = props.useTabInfo?.()
  const address = info?.tab?.navigation?.address ?? info?.tab?.contentId ?? info?.tab?.address ?? ''
  const parsed = parseAppArtifactAddress(address)
  const snapshot = props.useResource?.<'mcp-app'>(address)
  if (parsed && props.sessionId && parsed.sessionId !== props.sessionId) {
    return <div className="mcp-apps-sidebar-failed">MCP App 不可用：该结果不属于当前会话</div>
  }
  const connection = React.useContext(PaneContext)
  if (!snapshot) {
    return <div className="mcp-apps-sidebar-failed">MCP App 不可用：侧栏资源能力缺失</div>
  }
  if (!snapshot.value && !snapshot.failure) {
    return <div className="mcp-apps-sidebar-loading">Loading MCP App…</div>
  }
  if (snapshot.failure || !snapshot.value?.found) {
    return <div className="mcp-apps-sidebar-failed">MCP App 不可用：{snapshot.failure?.message ?? snapshot.value?.reason ?? '结果不存在或已过期'}</div>
  }
  if (!connection) return <div className="mcp-apps-sidebar-failed">MCP App 不可用：宿主连接不可用</div>
  const value = snapshot.value
  const artifact = value.artifact
  const syntheticBlock = {
    kind: 'tool-result' as const,
    seq: artifact.resultSeq,
    call: value.toolCallId ? { callId: value.toolCallId, argsRaw: value.toolInput === undefined ? '' : JSON.stringify(value.toolInput) } : null,
    meta: {
      mcpApp: {
        serverName: artifact.serverName,
        rawToolName: artifact.rawToolName,
        resourceUri: artifact.resourceUri,
        sessionToken: value.sessionToken,
        result: value.result,
        title: artifact.title,
      },
    },
  }
  return (
    <McpAppToolView
      tool={{ publicName: artifact.rawToolName, rawName: artifact.rawToolName, resourceUri: artifact.resourceUri, serverName: artifact.serverName }}
      connection={connection}
      block={syntheticBlock as never}
      sessionId={artifact.sessionId}
      artifactAddress={artifact.address}
      variant="sidebar"
    />
  )
}

/**
 * Install sidebar integration when the host exposes it. Missing services are a
 * supported degraded mode: inline cards still work and navigation stays hidden.
 */
let sidebarDegradationWarned = false
function warnMissingSidebar(detail: string): void {
  if (sidebarDegradationWarned) return
  sidebarDegradationWarned = true
  try { console.warn(`mcp-apps: sidebar unavailable (${detail}); inline cards remain active`) } catch { /* ignore */ }
}

export function installSidebarIntegration(ctx: Context): () => void {
  sidebarDegradationWarned = false
  let disposed = false
  let disposeSidebar: (() => void) | undefined
  const connection = (ctx as unknown as { connection?: ClientConnectionRpc }).connection
  const inject = (ctx as unknown as {
    inject?: (deps: string[], callback: (scope: Context) => void | (() => void)) => unknown
  }).inject
  if (!connection) { warnMissingSidebar('connection'); return () => {} }
  if (typeof inject !== 'function') { warnMissingSidebar('optional injection'); return () => {} }
  inject.call(ctx, ['sidebarRight', 'sidebarRightTabs', 'resources', 'remote', 'remote.session', 'slots'], (scope: Context) => {
    if (disposed) return
    const scoped = scope as unknown as {
      sidebarRight: { openResource: (address: string, options?: unknown) => unknown; focusResource?: (address: string) => unknown }
      sidebarRightTabs: { register: (definition: Record<string, unknown>) => () => void }
      resources: {
        register: (provider: ResourceProvider<'mcp-app'>) => () => void
      }
      remote?: { session?: RemoteLike }
      slots: { register: (options: Record<string, unknown>, render: (props: any) => React.ReactNode) => () => void }
    }
    if (!scoped.remote?.session) { warnMissingSidebar('remote.session'); return }
    const disposers: Array<() => void> = []
    try {
      disposers.push(scoped.resources.register(mcpAppResourceProvider(scoped.remote.session)))
      const tabId = 'dsh-mcp-apps:artifact'
      disposers.push(scoped.sidebarRightTabs.register({
        id: tabId,
        kind: 'mcp-app',
        patterns: ['dsh-resource://mcp-app/**'],
        keepMounted: true,
        title: () => 'MCP App',
      }))
      disposers.push(scoped.slots.register(
        { name: 'sidebar.right.pane.tab', key: tabId },
        (props: any) => (
          <PaneContext.Provider value={connection}>
            <McpAppArtifactTab {...props} />
          </PaneContext.Provider>
        ),
      ))
      disposeSidebar = () => {
        for (const dispose of disposers.splice(0).reverse()) {
          try { dispose() } catch { /* ignore */ }
        }
        setArtifactOpener(undefined)
      }
      // Duplicate clicks target the existing tab rather than opening another.
      const open = (address: string): boolean => {
        try {
          if (!parseAppArtifactAddress(address)) return false
          void scoped.sidebarRight.openResource(address)
          return true
        } catch {
          return false
        }
      }
      setArtifactOpener(open)
    } catch (err) {
      warnMissingSidebar(err instanceof Error ? err.name : 'registration failed')
    }
    return () => {
      disposeSidebar?.()
      disposeSidebar = undefined
    }
  })
  return () => {
    disposed = true
    disposeSidebar?.()
    disposeSidebar = undefined
  }
}

export { ARTIFACT_PROTOCOL }
