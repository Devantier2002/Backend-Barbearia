import crypto from 'node:crypto'

export const SESSION_COOKIE_NAME = 'barbearia_session'
export const SESSION_LIFETIME_MS = 1000 * 60 * 60 * 24 * 30

export const MIN_PASSWORD_LENGTH = 8

function hashPassword(password: string, salt: string) {
  return crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex')
}

export function createPasswordRecord(password: string) {
  const salt = crypto.randomBytes(16).toString('hex')

  return {
    passwordSalt: salt,
    passwordHash: hashPassword(password, salt),
  }
}

export function isValidPassword(password: string, salt: string, passwordHash: string) {
  const expected = Buffer.from(passwordHash, 'hex')
  const actual = Buffer.from(hashPassword(password, salt), 'hex')

  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected)
}

let dummyRecord: ReturnType<typeof createPasswordRecord> | null = null

/**
 * Gasta o mesmo tempo de uma verificação real. Sem isso, "usuário não existe"
 * responderia bem mais rápido que "senha errada" e daria para descobrir quais
 * usuários existem só medindo o tempo de resposta.
 */
export function burnPasswordCheck(password: string) {
  dummyRecord ??= createPasswordRecord(crypto.randomBytes(16).toString('hex'))
  isValidPassword(password, dummyRecord.passwordSalt, dummyRecord.passwordHash)
}

export function createSessionToken() {
  return crypto.randomBytes(32).toString('hex')
}

export function hashToken(token: string) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

/**
 * Limitador simples de tentativas de login, em memória.
 *
 * Limitação honesta: na Vercel cada instância serverless tem a sua própria
 * memória, então o limite vale "por instância". Ele freia tentativas em
 * sequência, mas não substitui uma senha forte.
 */
const MAX_FAILED_ATTEMPTS = 5
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000

type AttemptEntry = { count: number; resetAt: number }
const failedAttempts = new Map<string, AttemptEntry>()

function pruneAttempts(now: number) {
  if (failedAttempts.size < 1000) return

  for (const [key, entry] of failedAttempts) {
    if (entry.resetAt <= now) failedAttempts.delete(key)
  }
}

/** Retorna quantos segundos faltam para liberar, ou 0 se pode tentar. */
export function getLoginLockSeconds(key: string, now = Date.now()) {
  const entry = failedAttempts.get(key)

  if (!entry || entry.resetAt <= now || entry.count < MAX_FAILED_ATTEMPTS) return 0

  return Math.ceil((entry.resetAt - now) / 1000)
}

export function registerLoginFailure(key: string, now = Date.now()) {
  pruneAttempts(now)
  const entry = failedAttempts.get(key)

  if (!entry || entry.resetAt <= now) {
    failedAttempts.set(key, { count: 1, resetAt: now + ATTEMPT_WINDOW_MS })
    return
  }

  entry.count += 1
}

export function clearLoginFailures(key: string) {
  failedAttempts.delete(key)
}
