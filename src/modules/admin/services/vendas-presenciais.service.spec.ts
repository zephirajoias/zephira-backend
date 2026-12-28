import { BadRequestException } from '@nestjs/common';
import { VendasPresenciaisService } from './vendas-presenciais.service';

function montar(
  opcoes: { estoque?: number; venda?: Record<string, any> | null } = {},
) {
  const estado = { estoque: opcoes.estoque ?? 5 };
  const vendaSalva = {
    CD_VENDA: 1,
    CD_VARIACAO: 10,
    BL_BAIXOU_ESTOQUE: 'S',
    QT_ITEM: 2,
    TP_SITUACAO: 'RECEBIDO',
    ...opcoes.venda,
  };

  const prisma: any = {
    vARIACOES_PRODUTO: {
      findUnique: jest.fn(async () => ({ CD_VARIACAO: 10 })),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (where.QT_ESTOQUE && estado.estoque < where.QT_ESTOQUE.gte) {
          return { count: 0 };
        }
        estado.estoque +=
          data.QT_ESTOQUE.increment ?? -data.QT_ESTOQUE.decrement;
        return { count: 1 };
      }),
    },
    vENDAS_PRESENCIAIS: {
      create: jest.fn(async ({ data }: any) => ({ CD_VENDA: 99, ...data })),
      findUnique: jest.fn(async () =>
        opcoes.venda === null ? null : vendaSalva,
      ),
      update: jest.fn(async ({ data }: any) => ({ ...vendaSalva, ...data })),
      delete: jest.fn(async () => ({})),
      createMany: jest.fn(async ({ data }: any) => ({ count: data.length })),
      deleteMany: jest.fn(async () => ({ count: 3 })),
    },
  };
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));

  return { service: new VendasPresenciaisService(prisma), prisma, estado };
}

const venda = (extra: Record<string, any> = {}): any => ({
  NM_PRODUTO: 'Colar',
  QT_ITEM: 2,
  VL_TOTAL: 120,
  DT_VENDA: '2026-12-20',
  ...extra,
});

