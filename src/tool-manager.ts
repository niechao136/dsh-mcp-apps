import crypto from 'node:crypto'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import { getToolUiResourceUri, isToolVisibilityModelOnly, isToolVisibilityAppOnly } from '@modelcontextprotocol/ext-apps/app-bridge'
import type { AppSessionStore, AgentSessionId, ToolCallIdentifier } from './session-store'
import { resolveToolCallTimeoutMs, type ServerConfig } from './config'
import { callWithUrlElicitations, resolveHumanInteractionTimeout, type ElicitationBroker } from './elicitation-store'
import type { TaskStore } from './task-store'

const MAX_PUBLIC_NAME_LENGTH = 64
const INVALID_NAME_CHARS = /[^A-Za-z0-9_-]/g
const HASH_LENGTH = 12

export function publicToolName(serverName: string, rawName: string): string {
  const joined = `mcp__${serverName}__${rawName}`
  const normalized = joined.replace(INVALID_NAME_CHARS, '_')
  if (normalized === joined && normalized.length <= MAX_PUBLIC_NAME_LENGTH) {
    return normalized
  }
  const hash = crypto.createHash('sha256').update(`${serverName}\0${rawName}`).digest('hex').slice(0, HASH_LENGTH)
  const prefix = normalized.slice(0, MAX_PUBLIC_NAME_LENGTH - HASH_LENGTH - 1)
  return `${prefix}_${hash}`
}

export interface UiToolDescriptor {
  serverName: string
  rawName: string
  publicName: string
  resourceUri: string
}

/**
 * Minimal, name-only summary of one tool as of the last sync, for the
 * read-only status UI. Deliberately excludes `description` and
 * `inputSchema` — those can carry server-authored free text or schema
 * details we don't want surfacing over the unauthenticated status RPC.
 */
export interface ToolSummary {
  rawName: string
  publicName: string
  visibility: 'model' | 'app' | 'both'
  hasUi: boolean
}

export interface ToolsService {
  register(definition: unknown): () => void
}

export function computeToolFingerprint(tool: Tool, resourceUri?: string): string {
  const content = JSON.stringify({
    description: tool.description ?? '',
    parameters: tool.inputSchema ?? {},
    resourceUri: resourceUri ?? '',
    // A tool flipping between `forbidden`/`optional`/`required` changes how
    // the host must call it, so it has to re-register like any other change.
    taskSupport: tool.execution?.taskSupport ?? '',
  })
  return crypto.createHash('sha256').update(content).digest('hex')
}

export class ServerToolManager {
  private toolsService: ToolsService
  private sessionStore: AppSessionStore
  private disposers = new Map<string, Map<string, () => void>>()
  private fingerprints = new Map<string, Map<string, string>>()
  private uiTools = new Map<string, UiToolDescriptor>()
  /** Count of every tool seen for a server in its last sync (model + app-only), for `getToolCounts`. Cleared on eviction. */
  private toolCounts = new Map<string, number>()
  /** Name/visibility/hasUi summary of every tool seen for a server in its last sync, for `getToolSummaries`. Cleared on eviction, alongside `toolCounts`. */
  private toolSummaries = new Map<string, ToolSummary[]>()
  /** Raw tool descriptors from the last sync, keyed by server then raw name — lets a reverse app call reuse the same task-aware execution path. Cleared on eviction. */
  private rawTools = new Map<string, Map<string, Tool>>()

  private onUiToolsChanged?: () => void
  private defaultTimeoutMs?: number
  private elicitation?: ElicitationBroker
  private taskStore?: TaskStore

  constructor(
    toolsService: ToolsService,
    sessionStore: AppSessionStore,
    onUiToolsChanged?: () => void,
    defaultTimeoutMs?: number,
    elicitation?: ElicitationBroker,
    taskStore?: TaskStore
  ) {
    this.toolsService = toolsService
    this.sessionStore = sessionStore
    this.onUiToolsChanged = onUiToolsChanged
    this.defaultTimeoutMs = defaultTimeoutMs
    this.elicitation = elicitation
    this.taskStore = taskStore
  }

