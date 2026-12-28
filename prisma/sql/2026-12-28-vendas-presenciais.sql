-- Vendas presenciais (balcão/WhatsApp/entrega em mãos) e histórico importado de
-- planilha, num lugar só junto com os pedidos online. Só cria tabela nova:
-- não mexe em nada que já existe. Rodar com:
--   npx prisma db execute --file prisma/sql/2026-12-28-vendas-presenciais.sql --schema prisma/schema.prisma

BEGIN;

CREATE TABLE IF NOT EXISTS "Zephira"."VENDAS_PRESENCIAIS" (
  "CD_VENDA"        SERIAL PRIMARY KEY,
  -- Sem data na planilha antiga: fica nulo (a tela mostra "sem data").
  "DT_VENDA"        DATE,
  "NM_CLIENTE"      VARCHAR(120),
  "NM_PRODUTO"      VARCHAR(255) NOT NULL,
  "DS_CODIGO"       VARCHAR(60),
  -- Peça do catálogo (VARIACOES_PRODUTO) quando a venda baixou estoque.
  "CD_VARIACAO"     INTEGER,
  "BL_BAIXOU_ESTOQUE" CHAR(1) NOT NULL DEFAULT 'N',
  "QT_ITEM"         INTEGER NOT NULL DEFAULT 1,
  "VL_UNITARIO"     NUMERIC(12, 2),
  -- Pode ser negativo (troca/devolução lançada como crédito).
  "VL_TOTAL"        NUMERIC(12, 2) NOT NULL,
  "NR_PARCELAS"     INTEGER NOT NULL DEFAULT 1,
  -- DINHEIRO | PIX | CREDITO | DEBITO | OUTRO (nulo no histórico antigo)
  "TP_PAGAMENTO"    VARCHAR(20),
  -- RECEBIDO | PENDENTE | TROCA | CANCELADA
  "TP_SITUACAO"     VARCHAR(12) NOT NULL DEFAULT 'RECEBIDO',
  "DS_OBSERVACAO"   TEXT,
  -- MANUAL | IMPORTACAO
  "TP_ORIGEM"       VARCHAR(12) NOT NULL DEFAULT 'MANUAL',
  -- Importação: lote (pra desfazer) e chave da linha (pra não duplicar se a
  -- mesma planilha for enviada duas vezes).
  "DS_LOTE"         VARCHAR(40),
  "DS_CHAVE_IMPORTACAO" VARCHAR(64),
  "TS_CRIACAO"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  "TS_ATUALIZACAO"  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "idx_vendas_presenciais_data"
  ON "Zephira"."VENDAS_PRESENCIAIS" ("DT_VENDA");
CREATE INDEX IF NOT EXISTS "idx_vendas_presenciais_lote"
  ON "Zephira"."VENDAS_PRESENCIAIS" ("DS_LOTE");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_vendas_presenciais_chave"
  ON "Zephira"."VENDAS_PRESENCIAIS" ("DS_CHAVE_IMPORTACAO")
  WHERE "DS_CHAVE_IMPORTACAO" IS NOT NULL;

COMMIT;
