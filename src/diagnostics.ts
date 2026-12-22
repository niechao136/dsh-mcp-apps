/**
 * Categorized, privacy-preserving diagnostics for MCP Apps integrations.
 *
 * Every log line emitted here carries only a server name, an event kind and a
 * short category. It must never include instructions, skill bodies, resource
 * URIs with query strings, tokens, tool arguments or tool results.
 */

export type DiagnosticCategory =
  | 'capability-missing'
  | 'pagination-failed'
  | 'timeout'
  | 'digest-mismatch'
  | 'metadata-mismatch'
  | 'limit-exceeded'
  | 'token-expired'
  | 'invalid-skill'
  | 'aborted'
  | 'unknown'

export interface DiagnosticRecord {
  serverName: string
  event: 'skills-discovery' | 'skill-load' | 'instructions' | 'artifact'
  category: DiagnosticCategory | 'ok'
  message: string
  at: number
}

export interface ServerDiagnosticsSnapshot {
  skillCount?: number
  skillError?: string
  instructionsError?: string
}

const CATEGORY_LABELS: Record<DiagnosticCategory, string> = {
  'capability-missing': '尚未发现 skills 扩展能力',
  'pagination-failed': 'skills 分页结果不完整',
  'timeout': '请求超时',
  'digest-mismatch': 'skill digest 不匹配',
  'metadata-mismatch': 'skill 元数据与正文不一致',
  'limit-exceeded': 'instructions 超过长度上限',
  'token-expired': 'App 会话 token 已过期',
  'invalid-skill': 'skill 声明无效',
  'aborted': '请求已取消',
  'unknown': '未知错误',
}

export function diagnosticMessage(category: DiagnosticCategory): string {
  return CATEGORY_LABELS[category]
}

/** Classify arbitrary errors without retaining their (possibly sensitive) message. */
export function classifyError(err: unknown): DiagnosticCategory {
  if (err && typeof err === 'object') {
    const category = (err as { category?: unknown }).category
    if (typeof category === 'string' && category in CATEGORY_LABELS) return category as DiagnosticCategory
    if ((err as { name?: string }).name === 'AbortError') return 'aborted'
  }
  if (err instanceof Error) {
    if (/timeout|timed out/i.test(err.message)) return 'timeout'
    if (/digest/i.test(err.message)) return 'digest-mismatch'
    if (/breaking|limit|exceed|too (?:large|long)/i.test(err.message)) return 'limit-exceeded'
    if (/token.*(?:expired|invalid)|unauthori[sz]ed/i.test(err.message)) return 'token-expired'
    if (/metadata|frontmatter|name|uri/i.test(err.message)) return 'metadata-mismatch'
  }
  return 'unknown'
}

/**
 * Per-server, connection-scoped diagnostic state. `generation` rejects stale
 * updates from a connection that has already been replaced.
 */
export class ServerDiagnostics {
  private records = new Map<string, DiagnosticRecord[]>()
  private skillErrors = new Map<string, string>()
  private instructionErrors = new Map<string, string>()
  private lastEmitted = new Map<string, string>()

  record(serverName: string, event: DiagnosticRecord['event'], category: DiagnosticCategory | 'ok'): void {
    const key = `${serverName}:${event}:${category}`
    if (category !== 'ok' && this.lastEmitted.get(key) === '1') return
    if (category === 'ok') {
      // A success clears dedupe state for that event so a later new failure is visible once.
      for (const k of [...this.lastEmitted.keys()]) {
        if (k.startsWith(`${serverName}:${event}:`)) this.lastEmitted.delete(k)
      }
    } else {
      this.lastEmitted.set(key, '1')
    }
    const list = this.records.get(serverName) ?? []
    list.push({ serverName, event, category, message: category === 'ok' ? '' : diagnosticMessage(category), at: Date.now() })
    if (list.length > 20) list.splice(0, list.length - 20)
    this.records.set(serverName, list)
    if (category !== 'ok') {
      console.warn(`mcp-apps: [${event}] server=${serverName} category=${category}`)
    }
  }

  setSkillError(serverName: string, err: unknown): void {
    this.setSkillCategory(serverName, classifyError(err))
  }

  setSkillCategory(serverName: string, category: DiagnosticCategory): void {
    if (category === 'aborted') return
    this.skillErrors.set(serverName, diagnosticMessage(category))
    this.record(serverName, 'skills-discovery', category)
  }

  clearSkillError(serverName: string): void {
    this.skillErrors.delete(serverName)
  }

  setSkillCount(serverName: string, count: number): void {
    this.recordCounts.set(serverName, count)
  }

  private recordCounts = new Map<string, number>()

  setInstructionsError(serverName: string, category: DiagnosticCategory): void {
    this.instructionErrors.set(serverName, diagnosticMessage(category))
    this.record(serverName, 'instructions', category)
  }

  clearInstructionsError(serverName: string): void {
    this.instructionErrors.delete(serverName)
  }

  clearServer(serverName: string): void {
    this.records.delete(serverName)
    this.skillErrors.delete(serverName)
    this.instructionErrors.delete(serverName)
    this.recordCounts.delete(serverName)
    for (const k of [...this.lastEmitted.keys()]) {
      if (k.startsWith(`${serverName}:`)) this.lastEmitted.delete(k)
    }
  }

  snapshot(serverName: string): ServerDiagnosticsSnapshot {
    return {
      skillCount: this.recordCounts.get(serverName),
      skillError: this.skillErrors.get(serverName),
      instructionsError: this.instructionErrors.get(serverName),
    }
  }

  recordsFor(serverName: string): readonly DiagnosticRecord[] {
    return this.records.get(serverName) ?? []
  }
}
