/** Pure, serialisable description of a Turn-level MCP App result. */

export const ARTIFACT_SCHEME = 'dsh-resource'
/** Resource protocol segment after `dsh-resource://`. */
export const ARTIFACT_PROTOCOL = 'mcp-app'
export const ARTIFACT_TURN_DATA_KEY = 'mcpAppsArtifacts'

export interface AppArtifact {
  sessionId: string
  /** Stable sequence number of the successful `tool/result` session event. */
  resultSeq: number
  serverName: string
  rawToolName: string
  resourceUri: string
  title?: string
  address: string
}

interface McpAppMetaShape {
  serverName?: unknown
  rawToolName?: unknown
  resourceUri?: unknown
  title?: unknown
}

/**
 * Canonical address for one App result. It contains only the session id and
 * the event sequence; no tool name, arguments, token, title or result data.
 */
export function appArtifactAddress(sessionId: string, resultSeq: number): string {
  return `${ARTIFACT_SCHEME}://${ARTIFACT_PROTOCOL}/${encodeURIComponent(sessionId)}/${resultSeq}`
}

/** Parse and normalize a canonical App artifact address. Only exact forms parse. */
export function parseAppArtifactAddress(address: unknown): { sessionId: string; resultSeq: number; address: string } | undefined {
  if (typeof address !== 'string') return undefined
  let url: URL
  try { url = new URL(address) } catch { return undefined }
  if (url.protocol !== `${ARTIFACT_SCHEME}:` || url.hostname !== ARTIFACT_PROTOCOL) return undefined
  if (url.search || url.hash || url.username || url.password) return undefined
  const match = /^\/([^/]+)\/([1-9][0-9]*)$/.exec(url.pathname)
  if (!match) return undefined
  let sessionId: string
  try { sessionId = decodeURIComponent(match[1]!) } catch { return undefined }
  if (!sessionId || sessionId === '.' || sessionId === '..') return undefined
  const resultSeq = Number(match[2])
  if (!Number.isSafeInteger(resultSeq) || resultSeq < 1) return undefined
  // Reject non-canonical encodings (spaces, lowercase escapes that re-encode differently).
  if (encodeURIComponent(sessionId) !== match[1]) return undefined
  return { sessionId, resultSeq, address: appArtifactAddress(sessionId, resultSeq) }
}

/** Read the authoritative MCP App metadata from a persisted tool result event. */
export function readEventAppMeta(event: unknown): McpAppMetaShape | undefined {
  if (!event || typeof event !== 'object') return undefined
  const record = event as { type?: unknown; data?: unknown }
  if (record.type !== 'tool/result' || !record.data || typeof record.data !== 'object') return undefined
  if ((record as { surfaceOp?: unknown }).surfaceOp !== undefined && (record as { surfaceOp?: unknown }).surfaceOp !== 'append') return undefined
  const data = record.data as {
    surfaceOp?: unknown
    meta?: unknown
    message?: { isError?: unknown }
    isError?: unknown
  }
  if (data.surfaceOp !== undefined && data.surfaceOp !== 'append') return undefined
  if (data.message?.isError === true || data.isError === true) return undefined
  const meta = data.meta as { mcpApp?: unknown } | undefined
  const app = meta?.mcpApp
  if (!app || typeof app !== 'object') return undefined
  const shape = app as McpAppMetaShape
  if (typeof shape.serverName !== 'string' || typeof shape.rawToolName !== 'string' || typeof shape.resourceUri !== 'string') {
    return undefined
  }
  if (!shape.resourceUri.startsWith('ui://')) return undefined
  return shape
}

/** Build an artifact from an authoritative event; returns undefined for non-App/failed events. */
export function artifactFromEvent(sessionId: string, event: unknown): AppArtifact | undefined {
  const meta = readEventAppMeta(event)
  if (!meta) return undefined
  const seq = (event as { seq?: unknown }).seq
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) return undefined
  return {
    sessionId,
    resultSeq: seq,
    serverName: meta.serverName as string,
    rawToolName: meta.rawToolName as string,
    resourceUri: meta.resourceUri as string,
    title: typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : undefined,
    address: appArtifactAddress(sessionId, seq),
  }
}

export function artifactLabel(artifact: Pick<AppArtifact, 'title' | 'rawToolName'>): string {
  return artifact.title?.trim() || artifact.rawToolName || 'MCP App'
}
