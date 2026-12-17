# API da barbearia

API em Express 5 + Prisma + PostgreSQL. O frontend está em [Frontend-Barbearia](https://github.com/Devantier2002/Frontend-Barbearia).

## Rodando localmente

```bash
npm install
cp .env.example .env        # preencha DATABASE_URL
npm run prisma:generate
npm run prisma:push         # cria as tabelas
npm run user:set -- barbeiro   # cria o usuário (a senha é pedida no terminal)
npm run dev
```

## Rotas

Públicas: `GET /api/health`, `POST /api/auth/login`, `GET /api/auth/session`, `POST /api/auth/logout`.

Exigem login (cookie de sessão): `GET|POST /api/appointments`, `PATCH|DELETE /api/appointments/:id`, `GET|POST /api/services`, `PATCH|DELETE /api/services/:id`.

- Agendamento: `status` (`scheduled`, `done`, `no_show`, `cancelled`), `priceCents`, `durationMin` e `serviceId` opcionais. O `PATCH` aceita edição parcial (cliente, data, hora, observação, serviço, preço, duração, status). O campo antigo `done` continua sendo devolvido (verdadeiro só quando `status = done`).
- Serviço (catálogo do barbeiro): `name`, `priceCents`, `durationMin`; até 50 por barbeiro, nome único. O preço e a duração são copiados para o agendamento na hora da criação, então mudar o preço depois não altera o histórico; excluir um serviço mantém os agendamentos antigos. Cada barbeiro só enxerga e altera os **próprios** agendamentos; o id de outro barbeiro responde 404.

## Vários barbeiros

Cada usuário é um barbeiro com agenda própria (`Appointment.userId`). Para cadastrar um novo barbeiro: `npm run user:set -- <usuario>`. Não existe cadastro público ainda.

### Migração do banco existente (uma vez só)

Quem já tem agendamentos de antes precisa dizer a quem eles pertencem. Faça um **branch/backup no Neon** antes e use o endereço **direto** (sem `-pooler`) em `DATABASE_URL`:

```bash
npm run db:migrate-multi -- barbeiro            # só mostra o plano, não altera nada
npm run db:migrate-multi -- barbeiro --confirm  # aplica, numa transação
```

Depois publique o código novo. Em banco novo (vazio) basta `npm run prisma:push`.

### Migração da agenda completa (status, preço e serviços)

Rode `prisma/sql/002-agenda-completa.sql` uma vez no banco (no Neon: SQL Editor). O script só adiciona colunas e a tabela `Service` e marca como `done` o que já estava concluído; o código antigo continua funcionando com o banco migrado. Faça isso **antes** de publicar a nova versão do backend.

### Banco no Neon

- Na Vercel, use o endereço **pooled** (com `-pooler` no host) como `DATABASE_URL`; para migrações, o direto.
- Cada agendamento ocupa ~130 bytes (com índice) e cada login ~290 bytes: um barbeiro com 20 atendimentos/dia gera ~1 MB por ano. O limite do plano gratuito (1 GB por projeto) é atingido por volta de mil barbeiros-ano; o primeiro limite real tende a ser o de horas de computação.
- No plano gratuito, ao atingir o limite de armazenamento as **gravações passam a falhar**. Configure alertas e considere o plano Launch quando houver clientes pagantes.

## Segurança

- **Sem usuário/senha no código.** Crie e troque senhas com `npm run user:set -- <usuario>` (mínimo 8 caracteres; encerra as sessões antigas do usuário).
- Rotas de agenda respondem `401` sem sessão válida.
- Entrada validada (data `AAAA-MM-DD`, hora `HH:MM`, tamanhos máximos); erros viram `400`.
- Login: máx. 5 erros por IP+usuário a cada 15 min (`429`). O contador é em memória, então na Vercel vale por instância: freia tentativas em sequência, mas não substitui senha forte.
- Requisições que alteram dados só valem com `Origin` igual a `FRONTEND_URL` (proteção contra CSRF).
- Respostas com `Cache-Control: no-store`.

## Testes

Precisam de servidor rodando e de um usuário de teste. **Use só banco local**: os testes criam e apagam agendamentos.

```bash
NEW_PASSWORD=SenhaDeTeste123 npm run user:set -- teste
TEST_USERNAME=teste TEST_PASSWORD=SenhaDeTeste123 FRONTEND_URL=http://localhost:5173 npm test
```

## Variáveis de ambiente na Vercel

`DATABASE_URL`, `FRONTEND_URL` (endereço do front). Opcional: `COOKIE_SAMESITE=Lax` quando o front usar o rewrite do `vercel.json`. O cookie já sai com `Secure` em produção.
