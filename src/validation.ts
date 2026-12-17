export const MAX_CLIENT_LENGTH = 60
export const MAX_NOTE_LENGTH = 80
export const MAX_SERVICE_NAME_LENGTH = 40
export const MAX_SERVICES_PER_USER = 50

export const STATUSES = ['scheduled', 'done', 'no_show', 'cancelled'] as const
export type Status = (typeof STATUSES)[number]

const MAX_PRICE_CENTS = 10_000_000 // R$ 100.000,00
const MIN_DURATION_MIN = 5
const MAX_DURATION_MIN = 720
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/
const MAX_DB_INT = 2_147_483_647

export function isValidMonth(value: unknown): value is string {
  return typeof value === 'string' && MONTH_PATTERN.test(value)
}

export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false

  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))

  // Rejeita datas que "viram" outra, como 2026-02-31.
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  )
}

export function isValidTime(value: unknown): value is string {
  return typeof value === 'string' && TIME_PATTERN.test(value)
}

export function isValidStatus(value: unknown): value is Status {
  return typeof value === 'string' && (STATUSES as readonly string[]).includes(value)
}

export function parseId(value: unknown) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null

  const id = Number(value)

  return Number.isSafeInteger(id) && id > 0 && id <= MAX_DB_INT ? id : null
}

type Result<T> = { ok: true; data: T } | { ok: false; error: string }

const isRecord = (body: unknown): body is Record<string, unknown> =>
  Boolean(body) && typeof body === 'object' && !Array.isArray(body)

const isIntInRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

const PRICE_ERROR = 'Preço inválido (use um valor entre R$ 0,00 e R$ 100.000,00).'
const DURATION_ERROR = `Duração inválida (de ${MIN_DURATION_MIN} a ${MAX_DURATION_MIN} minutos).`
const SERVICE_ID_ERROR = 'Serviço inválido.'

// ───────── Agendamentos ─────────

export type AppointmentInput = {
  date: string
  client: string
  time: string
  /** Texto livre digitado; vazio = usar o nome do serviço (ou "Atendimento"). */
  note: string
  serviceId?: number | null
  priceCents?: number | null
  durationMin?: number | null
}

export function parseAppointmentBody(body: unknown): Result<AppointmentInput> {
  const input = isRecord(body) ? body : {}

  const client = typeof input.client === 'string' ? input.client.trim() : ''
  const note = typeof input.note === 'string' ? input.note.trim() : ''

  if (!client) return { ok: false, error: 'Informe o nome do cliente.' }
  if (client.length > MAX_CLIENT_LENGTH) {
    return { ok: false, error: `O nome do cliente deve ter no máximo ${MAX_CLIENT_LENGTH} caracteres.` }
  }
  if (note.length > MAX_NOTE_LENGTH) {
    return { ok: false, error: `O serviço deve ter no máximo ${MAX_NOTE_LENGTH} caracteres.` }
  }
  if (!isValidDate(input.date)) return { ok: false, error: 'Data inválida. Use o formato AAAA-MM-DD.' }
  if (!isValidTime(input.time)) return { ok: false, error: 'Horário inválido. Use o formato HH:MM.' }

  const data: AppointmentInput = { date: input.date, client, time: input.time, note }

  if (input.serviceId !== undefined && input.serviceId !== null) {
    if (!isIntInRange(input.serviceId, 1, MAX_DB_INT)) return { ok: false, error: SERVICE_ID_ERROR }
    data.serviceId = input.serviceId
  }
  if (input.priceCents !== undefined && input.priceCents !== null) {
    if (!isIntInRange(input.priceCents, 0, MAX_PRICE_CENTS)) return { ok: false, error: PRICE_ERROR }
    data.priceCents = input.priceCents
  }
  if (input.durationMin !== undefined && input.durationMin !== null) {
    if (!isIntInRange(input.durationMin, MIN_DURATION_MIN, MAX_DURATION_MIN)) {
      return { ok: false, error: DURATION_ERROR }
    }
    data.durationMin = input.durationMin
  }

  return { ok: true, data }
}

export type AppointmentPatch = Partial<{
  status: Status
  client: string
  date: string
  time: string
  note: string
  serviceId: number | null
  priceCents: number | null
  durationMin: number | null
}>

/**
 * Edição parcial. Aceita `status` ou o campo antigo `done` (versões antigas do front).
 * Só os campos enviados são alterados.
 */
