#!/usr/bin/env node
/**
 * Capture the feature screenshots referenced by README.md.
 *
 * Every capture runs against a throwaway DSH web profile: a temporary DSH_HOME,
 * a mock LLM (so no provider key and no model network calls), and the fixture
 * MCP servers under tests/fixtures. Your own ~/.dsh profile, sessions, and
 * workspaces are never touched.
 *
 * Usage: node scripts/capture-screenshots.mjs [--only=hero,elicitation,status,nav] [--keep]
 *
 * Outputs (2x HiDPI PNG):
 *   docs/screenshots/hero-mcp-app.png          rendered MCP App iframe in a chat turn
 *   docs/screenshots/elicitation-overlay.png   form elicitation in the shell overlay
 *   docs/screenshots/plugins-status-tasks.png  Plugins detail section: servers, m2m badge, live task
 *   docs/screenshots/dsh-plugins-nav.png       sidebar Plugins nav and the Add plugin button
 *   docs/screenshots/dsh-add-plugin-dialog.png the Add plugin dialog
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { startMockLlmServer } from '@deepseek-ai/dsh-llm-mock-server'
import { chromium } from '@playwright/test'

const repo = path.resolve(import.meta.dirname, '..')
const screenshots = path.join(repo, 'docs/screenshots')
const fixture = name => path.join(repo, 'tests/fixtures', name)
const only = process.argv.find(arg => arg.startsWith('--only='))?.split('=')[1]
const keep = process.argv.includes('--keep')
const selected = only ? new Set(only.split(',')) : new Set(['hero', 'elicitation', 'status', 'nav'])

const packageJson = JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8'))
const work = await mkdtemp(path.join(tmpdir(), 'dsh-mcp-apps-shots-'))
const dshHome = path.join(work, 'dsh-home')
const profile = path.join(dshHome, 'profiles', 'web')
const workspaceDirectory = path.join(work, 'workspace')
const seedPluginDirectory = path.join(work, 'workspace-seed')
const demoAppHtmlPath = path.join(work, 'weather-app.html')
const demoServerPath = path.join(work, 'weather-server.mjs')
let dsh
let dshOutput = ''
let mock
let browser
let billingServer
const billingToken = 'readme-screenshots-m2m-token'

function log(message) { console.log(`[shots] ${message}`) }
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(error => error ? reject(error) : resolve(port))
    })
  })
}
async function waitFor(predicate, description, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs
  let lastError
  while (Date.now() < end) {
    if (dsh && dsh.child.exitCode !== null) throw new Error(`DSH exited (${dsh.child.exitCode ?? 'killed'})`)
    try {
      const value = await predicate()
      if (value) return value
    } catch (error) { lastError = error }
    await delay(250)
  }
  throw new Error(`Timed out waiting for ${description}${lastError ? `: ${lastError}` : ''}`)
}

/**
 * Dismiss the first-run "Internal Testing Notice" modal if it is showing. It
 * renders asynchronously, so poll instead of assuming a fixed delay.
 */
async function dismissTestingNotice(page, timeoutMs = 5_000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const continueButton = page.getByRole('button', { name: 'Continue' })
    if (await continueButton.count()) {
      await continueButton.click().catch(() => {})
      await continueButton.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})
      return true
    }
    await delay(100)
  }
  return false
}

/**
 * The app behind `hero-mcp-app.png`: a small weather card that renders the tool
 * result and calls a second server tool when Refresh is clicked. Styled like a
 * real product UI so the README shows an app rather than a test fixture.
 */
