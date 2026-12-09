/**
 * Local-only ChatGPT plan bridge (experimental, no UI).
 *
 * Serves the OpenAI Responses API on 127.0.0.1:8800 with the user's ChatGPT sign-in, so the
 * Custom provider (API style Responses, base http://127.0.0.1:8800/v1, any API key) runs
 * OpenAI models on the plan instead of an API key.
 *
 * It starts only when ~/.voidcast/openai-subscription exists, so it is off for everyone else.
 * The first request without a session opens ChatGPT sign-in in the browser; the session is
 * saved there (session.dat, encrypted with the Windows user key) and refreshed on its own.
 *
 * No local key: the server listens on loopback only and refuses any request whose Host is not
 * its own or that carries an Origin, which keeps web pages (DNS rebinding, CSRF) out.
 */
import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  timingSafeEqual,
  verify,
} from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { shell } from 'electron'

const HOST = '127.0.0.1'
const PORT = 8800
const DIR = path.join(os.homedir(), '.voidcast', 'openai-subscription')
const ISSUER = 'https://auth.openai.com'
const API = 'https://api.openai.com/v1'
const PLAN_SCOPE = 'chatgpt.tokens.use.direct'
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`
const TOOL_NAMESPACE = 'voidcast'
const MAX_REQUEST_BYTES = 32 * 1024 * 1024
const LOGIN_TIMEOUT_MS = 5 * 60_000

type Json = Record<string, unknown>

type Account = {
  subject: string
  email?: string
  clientId: string
  scopes: string[]
  accessToken: string
  refreshToken: string
  expiresAt: number
}

class RequestError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const random = () => randomBytes(32).toString('base64url')

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    return undefined
  }
}

function atomicWrite(file: string, value: string) {
  const pending = `${file}.${randomUUID()}`
  writeFileSync(pending, value, { mode: 0o600, flag: 'wx' })
  renameSync(pending, file)
}

function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = Buffer.from(a ?? '')
  const right = Buffer.from(b ?? '')
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * Windows DPAPI for the current user, the same format the standalone bridge wrote, so an
 * existing sign-in keeps working. Runs only when the session is loaded or saved.
 */
function protect(value: string, decrypt: boolean): string {
  if (process.platform !== 'win32') return value
  const transform = decrypt ? 'Unprotect' : 'Protect'
  const source = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser',
    `$result = [Security.Cryptography.ProtectedData]::${transform}($bytes, $null, $scope)`,
    '[Console]::Write([Convert]::ToBase64String($result))',
  ].join('; ')
  const output = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', source],
    {
      input: decrypt ? value : Buffer.from(value).toString('base64'),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15_000,
    },
  ).trim()
  return decrypt ? Buffer.from(output, 'base64').toString('utf8') : output
}

async function remoteJson(url: string, init: RequestInit = {}): Promise<Json> {
  const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) })
  const body = (await res.json()) as Json
  if (!res.ok) {
    const code = typeof body.error === 'string' && /^[a-z_]+$/.test(body.error) ? body.error : ''
    throw new Error(`OpenAI authorization returned HTTP ${res.status}${code ? ` (${code})` : ''}.`)
  }
  return body
}

function exchange(fields: Record<string, string>): Promise<Json> {
  return remoteJson(`${ISSUER}/api/accounts/oauth/token`, {
    method: 'POST',
    body: new URLSearchParams({ ...fields, resource: API }),
  })
}

async function identity(token: unknown, client: string, nonce: string) {
  const parts = typeof token === 'string' ? token.split('.') : []
  if (parts.length !== 3) throw new Error('OpenAI did not return a valid ID token.')
  const [header, claims, signature] = parts as [string, string, string]
  const parse = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
  const { alg, kid } = parse(header) as { alg?: string; kid?: string }
  if (alg !== 'RS256' || typeof kid !== 'string') throw new Error('Unsupported ID token signature.')
  const { keys } = (await remoteJson(`${ISSUER}/.well-known/jwks.json`)) as {
    keys: Array<Json & { kid?: string; kty?: string; use?: string }>
  }
  const jwk = keys.find((k) => k.kid === kid && k.kty === 'RSA' && (!k.use || k.use === 'sig'))
  if (
    !jwk ||
    !verify(
      'RSA-SHA256',
      Buffer.from(`${header}.${claims}`),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a JWK from the issuer
      createPublicKey({ key: jwk as any, format: 'jwk' }),
      Buffer.from(signature, 'base64url'),
    )
  ) {
    throw new Error('Could not verify the OpenAI ID token signature.')
  }
  const p = parse(claims) as Json
  const audience = Array.isArray(p.aud) ? p.aud : [p.aud]
  const now = Date.now() / 1000
  if (
    p.iss !== ISSUER ||
    !audience.includes(client) ||
    (audience.length > 1 && p.azp !== client) ||
    (p.azp && p.azp !== client) ||
    !Number.isFinite(p.exp) ||
    (p.exp as number) <= now ||
    !Number.isFinite(p.iat) ||
    (p.iat as number) > now + 5 ||
    typeof p.sub !== 'string' ||
    !p.sub ||
    !sameText(p.nonce as string, nonce)
  ) {
    throw new Error('Could not validate the OpenAI ID token claims.')
  }
  return { subject: p.sub, email: typeof p.email === 'string' ? p.email : undefined }
}

function updateTokens(
  account: Omit<Account, 'accessToken' | 'refreshToken' | 'expiresAt' | 'scopes'> &
    Partial<Account>,
  r: Json,
): Account {
  const granted = typeof r.scope === 'string' ? r.scope.split(/\s+/) : account.scopes
  const refresh = (r.refresh_token as string | undefined) ?? account.refreshToken
  if (!Array.isArray(granted) || !granted.includes(PLAN_SCOPE)) {
    throw new Error('ChatGPT plan usage was not granted. Sign in again and allow it.')
  }
  if (
    typeof r.access_token !== 'string' ||
    !r.access_token ||
    typeof refresh !== 'string' ||
    !refresh ||
    !/^bearer$/i.test(String(r.token_type)) ||
    !Number.isFinite(r.expires_in) ||
    (r.expires_in as number) <= 0
  ) {
    throw new Error('OpenAI returned an incomplete OAuth session.')
  }
  return {
    ...account,
    scopes: granted,
    accessToken: r.access_token,
    refreshToken: refresh,
    expiresAt: Date.now() + (r.expires_in as number) * 1000,
  }
}

// ---------- session ----------

const sessionPath = path.join(DIR, 'session.dat')
const hostPath = path.join(DIR, 'host-id')
let account: Account | undefined
let refreshing: Promise<string> | undefined
let loggingIn: Promise<void> | undefined
let loginError: string | undefined

function loadAccount() {
  const saved = readText(sessionPath)
  try {
    account = saved ? (JSON.parse(protect(saved, true)) as Account) : undefined
  } catch (e) {
    console.warn('Voidcast: ChatGPT session could not be read; sign in again.', e)
    account = undefined
  }
}

function save(next: Account) {
  atomicWrite(sessionPath, protect(JSON.stringify(next), false))
  account = next
}

async function login(consent: boolean): Promise<void> {
  const host = readText(hostPath) ?? `urn:uuid:${randomUUID()}`
  atomicWrite(hostPath, host)
  const state = random()
  const nonce = random()
  const verifier = random()
  const callback = http.createServer()
  await new Promise<void>((resolve, reject) => {
    callback.once('error', reject)
    callback.listen(0, HOST, resolve)
  })
  const redirect = `http://${HOST}:${(callback.address() as { port: number }).port}/auth/callback`
  const authorize = new URL(`${ISSUER}/api/accounts/authorize`)
  authorize.search = new URLSearchParams({
    client_id: account?.clientId ?? 'dynamic_agent_client',
    ...(account ? {} : { agent_name_hint: 'Voidcast' }),
    ...(consent ? { prompt: 'consent' } : {}),
    ext_agent_host_id: host,
    response_type: 'code',
    redirect_uri: redirect,
    scope: SCOPES,
    resource: API,
    state,
    nonce,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  }).toString()

  let timer: NodeJS.Timeout | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('ChatGPT sign-in timed out.')), LOGIN_TIMEOUT_MS)
      let processing = false
      callback.on('request', async (req, res) => {
        const url = new URL(req.url ?? '/', redirect)
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Referrer-Policy', 'no-referrer')
        if (
          req.method !== 'GET' ||
          url.pathname !== '/auth/callback' ||
          req.headers.host !== new URL(redirect).host
        ) {
          res.writeHead(404).end()
          return
        }
        if (processing || !sameText(url.searchParams.get('state'), state)) {
          res.writeHead(400).end('Invalid or repeated sign-in callback.')
          return
        }
        processing = true
        clearTimeout(timer)
        try {
          if (url.searchParams.has('error'))
            throw new Error('ChatGPT sign-in was declined or failed.')
          const code = url.searchParams.get('code')
          const issuedClient = url.searchParams.get('client_id')
          const client = account?.clientId ?? issuedClient
          if (
            !code ||
            !client ||
            client === 'dynamic_agent_client' ||
            (issuedClient && issuedClient !== client)
          ) {
            throw new Error('Invalid OAuth callback.')
          }
          const result = await exchange({
            grant_type: 'authorization_code',
            client_id: client,
            code,
            code_verifier: verifier,
            redirect_uri: redirect,
          })
          const verified = await identity(result.id_token, client, nonce)
          if (account && verified.subject !== account.subject) {
            throw new Error('Sign-in returned a different account.')
          }
          save(updateTokens({ ...verified, clientId: client }, result))
          res.end('ChatGPT is connected to Voidcast. You can close this tab.')
          resolve()
        } catch (e) {
          res.writeHead(400).end('Sign-in did not complete. Send the message again in Voidcast.')
          reject(e)
        }
      })
      void shell.openExternal(authorize.href)
    })
  } finally {
    clearTimeout(timer)
    callback.close()
  }
}