describe('VendasPresenciaisService — estoque', () => {
  it('venda ligada ao catálogo baixa o estoque', async () => {
    const { service, estado, prisma } = montar({ estoque: 5 });

    const r = await service.criar(
      venda({ CD_VARIACAO: 10, BL_BAIXAR_ESTOQUE: 'S' }),
    );

    expect(estado.estoque).toBe(3);
    expect(r.BL_BAIXOU_ESTOQUE).toBe('S');
    expect(prisma.vENDAS_PRESENCIAIS.create).toHaveBeenCalledTimes(1);
  });

  it('sem estoque suficiente recusa e não grava a venda', async () => {
    const { service, estado, prisma } = montar({ estoque: 1 });

    await expect(
      service.criar(venda({ CD_VARIACAO: 10, BL_BAIXAR_ESTOQUE: 'S' })),
    ).rejects.toThrow(BadRequestException);

    expect(estado.estoque).toBe(1);
    expect(prisma.vENDAS_PRESENCIAIS.create).not.toHaveBeenCalled();
  });

  it('venda sem marcar "baixar estoque" não mexe no estoque', async () => {
    const { service, estado } = montar({ estoque: 5 });

    const r = await service.criar(venda({ CD_VARIACAO: 10 }));

    expect(estado.estoque).toBe(5);
    expect(r.BL_BAIXOU_ESTOQUE).toBe('N');
  });

  it('venda cancelada ou troca não baixa estoque', async () => {
    const { service } = montar();
    await expect(
      service.criar(
        venda({
          CD_VARIACAO: 10,
          BL_BAIXAR_ESTOQUE: 'S',
          TP_SITUACAO: 'CANCELADA',
        }),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('excluir devolve a peça ao estoque', async () => {
    const { service, estado } = montar({ estoque: 3 });

    await service.remover(1);

    expect(estado.estoque).toBe(5);
  });

  it('excluir venda que não baixou estoque não mexe nele', async () => {
    const { service, estado } = montar({
      estoque: 3,
      venda: { BL_BAIXOU_ESTOQUE: 'N' },
    });

    await service.remover(1);

    expect(estado.estoque).toBe(3);
  });

  it('cancelar devolve o estoque uma vez só e marca que já devolveu', async () => {
    const { service, estado, prisma } = montar({ estoque: 3 });

    await service.atualizar(1, { TP_SITUACAO: 'CANCELADA' });

    expect(estado.estoque).toBe(5);
    expect(prisma.vENDAS_PRESENCIAIS.update.mock.calls[0][0].data).toMatchObject(
      { TP_SITUACAO: 'CANCELADA', BL_BAIXOU_ESTOQUE: 'N' },
    );
  });

  it('venda cancelada com peça do catálogo não reabre', async () => {
    const { service, estado } = montar({
      estoque: 3,
      venda: { TP_SITUACAO: 'CANCELADA', BL_BAIXOU_ESTOQUE: 'N' },
    });

    await expect(
      service.atualizar(1, { TP_SITUACAO: 'RECEBIDO' }),
    ).rejects.toThrow(BadRequestException);
    expect(estado.estoque).toBe(3);
  });

  it('marcar como recebida uma venda pendente não mexe no estoque', async () => {
    const { service, estado } = montar({
      estoque: 3,
      venda: { TP_SITUACAO: 'PENDENTE' },
    });

    await service.atualizar(1, { TP_SITUACAO: 'RECEBIDO' });

    expect(estado.estoque).toBe(3);
  });
});

describe('VendasPresenciaisService — importação', () => {
  const linha = (n: number, extra: Record<string, any> = {}) => ({
    linha: n,
    id: n,
    data: '01/03/2025',
    produto: 'CONJ FOLHADO',
    cliente: 'Maria',
    valorTotal: 'R$ 26,90',
    status: 'Recebido',
    ...extra,
  });

  it('grava as linhas boas, devolve o motivo das ruins e marca como importação', async () => {
    const { service, prisma } = montar();

    const r = await service.importar({
      lote: 'imp-20261228-abcd',
      linhas: [linha(1), linha(2, { produto: '' }), linha(3, { valorTotal: 'x' })],
    });

    expect(r.recebidas).toBe(3);
    expect(r.inseridas).toBe(1);
    expect(r.erros).toEqual([
      { linha: 2, motivo: 'produto vazio' },
      { linha: 3, motivo: expect.stringContaining('inválido') },
    ]);
    const chamada = prisma.vENDAS_PRESENCIAIS.createMany.mock.calls[0][0];
    expect(chamada.skipDuplicates).toBe(true);
    expect(chamada.data[0]).toMatchObject({
      TP_ORIGEM: 'IMPORTACAO',
      DS_LOTE: 'imp-20261228-abcd',
      NM_PRODUTO: 'CONJ FOLHADO',
      VL_TOTAL: 26.9,
    });
  });

  it('linhas já importadas antes contam como "já importadas", não como erro', async () => {
    const { service, prisma } = montar();
    prisma.vENDAS_PRESENCIAIS.createMany.mockResolvedValue({ count: 1 });

    const r = await service.importar({
      lote: 'imp-20261228-abcd',
      linhas: [linha(1), linha(2)],
    });

    expect(r.inseridas).toBe(1);
    expect(r.jaImportadas).toBe(1);
    expect(r.erros).toEqual([]);
  });

  it('modo conferir não grava nada e diz quantas já existem', async () => {
    const { service, prisma } = montar();
    prisma.vENDAS_PRESENCIAIS.count = jest.fn(async () => 1);

    const r = await service.importar(
      { lote: 'imp-20261228-abcd', linhas: [linha(1), linha(2), linha(3, { produto: '' })] },
      true,
    );

    expect(r).toMatchObject({ recebidas: 3, inseridas: 1, jaImportadas: 1 });
    expect(r.erros).toHaveLength(1);
    expect(prisma.vENDAS_PRESENCIAIS.createMany).not.toHaveBeenCalled();
  });

  it('importar histórico nunca mexe no estoque', async () => {
    const { service, prisma } = montar();

    await service.importar({ lote: 'imp-20261228-abcd', linhas: [linha(1)] });

    expect(prisma.vARIACOES_PRODUTO.updateMany).not.toHaveBeenCalled();
  });

  it('desfazer remove só o que veio daquela importação e confere o nome do lote', async () => {
    const { service, prisma } = montar();

    await expect(
      service.desfazerImportacao('imp-20261228-abcd'),
    ).resolves.toEqual({ removidas: 3 });
    expect(prisma.vENDAS_PRESENCIAIS.deleteMany).toHaveBeenCalledWith({
      where: { DS_LOTE: 'imp-20261228-abcd', TP_ORIGEM: 'IMPORTACAO' },
    });
    await expect(service.desfazerImportacao("x'; --")).rejects.toThrow(
      BadRequestException,
    );
  });
});
