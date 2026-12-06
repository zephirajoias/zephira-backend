-- Guarda no pedido qual cupom (PROMOCOES) foi usado, pra devolver o uso
-- quando o pedido é cancelado ou expira. Nulo = pedido sem cupom (e todos
-- os pedidos anteriores a esta migração). Sem chave estrangeira de
-- propósito: apagar um cupom no admin não pode travar nem apagar pedido.
-- Só acrescenta coluna, não mexe em dado existente. Rodar com:
--   npx prisma db execute --file prisma/sql/2026-11-14-cupom-no-pedido.sql --schema prisma/schema.prisma

BEGIN;

ALTER TABLE "Zephira"."PEDIDOS"
  ADD COLUMN IF NOT EXISTS "CD_PROMOCAO" INTEGER;

COMMIT;