/** Starts sign-in once, however many requests arrive while it runs. */
function startLogin(consent: boolean) {
  if (loggingIn) return
  loginError = undefined
  loggingIn = login(consent)
    .catch((e) => {
      loginError = e instanceof Error ? e.message : String(e)
      console.warn('Voidcast: ChatGPT sign-in failed:', loginError)
    })
    .finally(() => {
      loggingIn = undefined
    })
}

async function accessToken(stale?: string): Promise<string> {
  if (refreshing) return refreshing
  if (!account?.accessToken) throw new RequestError(401, 'ChatGPT is not connected.')
  if (account.expiresAt > Date.now() + 60_000 && account.accessToken !== stale) {
    return account.accessToken
  }
  const current = account
  refreshing = (async () => {
    let result: Json
    try {
      result = await exchange({
        grant_type: 'refresh_token',
        client_id: current.clientId,
        refresh_token: current.refreshToken,
      })
    } catch (e) {
      // A revoked or expired refresh token: drop the session so the next turn signs in again.
      if (e instanceof Error && /invalid_grant|HTTP 401/.test(e.message)) {
        account = undefined
        throw new RequestError(401, 'ChatGPT session expired.')
      }
      throw e
    }
    const next = updateTokens(current, result)
    save(next)
    return next.accessToken
  })()
  try {
    return await refreshing
  } finally {
    refreshing = undefined
  }
}

