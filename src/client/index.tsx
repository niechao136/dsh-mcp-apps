import React from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { McpAppToolView, type UiToolInfo } from './McpAppToolView'
import { ConnectorsPage } from './ConnectorsPage'
import { ElicitationOverlay } from './ElicitationOverlay'
import { installSidebarIntegration } from './sidebar'
import { McpAppArtifactsTail, mcpAppArtifactsDefinition } from './artifacts'

export const inject = ['connection', 'slots']

/**
 * npm package name, as `plugins.bundle.config` keys bundles by npm package name
 * (`package.json#name`). Deliberately NOT the cordis plugin id exported as `name`
 * from `../index` ("mcp-apps").
 */
const PLUGIN_PACKAGE_NAME = '@niechao136/dsh-mcp-apps'

export type ToolViewSlotProps = ToolCallViewProps

interface ClientSlots {
  inject: (name: string, callback: () => () => void) => () => void
  register: (
    descriptor: { name: string; key?: string; id?: string; order?: number; label?: string },
    component: (props: any) => React.ReactElement | null
  ) => () => void
}

type ClientContext = Pick<Context, 'effect'> & {
  connection: ConnectionHandle
  slots: ClientSlots
  /** Host-pushed event bus, used to refresh the status section promptly. */
  on?: (event: string, listener: (...args: unknown[]) => void) => () => void
}

interface RegisteredView {
  fingerprint: string
  dispose: () => void
}

const DISCOVERY_INTERVAL_MS = 5_000

