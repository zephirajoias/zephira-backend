-- Colar personalizável: o que a cliente escolheu em cada item do pedido.
-- RODAR ANTES do deploy do código: as consultas de ITENS_PEDIDO passam a
-- pedir esta coluna.
ALTER TABLE "Zephira"."ITENS_PEDIDO"
  ADD COLUMN IF NOT EXISTS "DS_PERSONALIZACAO" JSONB;
