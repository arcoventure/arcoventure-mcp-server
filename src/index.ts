/**
 * MCP server entry point.
 * Uses StreamableHTTPServerTransport (HTTP + SSE) — not stdio.
 * Express starts first so /health is available immediately.
 */

import express from 'express'
import rateLimit from 'express-rate-limit'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

import { SERVER_VERSION } from './version'
import { validateEnv, allowedOrigins, allowedHosts, isLocalOrigin } from './config'
import { loadCache, getCache, isCacheStale } from './cache/termCache'
import { buildHealth } from './health'
import { handleAdminRefresh } from './admin/refresh'
import { buildServerCard } from './well-known/serverCard'
import { publicToolList, TOOL_BY_NAME, validateToolArgs } from './tools/registry'

// ---------------------------------------------------------------------------
// Rate limiters — configured before deployment per CLAUDE.md hard constraint
// ---------------------------------------------------------------------------

// Emit the structured 429 shape documented in CLAUDE.md instead of
// express-rate-limit's default plaintext body.
function rateLimitHandler(_req: express.Request, res: express.Response): void {
  res.status(429).json({ error: 'RATE_LIMIT_EXCEEDED', retry_after: 60 })
}

const standardLimit  = rateLimit({ windowMs: 60_000, max: 300, handler: rateLimitHandler })
const alignmentLimit = rateLimit({ windowMs: 60_000, max: 60, handler: rateLimitHandler })
// Admin refresh is token-protected but otherwise unauthenticated traffic can
// brute-force the token or spam reloads; cap it tightly.
const adminLimit     = rateLimit({ windowMs: 60_000, max: 5, handler: rateLimitHandler })

// ---------------------------------------------------------------------------
// MCP server factory
//
// One Server + Transport per request. The MCP SDK forbids reconnecting a
// Server to multiple transports (`Already connected to a transport`), and
// reusing a singleton across concurrent requests crashes the process.
// ---------------------------------------------------------------------------

function createMcpServer(): Server {
  const server = new Server(
    { name: 'arcoventure-lexicon', version: SERVER_VERSION },
    { capabilities: { tools: {} } }
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: publicToolList(),
  }))

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    // Clients may omit arguments for a tool that requires none.
    const { name, arguments: args = {} } = request.params

    const def = TOOL_BY_NAME.get(name)
    if (!def) {
      // Structured error rather than a throw, so an unknown tool returns a
      // clean MCP error instead of a 503.
      return {
        content: [{ type: 'text', text: JSON.stringify({ error: 'UNKNOWN_TOOL', message: `Unknown tool: ${name}` }) }],
        isError: true,
      }
    }

    const invalid = validateToolArgs(def, args)
    if (invalid) {
      return {
        content: [{ type: 'text', text: JSON.stringify(invalid) }],
        isError: true,
      }
    }

    const result = await def.handler(args)
    // Surface tool-level structured errors as MCP errors too.
    const isError = typeof result === 'object' && result !== null && 'error' in result
    return {
      content: [{ type: 'text', text: JSON.stringify(result) }],
      ...(isError ? { isError: true } : {}),
    }
  })

  return server
}

// ---------------------------------------------------------------------------
// Express app
// ---------------------------------------------------------------------------

const app = express()

// Railway terminates TLS at its edge proxy and forwards X-Forwarded-For.
// Without trust proxy=1, express-rate-limit cannot identify clients and
// throws ERR_ERL_UNEXPECTED_X_FORWARDED_FOR for every request — silently
// degrading to a single shared bucket and spamming the logs.
app.set('trust proxy', 1)

// Explicit body limit so an upstream default change can't silently widen the
// attack surface. Comfortably above the documented tool maxima (5k/10k chars).
app.use(express.json({ limit: '256kb' }))

// DNS-rebinding / cross-site defense for the public, unauthenticated /mcp
// endpoint. The SDK's built-in host/origin options are deprecated in favour of
// external middleware, so validation lives here. Server-to-server clients
// (Claude, Perplexity) send no Origin and pass through; a browser on a
// malicious page sends its Origin and is rejected unless allow-listed.
const ORIGIN_ALLOWLIST = allowedOrigins()
const HOST_ALLOWLIST = allowedHosts()

