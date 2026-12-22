import { describe, expect, it } from 'vitest'
import {
  appArtifactAddress,
  artifactFromEvent,
  parseAppArtifactAddress,
  readEventAppMeta,
} from '../src/artifact'
import { parseSkillFrontmatter, isValidName, hasSkillsCapability } from '../src/mcp-skills'

const successEvent = (seq: number, app: Record<string, unknown>) => ({
  seq,
  type: 'tool/result',
  surfaceOp: 'append',
  data: {
    turn: 1,
    message: { isError: false },
    meta: { mcpApp: { serverName: 'srv', rawToolName: 'render_chart', resourceUri: 'ui://app/chart.html', result: { ok: true }, ...app } },
  },
})

describe('App artifact addresses', () => {
  it('encodes only sessionId and resultSeq and round-trips canonically', () => {
    const address = appArtifactAddress('session/a?b#c', 42)
    expect(address).toBe('dsh-resource://mcp-app/session%2Fa%3Fb%23c/42')
    expect(parseAppArtifactAddress(address)).toEqual({
      sessionId: 'session/a?b#c',
      resultSeq: 42,
      address,
    })
    expect(address).not.toContain('render_chart')
  })

  it('rejects non-canonical, extra or out-of-range addresses', () => {
    expect(parseAppArtifactAddress('dsh-resource://mcp-app/s/0')).toBeUndefined()
    expect(parseAppArtifactAddress('dsh-resource://mcp-app/s/1?token=x')).toBeUndefined()
    expect(parseAppArtifactAddress('dsh-resource://mcp-app//1')).toBeUndefined()
    expect(parseAppArtifactAddress('dsh-resource://other/s/1')).toBeUndefined()
    expect(parseAppArtifactAddress('https://mcp-app/s/1')).toBeUndefined()
    expect(parseAppArtifactAddress('dsh-resource://mcp-app/a%2Fb/1')?.sessionId).toBe('a/b')
  })

  it('rebuilds artifacts from successful append-only App results and skips the rest', () => {
    const good = artifactFromEvent('s1', successEvent(7, {}))
    expect(good).toMatchObject({
      sessionId: 's1',
      resultSeq: 7,
      serverName: 'srv',
      rawToolName: 'render_chart',
      resourceUri: 'ui://app/chart.html',
      address: 'dsh-resource://mcp-app/s1/7',
    })
    expect(readEventAppMeta(successEvent(8, {}))).toBeDefined()
    const failed = successEvent(9, {})
    failed.data.message.isError = true as never
    expect(artifactFromEvent('s1', failed)).toBeUndefined()
    const nonUi = successEvent(10, { resourceUri: 'file:///tmp/a' })
    expect(artifactFromEvent('s1', nonUi)).toBeUndefined()
    const replaced = { ...successEvent(11, {}), surfaceOp: 'replace' }
    expect(artifactFromEvent('s1', replaced)).toBeUndefined()
    expect(artifactFromEvent('s1', { ...successEvent(12, {}), type: 'tool/call' })).toBeUndefined()
  })
})

describe('MCP skill parsing', () => {
  it('validates names and parses plain frontmatter without evaluating content', () => {
    expect(isValidName('my-skill-2')).toBe(true)
    expect(isValidName('My_Skill')).toBe(false)
    expect(parseSkillFrontmatter('---\nname: chart-kit\ndescription: "Render <b>charts</b>"\nlicense: MIT\n---\n# Body\n< script >')).toEqual({
      name: 'chart-kit',
      description: 'Render <b>charts</b>',
      body: '# Body\n< script >',
    })
    expect(parseSkillFrontmatter('no frontmatter')).toBeUndefined()
  })

  it('detects the skills capability only when advertised', () => {
    const client = (extensions: Record<string, unknown> | undefined) => ({
      getServerCapabilities: () => ({ tools: {}, extensions }),
    })
    expect(hasSkillsCapability(client({ 'io.modelcontextprotocol/skills': {} }) as never)).toBe(true)
    expect(hasSkillsCapability(client({}) as never)).toBe(false)
    expect(hasSkillsCapability(client(undefined) as never)).toBe(false)
  })
})

import { McpSkillsBridge, SkillProtocolError } from '../src/mcp-skills'

