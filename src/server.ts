import 'dotenv/config'
import cors from 'cors'
import express from 'express'
import { Prisma, PrismaClient } from '@prisma/client'
import {
  SESSION_COOKIE_NAME,
  SESSION_LIFETIME_MS,
  burnPasswordCheck,
  clearLoginFailures,
  createPasswordRecord,
  createSessionToken,
  getLoginLockSeconds,
  hashToken,
  isValidPassword,
  registerLoginFailure,
} from './auth.js'
import {
  MAX_SERVICES_PER_USER,
  isValidMonth,
  parseAppointmentBody,
  parseAppointmentPatch,
  parseId,
  parseServiceBody,
} from './validation.js'

const prisma = new PrismaClient()
const app = express()
const port = Number(process.env.PORT || 3001)

type AuthenticatedRequest = express.Request & {
  user?: { id: number; username: string }
}

// ───────── Configuração ─────────

// Aceita vários endereços separados por vírgula (ex.: produção e localhost).
const allowedOrigins = (process.env.FRONTEND_URL || 'https://frontend-barbearia-delta.vercel.app')
  .split(',')
  .map((origin) => origin.trim().replace(/\/$/, ''))
  .filter(Boolean)

function isSecureCookie() {
  return process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production'
}

/**
 * SameSite=None é necessário quando front e back estão em domínios diferentes.
 * Se o front chama o backend pelo mesmo domínio (rewrite da Vercel), prefira
 * COOKIE_SAMESITE=Lax: o cookie deixa de ser enviado em requisições de outros sites.
 */
function getSameSite() {
  const value = (process.env.COOKIE_SAMESITE || 'None').toLowerCase()

  if (value === 'lax') return 'Lax'
  if (value === 'strict') return 'Strict'
  return 'None'
}

function buildSessionCookie(token: string) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `SameSite=${getSameSite()}`,
    `Expires=${new Date(Date.now() + SESSION_LIFETIME_MS).toUTCString()}`,
    `Max-Age=${Math.floor(SESSION_LIFETIME_MS / 1000)}`,
  ]

  if (isSecureCookie()) parts.push('Secure')

  return parts.join('; ')
}

function buildClearedSessionCookie() {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', `SameSite=${getSameSite()}`, 'Max-Age=0']

  if (isSecureCookie()) parts.push('Secure')

  return parts.join('; ')
}

function getCookieValue(request: express.Request, name: string) {
  const cookieHeader = request.headers.cookie

  if (!cookieHeader) return null

  for (const item of cookieHeader.split(';')) {
    const [rawName, ...valueParts] = item.split('=')

    if (rawName?.trim() === name) {
      try {
        return decodeURIComponent(valueParts.join('=').trim())
      } catch {
        return null
      }
    }
  }

  return null
}

function getTokenFromRequest(request: express.Request) {
  const cookieToken = getCookieValue(request, SESSION_COOKIE_NAME)

  if (cookieToken) return cookieToken

  const authorizationHeader = request.headers.authorization

  if (!authorizationHeader?.startsWith('Bearer ')) return null

  return authorizationHeader.slice('Bearer '.length).trim() || null
}

async function findSession(request: express.Request) {
  const token = getTokenFromRequest(request)

  if (!token) return { error: 'Não autenticado.' as const }

  const tokenHash = hashToken(token)
  const session = await prisma.session.findUnique({
    where: { tokenHash },
    include: { user: true },
  })

  if (!session) return { error: 'Sessão inválida.' as const }

  if (session.expiresAt < new Date()) {
    await prisma.session.delete({ where: { tokenHash } }).catch(() => null)
    return { error: 'Sessão expirada.' as const }
  }

  return { session }
}

/** Bloqueia a rota com 401 quando não há sessão válida. */
const requireAuth: express.RequestHandler = async (request, response, next) => {
  const result = await findSession(request)

  if ('error' in result) {
    response.status(401).json({ error: result.error })
    return
  }

  ;(request as AuthenticatedRequest).user = {
    id: result.session.user.id,
    username: result.session.user.username,
  }
  next()
}

// ───────── Banco: usuário inicial ─────────

/**
 * Não existe mais usuário/senha escritos no código. Para criar o primeiro acesso,
 * defina BOOTSTRAP_USERNAME e BOOTSTRAP_PASSWORD (ou use `npm run user:set`).
 * Só cria se o usuário ainda não existir; nunca altera uma senha existente.
 */
async function seedIfNeeded() {
  const username = (process.env.BOOTSTRAP_USERNAME || '').trim().toLowerCase()
  const password = process.env.BOOTSTRAP_PASSWORD || ''

  if (!username || !password) return

  const existingUser = await prisma.user.findUnique({ where: { username } })

  if (existingUser) return

  await prisma.user.create({ data: { username, ...createPasswordRecord(password) } })
}

// Roda uma vez por instância da function, na primeira requisição.
let seedPromise: Promise<void> | null = null

function ensureSeeded() {
  if (!seedPromise) {
    seedPromise = seedIfNeeded().catch((error) => {
      seedPromise = null
      throw error
    })
  }

  return seedPromise
}

