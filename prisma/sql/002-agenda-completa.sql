-- Agenda completa: status do atendimento, serviços com preço/duração, valores por atendimento.
-- Só ADICIONA colunas/tabela (nada é apagado), então o código antigo continua funcionando
-- com o banco já migrado. Rode UMA vez (no Editor SQL do Neon ou via psql), ANTES do deploy.
BEGIN;

CREATE TABLE "Service" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "priceCents" INTEGER NOT NULL,
    "durationMin" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" INTEGER NOT NULL,
    CONSTRAINT "Service_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Service_userId_name_key" ON "Service"("userId", "name");
ALTER TABLE "Service" ADD CONSTRAINT "Service_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Appointment"
    ADD COLUMN "status" TEXT NOT NULL DEFAULT 'scheduled',
    ADD COLUMN "priceCents" INTEGER,
    ADD COLUMN "durationMin" INTEGER,
    ADD COLUMN "serviceId" INTEGER;

-- Quem já estava "feito" passa a ser "concluído".
UPDATE "Appointment" SET "status" = 'done' WHERE "done" = true;

ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_serviceId_fkey"
    FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