async function writeDemoApp() {
  const bundle = await readFile(path.join(repo, 'node_modules/@modelcontextprotocol/ext-apps/dist/src/app-with-deps.js'))
  const bundleUri = `data:text/javascript;base64,${bundle.toString('base64')}`
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1b1d21; background: #fbfbfc; }
  .card { display: grid; gap: 16px; padding: 20px 22px 18px; }
  .head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
  .city { font-size: 15px; font-weight: 600; letter-spacing: -0.01em; }
  .condition { margin-top: 2px; font-size: 13px; color: #626a78; }
  .button { border: 1px solid #d6d9df; background: #fff; color: #1b1d21; font: inherit; font-size: 13px; font-weight: 500; padding: 6px 12px; border-radius: 8px; cursor: pointer; }
  .button:hover { background: #f2f4f7; }
  .reading { display: flex; align-items: baseline; gap: 5px; }
  .temperature { font-size: 42px; font-weight: 600; letter-spacing: -0.03em; line-height: 1; }
  .degree { font-size: 20px; font-weight: 500; color: #626a78; }
  .stats { display: flex; gap: 26px; flex-wrap: wrap; }
  .stat { display: grid; gap: 3px; }
  .label { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: #79818f; }
  .value { font-size: 14px; font-weight: 500; font-variant-numeric: tabular-nums; }
  .foot { display: flex; justify-content: space-between; gap: 12px; padding-top: 12px; border-top: 1px solid #e7e9ee; font-size: 12px; color: #79818f; }
</style></head>
<body>
  <div class="card">
    <div class="head">
      <div><div class="city" id="city">Nairobi</div><div class="condition" id="condition">Loading conditions&hellip;</div></div>
      <button class="button" id="refresh" type="button">Refresh</button>
    </div>
    <div class="reading"><span class="temperature" id="temperature">&mdash;</span><span class="degree">&deg;C</span></div>
    <div class="stats">
      <div class="stat"><span class="label">Humidity</span><span class="value" id="humidity">&mdash;</span></div>
      <div class="stat"><span class="label">Wind</span><span class="value" id="wind">&mdash;</span></div>
      <div class="stat"><span class="label">Visibility</span><span class="value" id="visibility">&mdash;</span></div>
    </div>
    <div class="foot"><span id="observed">Waiting for the tool result</span><span>MCP App</span></div>
  </div>
<script type="module">
  import { App } from '${bundleUri}';
  const app = new App({ name: 'weather-card', version: '1.0.0' });
  const node = id => document.getElementById(id);
  const render = data => {
    if (!data) return;
    if (data.city) node('city').textContent = data.city;
    if (data.condition) node('condition').textContent = data.condition;
    if (typeof data.temperature === 'number') node('temperature').textContent = String(data.temperature);
    if (typeof data.humidity === 'number') node('humidity').textContent = data.humidity + '%';
    if (typeof data.wind === 'number') node('wind').textContent = data.wind + ' km/h';
    if (typeof data.visibility === 'number') node('visibility').textContent = data.visibility + ' km';
    if (data.observedAt) {
      node('observed').textContent = 'Observed at ' + new Date(data.observedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
  };
  app.ontoolinput = ({ arguments: args }) => { if (args && args.city) node('city').textContent = args.city; };
  app.ontoolresult = ({ structuredContent }) => render(structuredContent);
  node('refresh').addEventListener('click', async () => {
    node('observed').textContent = 'Refreshing\u2026';
    try {
      const response = await app.callServerTool({ name: 'refresh', arguments: { city: node('city').textContent } });
      render(response.structuredContent);
    } catch (error) {
      node('observed').textContent = 'Refresh failed: ' + (error && error.message ? error.message : String(error));
    }
  });
  await app.connect();
</script>
</body></html>`
  await writeFile(demoAppHtmlPath, html)
}

/**
 * Stdio demo server, written into the throwaway directory. Its SDK imports are
 * absolute `file://` URLs so the module resolves outside the repo's
 * node_modules, keeping the profile config to short paths.
 */
async function writeDemoServer() {
  const source = `import { readFileSync } from 'node:fs'
import { McpServer, ResourceTemplate } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/mcp.js'))}
import { StdioServerTransport } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/stdio.js'))}
import { z } from ${JSON.stringify(import.meta.resolve('zod'))}

const html = readFileSync(process.env.DEMO_APP_HTML_FILE, 'utf8')
const uri = 'ui://weather/app'
const base = { temperature: 24, humidity: 54, wind: 12, visibility: 10 }
let refreshes = 0
const payload = city => ({
  city,
  condition: refreshes === 0 ? 'Clear sky' : 'Clear sky, just refreshed',
  temperature: base.temperature + refreshes,
  humidity: base.humidity,
  wind: base.wind,
  visibility: base.visibility,
  observedAt: new Date().toISOString(),
})
const server = new McpServer({ name: 'weather', version: '1.0.0' })
server.registerTool('weather', {
  description: 'Current conditions for a city.',
  inputSchema: { city: z.string() },
  _meta: { ui: { resourceUri: uri } },
}, async ({ city }) => ({
  content: [{ type: 'text', text: payload(city).temperature + 'C and clear in ' + city }],
  structuredContent: payload(city),
}))
server.registerTool('refresh', {
  description: 'Re-read the current conditions.',
  inputSchema: { city: z.string() },
}, async ({ city }) => {
  refreshes += 1
  return { content: [{ type: 'text', text: 'refreshed' }], structuredContent: payload(city) }
})
server.registerResource('app', new ResourceTemplate(uri, { list: undefined }), {
  mimeType: 'text/html;profile=mcp-app',
}, async resourceUri => ({
  contents: [{ uri: resourceUri.href, mimeType: 'text/html;profile=mcp-app', text: html }],
}))
await server.connect(new StdioServerTransport())
`
  await writeFile(demoServerPath, source)
}

/**
 * A Streamable HTTP MCP server plus the OAuth endpoints a `client_credentials`
 * client needs (protected-resource metadata, authorization-server metadata, and
 * a token endpoint). The plugin reaches it exactly like a real machine-to-machine
 * server: 401, discovery, `client_secret_basic`, then an authorized reconnect.
 */
async function startBillingServer() {
  const port = await freePort()
  const issuer = `http://127.0.0.1:${port}`
  const issuedTokens = new Set([billingToken])
  const createBillingServer = () => {
    const server = new McpServer({ name: 'billing', version: '1.0.0' })
    server.registerTool('list_invoices', {
      description: 'List open invoices.',
      inputSchema: {},
    }, async () => ({ content: [{ type: 'text', text: '3 open invoices, KES 84,200 outstanding' }] }))
    return server
  }
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url ?? '/', issuer)
    const json = (status, body, headers = {}) => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))

    if (pathname.startsWith('/.well-known/oauth-protected-resource')) {
      json(200, { resource: `${issuer}/mcp`, authorization_servers: [issuer], scopes_supported: ['reports'] })
      return
    }
    if (pathname.startsWith('/.well-known/oauth-authorization-server')) {
      json(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        response_types_supported: ['code'],
        grant_types_supported: ['client_credentials'],
        token_endpoint_auth_methods_supported: ['client_secret_basic'],
        scopes_supported: ['reports'],
      })
      return
    }
    if (pathname === '/token' && req.method === 'POST') {
      if (!req.headers.authorization?.startsWith('Basic ')) {
        json(401, { error: 'invalid_client' })
        return
      }
      const token = `m2m-${issuedTokens.size}`
      issuedTokens.add(token)
      json(200, { access_token: token, token_type: 'Bearer', expires_in: 3600, scope: 'reports' })
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    const presented = req.headers.authorization?.replace(/^Bearer /, '')
    if (!presented || !issuedTokens.has(presented)) {
      json(401, { error: 'invalid_token' }, { 'www-authenticate': `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource"` })
      return
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => { void transport.close() })
    await createBillingServer().connect(transport)
    await transport.handleRequest(req, res)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  billingServer = server
  return `http://127.0.0.1:${port}/mcp`
}

async function writeProfileConfig({ m2mUrl }) {
  // `dsh plugin add` activated the dsh-mcp-apps bundle, which already inserted
  // its own `id: mcp-apps` row; patching that id (no `insert:`) configures it
  // in place. A second `id: mcp-apps` row would register the /api/mcp-apps/*
  // routes twice and crash on load.
  const node = process.execPath
  const servers = [
    `      weather:
        transport: stdio
        command: ${JSON.stringify(node)}
        args: ${JSON.stringify([demoServerPath])}
        env:
          DEMO_APP_HTML_FILE: ${JSON.stringify(demoAppHtmlPath)}
        allowAppToolCalls: allow
        allowAppMessages: allow`,
    `      onboarding:
        transport: stdio
        command: ${JSON.stringify(node)}
        args: ${JSON.stringify([fixture('elicitation-server.mjs')])}`,
    `      tasks:
        transport: stdio
        command: ${JSON.stringify(node)}
        args: ${JSON.stringify([fixture('task-server.mjs')])}
        enableTasks: true`,
  ]
  if (m2mUrl) {
    servers.push(`      billing:
        transport: streamable-http
        url: ${JSON.stringify(m2mUrl)}
        allowedVars: [M2M_CLIENT_SECRET]
        oauth:
          grantType: client_credentials
          clientId: 'readme-screenshots'
          clientSecret: '\${M2M_CLIENT_SECRET}'
          scopes: [reports]`)
  }
  const content = `- id: session-title-llm
  disabled: true
- insert:
    - id: screenshots-workspace
      name: dsh-mcp-apps-screenshots-workspace
- id: mcp-apps
  config:
    defaultTimeoutMs: 30000
    servers:
${servers.join('\n')}
`
  await writeFile(path.join(profile, 'cordis.patch.yml'), content)
}

function startDsh(port) {
  const chunks = []
  dshOutput = ''
  let authenticatedUrl
  const child = spawn('dsh', ['web', '--no-open', '--port', String(port)], {
    cwd: work,
    env: {
      ...process.env,
      DSH_HOME: dshHome,
      DEEPSEEK_BASE_URL: `${mock.baseURL}/v1`,
      DEEPSEEK_API_KEY: 'mock-key',
      M2M_CLIENT_SECRET: 'screenshot-secret',
      DSH_TELEMETRY_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Own process group so `killDshTree` reaches the stdio MCP fixture
    // processes DSH spawns, not just the launcher.
    detached: true,
  })
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', chunk => {
      chunks.push(String(chunk))
      dshOutput += String(chunk)
      const match = String(chunk).match(/https?:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+/)
      if (match) authenticatedUrl = match[0]
    })
  }
  dsh = { child }
  return { get url() { return authenticatedUrl } }
}

function killDshTree(signal) {
  try { process.kill(-dsh.child.pid, signal) } catch { dsh.child.kill(signal) }
}
async function stopDsh() {
  if (!dsh || dsh.child.exitCode !== null) return
  killDshTree('SIGTERM')
  await Promise.race([new Promise(resolve => dsh.child.once('exit', resolve)), delay(15_000)])
  if (dsh.child.exitCode === null) killDshTree('SIGKILL')
  await delay(500)
  dsh = undefined
}

async function launchBrowser() {
  const systemChrome = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const options = { headless: true }
  if (!existsSync(chromium.executablePath()) && existsSync(systemChrome)) options.executablePath = systemChrome
  browser = await chromium.launch(options)
}

async function openChat(url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 })
  page.on('pageerror', error => log(`browser page error: ${error.message}`))
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await dismissTestingNotice(page)
  const workspaceButton = page.getByRole('button', { name: 'Choose workspace' })
  if (await workspaceButton.count()) {
    await dismissTestingNotice(page, 1_000)
    await workspaceButton.click()
    const workspaceOption = page.getByRole('menuitem', { name: 'MCP Apps Screenshots Workspace' })
    await workspaceOption.waitFor({ timeout: 10_000 })
    await workspaceOption.click()
  }
  return page
}

async function sendPrompt(page, prompt) {
  const textbox = page.locator('textarea,[contenteditable="true"],[role="textbox"]').first()
  await textbox.waitFor({ timeout: 30_000 })
  await textbox.fill(prompt)
  await textbox.press('Enter')
}

/** Screenshot a page region (CSS pixels, viewport-relative), padded on every side. */
async function capture(page, name, { clip, padding = 16 }) {
  await mkdir(screenshots, { recursive: true })
  const file = path.join(screenshots, `${name}.png`)
  const viewport = page.viewportSize()
  const x = Math.max(0, clip.x - padding)
  const y = Math.max(0, clip.y - padding)
  const padded = {
    x,
    y,
    width: Math.min(clip.width + padding * 2, viewport.width - x),
    height: Math.min(clip.height + padding * 2, viewport.height - y),
  }
  await page.screenshot({ path: file, clip: padded })
  log(`wrote ${path.relative(repo, file)}`)
}

/** Boot one isolated DSH instance whose scripted model calls a single tool, then hand the page over. */
async function withDshShot({ toolName, toolArguments, before }) {
  mock = await startMockLlmServer({
    host: '127.0.0.1',
    port: await freePort(),
    apiKey: 'mock-key',
    // One tool call, then a plain answer: replaying `tool_call_success` forever
    // would make the agent call the same tool on every turn.
    sequence: ['tool_call_success', 'success'],
    repeatLast: true,
    toolName,
    toolArguments,
    successText: 'All set.',
    chunkDelayMs: 8,
  })
  const dshProcess = startDsh(await freePort())
  await waitFor(async () => {
    if (!dshProcess.url) return false
    try {
      const response = await fetch(dshProcess.url, { redirect: 'manual' })
      return response.ok || response.status === 303
    } catch { return false }
  }, 'DSH web server readiness', 60_000)
  const page = await openChat(dshProcess.url)
  try {
    await before(page)
  } finally {
    await page.close().catch(() => {})
    await stopDsh()
    await mock.close().catch(() => {})
    mock = undefined
  }
}

try {
  log(`temporary DSH home: ${dshHome}`)
  await mkdir(workspaceDirectory, { recursive: true })
  await mkdir(seedPluginDirectory, { recursive: true })
  await writeDemoApp()
  await writeDemoServer()
  await writeFile(path.join(seedPluginDirectory, 'package.json'), JSON.stringify({ name: 'dsh-mcp-apps-screenshots-workspace', version: '1.0.0', type: 'module', main: 'index.js' }, null, 2))
  await writeFile(path.join(seedPluginDirectory, 'index.js'), `export const name = 'dsh-mcp-apps-screenshots-workspace';\nexport const inject = ['workspaceRegistry'];\nexport async function apply(ctx) { await ctx.workspaceRegistry.create(${JSON.stringify(workspaceDirectory)}, 'MCP Apps Screenshots Workspace'); }\n`)
  const installEnv = { ...process.env, DSH_HOME: dshHome }
  const spec = `@niechao136/dsh-mcp-apps@${packageJson.version}`
  const install = spawnSync('dsh', ['plugin', '--profile', 'web', 'add', spec], { cwd: work, env: installEnv, encoding: 'utf8' })
  if (install.status !== 0) throw new Error(`dsh plugin add ${spec} failed:\n${install.stdout}\n${install.stderr}`)
  const seed = spawnSync('dsh', ['plugin', '--profile', 'web', 'add', seedPluginDirectory], { cwd: work, env: installEnv, encoding: 'utf8' })
  if (seed.status !== 0) throw new Error(`dsh plugin add <seed> failed:\n${seed.stdout}\n${seed.stderr}`)
  log(`installed ${spec} into the throwaway profile`)
  await launchBrowser()

  const m2mUrl = selected.has('status') ? await startBillingServer() : undefined
  await writeProfileConfig({ m2mUrl })

  if (selected.has('hero')) {
    const prompt = 'Show the current weather in Nairobi.'
    await withDshShot({
      toolName: 'mcp__weather__weather',
      toolArguments: '{"city":"Nairobi"}',
      before: async page => {
        await sendPrompt(page, prompt)
        const frame = page.frameLocator('iframe').first()
        await frame.locator('#temperature').waitFor({ timeout: 60_000 })
        await page.getByText('Interactive App').first().waitFor({ timeout: 60_000 })
        // The host re-creates and resizes the iframe while the app handshakes,
        // so only accept a measurement that two consecutive samples agree on.
        let previous = ''
        const rects = await waitFor(async () => {
          const card = await page.evaluate(() => {
            const frames = [...document.querySelectorAll('iframe')]
              .filter(element => element.getBoundingClientRect().width > 200)
            if (frames.length !== 1) return null
            let card = frames[0].parentElement
            while (card && getComputedStyle(card).borderTopWidth === '0px') card = card.parentElement
            const rect = (card ?? frames[0]).getBoundingClientRect()
            return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
          })
          const bubble = await page.getByText(prompt, { exact: true }).first().boundingBox()
          if (!card || !bubble) return null
          const measurement = { card, bubble }
          const key = JSON.stringify(measurement)
          if (key !== previous) {
            previous = key
            return null
          }
          return measurement
        }, 'a stable app card and prompt bubble', 60_000)
        const left = Math.min(rects.card.x, rects.bubble.x)
        const top = Math.min(rects.card.y, rects.bubble.y)
        const right = Math.max(rects.card.x + rects.card.width, rects.bubble.x + rects.bubble.width)
        // Bottom padding stays tight: the turn's closing text sits right below
        // the card and would otherwise leak into the crop.
        const bottom = rects.card.y + rects.card.height
        log(`card ${JSON.stringify(rects.card)} bubble ${JSON.stringify(rects.bubble)}`)
        await capture(page, 'hero-mcp-app', {
          clip: { x: left - 24, y: top - 24, width: (right - left) + 48, height: (bottom - top) + 30 },
          padding: 0,
        })
      },
    })
  }

  if (selected.has('elicitation')) {
    await withDshShot({
      toolName: 'mcp__onboarding__ask_profile',
      toolArguments: '{}',
      before: async page => {
        await sendPrompt(page, 'Ask me for my profile details.')
        await page.getByText('Server needs input').first().waitFor({ timeout: 60_000 })
        // The overlay card is the innermost shadowed, rounded ancestor of the
        // "Server needs input" label.
        const card = await waitFor(async () => page.evaluate(() => {
          const label = [...document.querySelectorAll('span, div')]
            .find(element => element.textContent?.trim() === 'Server needs input')
          if (!label) return null
          const cards = [...document.querySelectorAll('*')]
            .filter(element => element !== label && element.contains(label))
            .map(element => ({ style: getComputedStyle(element), box: element.getBoundingClientRect() }))
            .filter(({ style }) => style.boxShadow !== 'none' && parseFloat(style.borderRadius) >= 8)
            .sort((a, b) => a.box.width - b.box.width)
          if (!cards.length) return null
          const box = cards[0].box
          return { x: box.x, y: box.y, width: box.width, height: box.height }
        }), 'the elicitation overlay card', 30_000)
        log(`overlay card ${JSON.stringify(card)}`)
        // No padding: the chat behind the overlay would otherwise leak a
        // clipped letter or two along the edge.
        await capture(page, 'elicitation-overlay', { clip: { x: Math.max(0, card.x - 28), y: card.y, width: Math.min(card.width + 56, page.viewportSize().width - Math.max(0, card.x - 28)), height: card.height }, padding: 0 })
      },
    })
  }

  if (selected.has('nav')) {
    await withDshShot({
      // No prompt is sent for these two shots; the mock is only here because
      // `withDshShot` boots an isolated profile with it.
      toolName: 'mcp__weather__weather',
      toolArguments: '{}',
      before: async page => {
        const navButton = page.getByRole('button', { name: 'Plugins', exact: true }).first()
        await navButton.click()
        // The list only settles once it has replaced its loading skeletons;
        // this profile always has the plugin itself installed.
        await page.getByText('@niechao136/dsh-mcp-apps', { exact: true }).first().waitFor({ timeout: 30_000 })
        const header = await waitFor(async () => page.evaluate(() => {
          const buttons = [...document.querySelectorAll('button')]
          const add = buttons.find(element => /Add plugin/.test(element.textContent ?? ''))
          if (!add) return null
          // Sidebar nav rows only: the page body has its own "More" overflow
          // buttons, and nav rows are ~36px tall where containers are taller.
          const navRows = buttons
            .filter(element => /^(Plugins|Automation tasks|More)$/.test(element.textContent?.trim() ?? ''))
            .map(element => ({ text: element.textContent.trim(), box: element.getBoundingClientRect() }))
            .filter(({ box }) => box.x < 300 && box.right <= 300 && box.width > 200 && box.height < 60)
          const tabs = [...document.querySelectorAll('[role="tab"]')]
          const subtitle = [...document.querySelectorAll('p, div, span')]
            .find(element => (element.textContent?.trim() ?? '').startsWith('Install, enable, and configure plugins')
              && element.getBoundingClientRect().height < 40)
          // The Add plugin control is a split button: frame the whole group.
          const groupButtons = add.parentElement ? [...add.parentElement.querySelectorAll('button')] : [add]
          const right = Math.max(...groupButtons.map(element => element.getBoundingClientRect().right))
          const candidates = [...tabs, ...(subtitle ? [subtitle] : []), add]
          // The nav row the README points at is part of the frame even when the
          // page header alone would end higher.
          const navPlugins = navRows.find(row => row.text === 'Plugins')
          if (navPlugins) candidates.push({ getBoundingClientRect: () => navPlugins.box })
          let bottom = Math.max(...candidates.map(element => element.getBoundingClientRect().bottom)) + 20
          // Never end the crop through the middle of a sidebar nav row: extend
          // past any row the current bottom edge would slice.
          for (const { box } of navRows) {
            if (box.top < bottom && box.bottom > bottom) bottom = box.bottom + 20
          }
          return { right, bottom }
        }), 'the settled Plugins header', 30_000)
        log(`plugins header ${JSON.stringify(header)}`)
        await capture(page, 'dsh-plugins-nav', {
          clip: { x: 0, y: 0, width: header.right + 24, height: header.bottom },
          padding: 0,
        })
        await page.getByRole('button', { name: /Add plugin/ }).first().click()
        // The dialog fades in: a screenshot taken mid-transition washes out.
        let previousDialog = ''
        const dialog = await waitFor(async () => page.evaluate(() => {
          const element = document.querySelector('[role="dialog"]')
          if (!element || parseFloat(getComputedStyle(element).opacity) < 1) return null
          const box = element.getBoundingClientRect()
          return { x: box.x, y: box.y, width: box.width, height: box.height }
        }).then(box => {
          if (!box) return null
          const key = JSON.stringify(box)
          if (key !== previousDialog) {
            previousDialog = key
            return null
          }
          return box
        }), 'the settled Add plugin dialog', 30_000)
        log(`add plugin dialog ${JSON.stringify(dialog)}`)
        const pluginInput = page.locator('[role="dialog"] input').first()
        await pluginInput.fill('@niechao136/dsh-mcp-apps')
        await page.getByRole('button', { name: 'Install', exact: true }).waitFor({ state: 'visible' })
        await waitFor(async () => page.getByRole('button', { name: 'Install', exact: true }).isEnabled(), 'Install button enabled')
        // Tight to the card: the dimmed backdrop still shows the sidebar, which
        // reads as a crop artifact rather than as context.
        await capture(page, 'dsh-add-plugin-dialog', { clip: dialog, padding: 0 })
      },
    })
  }

  if (selected.has('status')) {
    await withDshShot({
      toolName: 'mcp__tasks__slow_task',
      toolArguments: '{"label":"nightly-invoice-sync","delayMs":600000}',
      before: async page => {
        await sendPrompt(page, 'Start the nightly invoice sync.')
        // Let the task register, then open this plugin's own detail page, where
        // the status section is mounted (`plugins.detail.section`).
        await delay(4_000)
        await page.getByRole('button', { name: 'Plugins' }).first().click()
        await delay(1_500)
        await page.getByText('@niechao136/dsh-mcp-apps', { exact: true }).first().click()
        await delay(1_500)
        const taskRow = page.locator('[data-mcp-apps-status-row="tasks"]')
        await taskRow.waitFor({ timeout: 15_000 })
        await taskRow.click()
        await page.locator('[data-mcp-apps-status-tasks="tasks"]').waitFor({ timeout: 10_000 })
        // Wait for the machine-to-machine server to authenticate, not just render.
        await waitFor(async () => page.evaluate(() => {
          const row = document.querySelector('[data-mcp-apps-status-row="billing"]')
          return Boolean(row) && !row.textContent.includes('Requires Auth')
        }), 'the client_credentials server to authenticate', 60_000)
        const rect = await waitFor(async () => page.evaluate(() => {
          const row = document.querySelector('[data-mcp-apps-status-row="weather"]')
          if (!row) return null
          let card = row
          while (card && getComputedStyle(card).borderTopWidth === '0px') card = card.parentElement
          const box = (card ?? row).getBoundingClientRect()
          return { x: box.x, y: box.y, width: box.width, bottom: box.y + box.height }
        }), 'the plugin status section', 30_000)
        log(`status section ${JSON.stringify(rect)}`)
        // Explicit margins: the plugin description sits ~20px above the
        // "Components" heading, so a generous top pad would slice it.
        await capture(page, 'plugins-status-tasks', {
          clip: { x: rect.x - 8, y: rect.y - 8, width: rect.width + 16, height: (rect.bottom - rect.y) + 16 },
          padding: 0,
        })
      },
    })
  }
} catch (error) {
  console.error(error)
  console.error(`DSH output:\n${dshOutput.replace(/(\?token=)[^&\s]+/g, '$1[redacted]') || '(not started)'}`)
  process.exitCode = 1
} finally {
  await browser?.close().catch(() => {})
  await stopDsh().catch(() => {})
  await mock?.close().catch(() => {})
  if (billingServer) await new Promise(resolve => billingServer.close(resolve))
  if (!keep) await rm(work, { recursive: true, force: true })
  else log(`kept ${work}`)
}