// ---------- Responses proxy ----------

export function responseRequest(body: Json): Json {
  if (typeof body?.model !== 'string' || !body.model.trim() || !Array.isArray(body.input)) {
    throw new RequestError(400, 'A model and an input array are required.')
  }
  const input = (body.input as Json[]).map((item) => {
    if (
      item?.type === 'message' &&
      ['user', 'assistant', 'developer'].includes(String(item.role))
    ) {
      return { type: 'message', role: item.role, content: item.content }
    }
    if (item?.type === 'function_call') {
      return {
        type: item.type,
        call_id: item.call_id,
        name: item.name,
        arguments: item.arguments,
        namespace: TOOL_NAMESPACE,
      }
    }
    if (item?.type === 'function_call_output') {
      return { type: item.type, call_id: item.call_id, output: item.output }
    }
    // Reasoning from an earlier round of this turn. With store: false only the encrypted
    // payload can carry it back; an id would point at a copy that was never kept.
    if (item?.type === 'reasoning' && typeof item.encrypted_content === 'string') {
      return {
        type: 'reasoning',
        summary: Array.isArray(item.summary) ? item.summary : [],
        encrypted_content: item.encrypted_content,
      }
    }
    throw new RequestError(400, 'Unsupported Responses input item.')
  })
  const tools = (Array.isArray(body.tools) ? (body.tools as Json[]) : [])
    .filter((t) => t?.type === 'function' && typeof t.name === 'string')
    .map(({ name, description, parameters }) => ({
      type: 'function',
      name,
      description,
      parameters,
      strict: false,
    }))
  const { effort, summary } = (body.reasoning ?? {}) as { effort?: unknown; summary?: unknown }
  return {
    model: body.model,
    input,
    stream: true,
    store: false,
    ...(typeof body.instructions === 'string' ? { instructions: body.instructions } : {}),
    // `summary` is what makes OpenAI send readable reasoning text; without it the model still
    // reasons but Voidcast shows nothing.
    ...(typeof effort === 'string'
      ? { reasoning: { effort, ...(typeof summary === 'string' ? { summary } : {}) } }
      : {}),
    // Only the encrypted payload lets reasoning go back in the next round.
    ...(Array.isArray(body.include) && body.include.includes('reasoning.encrypted_content')
      ? { include: ['reasoning.encrypted_content'] }
      : {}),
    ...(tools.length
      ? {
          tools: [
            {
              type: 'namespace',
              name: TOOL_NAMESPACE,
              description: 'Tools provided and executed by Voidcast.',
              tools,
            },
          ],
        }
      : {}),
  }
}

