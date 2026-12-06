import { esquecerColunaCupom } from './campos-pedido';
import { acertarEstoqueDoPedido, cancelarSePendente } from './estoque-pedido';

function txFalso() {
  const updateMany = jest.fn().mockResolvedValue({ count: 1 });
  const tx = {
    iTENS_PEDIDO: {
      findMany: jest.fn().mockResolvedValue([
        { CD_VARIACAO: 10, QT_ITEM: 2 },
        { CD_VARIACAO: 11, QT_ITEM: 1 },
      ]),
    },
    vARIACOES_PRODUTO: { updateMany },
  };
  return { tx: tx as any, updateMany };
}

beforeEach(() => esquecerColunaCupom());

describe('acertarEstoqueDoPedido', () => {
  it('devolve as peças quando o pedido é cancelado', async () => {
    const { tx, updateMany } = txFalso();
    await acertarEstoqueDoPedido(tx, 1, 'PENDENTE', 'CANCELADO');
    expect(updateMany).toHaveBeenCalledWith({
      where: { CD_VARIACAO: 10 },
      data: { QT_ESTOQUE: { increment: 2 } },
    });
    expect(updateMany).toHaveBeenCalledTimes(2);
  });

  it('tira de novo quando um pedido cancelado é pago', async () => {
    const { tx, updateMany } = txFalso();
    await acertarEstoqueDoPedido(tx, 1, 'CANCELADO', 'PAGO');
    expect(updateMany).toHaveBeenCalledWith({
      where: { CD_VARIACAO: 11 },
      data: { QT_ESTOQUE: { decrement: 1 } },
    });
  });

  it('não mexe no estoque entre status que já estão fora dele', async () => {
    const { tx, updateMany } = txFalso();
    await acertarEstoqueDoPedido(tx, 1, 'PENDENTE', 'PAGO');
    await acertarEstoqueDoPedido(tx, 1, 'PAGO', 'DEVOLVIDO');
    await acertarEstoqueDoPedido(tx, 1, null, 'ENVIADO');
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('não devolve duas vezes num cancelado repetido', async () => {
    const { tx, updateMany } = txFalso();
    await acertarEstoqueDoPedido(tx, 1, 'CANCELADO', 'CANCELADO');
    expect(updateMany).not.toHaveBeenCalled();
  });
});

// Banco de mentira com o que interessa pro cupom: um pedido, um cupom, e
// UPDATE ... WHERE conferindo e gravando no mesmo passo.
function bancoComCupom(
  opcoes: {
    status?: string;
    cdPromocao?: number | null;
    usos?: number | null;
    temColuna?: boolean;
  } = {},
) {
  const banco = {
    status: opcoes.status ?? 'PENDENTE',
    cdPromocao: opcoes.cdPromocao === undefined ? 9 : opcoes.cdPromocao,
    usos: opcoes.usos === undefined ? 1 : opcoes.usos,
    estoque: 4,
    temColuna: opcoes.temColuna ?? true,
  };
  const cederVez = () => new Promise<void>((r) => setImmediate(r));

  const prisma: any = {
    $queryRaw: jest.fn(async () => (banco.temColuna ? [{ existe: 1 }] : [])),
    pEDIDOS: {
      findUnique: jest.fn(async ({ select }: any) => {
        if (select?.CD_PROMOCAO && !banco.temColuna) {
          throw new Error('The column PEDIDOS.CD_PROMOCAO does not exist');
        }
        return { CD_PROMOCAO: banco.cdPromocao };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        await cederVez();
        if (banco.status !== where.TP_STATUS) return { count: 0 };
        banco.status = data.TP_STATUS;
        return { count: 1 };
      }),
    },
    iTENS_PEDIDO: {
      findMany: jest.fn(async () => [{ CD_VARIACAO: 1, QT_ITEM: 1 }]),
    },
    vARIACOES_PRODUTO: {
      updateMany: jest.fn(async ({ data }: any) => {
        banco.estoque +=
          data.QT_ESTOQUE.increment ?? -data.QT_ESTOQUE.decrement;
        return { count: 1 };
      }),
    },
    pROMOCOES: {
      updateMany: jest.fn(async ({ where, data }: any) => {
        await cederVez();
        if (where.CD_PROMOCAO !== 9) return { count: 0 };
        const filtro = where.QT_USOS_ATUAL;
        if (filtro === null) {
          if (banco.usos !== null) return { count: 0 };
          banco.usos = data.QT_USOS_ATUAL;
          return { count: 1 };
        }
        if (filtro?.gt !== undefined) {
          if (banco.usos === null || !(banco.usos > filtro.gt)) {
            return { count: 0 };
          }
        }
        banco.usos =
          (banco.usos ?? 0) +
          (data.QT_USOS_ATUAL.increment ?? -data.QT_USOS_ATUAL.decrement);
        return { count: 1 };
      }),
    },
  };
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
  return { banco, prisma };
}

describe('uso do cupom acompanha o estoque do pedido', () => {
  it('devolve o uso quando o pedido é cancelado', async () => {
    const { banco, prisma } = bancoComCupom({ usos: 3 });

    await acertarEstoqueDoPedido(prisma, 1, 'PENDENTE', 'CANCELADO');

    expect(banco.usos).toBe(2);
    expect(banco.estoque).toBe(5);
  });

  it('cancelar um pedido pago também devolve o uso', async () => {
    const { banco, prisma } = bancoComCupom({ status: 'PAGO', usos: 1 });

    await acertarEstoqueDoPedido(prisma, 1, 'PAGO', 'CANCELADO');

    expect(banco.usos).toBe(0);
  });

  it('o contador nunca fica abaixo de zero', async () => {
    const { banco, prisma } = bancoComCupom({ usos: 0 });

    await acertarEstoqueDoPedido(prisma, 1, 'PENDENTE', 'CANCELADO');

    expect(banco.usos).toBe(0);
    expect(prisma.pROMOCOES.updateMany).toHaveBeenCalledWith({
      where: { CD_PROMOCAO: 9, QT_USOS_ATUAL: { gt: 0 } },
      data: { QT_USOS_ATUAL: { decrement: 1 } },
    });
  });

  it('pedido sem cupom não toca em PROMOCOES', async () => {
    const { prisma } = bancoComCupom({ cdPromocao: null });

    await acertarEstoqueDoPedido(prisma, 1, 'PENDENTE', 'CANCELADO');

    expect(prisma.pROMOCOES.updateMany).not.toHaveBeenCalled();
  });

  it('não devolve em troca de status que não é cancelamento', async () => {
    const { banco, prisma } = bancoComCupom({ usos: 1 });

    await acertarEstoqueDoPedido(prisma, 1, 'PENDENTE', 'PAGO');
    await acertarEstoqueDoPedido(prisma, 1, 'PAGO', 'ENVIADO');
    await acertarEstoqueDoPedido(prisma, 1, 'PAGO', 'DEVOLVIDO');
    await acertarEstoqueDoPedido(prisma, 1, 'CANCELADO', 'CANCELADO');

    expect(banco.usos).toBe(1);
    expect(prisma.pROMOCOES.updateMany).not.toHaveBeenCalled();
  });

  it('cancelado que volta a ser pago conta o uso de novo; cancelar outra vez devolve uma vez', async () => {
    const { banco, prisma } = bancoComCupom({ usos: 1 });

    await acertarEstoqueDoPedido(prisma, 1, 'PENDENTE', 'CANCELADO');
    expect(banco.usos).toBe(0);

    await acertarEstoqueDoPedido(prisma, 1, 'CANCELADO', 'PAGO');
    expect(banco.usos).toBe(1);

    // Pago que "volta a ser pago" (aviso repetido) não devolve nem conta.
    await acertarEstoqueDoPedido(prisma, 1, 'PAGO', 'PAGO');
    expect(banco.usos).toBe(1);

    await acertarEstoqueDoPedido(prisma, 1, 'PAGO', 'CANCELADO');
    expect(banco.usos).toBe(0);
    expect(banco.estoque).toBe(5);
  });

  it('reabrir conta o uso mesmo com contador nulo', async () => {
    const { banco, prisma } = bancoComCupom({
      status: 'CANCELADO',
      usos: null,
    });

    await acertarEstoqueDoPedido(prisma, 1, 'CANCELADO', 'PAGO');

    expect(banco.usos).toBe(1);
  });

  it('migração pendente (coluna não existe): devolve o estoque e não consulta CD_PROMOCAO', async () => {
    const { banco, prisma } = bancoComCupom({ temColuna: false, usos: 1 });

    await acertarEstoqueDoPedido(prisma, 1, 'PENDENTE', 'CANCELADO');

    expect(banco.estoque).toBe(5);
    expect(banco.usos).toBe(1);
    expect(prisma.pEDIDOS.findUnique).not.toHaveBeenCalled();
    expect(prisma.pROMOCOES.updateMany).not.toHaveBeenCalled();
  });
});

describe('cancelarSePendente (pedido expirado e pendente anterior do checkout)', () => {
  it('cancela, devolve a peça e o uso do cupom', async () => {
    const { banco, prisma } = bancoComCupom({ usos: 1 });

    await expect(cancelarSePendente(prisma, 1)).resolves.toBe(true);

    expect(banco.status).toBe('CANCELADO');
    expect(banco.estoque).toBe(5);
    expect(banco.usos).toBe(0);
  });

  it('duas chamadas ao mesmo tempo devolvem uma vez só', async () => {
    const { banco, prisma } = bancoComCupom({ usos: 2 });

    const resultados = await Promise.all([
      cancelarSePendente(prisma, 1),
      cancelarSePendente(prisma, 1),
    ]);

    expect([...resultados].sort()).toEqual([false, true]);
    expect(banco.estoque).toBe(5);
    expect(banco.usos).toBe(1);
  });

  it('pedido que já foi pago não é cancelado nem devolve nada', async () => {
    const { banco, prisma } = bancoComCupom({ status: 'PAGO', usos: 1 });

    await expect(cancelarSePendente(prisma, 1)).resolves.toBe(false);

    expect(banco.status).toBe('PAGO');
    expect(banco.estoque).toBe(4);
    expect(banco.usos).toBe(1);
  });
});