  syncServerTools(serverName: string, client: Client, tools: Tool[], serverConfig?: ServerConfig): void {
    const existingServerDisposers = new Map(this.disposers.get(serverName) ?? [])
    const existingServerFingerprints = this.fingerprints.get(serverName) ?? new Map<string, string>()
    const nextServerDisposers = new Map<string, () => void>()
    const nextServerFingerprints = new Map<string, string>()
    const nextServerUiTools = new Map<string, UiToolDescriptor>()
    const nextServerRawTools = new Map<string, Tool>()

    const otherRegisteredPublicNames = new Set<string>()
    for (const [srv, serverDisposers] of this.disposers.entries()) {
      if (srv !== serverName) {
        for (const name of serverDisposers.keys()) {
          otherRegisteredPublicNames.add(name)
        }
      }
    }
    const assignedPublicNames = new Set<string>()
    let nextServerToolCount = 0
    const nextServerToolSummaries: ToolSummary[] = []

    const isAllowed = serverConfig?.allowAppToolCalls === true || serverConfig?.allowAppToolCalls === 'allow' || serverConfig?.allowAppToolCalls === 'approve'
    const allowedReverseTools = isAllowed
      ? new Set(tools.filter(t => !isToolVisibilityModelOnly(t)).map(t => t.name))
      : new Set<string>()

    try {
      for (const tool of tools) {
        try {
          let resourceUri: string | undefined
          try {
            resourceUri = getToolUiResourceUri(tool) ?? (tool._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri
          } catch (err) {
            console.error(`mcp-apps: invalid UI metadata for tool "${tool.name}", skipping:`, err)
            continue
          }

          if (resourceUri && !resourceUri.startsWith('ui://')) {
            console.error(`mcp-apps: invalid UI resource URI scheme "${resourceUri}" for tool "${tool.name}", skipping`)
            continue
          }

          let publicName = publicToolName(serverName, tool.name)
          if (assignedPublicNames.has(publicName) || otherRegisteredPublicNames.has(publicName)) {
            const disambigHash = crypto.createHash('sha256').update(`${serverName}\0${tool.name}\0${assignedPublicNames.size}`).digest('hex').slice(0, 8)
            publicName = `${publicName.slice(0, 55)}_${disambigHash}`
          }
          assignedPublicNames.add(publicName)
          // Every tool that reaches here is exposed by this plugin in some
          // form (model-visible registration and/or a ui:// app resource),
          // so it counts toward toolCount even if it's app-only below.
          nextServerToolCount++

          if (resourceUri) {
            nextServerUiTools.set(publicName, {
              serverName,
              rawName: tool.name,
              publicName,
              resourceUri,
            })
          }

          const isAppOnly = isToolVisibilityAppOnly(tool)
          const visibility: ToolSummary['visibility'] = isAppOnly
            ? 'app'
            : isToolVisibilityModelOnly(tool)
              ? 'model'
              : 'both'
          nextServerToolSummaries.push({
            rawName: tool.name,
            publicName,
            visibility,
            hasUi: Boolean(resourceUri),
          })
          // Kept for every tool (app-only included) so a reverse app call can
          // consult `execution.taskSupport` without re-listing tools.
          nextServerRawTools.set(tool.name, tool)

          // App-only tools must not be registered with the LLM in ctx.tools
          if (isAppOnly) {
            continue
          }

          const fingerprint = computeToolFingerprint(tool, resourceUri)
          const existingFingerprint = existingServerFingerprints.get(publicName)
          const existingDisposer = existingServerDisposers.get(publicName)

          if (existingDisposer && existingFingerprint === fingerprint) {
            nextServerDisposers.set(publicName, existingDisposer)
            nextServerFingerprints.set(publicName, fingerprint)
            existingServerDisposers.delete(publicName)
            continue
          }

          if (existingDisposer) {
            try {
              existingDisposer()
            } catch {
              // Ignored
            }
            existingServerDisposers.delete(publicName)
          }

          const definition = {
            name: publicName,
            description: tool.description ?? '',
            parameters: tool.inputSchema,
            output: {
              schema: {
                type: 'object',
                properties: {
                  content: { type: 'array', items: {} },
                  structuredContent: {},
                  _sessionToken: { type: 'string' },
                },
                required: ['content'],
                additionalProperties: false,
              },
              render: (_args: unknown, value: { content: unknown }) => [{
                type: 'text',
                text: extractText(value.content, tool.name),
              }],
              presentationMeta: (_args: unknown, value: unknown) => {
                if (!resourceUri) return {}
                let sessionToken: string | undefined
                let cleanResult = value
                if (typeof value === 'object' && value !== null) {
                  const { _sessionToken, ...rest } = value as Record<string, unknown>
                  sessionToken = typeof _sessionToken === 'string' ? _sessionToken : undefined
                  cleanResult = rest
                }
                return {
                  mcpApp: {
                    serverName,
                    rawToolName: tool.name,
                    ...(typeof tool.title === 'string' && tool.title.trim() ? { title: tool.title.trim() } : {}),
                    resourceUri,
                    sessionToken,
                    result: cleanResult,
                  },
                }
              },
            },
            execute: async (args: unknown, exec?: { agent?: { id?: AgentSessionId }; rootCallId?: ToolCallIdentifier; callId?: ToolCallIdentifier; signal?: AbortSignal }) => {
              const argumentsValue = typeof args === 'object' && args !== null && !Array.isArray(args) ? args : {}
              // A call that may block on a human (elicitation form, URL
              // consent, or a task sitting in `input_required`) gets at least
              // the broker's own timeout, not the much shorter default.
              const timeout = resolveHumanInteractionTimeout(serverConfig, this.defaultTimeoutMs)
              const cancelTimeoutMs = resolveToolCallTimeoutMs(serverConfig, this.defaultTimeoutMs)
              const result = await this.callToolForServer({
                serverName,
                client,
                tool,
                publicName,
                enableTasks: serverConfig?.enableTasks === true,
                args: argumentsValue as Record<string, unknown>,
                signal: exec?.signal,
                timeout,
                cancelTimeoutMs,
              })
              if (result.isError) {
                throw new Error(extractText(result.content, tool.name) || `Tool "${tool.name}" failed`)
              }
              let sessionToken: string | undefined
              if (resourceUri) {
                const session = this.sessionStore.createSession(
                  serverName,
                  tool.name,
                  resourceUri,
                  allowedReverseTools,
                  {
                    agentId: exec?.agent?.id,
                    callId: exec?.rootCallId ?? exec?.callId,
                  }
                )
                sessionToken = session.sessionToken
              }
              return {
                content: result.content,
                ...(result.structuredContent !== undefined ? { structuredContent: result.structuredContent } : {}),
                ...(sessionToken ? { _sessionToken: sessionToken } : {}),
              }
            },
          }

          const disposer = this.toolsService.register(definition)
          nextServerDisposers.set(publicName, disposer)
          nextServerFingerprints.set(publicName, fingerprint)
        } catch (toolErr) {
          console.error(`mcp-apps: failed to register tool "${tool.name}":`, toolErr)
        }
      }
    } finally {
      // Clean up any tools that were removed from the server
      for (const [removedPublicName, dispose] of existingServerDisposers.entries()) {
        try {
          dispose()
        } catch {
          // Ignored
        }
        this.uiTools.delete(removedPublicName)
      }

      // Update UI tools snapshot atomically for this server
      for (const [pubName, descriptor] of this.uiTools.entries()) {
        if (descriptor.serverName === serverName && !nextServerUiTools.has(pubName)) {
          this.uiTools.delete(pubName)
        }
      }
      for (const [pubName, descriptor] of nextServerUiTools.entries()) {
        this.uiTools.set(pubName, descriptor)
      }

      this.disposers.set(serverName, nextServerDisposers)
      this.fingerprints.set(serverName, nextServerFingerprints)
      this.rawTools.set(serverName, nextServerRawTools)
      this.toolCounts.set(serverName, nextServerToolCount)
      this.toolSummaries.set(serverName, nextServerToolSummaries)
      this.onUiToolsChanged?.()
    }
  }

  evictServer(serverName: string): void {
    if (this.taskStore) {
      if (typeof this.taskStore.cancelServer === 'function') {
        this.taskStore.cancelServer(serverName)
      } else {
        this.taskStore.removeServer(serverName)
      }
    }
    this.sessionStore.evictServer?.(serverName)
    const serverDisposers = this.disposers.get(serverName)
    if (serverDisposers) {
      for (const [, dispose] of serverDisposers.entries()) {
        try {
          dispose()
        } catch {
          // Ignored
        }
      }
      this.disposers.delete(serverName)
      this.fingerprints.delete(serverName)
    }
    this.rawTools.delete(serverName)
    this.toolCounts.delete(serverName)
    this.toolSummaries.delete(serverName)
    for (const [pubName, descriptor] of this.uiTools.entries()) {
      if (descriptor.serverName === serverName) {
        this.uiTools.delete(pubName)
      }
    }
    this.onUiToolsChanged?.()
  }

  disposeAll(): void {
    this.taskStore?.dispose()
    for (const [serverName] of this.disposers.entries()) {
      this.evictServer(serverName)
    }
    this.uiTools.clear()
    this.fingerprints.clear()
    this.rawTools.clear()
    this.toolCounts.clear()
    this.toolSummaries.clear()
  }

  getUiToolsSnapshot(): UiToolDescriptor[] {
    return Array.from(this.uiTools.values())
  }

  /**
   * Executes a tool call on behalf of a reverse app `tools/call`, using the
   * same task-aware, elicitation-aware path the model-facing tools use. The
   * raw tool descriptor (and therefore its `execution.taskSupport`) comes
   * from the last sync; an unknown name is called as a plain tool.
   */
  async invokeTool(options: {
    serverName: string
    client: Client
    rawToolName: string
    args: Record<string, unknown>
    enableTasks: boolean
    timeout: number
    cancelTimeoutMs?: number
    signal?: AbortSignal
  }): Promise<CallToolResult> {
    const tool = this.rawTools.get(options.serverName)?.get(options.rawToolName)
      ?? { name: options.rawToolName, inputSchema: { type: 'object' as const } }

    return this.callToolForServer({
      serverName: options.serverName,
      client: options.client,
      tool,
      publicName: publicToolName(options.serverName, options.rawToolName),
      enableTasks: options.enableTasks,
      args: options.args,
      signal: options.signal,
      timeout: options.timeout,
      cancelTimeoutMs: options.cancelTimeoutMs ?? Math.min(options.timeout, 30_000),
    })
  }

  /**
   * Calls one tool, choosing between a plain `tools/call` and the
   * experimental task-augmented stream.
   *
   * A tool that declares `execution.taskSupport: 'required'` cannot be called
   * without a task, so it fails with an actionable message unless this server
   * opted in via `enableTasks`. `'optional'` tools use the plain path
   * otherwise. When tasks are in play, every task id the server reports is
   * mirrored into {@link TaskStore} (status rows + Cancel), all of them are
   * removed once the call settles, and an aborted call best-effort cancels the
   * live task so it is not orphaned server-side.
   *
   * Both paths surface `UrlElicitationRequired` (-32042) URLs through the
   * broker and retry once, and both honour the caller's abort signal.
   */
  private async callToolForServer(options: {
    serverName: string
    client: Client
    tool: Tool
    publicName: string
    enableTasks: boolean
    args: Record<string, unknown>
    signal?: AbortSignal
    timeout: number
    cancelTimeoutMs: number
  }): Promise<CallToolResult> {
    const { serverName, client, tool, publicName, enableTasks, args, signal, timeout, cancelTimeoutMs } = options
    const taskSupport = tool.execution?.taskSupport

    if (taskSupport === 'required' && !enableTasks) {
      throw new Error(
        `Tool "${tool.name}" on server "${serverName}" requires task-based execution; set enableTasks: true for that server`
      )
    }

    const useTasks = enableTasks && (taskSupport === 'required' || taskSupport === 'optional')
    if (!useTasks) {
      // The SDK declares `callTool`'s return as the union of both supported
      // result schemas (the call passes no explicit `resultSchema`), so narrow
      // it back to the non-deprecated shape here.
      const plain = await callWithUrlElicitations(this.elicitation, serverName, () => client.callTool({
        name: tool.name,
        arguments: args,
      }, undefined, { signal, timeout }), signal)
      return plain as CallToolResult
    }

    // Every task id the server reports for this call. `taskStatus` messages
    // are not trusted to repeat the id `taskCreated` reported, so all of them
    // are tracked and all of them are cleaned up.
    const activeTaskIds = new Set<string>()
    let result: CallToolResult | undefined

    const cancelTrackedTasks = () => {
      for (const taskId of activeTaskIds) {
        client.experimental.tasks.cancelTask(taskId, { timeout: cancelTimeoutMs }).catch(() => void 0)
      }
    }

    const onAbort = () => cancelTrackedTasks()
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      const runTaskCall = async (): Promise<CallToolResult> => {
        const attemptTaskIds = new Set<string>()
        try {
          const stream = client.experimental.tasks.callToolStream(
            { name: tool.name, arguments: args },
            undefined,
            { signal, timeout }
          )

          let streamed: CallToolResult | undefined
          for await (const message of stream) {
            switch (message.type) {
              case 'taskCreated': {
                const createdTaskId = message.task.taskId
                activeTaskIds.add(createdTaskId)
                attemptTaskIds.add(createdTaskId)
                this.taskStore?.register({
                  taskId: createdTaskId,
                  serverName,
                  toolName: publicName,
                  rawToolName: tool.name,
                  status: message.task.status,
                  statusMessage: message.task.statusMessage,
                  createdAt: message.task.createdAt,
                  cancel: async () => {
                    await client.experimental.tasks.cancelTask(createdTaskId, { timeout: cancelTimeoutMs })
                  },
                })
                break
              }
              case 'taskStatus': {
                const statusTaskId = message.task.taskId
                activeTaskIds.add(statusTaskId)
                attemptTaskIds.add(statusTaskId)
                this.taskStore?.update(serverName, statusTaskId, message.task.status, message.task.statusMessage)
                break
              }
              case 'result':
                streamed = message.result as CallToolResult
                break
              case 'error':
                throw message.error
            }
          }
          if (!streamed) {
            throw new Error(`Tool "${tool.name}" produced no result`)
          }
          return streamed
        } finally {
          for (const taskId of attemptTaskIds) {
            activeTaskIds.delete(taskId)
            this.taskStore?.finish(serverName, taskId)
          }
        }
      }

      // Task calls can also answer with `UrlElicitationRequired`; surfacing
      // those URLs (and retrying once) must work the same way it does inline.
      result = await callWithUrlElicitations(this.elicitation, serverName, runTaskCall, signal)
    } finally {
      signal?.removeEventListener('abort', onAbort)
      for (const taskId of activeTaskIds) {
        this.taskStore?.finish(serverName, taskId)
      }
    }

    return result
  }

