/**
 * MCP Skills extension (SEP-2640) client helpers.
 *
 * All wire shapes and constants come from the official MCP core package's
 * `ext/skills` entry point; nothing here hard-codes protocol strings or
 * hand-writes a competing schema.
 */
import { createHash } from 'node:crypto'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  ListSkillsResultSchema,
  GetSkillResultSchema,
  skillsCapabilityOf,
  SKILLS_LIST_METHOD,
  SKILLS_GET_METHOD,
  SKILL_DIGEST_PATTERN,
  SKILL_LIMITS,
  RESOURCES_DIRECTORY_READ_METHOD,
  ReadResourceDirectoryResultSchema,
  type Skill,
} from '@modelcontextprotocol/core/ext/skills'
import type { SkillCandidate, SkillDefinition, SkillLookupOptions } from '@deepseek-ai/dsh-skill'
import { classifyError, diagnosticMessage, type DiagnosticCategory } from './diagnostics'

export const MCP_SKILL_RANK = 700
export const MCP_SKILL_SOURCE = 'mcp'
export const MCP_SKILL_MAX_FILES = SKILL_LIMITS.files
export const MCP_SKILL_MAX_BYTES = SKILL_LIMITS.bytes

export interface McpSkillProtocolDeps {
  client: Client
  serverName: string
  providerName: string
  /** Connection generation; part of the opaque locator and cache identity. */
  generation: number
  onCategory: (event: 'skills-discovery' | 'skill-load', category: DiagnosticCategory) => void
  onListed?: (count: number) => void
  now?: () => number
}

export class SkillProtocolError extends Error {
  constructor(readonly category: DiagnosticCategory, message: string) {
    super(message)
    this.name = 'SkillProtocolError'
  }
}

interface CachedCatalog {
  candidates: readonly SkillCandidate[]
  byUri: Map<string, Skill>
  expiresAt: number
}

interface Locator {
  uri: string
  generation: number
  name: string
}

const isLocator = (value: unknown): value is Locator =>
  typeof value === 'object' && value !== null && typeof (value as Locator).uri === 'string' &&
  typeof (value as Locator).generation === 'number' && typeof (value as Locator).name === 'string'

/** Validate a DSH skill name (kebab-case, matching `isSkillName` baseline). */
export function isValidName(name: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name.length <= 64
}

function requestExtension<T>(
  client: Client,
  method: string,
  params: Record<string, unknown>,
  schema: { parse: (value: unknown) => T },
  signal?: AbortSignal,
): Promise<T> {
  const options = signal ? { signal } : undefined
  // The 1.x SDK client has a generic JSON-RPC `request`; the result schema
  // comes from the official protocol package (zod v4, structurally compatible).
  const raw = (client as unknown as {
    request: (request: { method: string; params?: Record<string, unknown> }, resultSchema: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>
  }).request({ method, params }, schema, options)
  return raw.then((value) => schema.parse(value))
}

/** Whether the server advertised the skills extension in `initialize` capabilities. */
export function hasSkillsCapability(client: Client): boolean {
  const caps = client.getServerCapabilities() as { extensions?: Record<string, unknown> } | undefined
  if (!caps || typeof caps !== 'object') return false
  return skillsCapabilityOf(caps as never) !== undefined
}

function withDeadline(parent: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (parent) {
    if (parent.aborted) controller.abort()
    else parent.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs)
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onAbort)
    },
  }
}

function parseInlineScalar(raw: string): string {
  const value = raw.trim()
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try { return JSON.parse(value) as string } catch { return value.slice(1, -1) }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'")
  }
  return value.replace(/\s+#.*$/, '')
}

/**
 * Parse the minimal YAML frontmatter needed to validate a skill body. Only
 * `name` and `description` are interpreted, as plain data (never evaluated).
 */
export function parseSkillFrontmatter(markdown: string): { name: string; description: string; body: string } | undefined {
  const normalized = markdown.replace(/\r\n?/g, '\n')
  if (!normalized.startsWith('---\n')) return undefined
  const close = normalized.indexOf('\n---', 4)
  if (close === -1) return undefined
  const afterClose = normalized.indexOf('\n', close + 4)
  const header = normalized.slice(4, close)
  const body = afterClose === -1 ? '' : normalized.slice(afterClose + 1)
  const lines = header.split('\n')
  const values: Record<string, string> = {}
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const match = /^([A-Za-z0-9_-]+):(?:\s*(.*))?$/.exec(line)
    if (!match) continue
    const key = match[1]!
    const rest = match[2] ?? ''
    if (/^[|>][+-]?$/.test(rest.trim())) {
      const block: string[] = []
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]!) || lines[i + 1]!.trim() === '')) {
        i++
        block.push(lines[i]!.replace(/^\s{0,2}/, ''))
      }
      values[key] = rest.startsWith('>') ? block.join(' ').trim() : block.join('\n').trim()
    } else {
      values[key] = parseInlineScalar(rest)
    }
  }
  if (typeof values.name !== 'string' || typeof values.description !== 'string') return undefined
  return { name: values.name, description: values.description, body }
}

