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
