/**
 * Testes de integração da API. Precisam do servidor rodando e de um usuário de teste.
 *
 *   NEW_PASSWORD=SenhaDeTeste123 npm run user:set -- teste   # cria o usuário no banco LOCAL
 *   npm run dev                                               # em outro terminal
 *   NEW_PASSWORD=OutraSenha12345 npm run user:set -- teste2   # segundo usuário (isolamento)
 *   TEST_USERNAME=teste TEST_PASSWORD=SenhaDeTeste123 \
 *   TEST_USERNAME_2=teste2 TEST_PASSWORD_2=OutraSenha12345 npm test
 *
 * Nunca rode contra o banco de produção: os testes criam e apagam agendamentos.
 */
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

const BASE = process.env.API_URL || 'http://localhost:3001'
const USERNAME = process.env.TEST_USERNAME
const PASSWORD = process.env.TEST_PASSWORD
const USERNAME_2 = process.env.TEST_USERNAME_2
const PASSWORD_2 = process.env.TEST_PASSWORD_2
const ALLOWED_ORIGIN = (process.env.FRONTEND_URL || 'http://localhost:5173').split(',')[0].trim()

if (!USERNAME || !PASSWORD) {
  throw new Error('Defina TEST_USERNAME e TEST_PASSWORD (veja o topo deste arquivo).')
}

const TEST_DATE = '2099-01-15'
const TEST_MONTH = '2099-01'

async function call(path, { method = 'GET', body, cookie, headers = {} } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })

  const text = await response.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    // resposta sem corpo JSON
  }

  return { status: response.status, json, headers: response.headers }
}

async function login(username = USERNAME, password = PASSWORD) {
  const response = await call('/api/auth/login', { method: 'POST', body: { username, password } })
  const cookie = response.headers.get('set-cookie')?.split(';')[0]
  return { ...response, cookie }
}

describe('autenticação', () => {
  it('rejeita login com senha errada', async () => {
    const { status, json } = await login(USERNAME, 'senha-errada-qualquer')
    assert.equal(status, 401)
    assert.equal(json.error, 'Usuário ou senha inválidos.')
  })

  it('rejeita login sem campos', async () => {
    const { status } = await call('/api/auth/login', { method: 'POST', body: {} })
    assert.equal(status, 400)
  })

  it('não distingue usuário inexistente de senha errada', async () => {
    const unknown = await login('usuario-que-nao-existe', 'qualquercoisa1')
    const wrong = await login(USERNAME, 'qualquercoisa1')
    assert.equal(unknown.status, 401)
    assert.deepEqual(unknown.json, wrong.json)
  })

  it('aceita login correto e define cookie HttpOnly', async () => {
    const { status, headers, cookie } = await login()
    assert.equal(status, 200)
    assert.ok(cookie?.startsWith('barbearia_session='))
    assert.match(headers.get('set-cookie'), /HttpOnly/)
  })

  it('bloqueia depois de várias tentativas erradas (429)', async () => {
    const username = `alvo-${Date.now()}`
    let last
    for (let attempt = 0; attempt < 6; attempt += 1) {
      last = await login(username, 'errada123')
    }
    assert.equal(last.status, 429)
    assert.ok(Number(last.headers.get('retry-after')) > 0)
  })

  it('encerra a sessão no logout', async () => {
    const { cookie } = await login()
    assert.equal((await call('/api/auth/session', { cookie })).status, 200)

    const logout = await call('/api/auth/logout', { method: 'POST', cookie })
    assert.equal(logout.status, 204)

    assert.equal((await call('/api/auth/session', { cookie })).status, 401)
    assert.equal((await call(`/api/appointments?month=${TEST_MONTH}`, { cookie })).status, 401)
  })
})