function makeFake(overrides: { pages?: Record<string, unknown>; get?: unknown; read?: unknown; capabilities?: unknown } = {}) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const client = {
    getServerCapabilities: () => ({ extensions: { 'io.modelcontextprotocol/skills': {} } }),
    getInstructions: () => '',
    request: async (req: { method: string; params: Record<string, unknown> }) => {
      calls.push({ method: req.method, params: req.params })
      if (req.method === 'skills/list') {
        const pages = overrides.pages ?? {
          '': { ttlMs: 1000, cacheScope: 'private', skills: [skill], resources: undefined },
        }
        const value = pages[String(req.params.cursor ?? '')]
        if (value === undefined) return { nextCursor: undefined, ttlMs: 1000, cacheScope: 'private', skills: [] }
        if (value === 'next') return { nextCursor: 'next', ttlMs: 1000, cacheScope: 'private', skills: [] }
        return value
      }
      if (req.method === 'skills/get') return overrides.get
      if (req.method === 'resources/read') return overrides.read
      throw new Error('unexpected method ' + req.method)
    },
  }
  return { client, calls }
}

const body = '---\nname: chart-kit\ndescription: Chart helper\n---\n# Chart\nbody'
const digest = 'sha256:' + createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex')
const skill = {
  uri: 'skill://chart-kit/SKILL.md',
  frontmatter: { name: 'chart-kit', description: 'Chart helper' },
  resources: [{ uri: 'skill://chart-kit/SKILL.md', mimeType: 'text/markdown', digest, size: Buffer.byteLength(body) }],
}

import { createHash } from 'node:crypto'

function bridgeOver(overrides: Parameters<typeof makeFake>[0] = {}) {
  const fake = makeFake(overrides)
  const categories: string[] = []
  const bridge = new McpSkillsBridge({
    client: fake.client as never,
    serverName: 'srv',
    providerName: 'mcp-apps:srv',
    generation: 1,
    onCategory: (_event, category) => categories.push(category),
  })
  return { bridge, calls: fake.calls, categories }
}

describe('MCP skills bridge', () => {
  it('lists candidates through skills/list, maps them to DSH fields and verifies get/read', async () => {
    const { bridge, calls, categories } = bridgeOver({
      get: { ttlMs: 1000, cacheScope: 'private', skill },
      read: { contents: [{ uri: skill.uri, mimeType: 'text/markdown', text: body }] },
    })
    const candidates = await bridge.list({ signal: new AbortController().signal, cwd: '', scope: 'global' } as never)
    expect(calls[0]?.method).toBe('skills/list')
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({
      name: 'chart-kit',
      description: 'Chart helper',
      source: 'mcp',
      provider: 'mcp-apps:srv',
      rank: 700,
      invocation: { modelInvocable: true, userInvocable: true },
      resourceBase: { kind: 'opaque' },
    })
    const definition = await bridge.get(candidates[0]!, { signal: new AbortController().signal, cwd: '', scope: 'global' } as never)
    expect(definition?.content).toBe('# Chart\nbody')
    expect(categories).toEqual([])
  })

  it('stops on cursor cycles and never publishes a partial catalog', async () => {
    const { bridge, categories } = bridgeOver({
      pages: {
        '': { ttlMs: 1000, cacheScope: 'private', skills: [skill], nextCursor: 'a' },
        'a': { ttlMs: 1000, cacheScope: 'private', skills: [skill], nextCursor: 'a' },
      },
    })
    await expect(bridge.list({ signal: new AbortController().signal, cwd: '', scope: 'global' } as never)).rejects.toBeInstanceOf(SkillProtocolError)
    expect(categories).toContain('pagination-failed')
  })

  it('rejects a mismatched digest while loading the body', async () => {
    const badGet = { ttlMs: 1000, cacheScope: 'private', skill }
    const { bridge, categories } = bridgeOver({
      get: badGet,
      read: { contents: [{ uri: skill.uri, mimeType: 'text/markdown', text: body + 'tampered' }] },
    })
    const candidates = await bridge.list({ signal: new AbortController().signal, cwd: '', scope: 'global' } as never)
    await expect(bridge.get(candidates[0]!, { signal: new AbortController().signal, cwd: '', scope: 'global' } as never)).resolves.toBeUndefined()
    expect(categories).toContain('digest-mismatch')
  })

  it('does not call skills/list when the server did not advertise the extension', async () => {
    const fake = makeFake()
    ;(fake.client as { getServerCapabilities: () => unknown }).getServerCapabilities = () => ({ extensions: {} })
    const bridge = new McpSkillsBridge({
      client: fake.client as never,
      serverName: 'srv',
      providerName: 'mcp-apps:srv',
      generation: 1,
      onCategory: () => {},
    })
    await expect(bridge.list({ signal: new AbortController().signal, cwd: '', scope: 'global' } as never)).resolves.toEqual([])
    expect(fake.calls).toEqual([])
  })
})

