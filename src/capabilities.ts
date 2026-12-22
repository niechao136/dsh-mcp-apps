/**
 * Bridges one MCP connection into optional DSH capabilities:
 *  - MCP skills (SEP-2640) via `ctx.skills` providers
 *  - MCP server instructions via `ctx.systemPrompt` sections
 *
 * Both host services are optional. When missing, the MCP server remains fully
 * usable for tools/resources/UI and a single categorized diagnostic is kept.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { SkillProviderControl } from '@deepseek-ai/dsh-skill'
import { McpSkillsBridge, hasSkillsCapability } from './mcp-skills'
import { ServerDiagnostics, classifyError } from './diagnostics'

const MAX_INSTRUCTIONS_BYTES = 32768

interface LiveInstructions {
  text: string
  hadInstructions: boolean
}

interface GenerationState {
  serverName: string
  generation: number
  bridge: McpSkillsBridge
  instructions: LiveInstructions
  providerDisposer?: () => void
  sectionDisposer?: () => void
}

export class CapabilityBridges {
  private generations = new Map<string, GenerationState>()
  private instructionStates = new Map<string, GenerationState>()
  private skillsScope: Context | undefined
  private promptScope: Context | undefined
  private missingSkillsLogged = false
  private missingPromptLogged = false
  private disposed = false
  private unsubscribers: Array<() => void> = []

  constructor(private readonly ctx: Context, readonly diagnostics: ServerDiagnostics) {
    // `ctx.inject` is the public Cordis API for optional services. A host
    // without a service keeps running; when it appears later, existing live
    // connections are re-bound to it.
    const inject = (this.ctx as unknown as {
      inject?: (deps: string[], callback: (ctx: Context) => void | (() => void)) => unknown
    }).inject
    if (typeof inject !== 'function') return
    try {
      inject.call(this.ctx, ['skills'], (scoped) => {
        if (this.disposed) return
        this.skillsScope = scoped
        this.rebindSkills()
        return () => {
          if (this.skillsScope === scoped) this.skillsScope = undefined
          for (const state of this.generations.values()) this.unregisterProvider(state)
        }
      })
      inject.call(this.ctx, ['systemPrompt'], (scoped) => {
        if (this.disposed) return
        this.promptScope = scoped
        this.rebindInstructions()
        return () => {
          if (this.promptScope === scoped) this.promptScope = undefined
        }
      })
    } catch {
      // Older hosts without inject still work; features degrade with diagnostics.
    }
  }

  private warnMissing(kind: 'skills' | 'systemPrompt'): void {
    if (kind === 'skills') {
      if (this.missingSkillsLogged) return
      this.missingSkillsLogged = true
    } else {
      if (this.missingPromptLogged) return
      this.missingPromptLogged = true
    }
    try {
      console.warn(`mcp-apps: host capability "${kind}" unavailable; feature degraded`)
    } catch { /* ignore */ }
  }

  private rebindSkills(): void {
    for (const state of this.generations.values()) this.registerProvider(state)
  }

  private rebindInstructions(): void {
    // Sections are already registered per server and read live state; no-op.
  }

  private unregisterProvider(state: GenerationState): void {
    try { state.providerDisposer?.() } catch { /* ignore */ }
    state.providerDisposer = undefined
  }

  private registerProvider(state: GenerationState): void {
    if (!this.skillsScope) { this.warnMissing('skills'); return }
    const skills = (this.skillsScope as unknown as {
      skills?: { registerProvider?: (create: (control: SkillProviderControl) => unknown) => () => void }
    }).skills
    if (!skills || typeof skills.registerProvider !== 'function') {
      this.warnMissing('skills')
      return
    }
    if (state.providerDisposer) return
    if (!hasSkillsCapability(this.getClient(state))) return
    try {
      const bridge = state.bridge
      const disposer = skills.registerProvider((control) => {
        control.signal.addEventListener('abort', () => {
          if (state.providerDisposer) state.providerDisposer = undefined
        }, { once: true })
        return {
          name: bridge.providerName,
          list: bridge.list,
          get: bridge.get,
        }
      })
      state.providerDisposer = disposer
      this.unsubscribers.push(disposer)
    } catch (err) {
      this.diagnostics.setSkillError(state.serverName, err)
    }
  }

  private clients = new Map<string, Client>()

  private getClient(state: GenerationState): Client {
    return this.clients.get(state.serverName)!
  }

  /** Bind a new connection generation. Replaces and retires any prior one. */
  bind(serverName: string, generation: number, client: Client, signal?: AbortSignal): void {
    const previous = this.generations.get(serverName) ?? this.instructionStates.get(serverName)
    if (previous) {
      if (previous.generation > generation) return
      this.removeGeneration(serverName, previous)
    }
    const instructionsText = typeof client.getInstructions === 'function' ? client.getInstructions() : undefined
    const raw = typeof instructionsText === 'string' ? instructionsText : ''
    const state: GenerationState = {
      serverName,
      generation,
      instructions: { text: raw, hadInstructions: raw.trim().length > 0 },
      bridge: new McpSkillsBridge({
        client,
        serverName,
        providerName: `mcp-apps:${serverName}`,
        generation,
        onCategory: (event, category) => {
          if (!this.isCurrent(serverName, generation)) return
          if (category === 'aborted') return
          if (event === 'skills-discovery') this.diagnostics.setSkillCategory(serverName, category)
          else this.diagnostics.record(serverName, event, category)
        },
        onListed: (count) => {
          if (!this.isCurrent(serverName, generation)) return
          this.diagnostics.clearSkillError(serverName)
          this.diagnostics.setSkillCount(serverName, count)
        },
      }),
    }
    this.generations.set(serverName, state)
    this.clients.set(serverName, client)
    this.instructionStates.set(serverName, state)
    this.diagnostics.clearServer(serverName)
    this.installInstructions(state)
    if (hasSkillsCapability(client)) {
      this.registerProvider(state)
      // Kick off lazy discovery immediately so diagnostics/status reflect count.
      const signalOrAbort = signal
      void state.bridge.list({ signal: signalOrAbort }).then((candidates) => {
        if (!this.isCurrent(serverName, generation)) return
        this.diagnostics.clearSkillError(serverName)
        this.diagnostics.setSkillCount(serverName, candidates.length)
      }).catch((err) => {
        if (!this.isCurrent(serverName, generation)) return
        this.diagnostics.setSkillError(serverName, err)
      })
    } else {
      this.diagnostics.setSkillCount(serverName, 0)
    }
  }

  private instructionSectionName(serverName: string): string {
    return `mcp:${serverName}`
  }

  private renderedInstructions(state: GenerationState): string {
    const raw = state.instructions.text
    if (raw.trim().length === 0) return ''
    const rendered = `### MCP server: ${state.serverName}\n\n${raw}`
    if (Buffer.byteLength(rendered, 'utf8') > MAX_INSTRUCTIONS_BYTES) {
      this.diagnostics.setInstructionsError(state.serverName, 'limit-exceeded')
      return ''
    }
    return rendered
  }

  private installInstructions(state: GenerationState): void {
    if (!this.promptScope) { this.warnMissing('systemPrompt'); return }
    const prompt = (this.promptScope as unknown as {
      systemPrompt?: {
        section: (section: Record<string, unknown>) => () => void
        getSectionOrder: (name: string) => number
      }
    }).systemPrompt
    if (!prompt || typeof prompt.section !== 'function') { this.warnMissing('systemPrompt'); return }
    if (state.instructions.text.trim().length === 0) return
    if (Buffer.byteLength(`### MCP server: ${state.serverName}\n\n${state.instructions.text}`, 'utf8') > MAX_INSTRUCTIONS_BYTES) {
      this.diagnostics.setInstructionsError(state.serverName, 'limit-exceeded')
      return
    }
    try {
      const disposer = prompt.section({
        name: this.instructionSectionName(state.serverName),
        order: prompt.getSectionOrder('MCP_SERVERS'),
        interpolate: false,
        text: () => {
          if (state.serverName && this.generations.get(state.serverName) !== state) {
            // Retired generation: prior MCP instructions no longer apply.
            return `### MCP server: ${state.serverName}\n\nInstructions previously provided by this MCP server are no longer applicable.`
          }
          return this.renderedInstructions(state)
        },
      })
      state.sectionDisposer = disposer
      this.unsubscribers.push(disposer)
    } catch (err) {
      // Duplicate section name from another plugin is not ours to overwrite.
      this.diagnostics.setInstructionsError(state.serverName, classifyError(err))
    }
  }

  private retireGeneration(state: GenerationState): void {
    this.unregisterProvider(state)
    state.bridge.invalidate()
  }

  private removeGeneration(serverName: string, state: GenerationState): void {
    this.retireGeneration(state)
    try { state.sectionDisposer?.() } catch { /* ignore */ }
    state.sectionDisposer = undefined
    if (this.generations.get(serverName) === state) this.generations.delete(serverName)
    if (this.instructionStates.get(serverName) === state) this.instructionStates.delete(serverName)
    if (this.clients.get(serverName) === this.clients.get(serverName)) this.clients.delete(serverName)
  }

  private isCurrent(serverName: string, generation: number): boolean {
    const state = this.generations.get(serverName)
    return !!state && state.generation === generation && !this.disposed
  }

  /** Freeze a generation without removing the section, so its text is retired. */
  disconnect(serverName: string, generation?: number): void {
    const state = this.generations.get(serverName)
    if (!state) return
    if (generation !== undefined && state.generation !== generation) return
    this.retireGeneration(state)
    // Keep a frozen copy for retirement rendering, but ensure no live client
    // objects are retained through the bridge closure.
    state.instructions = { text: '', hadInstructions: state.instructions.hadInstructions }
    this.generations.delete(serverName)
    this.clients.delete(serverName)
    this.diagnostics.setSkillCount(serverName, 0)
  }

  /** Delete a server: remove all traces, including the section and provider. */
  remove(serverName: string): void {
    const state = this.generations.get(serverName) ?? this.instructionStates.get(serverName)
    if (state) this.removeGeneration(serverName, state)
    this.generations.delete(serverName)
    this.instructionStates.delete(serverName)
    this.diagnostics.clearServer(serverName)
  }

  dispose(): void {
    this.disposed = true
    for (const [name, state] of this.instructionStates) this.removeGeneration(name, state)
    this.generations.clear()
    this.instructionStates.clear()
    this.clients.clear()
    for (const unsub of this.unsubscribers) {
      try { unsub() } catch { /* ignore */ }
    }
    this.unsubscribers = []
  }
}