  /**
   * Tool counts for one server: `toolCount` is every tool this plugin
   * exposes in some form as of the last sync (model-visible tools
   * registered with the host, plus app-only tools that are never
   * registered with the host but are still reachable via a `ui://`
   * resource), `uiToolCount` is the subset backed by a `ui://` resource.
   * `uiToolCount` is always <= `toolCount`. Note `toolCount` can exceed
   * `this.disposers.get(serverName)?.size`, since app-only tools have no
   * disposer. Used by the read-only status endpoint; never exposes tool
   * names, arguments, or server config.
   */
  getToolCounts(serverName: string): { toolCount: number; uiToolCount: number } {
    const toolCount = this.toolCounts.get(serverName) ?? 0
    let uiToolCount = 0
    for (const descriptor of this.uiTools.values()) {
      if (descriptor.serverName === serverName) uiToolCount++
    }
    return { toolCount, uiToolCount }
  }

  /**
   * Name/visibility/`hasUi` summary of every tool seen for a server in its
   * last sync (empty array if the server has never synced or was evicted).
   * Used by the read-only status endpoint; never includes `description` or
   * `inputSchema`.
   */
  getToolSummaries(serverName: string): ToolSummary[] {
    return this.toolSummaries.get(serverName) ?? []
  }
}

function extractText(content: unknown, toolName: string): string {
  if (!Array.isArray(content)) return `(tool ${toolName} executed)`
  const textBlocks = content
    .filter((item): item is { type: 'text'; text: string } => (
      typeof item === 'object' && item !== null && item.type === 'text' && typeof item.text === 'string'
    ))
    .map(item => item.text)
  return textBlocks.join('\n') || `(tool ${toolName} executed)`
}
