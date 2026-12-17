export const MAX_CLIENT_LENGTH = 60
export const MAX_NOTE_LENGTH = 80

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

export function parseId(value: unknown) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null

  const id = Number(value)

  return Number.isSafeInteger(id) && id > 0 && id <= MAX_DB_INT ? id : null
}

type ParsedAppointment =
  | { ok: true; data: { date: string; client: string; time: string; note: string } }
  | { ok: false; error: string }

export function parseAppointmentBody(body: unknown): ParsedAppointment {
  const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>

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

  return {
    ok: true,
    data: { date: input.date, client, time: input.time, note: note || 'Atendimento' },
  }
}
