import { Prisma } from '@prisma/client';

/**
 * Foto de cada item no detalhe do pedido (admin e Minha Conta).
 *
 * Mesma regra da loja: a foto da própria variação (cor/tamanho) quando
 * existe; senão a capa do produto (foto geral, a marcada como principal
 * primeiro, ou a primeira). O item guarda só um snapshot de nome/preço, então
 * a foto vem da variação atual: se a variação foi apagada, `DS_URL_FOTO` fica
 * nulo e a tela mostra um quadrado vazio.
 *
 * Usar `SELECT_FOTO_DA_VARIACAO` dentro de `VARIACOES_PRODUTO.select` e
 * `comFotoDoItem` no resultado.
 */
const ORDEM_DA_VARIACAO: Prisma.IMAGENS_PRODUTOOrderByWithRelationInput[] = [
  { NR_ORDEM: 'asc' },
  { CD_IMAGEM: 'asc' },
];

const ORDEM_DO_PRODUTO: Prisma.IMAGENS_PRODUTOOrderByWithRelationInput[] = [
  { SN_PRINCIPAL: 'desc' },
  { NR_ORDEM: 'asc' },
  { CD_IMAGEM: 'asc' },
];

export const SELECT_FOTO_DA_VARIACAO = {
  IMAGENS_PRODUTO: {
    orderBy: ORDEM_DA_VARIACAO,
    take: 1,
    select: { DS_URL: true },
  },
} satisfies Prisma.VARIACOES_PRODUTOSelect;

export const SELECT_FOTO_DO_PRODUTO = {
  IMAGENS_PRODUTO: {
    where: { CD_VARIACAO: null },
    orderBy: ORDEM_DO_PRODUTO,
    take: 1,
    select: { DS_URL: true },
  },
} satisfies Prisma.PRODUTOSSelect;

type FotoDoItem = {
  VARIACOES_PRODUTO?: {
    IMAGENS_PRODUTO?: { DS_URL: string }[];
    PRODUTOS?: { IMAGENS_PRODUTO?: { DS_URL: string }[] } | null;
  } | null;
};

/**
 * Devolve o item com `DS_URL_FOTO` e sem as listas de imagens (a tela só
 * precisa da URL escolhida).
 */
export function comFotoDoItem<T extends FotoDoItem>(
  item: T,
): Omit<T, 'VARIACOES_PRODUTO'> & {
  DS_URL_FOTO: string | null;
  VARIACOES_PRODUTO: unknown;
} {
  const variacao = item.VARIACOES_PRODUTO;
  const foto =
    variacao?.IMAGENS_PRODUTO?.[0]?.DS_URL ??
    variacao?.PRODUTOS?.IMAGENS_PRODUTO?.[0]?.DS_URL ??
    null;

  let variacaoLimpa: unknown = variacao ?? null;
  if (variacao) {
    const { IMAGENS_PRODUTO: _fotos, PRODUTOS, ...resto } = variacao;
    let produto: unknown = PRODUTOS ?? null;
    if (PRODUTOS) {
      const { IMAGENS_PRODUTO: _fotosProduto, ...produtoResto } = PRODUTOS;
      produto = produtoResto;
    }
    variacaoLimpa = { ...resto, PRODUTOS: produto };
  }

  return { ...item, VARIACOES_PRODUTO: variacaoLimpa, DS_URL_FOTO: foto };
}