// ───────── Middlewares globais ─────────

app.disable('x-powered-by')
// Na Vercel há um proxy na frente; confiar nele dá o IP real do cliente em request.ip.
app.set('trust proxy', 1)

app.use(
  cors({
    origin(origin, callback) {
      // Sem Origin = chamadas fora do navegador (curl, health checks).
      callback(null, !origin || allowedOrigins.includes(origin))
    },
    credentials: true,
  }),
)

app.use((_request, response, next) => {
  // Dados da agenda são privados: nada de cache em proxies/CDN.
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  next()
})

/**
 * Defesa contra CSRF: requisições que alteram dados só valem se vierem do front
 * autorizado. Navegadores sempre enviam Origin em POST/PATCH/DELETE.
 */
app.use((request, response, next) => {
  const isSafeMethod = ['GET', 'HEAD', 'OPTIONS'].includes(request.method)
  const origin = request.headers.origin

  if (!isSafeMethod && origin && !allowedOrigins.includes(origin)) {
    response.status(403).json({ error: 'Origem não autorizada.' })
    return
  }

  next()
})

app.use(express.json({ limit: '10kb' }))

app.use(async (_request, _response, next) => {
  try {
    await ensureSeeded()
    next()
  } catch (error) {
    next(error)
  }
})

// ───────── Rotas públicas ─────────

app.get('/api/health', (_request, response) => {
  response.json({ ok: true })
})

app.post('/api/auth/login', async (request, response) => {
  const body = (request.body ?? {}) as { username?: unknown; password?: unknown }
  const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : ''
  const password = typeof body.password === 'string' ? body.password : ''

  if (!username || !password) {
    response.status(400).json({ error: 'Informe usuário e senha.' })
    return
  }

  const attemptKey = `${request.ip}|${username}`
  const lockSeconds = getLoginLockSeconds(attemptKey)

  if (lockSeconds > 0) {
    response.setHeader('Retry-After', String(lockSeconds))
    response.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.' })
    return
  }

  const user = await prisma.user.findUnique({ where: { username } })

  if (!user) burnPasswordCheck(password)

  if (!user || !isValidPassword(password, user.passwordSalt, user.passwordHash)) {
    registerLoginFailure(attemptKey)
    response.status(401).json({ error: 'Usuário ou senha inválidos.' })
    return
  }

  clearLoginFailures(attemptKey)

  const token = createSessionToken()
  const expiresAt = new Date(Date.now() + SESSION_LIFETIME_MS)

  // Aproveita o login para apagar sessões vencidas de todos (mantém a tabela pequena).
  await prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } })
  await prisma.session.create({
    data: { userId: user.id, tokenHash: hashToken(token), expiresAt },
  })

  response.setHeader('Set-Cookie', buildSessionCookie(token))
  response.json({ expiresAt, user: { id: user.id, username: user.username } })
})

app.get('/api/auth/session', async (request, response) => {
  const result = await findSession(request)

  if ('error' in result) {
    response.status(401).json({ error: result.error })
    return
  }

  response.json({
    user: { id: result.session.user.id, username: result.session.user.username },
    expiresAt: result.session.expiresAt,
  })
})

app.post('/api/auth/logout', async (request, response) => {
  const token = getTokenFromRequest(request)

  if (token) {
    await prisma.session.delete({ where: { tokenHash: hashToken(token) } }).catch(() => null)
  }

  response.setHeader('Set-Cookie', buildClearedSessionCookie())
  response.status(204).end()
})

// ───────── Rotas protegidas (exigem login) ─────────

app.use('/api/appointments', requireAuth)
app.use('/api/services', requireAuth)

// Cada barbeiro só enxerga e altera os PRÓPRIOS dados. Toda consulta abaixo filtra
// por userId; um id de outro barbeiro simplesmente "não existe" (404).
const currentUserId = (request: express.Request) => (request as AuthenticatedRequest).user!.id

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'

// ── Agendamentos ──

app.get('/api/appointments', async (request, response) => {
  const month = request.query.month

  if (!isValidMonth(month)) {
    response.status(400).json({ error: 'Informe o mês no formato AAAA-MM.' })
    return
  }

  const appointments = await prisma.appointment.findMany({
    where: { userId: currentUserId(request), date: { startsWith: month } },
    orderBy: [{ date: 'asc' }, { time: 'asc' }, { id: 'asc' }],
  })

  response.json(appointments)
})

app.post('/api/appointments', async (request, response) => {
  const parsed = parseAppointmentBody(request.body)

  if (!parsed.ok) {
    response.status(400).json({ error: parsed.error })
    return
  }

  const userId = currentUserId(request)
  const { serviceId, priceCents, durationMin, note, ...fields } = parsed.data

  const service =
    serviceId != null ? await prisma.service.findFirst({ where: { id: serviceId, userId } }) : null

  if (serviceId != null && !service) {
    response.status(400).json({ error: 'Serviço inválido.' })
    return
  }

  // Preço e duração são "congelados" no agendamento: o que foi combinado fica registrado,
  // mesmo que o serviço mude de preço depois.
  const appointment = await prisma.appointment.create({
    data: {
      ...fields,
      note: note || service?.name || 'Atendimento',
      serviceId: service?.id ?? null,
      priceCents: priceCents ?? service?.priceCents ?? null,
      durationMin: durationMin ?? service?.durationMin ?? null,
      status: 'scheduled',
      done: false,
      userId,
    },
  })

  response.status(201).json(appointment)
})

