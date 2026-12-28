import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from 'src/prisma/services/prisma.service';
import { ProductsService } from './products.service';

describe('ProductsService', () => {
  let service: ProductsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [ProductsService, { provide: PrismaService, useValue: {} }],
    }).compile();

    service = module.get<ProductsService>(ProductsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});

describe('ProductsService — esgotado some da vitrine', () => {
  const estoqueExigido = { some: { QT_ESTOQUE: { gt: 0 } } };

  function montar() {
    const findMany = jest.fn(async () => []);
    const count = jest.fn(async () => 0);
    const prisma: any = {
      pRODUTOS: { findMany, count },
      cATEGORIA: {
        findFirst: jest.fn(async () => ({ CD_CATEGORIA: 1 })),
        findMany: jest.fn(async () => []),
      },
      $transaction: jest.fn(async (consultas: Promise<unknown>[]) =>
        Promise.all(consultas),
      ),
    };
    return { service: new ProductsService(prisma), findMany, count };
  }

  it('a listagem só traz peça com alguma variação em estoque', async () => {
    const { service, findMany, count } = montar();

    await service.listaProdutos(1, 20, 'colar', 'prata');

    const where = (findMany.mock.calls[0] as any)[0].where;
    expect(where.VARIACOES_PRODUTO).toEqual(estoqueExigido);
    expect(where.SN_ATIVO).toBe('S');
    // O total da paginação usa o mesmo filtro (senão sobra página vazia).
    expect((count.mock.calls[0] as any)[0].where.VARIACOES_PRODUTO).toEqual(
      estoqueExigido,
    );
  });

  it('a página de categoria também esconde o esgotado', async () => {
    const { service, findMany, count } = montar();

    await service.buscaCategoriaPorSlug('colares');

    expect((findMany.mock.calls[0] as any)[0].where.VARIACOES_PRODUTO).toEqual(
      estoqueExigido,
    );
    expect((count.mock.calls[0] as any)[0].where.VARIACOES_PRODUTO).toEqual(
      estoqueExigido,
    );
  });

  it('o link direto da peça esgotada continua abrindo (com o aviso na loja)', async () => {
    const findFirst = jest.fn(async () => ({ CD_PRODUTO: 1 }));
    const service = new ProductsService({ pRODUTOS: { findFirst } } as any);

    await expect(service.buscaProdutoPorSlug('colar-x')).resolves.toBeDefined();
    expect((findFirst.mock.calls[0] as any)[0].where).toEqual({
      DS_SLUG: 'colar-x',
      SN_ATIVO: 'S',
    });
  });
});