export function parseAppointmentPatch(body: unknown): Result<AppointmentPatch> {
  if (!isRecord(body)) return { ok: false, error: 'Corpo da requisição inválido.' }

  const patch: AppointmentPatch = {}

  if (body.status !== undefined) {
    if (!isValidStatus(body.status)) {
      return { ok: false, error: `Status inválido. Use: ${STATUSES.join(', ')}.` }
    }
    patch.status = body.status
  } else if (body.done !== undefined) {
    if (typeof body.done !== 'boolean') return { ok: false, error: 'O campo done deve ser true ou false.' }
    patch.status = body.done ? 'done' : 'scheduled'
  }

  if (body.client !== undefined) {
    const client = typeof body.client === 'string' ? body.client.trim() : ''
    if (!client) return { ok: false, error: 'Informe o nome do cliente.' }
    if (client.length > MAX_CLIENT_LENGTH) {
      return { ok: false, error: `O nome do cliente deve ter no máximo ${MAX_CLIENT_LENGTH} caracteres.` }
    }
    patch.client = client
  }

  if (body.date !== undefined) {
    if (!isValidDate(body.date)) return { ok: false, error: 'Data inválida. Use o formato AAAA-MM-DD.' }
    patch.date = body.date
  }

  if (body.time !== undefined) {
    if (!isValidTime(body.time)) return { ok: false, error: 'Horário inválido. Use o formato HH:MM.' }
    patch.time = body.time
  }

  if (body.note !== undefined) {
    const note = typeof body.note === 'string' ? body.note.trim() : ''
    if (note.length > MAX_NOTE_LENGTH) {
      return { ok: false, error: `O serviço deve ter no máximo ${MAX_NOTE_LENGTH} caracteres.` }
    }
    patch.note = note || 'Atendimento'
  }

  if (body.serviceId !== undefined) {
    if (body.serviceId !== null && !isIntInRange(body.serviceId, 1, MAX_DB_INT)) {
      return { ok: false, error: SERVICE_ID_ERROR }
    }
    patch.serviceId = body.serviceId as number | null
  }

  if (body.priceCents !== undefined) {
    if (body.priceCents !== null && !isIntInRange(body.priceCents, 0, MAX_PRICE_CENTS)) {
      return { ok: false, error: PRICE_ERROR }
    }
    patch.priceCents = body.priceCents as number | null
  }

  if (body.durationMin !== undefined) {
    if (body.durationMin !== null && !isIntInRange(body.durationMin, MIN_DURATION_MIN, MAX_DURATION_MIN)) {
      return { ok: false, error: DURATION_ERROR }
    }
    patch.durationMin = body.durationMin as number | null
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, error: 'Informe pelo menos um campo para alterar.' }
  }

  return { ok: true, data: patch }
}

// ───────── Serviços ─────────

export type ServiceInput = { name: string; priceCents: number; durationMin: number }

export function parseServiceBody(body: unknown, partial: false): Result<ServiceInput>
export function parseServiceBody(body: unknown, partial: true): Result<Partial<ServiceInput>>
export function parseServiceBody(body: unknown, partial: boolean): Result<Partial<ServiceInput>> {
  if (!isRecord(body)) return { ok: false, error: 'Corpo da requisição inválido.' }

  const data: Partial<ServiceInput> = {}

  if (body.name !== undefined || !partial) {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) return { ok: false, error: 'Informe o nome do serviço.' }
    if (name.length > MAX_SERVICE_NAME_LENGTH) {
      return { ok: false, error: `O nome do serviço deve ter no máximo ${MAX_SERVICE_NAME_LENGTH} caracteres.` }
    }
    data.name = name
  }

  if (body.priceCents !== undefined || !partial) {
    if (!isIntInRange(body.priceCents, 0, MAX_PRICE_CENTS)) return { ok: false, error: PRICE_ERROR }
    data.priceCents = body.priceCents
  }

  if (body.durationMin !== undefined || !partial) {
    if (!isIntInRange(body.durationMin, MIN_DURATION_MIN, MAX_DURATION_MIN)) {
      return { ok: false, error: DURATION_ERROR }
    }
    data.durationMin = body.durationMin
  }

  if (partial && Object.keys(data).length === 0) {
    return { ok: false, error: 'Informe pelo menos um campo para alterar.' }
  }

  return { ok: true, data }
}