app.patch('/api/appointments/:id', async (request, response) => {
  const id = parseId(request.params.id)

  if (id === null) {
    response.status(400).json({ error: 'Id inválido.' })
    return
  }

  const parsed = parseAppointmentPatch(request.body)

  if (!parsed.ok) {
    response.status(400).json({ error: parsed.error })
    return
  }

  const userId = currentUserId(request)
  const patch = parsed.data

  if (patch.serviceId != null) {
    const service = await prisma.service.findFirst({ where: { id: patch.serviceId, userId } })

    if (!service) {
      response.status(400).json({ error: 'Serviço inválido.' })
      return
    }
  }

  const appointment = await prisma.appointment
    .update({
      where: { id, userId },
      // `done` acompanha o status, para versões antigas do front continuarem funcionando.
      data: { ...patch, ...(patch.status ? { done: patch.status === 'done' } : {}) },
    })
    .catch(() => null)

  if (!appointment) {
    response.status(404).json({ error: 'Agendamento não encontrado.' })
    return
  }

  response.json(appointment)
})

app.delete('/api/appointments/:id', async (request, response) => {
  const id = parseId(request.params.id)

  if (id === null) {
    response.status(400).json({ error: 'Id inválido.' })
    return
  }

  const result = await prisma.appointment
    .delete({ where: { id, userId: currentUserId(request) } })
    .catch(() => null)

  if (!result) {
    response.status(404).json({ error: 'Agendamento não encontrado.' })
    return
  }

  response.status(204).end()
})

// ── Serviços (catálogo de cada barbeiro: nome, preço, duração) ──

app.get('/api/services', async (request, response) => {
  const services = await prisma.service.findMany({
    where: { userId: currentUserId(request) },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  })

  response.json(services)
})

app.post('/api/services', async (request, response) => {
  const parsed = parseServiceBody(request.body, false)

  if (!parsed.ok) {
    response.status(400).json({ error: parsed.error })
    return
  }

  const userId = currentUserId(request)

  if ((await prisma.service.count({ where: { userId } })) >= MAX_SERVICES_PER_USER) {
    response.status(409).json({ error: `Limite de ${MAX_SERVICES_PER_USER} serviços atingido.` })
    return
  }

  try {
    const service = await prisma.service.create({ data: { ...parsed.data, userId } })
    response.status(201).json(service)
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    response.status(409).json({ error: 'Já existe um serviço com esse nome.' })
  }
})

app.patch('/api/services/:id', async (request, response) => {
  const id = parseId(request.params.id)

  if (id === null) {
    response.status(400).json({ error: 'Id inválido.' })
    return
  }

  const parsed = parseServiceBody(request.body, true)

  if (!parsed.ok) {
    response.status(400).json({ error: parsed.error })
    return
  }

  try {
    // Mudar o preço aqui NÃO altera agendamentos antigos (eles guardam o valor da época).
    const service = await prisma.service
      .update({ where: { id, userId: currentUserId(request) }, data: parsed.data })
      .catch((error) => {
        if (isUniqueViolation(error)) throw error
        return null
      })

    if (!service) {
      response.status(404).json({ error: 'Serviço não encontrado.' })
      return
    }

    response.json(service)
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    response.status(409).json({ error: 'Já existe um serviço com esse nome.' })
  }
})

app.delete('/api/services/:id', async (request, response) => {
  const id = parseId(request.params.id)

  if (id === null) {
    response.status(400).json({ error: 'Id inválido.' })
    return
  }

  // Agendamentos que usavam o serviço continuam existindo (serviceId vira nulo).
  const result = await prisma.service
    .delete({ where: { id, userId: currentUserId(request) } })
    .catch(() => null)

  if (!result) {
    response.status(404).json({ error: 'Serviço não encontrado.' })
    return
  }

  response.status(204).end()
})

// ───────── Erros ─────────

app.use((_request, response) => {
  response.status(404).json({ error: 'Rota não encontrada.' })
})

app.use(
  (error: Error & { type?: string }, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    if (error.type === 'entity.parse.failed') {
      response.status(400).json({ error: 'JSON inválido.' })
      return
    }

    if (error.type === 'entity.too.large') {
      response.status(413).json({ error: 'Requisição grande demais.' })
      return
    }

    console.error('Erro inesperado:', error)
    response.status(500).json({ error: 'Erro interno do servidor.' })
  },
)

// Em ambiente local o servidor sobe numa porta; na Vercel quem sobe é api/index.ts.
if (!process.env.VERCEL) {
  app.listen(port, () => {
    console.log(`API da barbearia rodando em http://localhost:${port}`)
  })
}

export default app
