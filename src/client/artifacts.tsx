/**
 * Turn-level MCP App artifacts.
 *
 * The persisted `tool/result` session events are the only source of truth: the
 * turn data is rebuilt from them for every loaded/restored turn and is
 * independent of the process-local inline tool card. Nothing here reads the
 * DOM or forces a `Work details` process row open.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { TurnTailOwnerProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionStandardProps } from '@deepseek-ai/dsh-client-ui-slots'
import { ARTIFACT_TURN_DATA_KEY, artifactFromEvent, artifactLabel, parseAppArtifactAddress, type AppArtifact } from '../artifact'
import { artifactOwner as artifactOwnerFor, claimArtifact, openArtifactInSidebar, releaseArtifact, subscribeArtifact, useArtifactNavigationAvailable } from './artifact-store'

interface ArtifactsState {
  turn: number
  artifacts: readonly AppArtifact[]
}

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface ConversationTurnDataMap {
    /** Successful MCP App results of this turn, in event order. */
    mcpAppsArtifacts: readonly AppArtifact[]
  }
}

const isAppendSurfaceEvent = (event: { surfaceOp?: unknown }): boolean =>
  event.surfaceOp === undefined || event.surfaceOp === 'append'

/** Extract the session id from the shell's standard prop shape (TurnTail gets it). */
function sessionIdFromProps(props: TurnTailOwnerProps & Partial<SessionStandardProps>): string | undefined {
  return (props as { sessionId?: string }).sessionId
}

export function artifactsForClosing(owner: TurnTailOwnerProps): readonly AppArtifact[] {
  const value = owner.turn.data.get(ARTIFACT_TURN_DATA_KEY as never)
  return Array.isArray(value) ? value as readonly AppArtifact[] : []
}

/** Claim the turn-tail chain only when the closing turn has App results. */
export function selectMcpAppArtifacts(owner: TurnTailOwnerProps): readonly AppArtifact[] | null {
  const artifacts = artifactsForClosing(owner)
  return artifacts.length === 0 ? null : artifacts
}

/** Per-turn definition: accumulates successful tool/result App metadata only. */
export const mcpAppArtifactsDefinition: ConversationNodeDefinition<ArtifactsState> = {
  kind: ARTIFACT_TURN_DATA_KEY,
  match: (event) => {
    if (event.type === 'turn/start') return { id: String((event.data as { turn: number }).turn), role: 'start' }
    if (event.type === 'tool/result' && isAppendSurfaceEvent(event as never)) {
      const data = event.data as { turn?: unknown; message?: { isError?: unknown } }
      if (typeof data.turn !== 'number' || data.message?.isError === true) return null
      return { id: String(data.turn), role: 'update' }
    }
    return null
  },
  start: (_context, match) => {
    if (match.event.type !== 'turn/start') throw new Error('mcpAppsArtifacts start requires turn/start')
    return { turn: (match.event.data as { turn: number }).turn, artifacts: [] }
  },
  update: (context, match) => {
    if (match.event.type !== 'tool/result') return context.state
    const artifact = artifactFromEvent('' /* session identity is attached on read */, match.event)
    if (!artifact) return context.state
    if (context.state.artifacts.some((item) => item.resultSeq === artifact.resultSeq)) return context.state
    return { ...context.state, artifacts: [...context.state.artifacts, artifact] }
  },
  buildLocationData: (context, scope, previous) => {
    if (scope !== 'turn' || context.state === undefined) return null
    if (previous?.kind === 'turn' && previous.key === ARTIFACT_TURN_DATA_KEY &&
        previous.value === context.state.artifacts) return previous
    return {
      kind: 'turn',
      turn: context.state.turn,
      key: ARTIFACT_TURN_DATA_KEY,
      value: context.state.artifacts,
    }
  },
}

/**
 * Turn-tail entry list. Renders only the result entries (never an iframe) and
 * opens the canonical result in the host's right sidebar.
 */
export function McpAppArtifactsTail(props: TurnTailOwnerProps & Partial<SessionStandardProps>): React.ReactElement | null {
  const matches = selectMcpAppArtifacts(props)
  const sessionId = sessionIdFromProps(props)
  const navigation = useArtifactNavigationAvailable()
  if (!matches || !sessionId) return null
  return (
    <div data-mcp-app-artifacts className="mcp-apps-turn-artifacts">
      <div className="mcp-apps-turn-artifacts-label">MCP Apps</div>
      <ul className="mcp-apps-turn-artifacts-list">
        {matches.map((artifact) => {
          const canonical = { ...artifact, sessionId, address: artifactAddressForSession(artifact, sessionId) }
          const label = artifactLabel(canonical)
          return (
            <li key={canonical.resultSeq} className="mcp-apps-turn-artifact">
              {navigation ? (
                <button
                  type="button"
                  className="mcp-apps-open-sidebar mcp-apps-turn-artifact-open"
                  data-mcp-app-artifact-seq={canonical.resultSeq}
                  title="在侧边栏打开 MCP App"
                  onClick={() => { openArtifactInSidebar(canonical.address) }}
                >
                  <span className="mcp-apps-turn-artifact-title">{label}</span>
                  <span className="mcp-apps-turn-artifact-action">在侧边栏打开</span>
                </button>
              ) : (
                <span className="mcp-apps-turn-artifact-title">{label}</span>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function artifactAddressForSession(artifact: AppArtifact, sessionId: string): string {
  // The definition runs without a session id, so rewrite the address here.
  return `dsh-resource://mcp-app/${encodeURIComponent(sessionId)}/${artifact.resultSeq}`
}

/** Placeholder shown by an inline card while the sidebar owns the same result. */
export function SidebarOwnedPlaceholder({ address }: { address: string }): React.ReactElement {
  const parsed = parseAppArtifactAddress(address)
  return (
    <div data-mcp-app-sidebar-placeholder className="mcp-apps-sidebar-owned-notice">
      已在侧边栏打开{parsed ? `（结果 #${parsed.resultSeq}）` : ''}
      <button
        type="button"
        className="mcp-apps-open-sidebar"
        onClick={() => { openArtifactInSidebar(address) }}
      >
        在侧边栏查看
      </button>
    </div>
  )
}

/**
 * Hook that claims ownership of one result address for a mounted view and
 * returns whether this view should render its iframe.
 */
export function useArtifactOwner(address: string | undefined, owner: 'inline' | 'sidebar'): {
  owns: boolean
  sidebarOwns: boolean
} {
  const token = useRef<symbol | null>(null)
  const [state, setState] = useState({ owns: false, sidebarOwns: false })
  useEffect(() => {
    if (!address) {
      setState({ owns: false, sidebarOwns: false })
      return
    }
    const claim = claimArtifact(address, owner)
    token.current = claim.token
    const sync = () => {
      const current = artifactOwnerFor(address)
      setState({ owns: current === owner, sidebarOwns: current === 'sidebar' })
    }
    sync()
    const off = subscribeArtifact(sync)
    return () => {
      off()
      if (token.current) releaseArtifact(address, token.current, owner)
      token.current = null
    }
  }, [address, owner])
  return state
}

export function AppArtifactGate({ address, mode, children }: {
  address: string
  mode: 'inline' | 'sidebar'
  children: React.ReactNode
}): React.ReactElement {
  const { owns, sidebarOwns } = useArtifactOwner(address, mode)
  if (mode === 'inline') {
    if (sidebarOwns) return <SidebarOwnedPlaceholder address={address} />
    if (!owns) return <></>
  } else if (!owns) {
    return <div className="mcp-apps-unavailable">当前视图不可用</div>
  }
  return <>{children}</>
}