/**
 * Per-connection skill catalog cache and loader. One instance belongs to one
 * MCP connection generation and is discarded with it.
 */
export class McpSkillsBridge {
  private catalog: CachedCatalog | undefined
  private generation: number

  constructor(private readonly deps: McpSkillProtocolDeps) {
    this.generation = deps.generation
  }

  get providerName(): string { return this.deps.providerName }

  /** Mark this bridge as belonging to a newer connection generation. */
  advanceGeneration(generation: number): void {
    this.generation = generation
    this.catalog = undefined
  }

  /** Invalidate the catalog (new connection or explicit refresh). */
  invalidate(): void {
    this.catalog = undefined
  }

  private now(): number { return this.deps.now ? this.deps.now() : Date.now() }

  private classify(err: unknown): DiagnosticCategory {
    if (err instanceof SkillProtocolError) return err.category
    return classifyError(err)
  }

  /** DSH `SkillProvider.list` implementation. */
  readonly list = async (options: SkillLookupOptions): Promise<readonly SkillCandidate[]> => {
    if (!hasSkillsCapability(this.deps.client)) return []
    const now = this.now()
    if (this.catalog && this.generation === this.deps.generation && now < this.catalog.expiresAt) {
      this.deps.onListed?.(this.catalog.candidates.length)
      return this.catalog.candidates
    }
    // Expired/invalid caches are never exposed as if current.
    this.catalog = undefined
    if (!this.generationValid()) return []
    const lease = withDeadline(options.signal, 15_000)
    try {
      const result = await this.discover(lease.signal)
      if (!this.generationValid()) return []
      this.catalog = result
      this.deps.onListed?.(result.candidates.length)
      return result.candidates
    } catch (err) {
      const category = this.classify(err)
      if (category !== 'aborted') {
        this.deps.onCategory('skills-discovery', category)
        // Report explicitly incomplete: never publish a partial catalog.
        if (err instanceof SkillProtocolError) throw err
        throw new SkillProtocolError(category, `skills discovery failed: ${diagnosticMessage(category)}`)
      }
      if (options.signal?.aborted) return []
      return []
    } finally {
      lease.dispose()
    }
  }


  private directoryUriOf(skillUri: string): string {
    const slash = skillUri.lastIndexOf('/')
    return slash > 0 ? skillUri.slice(0, slash) : skillUri
  }

