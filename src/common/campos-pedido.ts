import { Prisma } from '@prisma/client';

/**
 * Colunas de PEDIDOS que existem em produção com certeza. Toda consulta do
 * Prisma nessa tabela (leitura E escrita: create/update devolvem a linha)
 * precisa de `select: CAMPOS_PEDIDO` ou `select: { ...CAMPOS_PEDIDO, ... }`.
 * Sem `select`, o Prisma pede todas as colunas do model, inclusive
 * CD_PROMOCAO, e a consulta quebra enquanto a migração
 * prisma/sql/2026-11-14-cupom-no-pedido.sql não tiver rodado.
 * `src/common/campos-pedido.spec.ts` falha se alguma consulta esquecer.
 */
export const CAMPOS_PEDIDO = {
  CD_PEDIDO: true,
  CD_USUARIO: true,
  VL_SUBTOTAL: true,
  VL_DESCONTO: true,
  VL_FRETE: true,
  VL_TOTAL: true,
  TP_STATUS: true,
  TP_METODO_PAGAMENTO: true,
  CD_RASTREIO: true,
  DS_SNAPSHOT_ENDERECO: true,
  TS_CRIACAO: true,
  TS_ATUALIZACAO: true,
} satisfies Prisma.PEDIDOSSelect;

type ClienteComConsultaCrua = {
  $queryRaw: (
    query: TemplateStringsArray,
    ...values: unknown[]
  ) => Promise<unknown>;
};

// "Existe" vale pra sempre (coluna não some). "Não existe" é conferido de
// novo depois de um tempo, pra a API perceber a migração sem reiniciar.
const REVER_AUSENCIA_MS = 60 * 1000;
let colunaExiste = false;
let ultimaConferencia = 0;

/**
 * Diz se PEDIDOS.CD_PROMOCAO já existe no banco. Pergunta ao catálogo do
 * Postgres em vez de tentar usar a coluna e tratar o erro: dentro de uma
 * transação, uma consulta que falha derruba a transação inteira, e o pedido
 * (ou o cancelamento) iria junto. Qualquer dúvida conta como "não existe":
 * o pedido sai normalmente, só sem o controle de devolução do cupom.
 */
export async function pedidoTemColunaCupom(
  cliente: ClienteComConsultaCrua,
): Promise<boolean> {
  if (colunaExiste) return true;
  if (Date.now() - ultimaConferencia < REVER_AUSENCIA_MS) return false;

  try {
    const linhas = (await cliente.$queryRaw`
      SELECT 1 AS existe
        FROM information_schema.columns
       WHERE table_schema = 'Zephira'
         AND table_name = 'PEDIDOS'
         AND column_name = 'CD_PROMOCAO'
       LIMIT 1`) as unknown[];
    colunaExiste = Array.isArray(linhas) && linhas.length > 0;
  } catch {
    colunaExiste = false;
  }
  ultimaConferencia = Date.now();
  return colunaExiste;
}

/** Só para os testes: esquece o que já foi conferido. */
export function esquecerColunaCupom(): void {
  colunaExiste = false;
  ultimaConferencia = 0;
}