export function apply(ctx: ClientContext) {
  const connection = ctx.connection
  const registeredViews = new Map<string, RegisteredView>()
  let active = true
  let inFlight = false
  let discoveryRequested = false

  const unregisterView = (name: string) => {
    const view = registeredViews.get(name)
    if (!view) return
    try {
      view.dispose()
    } catch {
      // A view may already have been retired by its slot owner.
    }
    registeredViews.delete(name)
  }

  const syncTools = async (retryAfterInFlight = false) => {
    if (!active) return
    if (inFlight) {
      if (retryAfterInFlight) discoveryRequested = true
      return
    }

    inFlight = true
    try {
      const result = await connection.rpc.call('/api', 'mcp-apps/tools/list-ui', null)
      if (!active || !result.ok || !Array.isArray(result.value)) return

      const currentTools = new Map<string, UiToolInfo>()
      for (const candidate of result.value) {
        const tool = parseUiTool(candidate)
        if (tool) currentTools.set(tool.publicName, tool)
      }

      for (const name of registeredViews.keys()) {
        if (!currentTools.has(name)) unregisterView(name)
      }

      for (const [name, tool] of currentTools) {
        const fingerprint = JSON.stringify([tool.rawName, tool.resourceUri, tool.serverName])
        const registered = registeredViews.get(name)
        if (registered?.fingerprint === fingerprint) continue
        if (registered) unregisterView(name)

        const dispose = ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => {
          return (ctx.slots as unknown as { register: (options: Record<string, unknown>, render: (props: any) => unknown) => () => void }).register({
            name: 'tool.call.toolview',
            key: tool.publicName,
          }, (props: ToolCallViewProps & { sessionId?: string }) => (
            <McpAppToolView
              {...props}
              tool={tool}
              connection={connection}
              sessionId={props.sessionId}
            />
          ))
        }), `mcp-apps: ${tool.publicName} view`)

        registeredViews.set(name, { fingerprint, dispose })
      }
    } catch (err) {
      if (active) console.error('mcp-apps: client initialization error:', err)
    } finally {
      inFlight = false
      if (active && discoveryRequested) {
        discoveryRequested = false
        void syncTools()
      }
    }
  }

  // The public generation observer covers first readiness and reconnects. A
  // bounded poll discovers server additions/removals because the host event
  // bus is not transported into the browser runtime.
  void syncTools()
  const unlistenGeneration = connection.generation.subscribe(() => {
    void syncTools(true)
  })
  const interval = setInterval(() => {
    void syncTools()
  }, DISCOVERY_INTERVAL_MS)

  // MCP Servers management UI on this plugin's own bundle detail page (renders
  // right above Components & Source via `plugins.bundle.config`).
  ctx.effect(() => {
    return ctx.slots.inject('plugins.bundle.config', () => {
      return ctx.slots.register({ name: 'plugins.bundle.config', key: PLUGIN_PACKAGE_NAME }, () => (
        <ConnectorsPage connection={connection} on={ctx.on} />
      ))
    })
  }, 'mcp-apps: plugins.bundle.config')

  // Top-level MCP Servers management tab (`plugins.tab`).
  ctx.effect(() => {
    return ctx.slots.inject('plugins.tab', () => {
      return ctx.slots.register({ name: 'plugins.tab', id: 'mcp-apps-servers', label: 'MCP Servers', order: 50 }, () => (
        <ConnectorsPage connection={connection} on={ctx.on} showPluginAttribution />
      ))
    })
  }, 'mcp-apps: plugins.tab')

  // Host-wide elicitation prompt. `shell.overlay` is declared by DSH's shell,
  // not by a package this plugin depends on, so `slots.inject` simply never
  // fires on a shell that does not declare it (the same pattern the plugin
  // manager uses for its refresh toast).
  ctx.effect(() => {
    return ctx.slots.inject('shell.overlay', () => {
      return ctx.slots.register({ name: 'shell.overlay', id: 'mcp-apps-elicitation' }, () => (
        <ElicitationOverlay connection={connection} on={ctx.on} />
      ))
    })
  }, 'mcp-apps: shell.overlay')

  // Host-pushed ui-tools/changed event and connection reset listeners, on
  // top of the generation-subscribe + interval poll above, for a faster
  // refresh when the host can tell us something changed.
  let unlistenReset: (() => void) | undefined
  let unlistenChanged: (() => void) | undefined

  if (typeof ctx.on === 'function') {
    unlistenReset = ctx.on('connection/reset', () => {
      void syncTools(true)
    })
    unlistenChanged = ctx.on('ui-tools/changed', () => {
      void syncTools(true)
    })
  }

  const disposeSidebar = installSidebarIntegration(ctx as never)

  // Turn-level App artifacts: accumulate successful result metadata and render
  // surviving entries in the Turn tail, independent of process folding.
  const disposers: Array<() => void> = []
  const injectOptional = (ctx as unknown as {
    inject?: (deps: string[], callback: (scope: ClientContext) => void | (() => void)) => unknown
  }).inject
  if (typeof injectOptional === 'function') {
    try {
      injectOptional.call(ctx, ['uiConversation', 'slots'], (scope) => {
        const conversation = (scope as unknown as {
          uiConversation?: { events?: { register: (definition: unknown) => () => void } }
        }).uiConversation
        const scopedSlots = (scope as unknown as {
          slots: {
            inject: (name: string, callback: () => (() => void)) => () => void
            register: (options: Record<string, unknown>, render: (props: any) => unknown) => () => void
          }
        }).slots
        if (!conversation?.events?.register || !scopedSlots) return
        disposers.push(conversation.events.register(mcpAppArtifactsDefinition))
        disposers.push(scopedSlots.inject('conversation.chat.turnTail', () => scopedSlots.register(
          {
            name: 'conversation.chat.turnTail',
            id: 'dsh-mcp-apps-artifacts',
          },
          (props: any) => <McpAppArtifactsTail {...props} />,
        )))
        return () => {
          for (const dispose of disposers.splice(0).reverse()) {
            try { dispose() } catch { /* ignore */ }
          }
        }
      })
    } catch {
      // Optional host features are absent: inline cards still work.
    }
  }

  const dispose = () => {
    if (!active) return
    active = false
    disposeSidebar()
    for (const disposeFeature of disposers.splice(0)) {
      try { disposeFeature() } catch { /* ignore */ }
    }
    discoveryRequested = false
    clearInterval(interval)
    unlistenGeneration()
    unlistenReset?.()
    unlistenChanged?.()
    for (const name of registeredViews.keys()) unregisterView(name)
    registeredViews.clear()
  }

  return ctx.effect(() => dispose, 'mcp-apps: UI tool discovery')
}

function parseUiTool(value: unknown): UiToolInfo | null {
  if (typeof value !== 'object' || value === null) return null
  const item = value as Record<string, unknown>
  if (
    typeof item.publicName !== 'string' ||
    typeof item.rawName !== 'string' ||
    typeof item.resourceUri !== 'string' ||
    !item.resourceUri.startsWith('ui://')
  ) {
    return null
  }
  return {
    publicName: item.publicName,
    rawName: item.rawName,
    resourceUri: item.resourceUri,
    serverName: typeof item.serverName === 'string' ? item.serverName : undefined,
  }
}