import { CapabilityBridges } from '../src/capabilities'
import { ServerDiagnostics } from '../src/diagnostics'

describe('MCP instructions and capabilities bridge', () => {
  function setup() {
    const sections = new Map<string, { name: string; order: number; interpolate: boolean; text: () => string }>()
    const providers = new Map<string, { list: Function; get: Function }>()
    const scoped = {
      skills: {
        registerProvider: (create: (control: { signal: AbortSignal; invalidate: () => void }) => { name: string; list: Function; get: Function }) => {
          const provider = create({ signal: new AbortController().signal, invalidate: () => {} })
          providers.set(provider.name, provider)
          return () => { providers.delete(provider.name) }
        },
      },
      systemPrompt: {
        getSectionOrder: () => 3100,
        section: (definition: { name: string; order: number; interpolate: boolean; text: () => string }) => {
          sections.set(definition.name, definition)
          return () => { sections.delete(definition.name) }
        },
      },
    }
    const ctx = {
      inject: (deps: string[], callback: (scope: unknown) => unknown) => {
        callback(scoped)
      },
    }
    const diagnostics = new ServerDiagnostics()
    const bridges = new CapabilityBridges(ctx as never, diagnostics)
    const client = (instructions: string, advertise: boolean) => ({
      getInstructions: () => instructions,
      getServerCapabilities: () => ({ extensions: advertise ? { 'io.modelcontextprotocol/skills': {} } : {} }),
      request: async (req: { method: string; params: Record<string, unknown> }) => {
        if (req.method === 'skills/list') return { ttlMs: 1000, cacheScope: 'private', skills: [] }
        throw new Error('unexpected')
      },
    })
    return { sections, providers, diagnostics, bridges, client }
  }

  it('publishes one attributed section per server and retires it on disconnect', () => {
    const { sections, bridges, client } = setup()
    bridges.bind('srv', 1, client('Use the `x` {{template}}.', true) as never)
    expect([...sections.keys()]).toEqual(['mcp:srv'])
    expect(sections.get('mcp:srv')!.interpolate).toBe(false)
    expect(sections.get('mcp:srv')!.order).toBe(3100)
    expect(sections.get('mcp:srv')!.text()).toBe('### MCP server: srv\n\nUse the `x` {{template}}.')
    expect([...setup().providers.keys()]).toEqual([])
    bridges.disconnect('srv', 1)
    expect(sections.get('mcp:srv')!.text()).toContain('no longer applicable')
    bridges.dispose()
    expect(sections.size).toBe(0)
  })

  it('keeps tools usable but reports over-limit instructions without injecting them', () => {
    const { sections, bridges, client, diagnostics } = setup()
    const huge = 'a'.repeat(32769)
    bridges.bind('srv', 1, client(huge, false) as never)
    expect(sections.size).toBe(0)
    expect(diagnostics.snapshot('srv').instructionsError).toBe('instructions 超过长度上限')
  })

  it('does not publish empty instructions or register skill providers without capability', async () => {
    const { sections, providers, bridges, client } = setup()
    bridges.bind('srv', 1, client('   ', false) as never)
    expect(sections.size).toBe(0)
    expect(providers.size).toBe(0)
    bridges.dispose()
  })

  it('replaces an older connection generation and drops its provider', async () => {
    const { providers, bridges, client } = setup()
    const first = client('old', true)
    bridges.bind('srv', 1, first as never)
    expect(providers.has('mcp-apps:srv')).toBe(true)
    const second = client('new', false)
    bridges.bind('srv', 2, second as never)
    expect(providers.has('mcp-apps:srv')).toBe(false)
    expect(bridges.remove).toBeTypeOf('function')
    bridges.dispose()
  })
})
