import 'dotenv/config'
import cors from 'cors'
import express from 'express'
import crypto from 'node:crypto'
import { PrismaClient } from '@prisma/client'
 
const prisma = new PrismaClient()
const app = express()
const port = Number(process.env.PORT || 3001)
const sessionCookieName = 'barbearia_session'
 
const defaultUser = {
  username: 'barbeiro',
  password: '1234',
}
 
const extraUsers = [{ username: 'ismael', password: '1234' }]
 
const sessionLifetimeMs = 1000 * 60 * 60 * 24 * 30
 
const seedAppointments = [
  { date: '2026-07-25', client: 'Carlos', time: '08:00', note: 'Corte', done: false },
  { date: '2026-07-25', client: 'Marcos', time: '09:30', note: 'Barba', done: false },
  { date: '2026-07-25', client: 'João', time: '11:00', note: 'Corte + barba', done: true },
  { date: '2026-07-26', client: 'Pedro', time: '08:30', note: 'Corte', done: false },
  { date: '2026-07-29', client: 'Lucas', time: '14:00', note: 'Barba', done: false },
]
 
type LoginBody = {
  username?: string
  password?: string
}
 
type AppointmentBody = {
  date?: string
  client?: string
  time?: string
  note?: string
}
 
type AuthenticatedRequest = express.Request & {
  user?: {
    id: number
    username: string
  }
}
 
function hashPassword(password: string, salt: string) {
  return crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex')
}
 
function createPasswordRecord(password: string) {
  const salt = crypto.randomBytes(16).toString('hex')
 
  return {
    passwordSalt: salt,
    passwordHash: hashPassword(password, salt),
  }
}
 
function isValidPassword(password: string, salt: string, passwordHash: string) {
  const nextHash = hashPassword(password, salt)
 
  return crypto.timingSafeEqual(Buffer.from(nextHash, 'hex'), Buffer.from(passwordHash, 'hex'))
}
 
function createSessionToken() {
  return crypto.randomBytes(32).toString('hex')
}
 
function hashToken(token: string) {
  return crypto.createHash('sha256').update(token).digest('hex')
}
 
function isSecureCookie() {
  return process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production'
}
 
function buildSessionCookie(token: string) {
  const expires = new Date(Date.now() + sessionLifetimeMs)

  const parts = [
    `${sessionCookieName}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=None',
    `Expires=${expires.toUTCString()}`,
    `Max-Age=${Math.floor(sessionLifetimeMs / 1000)}`,
  ]

  if (isSecureCookie()) {
    parts.push('Secure')
  }

  return parts.join('; ')
}
 
function buildClearedSessionCookie() {
  const parts = [
    `${sessionCookieName}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=None',
    'Max-Age=0',
  ]

  if (isSecureCookie()) {
    parts.push('Secure')
  }

  return parts.join('; ')
}
 
function getCookieValue(request: express.Request, name: string) {
  const cookieHeader = request.headers.cookie
 
  if (!cookieHeader) {
    return null
  }
 
  for (const item of cookieHeader.split(';')) {
    const [rawName, ...valueParts] = item.split('=')
 
    if (rawName?.trim() === name) {
      return decodeURIComponent(valueParts.join('=').trim())
    }
  }
 
  return null
}
 
function getTokenFromRequest(request: express.Request) {
  const cookieToken = getCookieValue(request, sessionCookieName)
 
  if (cookieToken) {
    return cookieToken
  }
 
  const authorizationHeader = request.headers.authorization
 
  if (!authorizationHeader?.startsWith('Bearer ')) {
    return null
  }
 
  const token = authorizationHeader.slice('Bearer '.length).trim()
 
  return token || null
}
 
async function requireAuth(request: AuthenticatedRequest, response: express.Response) {
  const token = getTokenFromRequest(request)
 
  if (!token) {
    response.status(401).json({ error: 'Nao autenticado.' })
    return null
  }
 
  const tokenHash = hashToken(token)
  const session = await prisma.session.findUnique({
    where: { tokenHash },
    include: { user: true },
  })
 
  if (!session) {
    response.status(401).json({ error: 'Sessao invalida.' })
    return null
  }
 
  if (session.expiresAt < new Date()) {
    await prisma.session.delete({ where: { tokenHash } }).catch(() => null)
    response.status(401).json({ error: 'Sessao expirada.' })
    return null
  }
 
  request.user = {
    id: session.user.id,
    username: session.user.username,
  }
 
  return session
}
 
async function seedIfNeeded() {
  const usersToSeed = [defaultUser, ...extraUsers]
 
  for (const userSeed of usersToSeed) {
    const existingUser = await prisma.user.findUnique({
      where: { username: userSeed.username },
    })
 
    if (existingUser) {
      continue
    }
 
    const passwordRecord = createPasswordRecord(userSeed.password)
 
    await prisma.user.create({
      data: {
        username: userSeed.username,
        passwordSalt: passwordRecord.passwordSalt,
        passwordHash: passwordRecord.passwordHash,
      },
    })
  }
 
  const appointmentCount = await prisma.appointment.count()
 
  if (appointmentCount === 0) {
    await prisma.appointment.createMany({
      data: seedAppointments,
    })
  }
}
 
