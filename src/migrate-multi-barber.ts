/**
 * Migração única: passa a agenda a ter "dono" (cada barbeiro vê só os próprios horários).
 *
 *   npm run db:migrate-multi -- <usuario-dono-dos-agendamentos-atuais>            # só mostra o plano
 *   npm run db:migrate-multi -- <usuario-dono-dos-agendamentos-atuais> --confirm  # aplica
 *
 * O que faz, tudo dentro de UMA transação (se algo falhar, nada muda):
 *   1. cria a coluna Appointment.userId;
 *   2. entrega todos os agendamentos existentes ao usuário informado;
 *   3. torna a coluna obrigatória, cria a chave estrangeira e o índice.
 *
 * Pode ser executada de novo sem problema (não repete o que já foi feito).
 * Use o endereço DIRETO do Neon (sem "-pooler") em DATABASE_URL ao rodar.
 * Faça um backup/branch no Neon antes de aplicar em produção.
 */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'

function describeDatabase() {
  try {
    const url = new URL(process.env.DATABASE_URL || '')
    return `${url.hostname}${url.pathname}`
  } catch {
    return '(DATABASE_URL ausente ou inválida)'
  }
}

async function main() {
  const username = (process.argv[2] || '').trim().toLowerCase()
  const confirm = process.argv.includes('--confirm')

  if (!username || username.startsWith('--')) {
    throw new Error('Uso: npm run db:migrate-multi -- <usuario> [--confirm]')
  }

  const prisma = new PrismaClient()

  try {
    const owner = await prisma.user.findUnique({ where: { username } })

    if (!owner) {
      throw new Error(`Usuário "${username}" não existe. Crie antes com: npm run user:set -- ${username}`)
    }

    const [{ has_column: hasColumn }] = await prisma.$queryRaw<{ has_column: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'Appointment' AND column_name = 'userId'
      ) AS has_column`

    const [{ total }] = await prisma.$queryRaw<{ total: bigint }[]>`
      SELECT COUNT(*) AS total FROM "Appointment"`

    console.log(`Banco: ${describeDatabase()}`)
    console.log(`Agendamentos existentes: ${total}`)
    console.log(`Coluna userId já existe: ${hasColumn ? 'sim' : 'não'}`)
    console.log(`Todos os agendamentos sem dono passarão a ser de: ${username} (id ${owner.id})`)

    if (!confirm) {
      console.log('\nNada foi alterado. Rode de novo com --confirm para aplicar.')
      return
    }

    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS "userId" INTEGER`)
      const updated = await tx.$executeRaw`UPDATE "Appointment" SET "userId" = ${owner.id} WHERE "userId" IS NULL`
      await tx.$executeRawUnsafe(`ALTER TABLE "Appointment" ALTER COLUMN "userId" SET NOT NULL`)
      await tx.$executeRawUnsafe(`
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Appointment_userId_fkey') THEN
            ALTER TABLE "Appointment"
              ADD CONSTRAINT "Appointment_userId_fkey" FOREIGN KEY ("userId")
              REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
          END IF;
        END $$`)
      await tx.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "Appointment_userId_date_idx" ON "Appointment"("userId", "date")`,
      )
      await tx.$executeRawUnsafe(`DROP INDEX IF EXISTS "Appointment_date_idx"`)
      console.log(`\nOK: ${updated} agendamento(s) atribuído(s) a "${username}".`)
    })

    const [{ orphans }] = await prisma.$queryRaw<{ orphans: bigint }[]>`
      SELECT COUNT(*) AS orphans FROM "Appointment" WHERE "userId" IS NULL`
    console.log(`Agendamentos sem dono após a migração: ${orphans}`)
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