  /** Verify a `"dynamic"` skill's declared resources via resources/directory/read. */
  private async readDynamicResources(skillUri: string, signal: AbortSignal): Promise<void> {
    const caps = this.deps.client.getServerCapabilities() as { extensions?: Record<string, unknown> } | undefined
    const capability = caps ? skillsCapabilityOf(caps as never) : undefined
    if (!capability?.directoryRead) {
      throw new SkillProtocolError('capability-missing', 'dynamic skill resources require directoryRead')
    }
    const seen = new Set<string>()
    let cursor: string | undefined
    let files = 0
    let bytes = 0
    for (let page = 0; page < 10_000; page++) {
      if (signal.aborted) throw new SkillProtocolError('aborted', 'aborted')
      const params: Record<string, unknown> = { uri: this.directoryUriOf(skillUri) }
      if (cursor !== undefined) params.cursor = cursor
      let result: { resources: Array<{ uri?: string; size?: number }>; nextCursor?: string }
      try {
        result = await requestExtension(
          this.deps.client,
          RESOURCES_DIRECTORY_READ_METHOD,
          params,
          ReadResourceDirectoryResultSchema,
          signal,
        )
      } catch (err) {
        if (err instanceof SkillProtocolError) throw err
        if (signal.aborted) throw new SkillProtocolError('aborted', 'aborted')
        throw new SkillProtocolError('metadata-mismatch', 'resources/directory/read failed')
      }
      for (const entry of result.resources) {
        files++
        if (files > MCP_SKILL_MAX_FILES) throw new SkillProtocolError('limit-exceeded', 'too many skill files')
        if (typeof entry.size === 'number') {
          if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
            throw new SkillProtocolError('metadata-mismatch', 'invalid directory entry size')
          }
          bytes += entry.size
          if (bytes > MCP_SKILL_MAX_BYTES) throw new SkillProtocolError('limit-exceeded', 'skill too large')
        }
      }
      const next = result.nextCursor
      if (next === undefined) return
      if (typeof next !== 'string' || next.length === 0 || seen.has(next)) {
        throw new SkillProtocolError('pagination-failed', 'directory cursor invalid')
      }
      seen.add(next)
      cursor = next
    }
    throw new SkillProtocolError('pagination-failed', 'directory page limit')
  }

  private generationValid(): boolean {
    return this.generation === this.deps.generation
  }

  private async discover(signal: AbortSignal): Promise<CachedCatalog> {
    const skills: Skill[] = []
    const seenCursors = new Set<string>()
    let cursor: string | undefined
    let ttlMs = Number.POSITIVE_INFINITY
    let pages = 0
    for (;;) {
      if (signal.aborted) throw new SkillProtocolError('aborted', 'aborted')
      const params: Record<string, unknown> = cursor === undefined ? {} : { cursor }
      let page
      try {
        page = await requestExtension(this.deps.client, SKILLS_LIST_METHOD, params, ListSkillsResultSchema, signal)
      } catch (err) {
        if (signal.aborted) throw new SkillProtocolError('aborted', 'aborted')
        const category = err instanceof Error && err.name === 'AbortError' ? 'timeout' : classifyError(err)
        if (err instanceof SkillProtocolError) throw err
        throw new SkillProtocolError(category === 'aborted' ? 'aborted' : 'pagination-failed', 'skills/list failed')
      }
      pages++
      if (!Number.isFinite(page.ttlMs) || page.ttlMs < 0) {
        throw new SkillProtocolError('pagination-failed', 'invalid ttlMs')
      }
      ttlMs = Math.min(ttlMs, page.ttlMs)
      skills.push(...page.skills)
      const next = page.nextCursor
      if (next === undefined) break
      if (typeof next !== 'string' || next.length === 0) {
        throw new SkillProtocolError('pagination-failed', 'empty next cursor')
      }
      if (seenCursors.has(next)) {
        throw new SkillProtocolError('pagination-failed', 'cursor cycle')
      }
      seenCursors.add(next)
      cursor = next
      if (pages > 10_000) throw new SkillProtocolError('pagination-failed', 'pagination limit')
    }
    const candidates: SkillCandidate[] = []
    const byUri = new Map<string, Skill>()
    const seenNames = new Set<string>()
    for (const skill of skills) {
      if (!this.generationValid()) throw new SkillProtocolError('aborted', 'stale generation')
      if (!skill || typeof skill.uri !== 'string' || !skill.frontmatter) {
        this.deps.onCategory('skills-discovery', 'invalid-skill')
        continue
      }
      if (skill.resources !== 'dynamic') {
        if (skill.resources.length > MCP_SKILL_MAX_FILES) {
          this.deps.onCategory('skills-discovery', 'limit-exceeded')
          continue
        }
        let bad = false
        let total = 0
        for (const resource of skill.resources) {
          if (!SKILL_DIGEST_PATTERN.test(resource.digest) || !Number.isSafeInteger(resource.size) || resource.size < 0) {
            bad = true
            break
          }
          total += resource.size
        }
        if (bad) {
          this.deps.onCategory('skills-discovery', 'metadata-mismatch')
          continue
        }
        if (total > MCP_SKILL_MAX_BYTES) {
          this.deps.onCategory('skills-discovery', 'limit-exceeded')
          continue
        }
      } else {
        const caps = this.deps.client.getServerCapabilities() as { extensions?: Record<string, unknown> } | undefined
        if (!caps || !skillsCapabilityOf(caps as never)?.directoryRead) {
          this.deps.onCategory('skills-discovery', 'capability-missing')
          continue
        }
      }
      const name = skill.frontmatter.name
      const description = skill.frontmatter.description
      if (typeof name !== 'string' || !isValidName(name) || typeof description !== 'string') {
        this.deps.onCategory('skills-discovery', 'invalid-skill')
        continue
      }
      if (seenNames.has(name)) {
        // Duplicate names from one server: keep the first in page order.
        this.deps.onCategory('skills-discovery', 'metadata-mismatch')
        continue
      }
      seenNames.add(name)
      byUri.set(skill.uri, skill)
      const locator: Locator = { uri: skill.uri, generation: this.generation, name }
      candidates.push({
        name,
        description,
        invocation: { modelInvocable: true, userInvocable: true },
        source: MCP_SKILL_SOURCE,
        provider: this.deps.providerName,
        rank: MCP_SKILL_RANK,
        locator,
        resourceBase: {
          kind: 'opaque',
          description: `Resources of MCP server "${this.deps.serverName}" (access through the configured MCP connection).`,
        },
      })
    }
    return { candidates, byUri, expiresAt: this.now() + ttlMs }
  }

  /** DSH `SkillProvider.get`: refresh metadata, read SKILL.md and verify it. */
  readonly get = async (candidate: SkillCandidate, options: SkillLookupOptions): Promise<SkillDefinition | undefined> => {
    const locator = candidate.locator
    if (!isLocator(locator)) return undefined
    if (locator.generation !== this.generation || !this.generationValid()) return undefined
    if (!hasSkillsCapability(this.deps.client)) return undefined
    const lease = withDeadline(options.signal, 15_000)
    try {
      const result = await requestExtension(
        this.deps.client,
        SKILLS_GET_METHOD,
        { uri: locator.uri },
        GetSkillResultSchema,
        lease.signal,
      )
      const skill = result.skill
      if (skill.uri !== locator.uri || skill.frontmatter.name !== candidate.name ||
          skill.frontmatter.description !== candidate.description) {
        throw new SkillProtocolError('metadata-mismatch', 'skills/get returned mismatched metadata')
      }
      if (skill.resources !== 'dynamic') {
        if (skill.resources.length > MCP_SKILL_MAX_FILES) {
          throw new SkillProtocolError('limit-exceeded', 'too many skill files')
        }
        const total = skill.resources.reduce((sum, resource) => sum + resource.size, 0)
        if (total > MCP_SKILL_MAX_BYTES) {
          throw new SkillProtocolError('limit-exceeded', 'skill too large')
        }
        for (const resource of skill.resources) {
          if (!SKILL_DIGEST_PATTERN.test(resource.digest) || !Number.isSafeInteger(resource.size) || resource.size < 0) {
            throw new SkillProtocolError('metadata-mismatch', 'invalid skill resource digest')
          }
        }
      } else {
        await this.readDynamicResources(skill.uri, lease.signal)
      }
      if (!Number.isFinite(result.ttlMs) || result.ttlMs < 0) {
        throw new SkillProtocolError('metadata-mismatch', 'invalid ttlMs')
      }
      // Fetch the SKILL.md bytes through the configured MCP connection only.
      let readResult: { contents?: Array<{ uri?: string; mimeType?: string; text?: string; blob?: string }> }
      try {
        readResult = (await (this.deps.client as unknown as {
          request: (request: { method: string; params: Record<string, unknown> }, schema: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>
        }).request({ method: 'resources/read', params: { uri: skill.uri } }, {
          parse: (value: unknown) => value as { contents?: Array<{ uri?: string; mimeType?: string; text?: string; blob?: string }> },
        }, { signal: lease.signal })) as { contents?: Array<{ uri?: string; mimeType?: string; text?: string; blob?: string }> }
      } catch {
        if (lease.signal.aborted) throw new SkillProtocolError('aborted', 'aborted')
        throw new SkillProtocolError('metadata-mismatch', 'resources/read failed')
      }
      const contents = Array.isArray(readResult?.contents) ? readResult.contents : []
      const entry = contents.find((item) => item && item.uri === skill.uri && typeof item.text === 'string')
      if (!entry || typeof entry.text !== 'string') {
        throw new SkillProtocolError('metadata-mismatch', 'SKILL.md resource missing text content')
      }
      if (entry.mimeType && !/^text\/markdown\b|^text\/plain\b/i.test(entry.mimeType)) {
        throw new SkillProtocolError('metadata-mismatch', 'SKILL.md has non-text mime type')
      }
      const bytes = Buffer.from(entry.text, 'utf8')
      if (skill.resources !== 'dynamic') {
        const declared = skill.resources.find((resource) => resource.uri === skill.uri)
        if (!declared || declared.size !== bytes.byteLength) {
          throw new SkillProtocolError('digest-mismatch', 'SKILL.md size mismatch')
        }
        const actual = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
        if (actual !== declared.digest) {
          throw new SkillProtocolError('digest-mismatch', 'SKILL.md digest mismatch')
        }
      }
      const parsed = parseSkillFrontmatter(entry.text)
      if (!parsed || parsed.name !== skill.frontmatter.name || parsed.description !== skill.frontmatter.description) {
        throw new SkillProtocolError('metadata-mismatch', 'SKILL.md frontmatter mismatch')
      }
      if (!this.generationValid()) return undefined
      return {
        name: candidate.name,
        description: candidate.description,
        invocation: candidate.invocation,
        source: candidate.source,
        provider: candidate.provider,
        resourceBase: candidate.resourceBase,
        content: parsed.body,
      }
    } catch (err) {
      const category = this.classify(err)
      if (category !== 'aborted') this.deps.onCategory('skill-load', category)
      return undefined
    } finally {
      lease.dispose()
    }
  }
}
