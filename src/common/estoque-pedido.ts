import { Prisma, STATUS_PEDIDO } from '@prisma/client';
import { pedidoTemColunaCupom } from './campos-pedido';

// O estoque sai na criação do pedido (PENDENTE) e só volta quando o pedido é
// CANCELADO. O uso do cupom segue a mesma regra (ver acertarCupomDoPedido). DEVOLVIDO (reembolso) não devolve sozinho: a peça só volta pro
// estoque quando a loja recebe de volta, e isso é ajuste manual no admin.
const foraDoEstoque = (status: STATUS_PEDIDO | null) => status !== 'CANCELADO';

/**
 * Acerta o estoque quando o pedido troca de status. Chamar dentro da mesma
 * transação que grava o status novo.
 *
 * - Entrou em CANCELADO: devolve as peças.
 * - Saiu de CANCELADO (o cliente pagou numa segunda tentativa no Mercado
 *   Pago, ou o admin reabriu o pedido): tira as peças de novo, mesmo que o
 *   estoque fique negativo, porque o pedido já existe e precisa aparecer.
 */
export async function acertarEstoqueDoPedido(
  tx: Prisma.TransactionClient,
  cdPedido: number,
  statusAnterior: STATUS_PEDIDO | null,
  statusNovo: STATUS_PEDIDO,
): Promise<void> {
  if (foraDoEstoque(statusAnterior) === foraDoEstoque(statusNovo)) return;

  const devolver = !foraDoEstoque(statusNovo);
  await acertarCupomDoPedido(tx, cdPedido, devolver);

  const itens = await tx.iTENS_PEDIDO.findMany({
    where: { CD_PEDIDO: cdPedido, CD_VARIACAO: { not: null } },
    select: { CD_VARIACAO: true, QT_ITEM: true },
  });

  for (const item of itens) {
    // updateMany não quebra se a variação tiver sido apagada depois do pedido.
    await tx.vARIACOES_PRODUTO.updateMany({
      where: { CD_VARIACAO: item.CD_VARIACAO! },
      data: {
        QT_ESTOQUE: devolver
          ? { increment: item.QT_ITEM }
          : { decrement: item.QT_ITEM },
      },
    });
  }
}

/**
 * O uso do cupom anda junto com o estoque: volta quando o pedido entra em
 * CANCELADO e é contado de novo quando sai (cancelado que acabou sendo pago).
 * Quem garante que isso roda uma vez só por troca de status é quem chama:
 * o status é gravado com `updateMany ... where TP_STATUS = <o que foi lido>`
 * na mesma transação, então duas requisições iguais não passam as duas.
 *
 * - Devolver: decremento com `QT_USOS_ATUAL > 0` no próprio UPDATE, nunca
 *   fica negativo (cupom zerado no admin, por exemplo).
 * - Contar de novo: sem conferir o limite, pelo mesmo motivo do estoque
 *   negativo: o pedido já existe e já foi pago com aquele desconto.
 * - Pedido sem cupom, ou coluna CD_PROMOCAO ainda não criada: não faz nada.
 */
async function acertarCupomDoPedido(
  tx: Prisma.TransactionClient,
  cdPedido: number,
  devolver: boolean,
): Promise<void> {
  if (!(await pedidoTemColunaCupom(tx))) return;

  const pedido = await tx.pEDIDOS.findUnique({
    where: { CD_PEDIDO: cdPedido },
    select: { CD_PROMOCAO: true },
  });
  const cdPromocao = pedido?.CD_PROMOCAO;
  if (!cdPromocao) return;

  if (devolver) {
    await tx.pROMOCOES.updateMany({
      where: { CD_PROMOCAO: cdPromocao, QT_USOS_ATUAL: { gt: 0 } },
      data: { QT_USOS_ATUAL: { decrement: 1 } },
    });
    return;
  }

  await tx.pROMOCOES.updateMany({
    where: { CD_PROMOCAO: cdPromocao, QT_USOS_ATUAL: null },
    data: { QT_USOS_ATUAL: 0 },
  });
  await tx.pROMOCOES.updateMany({
    where: { CD_PROMOCAO: cdPromocao },
    data: { QT_USOS_ATUAL: { increment: 1 } },
  });
}

/**
 * Cancela o pedido só se ele ainda estiver PENDENTE, devolvendo as peças e
 * o uso do cupom.
 * Retorna false se outro processo (um webhook, por exemplo) mudou o status
 * antes.
 */
export async function cancelarSePendente(
  prisma: {
    $transaction: <T>(
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ) => Promise<T>;
  },
  cdPedido: number,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.pEDIDOS.updateMany({
      where: { CD_PEDIDO: cdPedido, TP_STATUS: 'PENDENTE' },
      data: { TP_STATUS: 'CANCELADO', TS_ATUALIZACAO: new Date() },
    });
    if (count === 0) return false;
    await acertarEstoqueDoPedido(tx, cdPedido, 'PENDENTE', 'CANCELADO');
    return true;
  });
}