describe('rotas de agenda exigem login', () => {
  it('GET sem cookie -> 401', async () => {
    assert.equal((await call(`/api/appointments?month=${TEST_MONTH}`)).status, 401)
  })

  it('POST sem cookie -> 401 e nada é criado', async () => {
    const response = await call('/api/appointments', {
      method: 'POST',
      body: { date: TEST_DATE, time: '10:00', client: 'Invasor' },
    })
    assert.equal(response.status, 401)
  })

  it('PATCH e DELETE sem cookie -> 401', async () => {
    assert.equal((await call('/api/appointments/1', { method: 'PATCH', body: { done: true } })).status, 401)
    assert.equal((await call('/api/appointments/1', { method: 'DELETE' })).status, 401)
  })

  it('cookie inventado -> 401', async () => {
    const response = await call(`/api/appointments?month=${TEST_MONTH}`, {
      cookie: 'barbearia_session=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    })
    assert.equal(response.status, 401)
  })
})

describe('agenda autenticada', () => {
  let cookie
  const createdIds = []

  before(async () => {
    cookie = (await login()).cookie
    assert.ok(cookie, 'login de teste falhou: o usuário existe e a senha confere?')
  })

  after(async () => {
    for (const id of createdIds) await call(`/api/appointments/${id}`, { method: 'DELETE', cookie })
  })

  it('cria, lista, conclui e exclui um agendamento', async () => {
    const created = await call('/api/appointments', {
      method: 'POST',
      cookie,
      body: { date: TEST_DATE, time: '10:30', client: '  João da Silva  ', note: '' },
    })
    assert.equal(created.status, 201)
    assert.equal(created.json.client, 'João da Silva')
    assert.equal(created.json.note, 'Atendimento')
    assert.equal(created.json.done, false)
    createdIds.push(created.json.id)

    const list = await call(`/api/appointments?month=${TEST_MONTH}`, { cookie })
    assert.ok(list.json.some((item) => item.id === created.json.id))

    const patched = await call(`/api/appointments/${created.json.id}`, {
      method: 'PATCH',
      cookie,
      body: { done: true },
    })
    assert.equal(patched.status, 200)
    assert.equal(patched.json.done, true)

    const removed = await call(`/api/appointments/${created.json.id}`, { method: 'DELETE', cookie })
    assert.equal(removed.status, 204)
    assert.equal((await call(`/api/appointments/${created.json.id}`, { method: 'DELETE', cookie })).status, 404)
  })

  const invalidBodies = [
    ['sem cliente', { date: TEST_DATE, time: '10:00', client: '   ' }],
    ['cliente longo demais', { date: TEST_DATE, time: '10:00', client: 'x'.repeat(61) }],
    ['serviço longo demais', { date: TEST_DATE, time: '10:00', client: 'Ok', note: 'x'.repeat(81) }],
    ['data em formato errado', { date: '15/01/2099', time: '10:00', client: 'Ok' }],
    ['data impossível', { date: '2099-02-31', time: '10:00', client: 'Ok' }],
    ['hora inválida', { date: TEST_DATE, time: '25:99', client: 'Ok' }],
    ['hora texto', { date: TEST_DATE, time: 'manhã', client: 'Ok' }],
    ['tipos errados', { date: 20990115, time: 1000, client: { a: 1 } }],
  ]

  for (const [name, body] of invalidBodies) {
    it(`rejeita POST inválido: ${name}`, async () => {
      const response = await call('/api/appointments', { method: 'POST', cookie, body })
      assert.equal(response.status, 400)
      assert.ok(response.json.error)
    })
  }

  it('rejeita mês inválido e ids inválidos', async () => {
    assert.equal((await call('/api/appointments?month=2099-13', { cookie })).status, 400)
    assert.equal((await call('/api/appointments', { cookie })).status, 400)
    assert.equal((await call('/api/appointments/abc', { method: 'DELETE', cookie })).status, 400)
    assert.equal((await call('/api/appointments/1', { method: 'PATCH', cookie, body: { done: 'sim' } })).status, 400)
  })

  it('rejeita JSON quebrado com 400 (e não 500)', async () => {
    const response = await fetch(`${BASE}/api/appointments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: '{"client": ',
    })
    assert.equal(response.status, 400)
  })

  it('rejeita corpo gigante com 413', async () => {
    const response = await call('/api/appointments', {
      method: 'POST',
      cookie,
      body: { date: TEST_DATE, time: '10:00', client: 'Ok', note: 'x'.repeat(50_000) },
    })
    assert.equal(response.status, 413)
  })
})

describe('proteção contra requisições de outros sites (CSRF)', () => {
  it('bloqueia POST vindo de origem não autorizada, mesmo com cookie válido', async () => {
    const { cookie } = await login()
    const response = await call('/api/appointments', {
      method: 'POST',
      cookie,
      headers: { Origin: 'https://site-malicioso.example' },
      body: { date: TEST_DATE, time: '11:00', client: 'Ataque' },
    })
    assert.equal(response.status, 403)
  })

  it('aceita POST vindo do front autorizado', async () => {
    const { cookie } = await login()
    const response = await call('/api/appointments', {
      method: 'POST',
      cookie,
      headers: { Origin: ALLOWED_ORIGIN },
      body: { date: TEST_DATE, time: '11:15', client: 'Origem Ok' },
    })
    assert.equal(response.status, 201)
    await call(`/api/appointments/${response.json.id}`, { method: 'DELETE', cookie })
  })
})

describe('cabeçalhos', () => {
  it('não expõe X-Powered-By e desliga cache', async () => {
    const { headers } = await call('/api/health')
    assert.equal(headers.get('x-powered-by'), null)
    assert.equal(headers.get('cache-control'), 'no-store')
  })
})

describe('isolamento entre barbeiros', { skip: !USERNAME_2 && 'defina TEST_USERNAME_2 e TEST_PASSWORD_2' }, () => {
  let cookieA
  let cookieB
  let appointmentA

  before(async () => {
    cookieA = (await login()).cookie
    cookieB = (await login(USERNAME_2, PASSWORD_2)).cookie
    assert.ok(cookieA && cookieB, 'os dois usuários de teste precisam existir')

    const created = await call('/api/appointments', {
      method: 'POST',
      cookie: cookieA,
      body: { date: TEST_DATE, time: '09:00', client: 'Cliente do Barbeiro A' },
    })
    appointmentA = created.json
  })

  after(async () => {
    await call(`/api/appointments/${appointmentA.id}`, { method: 'DELETE', cookie: cookieA })
  })

  it('o barbeiro B não vê os horários do barbeiro A', async () => {
    const listB = await call(`/api/appointments?month=${TEST_MONTH}`, { cookie: cookieB })
    assert.equal(listB.status, 200)
    assert.ok(!listB.json.some((item) => item.id === appointmentA.id))

    const listA = await call(`/api/appointments?month=${TEST_MONTH}`, { cookie: cookieA })
    assert.ok(listA.json.some((item) => item.id === appointmentA.id))
  })

  it('o barbeiro B não consegue concluir o horário do A (404)', async () => {
    const response = await call(`/api/appointments/${appointmentA.id}`, {
      method: 'PATCH',
      cookie: cookieB,
      body: { done: true },
    })
    assert.equal(response.status, 404)

    const listA = await call(`/api/appointments?month=${TEST_MONTH}`, { cookie: cookieA })
    assert.equal(listA.json.find((item) => item.id === appointmentA.id).done, false)
  })

  it('o barbeiro B não consegue excluir o horário do A (404)', async () => {
    const response = await call(`/api/appointments/${appointmentA.id}`, { method: 'DELETE', cookie: cookieB })
    assert.equal(response.status, 404)

    const listA = await call(`/api/appointments?month=${TEST_MONTH}`, { cookie: cookieA })
    assert.ok(listA.json.some((item) => item.id === appointmentA.id), 'o horário do A deve continuar existindo')
  })

  it('o dono do horário é sempre quem está logado (não dá para criar em nome de outro)', async () => {
    const created = await call('/api/appointments', {
      method: 'POST',
      cookie: cookieB,
      body: { date: TEST_DATE, time: '09:30', client: 'Do B', userId: 1 },
    })
    assert.equal(created.status, 201)
    assert.notEqual(created.json.userId, undefined)

    const listA = await call(`/api/appointments?month=${TEST_MONTH}`, { cookie: cookieA })
    assert.ok(!listA.json.some((item) => item.id === created.json.id))

    await call(`/api/appointments/${created.json.id}`, { method: 'DELETE', cookie: cookieB })
  })
})

describe('status, edição e serviços', () => {
  let cookie
  let cookie2
  const appointmentIds = []
  const serviceIds = []

  before(async () => {
    cookie = (await login()).cookie
    cookie2 = USERNAME_2 ? (await login(USERNAME_2, PASSWORD_2)).cookie : null
    assert.ok(cookie)
  })

  after(async () => {
    for (const id of appointmentIds) await call(`/api/appointments/${id}`, { method: 'DELETE', cookie })
    for (const id of serviceIds) await call(`/api/services/${id}`, { method: 'DELETE', cookie })
  })

  const newService = async (name, priceCents = 4500, durationMin = 30, who = cookie) => {
    const response = await call('/api/services', { method: 'POST', cookie: who, body: { name, priceCents, durationMin } })
    if (response.status === 201) serviceIds.push(response.json.id)
    return response
  }

  const newAppointment = async (body, who = cookie) => {
    const response = await call('/api/appointments', {
      method: 'POST',
      cookie: who,
      body: { date: TEST_DATE, time: '14:00', client: 'Cliente Teste', ...body },
    })
    if (response.status === 201) appointmentIds.push(response.json.id)
    return response
  }

  it('novo agendamento começa "scheduled" e done=false', async () => {
    const { status, json } = await newAppointment({})
    assert.equal(status, 201)
    assert.equal(json.status, 'scheduled')
    assert.equal(json.done, false)
    assert.equal(json.priceCents, null)
  })

  it('muda o status e mantém done em sincronia (done só no "done")', async () => {
    const { json: created } = await newAppointment({})
    const expected = { done: true, no_show: false, cancelled: false, scheduled: false }

    for (const [status, done] of Object.entries(expected)) {
      const response = await call(`/api/appointments/${created.id}`, { method: 'PATCH', cookie, body: { status } })
      assert.equal(response.status, 200, status)
      assert.equal(response.json.status, status)
      assert.equal(response.json.done, done)
    }
  })

  it('continua aceitando o campo antigo { done } (front em cache)', async () => {
    const { json: created } = await newAppointment({})
    const doneTrue = await call(`/api/appointments/${created.id}`, { method: 'PATCH', cookie, body: { done: true } })
    assert.equal(doneTrue.json.status, 'done')
    const doneFalse = await call(`/api/appointments/${created.id}`, { method: 'PATCH', cookie, body: { done: false } })
    assert.equal(doneFalse.json.status, 'scheduled')
  })

  it('rejeita status inválido e PATCH vazio', async () => {
    const { json: created } = await newAppointment({})
    assert.equal((await call(`/api/appointments/${created.id}`, { method: 'PATCH', cookie, body: { status: 'pago' } })).status, 400)
    assert.equal((await call(`/api/appointments/${created.id}`, { method: 'PATCH', cookie, body: {} })).status, 400)
  })

  it('edita cliente, data, horário, serviço e preço; só os campos enviados mudam', async () => {
    const { json: created } = await newAppointment({ client: 'Antes', time: '09:00', note: 'Corte' })
    const edited = await call(`/api/appointments/${created.id}`, {
      method: 'PATCH',
      cookie,
      body: { client: '  Depois  ', time: '10:45', date: '2099-01-16', priceCents: 5000, durationMin: 45 },
    })
    assert.equal(edited.status, 200)
    assert.deepEqual(
      [edited.json.client, edited.json.time, edited.json.date, edited.json.priceCents, edited.json.durationMin, edited.json.note],
      ['Depois', '10:45', '2099-01-16', 5000, 45, 'Corte'],
    )
  })

  it('valida campos da edição (data, hora, preço, duração)', async () => {
    const { json: created } = await newAppointment({})
    const bad = [{ date: '2099-02-30' }, { time: '24:00' }, { priceCents: -1 }, { priceCents: 12.5 }, { durationMin: 2 }, { client: '  ' }]
    for (const body of bad) {
      assert.equal((await call(`/api/appointments/${created.id}`, { method: 'PATCH', cookie, body })).status, 400, JSON.stringify(body))
    }
  })

  it('cria serviço, lista e rejeita nome repetido (409) e valores inválidos (400)', async () => {
    const name = `Corte ${Date.now()}`
    const created = await newService(name, 4500, 30)
    assert.equal(created.status, 201)
    assert.equal(created.json.priceCents, 4500)

    const list = await call('/api/services', { cookie })
    assert.ok(list.json.some((item) => item.id === created.json.id))

    assert.equal((await newService(name)).status, 409)
    assert.equal((await newService('Preço ruim', -5, 30)).status, 400)
    assert.equal((await newService('Duração ruim', 1000, 1)).status, 400)
    assert.equal((await newService('   ')).status, 400)
  })

  it('agendamento com serviço herda nome, preço e duração (preço congelado)', async () => {
    const service = (await newService(`Barba ${Date.now()}`, 3000, 20)).json
    const { json: appointment } = await newAppointment({ serviceId: service.id })
    assert.equal(appointment.note, service.name)
    assert.equal(appointment.priceCents, 3000)
    assert.equal(appointment.durationMin, 20)
    assert.equal(appointment.serviceId, service.id)

    // Reajustar o preço do serviço não mexe no que já foi combinado.
    await call(`/api/services/${service.id}`, { method: 'PATCH', cookie, body: { priceCents: 9900 } })
    const month = await call(`/api/appointments?month=${TEST_MONTH}`, { cookie })
    assert.equal(month.json.find((item) => item.id === appointment.id).priceCents, 3000)

    // Preço informado na hora vale mais que o do catálogo.
    const custom = (await newAppointment({ serviceId: service.id, priceCents: 2500 })).json
    assert.equal(custom.priceCents, 2500)
  })

  it('excluir um serviço não apaga os agendamentos que o usavam', async () => {
    const service = (await newService(`Temp ${Date.now()}`, 1000, 15)).json
    const { json: appointment } = await newAppointment({ serviceId: service.id })
    assert.equal((await call(`/api/services/${service.id}`, { method: 'DELETE', cookie })).status, 204)

    const month = await call(`/api/appointments?month=${TEST_MONTH}`, { cookie })
    const kept = month.json.find((item) => item.id === appointment.id)
    assert.ok(kept, 'o agendamento deve continuar existindo')
    assert.equal(kept.serviceId, null)
    assert.equal(kept.priceCents, 1000)
  })

  it('serviço inexistente ou de outro barbeiro é recusado (400)', async () => {
    assert.equal((await newAppointment({ serviceId: 999999 })).status, 400)

    if (!cookie2) return
    const foreign = (await newService(`Do B ${Date.now()}`, 1000, 20, cookie2)).json
    assert.equal((await newAppointment({ serviceId: foreign.id })).status, 400)

    const appointment = (await newAppointment({})).json
    const patch = await call(`/api/appointments/${appointment.id}`, { method: 'PATCH', cookie, body: { serviceId: foreign.id } })
    assert.equal(patch.status, 400)
    await call(`/api/services/${foreign.id}`, { method: 'DELETE', cookie: cookie2 })
  })

  it('serviços são isolados entre barbeiros', async () => {
    if (!cookie2) return
    const mine = (await newService(`Meu ${Date.now()}`)).json
    const listB = await call('/api/services', { cookie: cookie2 })
    assert.ok(!listB.json.some((item) => item.id === mine.id))
    assert.equal((await call(`/api/services/${mine.id}`, { method: 'PATCH', cookie: cookie2, body: { priceCents: 1 } })).status, 404)
    assert.equal((await call(`/api/services/${mine.id}`, { method: 'DELETE', cookie: cookie2 })).status, 404)
  })

  it('exige login para serviços', async () => {
    assert.equal((await call('/api/services')).status, 401)
    assert.equal((await call('/api/services', { method: 'POST', body: { name: 'x', priceCents: 1, durationMin: 10 } })).status, 401)
  })

  it('limita a 50 serviços por barbeiro (409)', async () => {
    const existing = (await call('/api/services', { cookie })).json.length
    const stamp = Date.now()
    let last
    for (let i = existing; i < 51; i += 1) last = await newService(`Lote ${stamp}-${i}`, 100, 10)
    assert.equal(last.status, 409)
  })
})