// Roda o seed (apenas leitura + criação idempotente no banco) uma única vez
// por instância da function, na primeira requisição que chegar.
// Isso é seguro em serverless: não chama processos externos, só faz
// consultas/inserções via Prisma Client, que já está gerado no build.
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
 
const allowedOrigin = process.env.FRONTEND_URL || 'https://frontend-barbearia-delta.vercel.app'
 
app.use(
  cors({
    origin: allowedOrigin,
    credentials: true,
  }),
)
app.use(express.json())
 
app.use(async (_request, response, next) => {
  try {
    await ensureSeeded()
    next()
  } catch (error) {
    console.error('Falha ao preparar o backend:', error)
    response.status(500).json({ error: 'Falha ao preparar o backend.' })
  }
})
 
app.get('/api/health', (_request, response) => {
  response.json({ ok: true })
})
 
app.post('/api/auth/login', async (request, response) => {
  const body = request.body as LoginBody
  const username = String(body.username || '').trim().toLowerCase()
  const password = String(body.password || '')
 
  if (!username || !password) {
    response.status(400).json({ error: 'username e password sao obrigatorios.' })
    return
  }
 
  const user = await prisma.user.findUnique({
    where: { username },
  })
 
  if (!user || !isValidPassword(password, user.passwordSalt, user.passwordHash)) {
    response.status(401).json({ error: 'Usuario ou senha invalidos.' })
    return
  }
 
  const token = createSessionToken()
  const tokenHash = hashToken(token)
  const expiresAt = new Date(Date.now() + sessionLifetimeMs)
 
  await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash,
      expiresAt,
    },
  })
 
  response.setHeader('Set-Cookie', buildSessionCookie(token))
 
  response.json({
    expiresAt,
    user: {
      id: user.id,
      username: user.username,
    },
  })
})
 
app.get('/api/auth/session', async (request, response) => {
  const session = await requireAuth(request as AuthenticatedRequest, response)
 
  if (!session) {
    return
  }
 
  response.json({
    user: {
      id: session.user.id,
      username: session.user.username,
    },
    expiresAt: session.expiresAt,
  })
})
 
app.post('/api/auth/logout', async (request, response) => {
  const token = getTokenFromRequest(request)
 
  if (token) {
    await prisma.session
      .delete({
        where: { tokenHash: hashToken(token) },
      })
      .catch(() => null)
  }
 
  response.setHeader('Set-Cookie', buildClearedSessionCookie())
 
  response.status(204).end()
})
 
app.get('/api/appointments', async (request, response) => {
  const month = String(request.query.month || '').slice(0, 7)
 
  if (!month) {
    response.status(400).json({ error: 'Parametro month e obrigatorio.' })
    return
  }
 
  const appointments = await prisma.appointment.findMany({
    where: { date: { startsWith: month } },
    orderBy: [{ date: 'asc' }, { time: 'asc' }, { id: 'asc' }],
  })
 
  response.json(appointments)
})
 
app.post('/api/appointments', async (request, response) => {
  const body = request.body as AppointmentBody
  const date = String(body.date || '').slice(0, 10)
  const client = String(body.client || '').trim()
  const time = String(body.time || '').slice(0, 5)
  const note = String(body.note || '').trim()
 
  if (!date || !client || !time) {
    response.status(400).json({ error: 'date, client e time sao obrigatorios.' })
    return
  }
 
  const appointment = await prisma.appointment.create({
    data: {
      date,
      client,
      time,
      note: note || 'Atendimento',
      done: false,
    },
  })
 
  response.status(201).json(appointment)
})
 
app.patch('/api/appointments/:id', async (request, response) => {
  const id = Number(request.params.id)
  const done = Boolean((request.body as { done?: boolean }).done)
 
  const appointment = await prisma.appointment
    .update({
      where: { id },
      data: { done },
    })
    .catch(() => null)
 
  if (!appointment) {
    response.status(404).json({ error: 'Agendamento nao encontrado.' })
    return
  }
 
  response.json(appointment)
})
 
app.delete('/api/appointments/:id', async (request, response) => {
  const id = Number(request.params.id)
 
  const result = await prisma.appointment.delete({ where: { id } }).catch(() => null)
 
  if (!result) {
    response.status(404).json({ error: 'Agendamento nao encontrado.' })
    return
  }
 
  response.status(204).end()
})
 
// Em ambiente local (npm run dev / node dist/server.js) o servidor sobe
// normalmente escutando uma porta. Na Vercel, quem sobe o app é a
// Serverless Function em api/index.ts — por isso o app.listen só roda
// fora do ambiente da Vercel.
if (!process.env.VERCEL) {
  app.listen(port, () => {
    console.log(`API da barbearia rodando em http://localhost:${port}`)
  })
}
 
export default app
 