function dnsRebindingGuard(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const origin = req.headers['origin']
  if (origin && !ORIGIN_ALLOWLIST.has(origin) && !isLocalOrigin(origin)) {
    res.status(403).json({ error: 'FORBIDDEN_ORIGIN', message: 'Origin not allowed.' })
    return
  }
  if (HOST_ALLOWLIST.size > 0) {
    const host = req.headers['host']
    if (!host || !HOST_ALLOWLIST.has(host)) {
      res.status(403).json({ error: 'FORBIDDEN_HOST', message: 'Host not allowed.' })
      return
    }
  }
  next()
}

// Server Card — registered before MCP handler so it is never intercepted
app.get('/.well-known/mcp/server-card.json', (_req, res) => {
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'public, max-age=3600')
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.status(200).json(buildServerCard())
})

// Rate limits
const ALIGNMENT_TOOLS = new Set(['verify_alignment', 'suggest_terms'])

app.use('/mcp', dnsRebindingGuard)

app.use('/mcp', (req, res, next) => {
  // A JSON-RPC batch is one HTTP request, so without this check it could carry
  // any number of text-analysis calls past the per-request limit.
  const messages = Array.isArray(req.body) ? req.body : [req.body]
  const analysisCalls = messages.filter(
    (m) => m?.method === 'tools/call' && ALIGNMENT_TOOLS.has(m?.params?.name)
  ).length

  if (analysisCalls > 1) {
    res.status(400).json({
      jsonrpc: '2.0',
      error: { code: -32600, message: 'A batch may contain at most one verify_alignment or suggest_terms call.' },
      id: null,
    })
    return
  }
  return analysisCalls === 1 ? alignmentLimit(req, res, next) : standardLimit(req, res, next)
})

// The server is stateless and never pushes messages, so it offers no standalone
// SSE stream. The spec has GET answer 405 in that case; opening a stream that
// never closes would leave health checkers waiting until they time out.
app.get('/mcp', (_req, res) => {
  res.setHeader('Allow', 'POST, DELETE')
  res.status(405).json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method not allowed. Use POST for MCP messages.' },
    id: null,
  })
})

// MCP endpoint — handles POST (JSON-RPC messages) and DELETE
//
// One Server + Transport per request. Errors are caught here so an uncaught
// exception inside the SDK can never bring the process down.
app.all('/mcp', async (req, res) => {
  const server = createMcpServer()
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })

  // Tear both down whenever the client disconnects, the response finishes,
  // or an error short-circuits the chain. 'close' covers all three.
  const cleanup = (): void => {
    Promise.resolve(transport.close()).catch(() => { /* swallow */ })
    Promise.resolve(server.close()).catch(() => { /* swallow */ })
  }
  res.on('close', cleanup)

  try {
    await server.connect(transport)
    await transport.handleRequest(req, res, req.body)
  } catch (err) {
    console.error('[mcp] request failed:', err)
    if (!res.headersSent) {
      res.status(503).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal MCP error' },
        id: req.body?.id ?? null,
      })
    }
    cleanup()
  }
})

// Admin
app.post('/admin/refresh', adminLimit, handleAdminRefresh)

// Health — 503 until the cache is ready so uptime checks see a degraded server.
app.get('/health', (_req, res) => {
  const { httpStatus, body } = buildHealth()
  res.status(httpStatus).json(body)
})

// ---------------------------------------------------------------------------
// TTL watchdog — reloads cache every 24 hours as a safety net
// ---------------------------------------------------------------------------

function startTtlWatchdog(): void {
  setInterval(() => {
    if (isCacheStale()) {
      console.log('[watchdog] Cache is stale — reloading')
      loadCache().catch((err) => console.error('[watchdog] Cache reload failed:', err))
    }
  }, 60 * 60 * 1000).unref()
}

// ---------------------------------------------------------------------------
// Startup — Express listens first, then cache loads, then MCP is ready
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  // Fail fast before listening if production config is incomplete.
  validateEnv()

  const port = process.env.PORT ?? 3000

  await new Promise<void>((resolve) => {
    app.listen(port, () => {
      console.log(`arcoventure-mcp-server listening on port ${port}`)
      resolve()
    })
  })

  try {
    await loadCache()
    console.log(`Cache loaded — ${getCache().size} terms ready`)
  } catch (err) {
    console.error('[startup] Cache load failed — server will keep running, retry via POST /admin/refresh:', err)
  }
  startTtlWatchdog()
}

main().catch((err) => {
  console.error('Fatal startup error:', err)
  process.exit(1)
})
