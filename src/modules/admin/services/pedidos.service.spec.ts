import { ConflictException } from '@nestjs/common';
import { esquecerColunaCupom } from 'src/common/campos-pedido';
import { PedidosService } from './pedidos.service';

const cederVez = () => new Promise<void>((resolve) => setImmediate(resolve));

function montar(status = 'PAGO') {
  const banco = { status, estoque: 4, usosDoCupom: 1 };

  const prisma: any = {
    $queryRaw: jest.fn(async () => [{ existe: 1 }]),
    pEDIDOS: {
      findUnique: jest.fn(async ({ select }: any) => {
        await cederVez();
        if (!select) throw new Error('consulta em PEDIDOS sem select');
        return select.CD_PROMOCAO
          ? { CD_PROMOCAO: 9 }
          : { CD_PEDIDO: 1, TP_STATUS: banco.status };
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
        const filtro = where.QT_USOS_ATUAL;
        if (filtro === null) return { count: 0 };
        if (filtro?.gt !== undefined && !(banco.usosDoCupom > filtro.gt)) {
          return { count: 0 };
        }
        banco.usosDoCupom +=
          data.QT_USOS_ATUAL.increment ?? -data.QT_USOS_ATUAL.decrement;
        return { count: 1 };
      }),
    },
  };
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));

  const service = new PedidosService(prisma, {} as any, {} as any);
  return { service, banco };
}

describe('admin PedidosService.atualizaStatus', () => {
  beforeEach(() => esquecerColunaCupom());

  it('cancelar devolve a peça e o uso do cupom', async () => {
    const { service, banco } = montar();

    await service.atualizaStatus(1, { TP_STATUS: 'CANCELADO' } as any);

    expect(banco.status).toBe('CANCELADO');
    expect(banco.estoque).toBe(5);
    expect(banco.usosDoCupom).toBe(0);
  });

  it('dois cancelamentos ao mesmo tempo: só um passa, nada é devolvido em dobro', async () => {
    const { service, banco } = montar();

    const resultados = await Promise.allSettled([
      service.atualizaStatus(1, { TP_STATUS: 'CANCELADO' } as any),
      service.atualizaStatus(1, { TP_STATUS: 'CANCELADO' } as any),
    ]);

    const recusados = resultados.filter((r) => r.status === 'rejected');
    expect(recusados).toHaveLength(1);
    expect(recusados[0].reason).toBeInstanceOf(ConflictException);
    expect(banco.estoque).toBe(5);
    expect(banco.usosDoCupom).toBe(0);
  });

  it('marcar como enviado não mexe em estoque nem em cupom', async () => {
    const { service, banco } = montar();

    await service.atualizaStatus(1, { TP_STATUS: 'ENVIADO' } as any);

    expect(banco.status).toBe('ENVIADO');
    expect(banco.estoque).toBe(4);
    expect(banco.usosDoCupom).toBe(1);
  });
});
