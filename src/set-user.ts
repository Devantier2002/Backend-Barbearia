/**
 * Cria um usuário ou troca a senha de um existente, e encerra as sessões dele.
 *
 *   npm run user:set -- barbeiro
 *
 * A senha é pedida no terminal (não aparece na tela nem fica no histórico).
 * Para automatizar, use a variável NEW_PASSWORD.
 * Usa o DATABASE_URL do .env: confira para qual banco ele aponta antes de rodar.
 */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import { MIN_PASSWORD_LENGTH, createPasswordRecord } from './auth.js'

function askHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error('Sem terminal interativo. Defina NEW_PASSWORD para informar a senha.'))
      return
    }

    process.stdout.write(question)
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdin.setEncoding('utf8')

    let value = ''

    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          process.stdin.setRawMode(false)
          process.stdin.pause()
          process.stdin.off('data', onData)
          process.stdout.write('\n')
          resolve(value)
          return
        }

        if (char === '\u0003') {
          process.stdin.setRawMode(false)
          reject(new Error('Cancelado.'))
          return
        }

        if (char === '\u007f' || char === '\b') {
          value = value.slice(0, -1)
        } else {
          value += char
        }
      }
    }

    process.stdin.on('data', onData)
  })
}

async function main() {
  const username = (process.argv[2] || '').trim().toLowerCase()

  if (!username) {
    throw new Error('Uso: npm run user:set -- <usuario>')
  }

  const password =
    process.env.NEW_PASSWORD ?? (await askHidden(`Nova senha para "${username}": `))

  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`A senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`)
  }

  if (process.env.NEW_PASSWORD === undefined) {
    const confirmation = await askHidden('Repita a senha: ')

    if (confirmation !== password) {
      throw new Error('As senhas não conferem.')
    }
  }

  const prisma = new PrismaClient()

  try {
    const record = createPasswordRecord(password)
    const existing = await prisma.user.findUnique({ where: { username } })

    if (existing) {
      await prisma.user.update({ where: { id: existing.id }, data: record })
      // Quem estava logado com a senha antiga precisa entrar de novo.
      const { count } = await prisma.session.deleteMany({ where: { userId: existing.id } })
      console.log(`Senha de "${username}" atualizada. ${count} sessão(ões) encerrada(s).`)
    } else {
      await prisma.user.create({ data: { username, ...record } })
      console.log(`Usuário "${username}" criado.`)
    }
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