function modelList(catalog: Json): Json {
  if (!Array.isArray(catalog.models)) {
    throw new RequestError(502, 'OpenAI returned an invalid model catalog.')
  }
  return {
    object: 'list',
    data: (catalog.models as Json[])
      .filter((m) => m.visibility === 'list' && typeof m.slug === 'string')
      .map((m) => ({ object: 'model', id: m.slug, display_name: m.display_name })),
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

async function readJson(req: http.IncomingMessage): Promise<Json> {
  if (Number(req.headers['content-length']) > MAX_REQUEST_BYTES) {
    throw new RequestError(413, 'Responses payload is too large.')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_REQUEST_BYTES) throw new RequestError(413, 'Responses payload is too large.')
    chunks.push(chunk as Buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Json
  } catch {
    throw new RequestError(400, 'Invalid JSON request.')
  }
}

async function callOpenAI(apiPath: string, init: RequestInit): Promise<Response> {
  const call = (token: string) =>
    fetch(API + apiPath, {
      ...init,
      redirect: 'error',
      headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` },
    })
  const token = await accessToken()
  const res = await call(token)
  if (res.status !== 401) return res
  let replacement: string
  try {
    replacement = await accessToken(token)
  } catch {
    return res
  }
  await res.body?.cancel()
  return call(replacement)
}

/** Not signed in: open sign-in and tell Voidcast why this turn failed. */
function needLogin(res: http.ServerResponse) {
  startLogin(false)
  const hint = loginError ? ` Last attempt: ${loginError}` : ''
  sendJson(res, 401, {
    error: {
      message: `Sign in to ChatGPT in the browser tab Voidcast just opened, then send the message again.${hint}`,
    },
  })
}

let server: http.Server | null = null

export function startOpenAiSubscriptionBridge(): void {
  if (server || !existsSync(DIR)) return
  loadAccount()
  server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    // A fixed loopback Host blocks DNS rebinding; `localhost` is the same machine, and the
    // base URL people type. An Origin means a web page, never the Voidcast proxy.
    const host = req.headers.host
    if ((host !== `${HOST}:${PORT}` && host !== `localhost:${PORT}`) || req.headers.origin) {
      sendJson(res, 403, { error: { message: 'Use the local Voidcast proxy.' } })
      return
    }
    const { method, url } = req
    if (method === 'GET' && url === '/health') {
      sendJson(res, 200, { connected: Boolean(account), signingIn: Boolean(loggingIn) })
      return
    }
    const models = method === 'GET' && url === '/v1/models'
    const inference = method === 'POST' && url === '/v1/responses'
    if (!models && !inference) {
      sendJson(res, 404, { error: { message: 'Unknown route.' } })
      return
    }
    if (!account) {
      req.resume()
      needLogin(res)
      return
    }
    const controller = new AbortController()
    res.once('close', () => {
      if (!res.writableFinished) controller.abort()
    })
    try {
      const init: RequestInit = { method, signal: controller.signal }
      if (inference) {
        init.headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
        init.body = JSON.stringify(responseRequest(await readJson(req)))
      }
      const upstream = await callOpenAI(models ? '/models' : '/responses', init)
      for (const header of ['x-request-id', 'retry-after']) {
        const value = upstream.headers.get(header)
        if (value) res.setHeader(header, value)
      }
      if (models && upstream.ok) {
        sendJson(res, 200, modelList((await upstream.json()) as Json))
        return
      }
      const contentType =
        upstream.headers.get('content-type') ||
        (upstream.ok ? 'text/event-stream; charset=utf-8' : 'application/octet-stream')
      if (upstream.ok && !contentType.startsWith('text/event-stream')) {
        await upstream.body?.cancel()
        throw new RequestError(502, 'OpenAI did not return a Responses event stream.')
      }
      res.writeHead(upstream.status, { 'Content-Type': contentType })
      res.flushHeaders()
      if (upstream.body) {
        await pipeline(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- web vs node stream types
          Readable.fromWeb(upstream.body as any),
          res,
          { signal: controller.signal },
        )
      } else res.end()
    } catch (e) {
      if (controller.signal.aborted) return
      if (e instanceof RequestError && e.status === 401 && !account) {
        needLogin(res)
        return
      }
      if (res.headersSent) {
        res.destroy()
        return
      }
      const status = e instanceof RequestError ? e.status : 502
      sendJson(res, status, {
        error: {
          message:
            e instanceof Error && e.message
              ? e.message
              : 'Could not reach the OpenAI Responses API.',
        },
      })
    }
  })
  server.on('error', (e) =>
    console.warn('Voidcast: ChatGPT bridge failed to start:', (e as Error).message),
  )
  server.listen(PORT, HOST, () => {
    console.log(
      `Voidcast: ChatGPT bridge on http://${HOST}:${PORT}/v1 (Custom provider, API style Responses)${account ? '' : ' — not signed in yet'}`,
    )
  })
}

export function stopOpenAiSubscriptionBridge(): void {
  server?.close()
  server = null
}
