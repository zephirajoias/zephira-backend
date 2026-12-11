import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { esquecerColunaCupom } from 'src/common/campos-pedido';
import { CheckoutDto } from '../dto/checkout.dto';
import { PedidosService } from './pedidos.service';

// Cada acesso ao "banco" cede a vez, pra duas compras se intercalarem como
// duas requisições de verdade.
const cederVez = () => new Promise<void>((resolve) => setImmediate(resolve));

const RETIRADA = {
  idServico: 0,
  transportadora: 'Retirada',
  servico: 'Retirada',
  preco: 0,
  prazoDias: 0,
};
const PAC = {
  idServico: 1,
  transportadora: 'Correios',
  servico: 'PAC',
  preco: 20,
  prazoDias: 7,
};

function montar(
  opcoes: { cupom?: Record<string, any> | null; pix?: number | null } = {},
) {
  const banco = {
    estoque: 5,
    // SN_ATIVO do produto ('S'/'N').
    ativo: 'S' as string | null,
    // false = migração do CD_PROMOCAO ainda não rodou.
    temColuna: true,
    pedidos: [] as any[],
    cupom: opcoes.cupom
      ? {
          CD_PROMOCAO: 9,
          DS_CODIGO: 'UNICO',
          TP_PROMOCAO: 'PERCENTUAL',
          VL_DESCONTO: 10,
          VL_PEDIDO_MINIMO: 0,
          DT_INICIO: new Date('2020-01-01'),
          DT_FIM: null,
          QT_USOS_ATUAL: 0,
          QT_LIMITE_USO: 1,
          SN_ATIVO: 1,
          ...opcoes.cupom,
        }
      : null,
  };

  const prisma: any = {
    $queryRaw: jest.fn(async () => (banco.temColuna ? [{ existe: 1 }] : [])),
    cONFIGURACOES_LOJA: {
      findUnique: jest.fn(async () => ({
        VL_DESCONTO_PIX_PERCENTUAL: opcoes.pix ?? null,
      })),
    },
    eNDERECO: {
      findUnique: jest.fn(async ({ where }: any) => {
        await cederVez();
        // Endereço 1 é do cliente 1, endereço 2 é do cliente 2.
        return {
          CD_ENDERECO: where.CD_ENDERECO,
          CD_USUARIO: where.CD_ENDERECO,
          NR_CEP: '40000-000',
          NM_LOGRADOURO: 'Rua A',
          NR_NUMERO: '1',
          DS_COMPLEMENTO: null,
          NM_BAIRRO: 'Centro',
          NM_CIDADE: 'Salvador',
          DS_UF: 'BA',
          DS_DOCUMENTO: null,
        };
      }),
    },
    uSUARIO: {
      findUnique: jest.fn(async ({ where }: any) => ({
        CD_USUARIO: where.CD_USUARIO,
        NM_USUARIO: 'Cliente',
      })),
    },
    pEDIDOS: {
      findMany: jest.fn(async ({ where }: any) =>
        banco.pedidos
          .filter(
            (p) =>
              p.CD_USUARIO === where.CD_USUARIO &&
              p.TP_STATUS === where.TP_STATUS,
          )
          .map((p) => ({ CD_PEDIDO: p.CD_PEDIDO })),
      ),
      findUnique: jest.fn(async ({ where, select }: any) => {
        if (select?.CD_PROMOCAO && !banco.temColuna) {
          throw new Error('The column PEDIDOS.CD_PROMOCAO does not exist');
        }
        const pedido = banco.pedidos.find(
          (p) => p.CD_PEDIDO === where.CD_PEDIDO,
        );
        return pedido ? { CD_PROMOCAO: pedido.CD_PROMOCAO ?? null } : null;
      }),
      create: jest.fn(async ({ data, select }: any) => {
        await cederVez();
        if (!select || select.CD_PROMOCAO) {
          throw new Error('create em PEDIDOS sem select seguro');
        }
        if ('CD_PROMOCAO' in data && !banco.temColuna) {
          throw new Error('The column PEDIDOS.CD_PROMOCAO does not exist');
        }
        const pedido = {
          ...data,
          CD_PEDIDO: banco.pedidos.length + 1,
          ITENS_PEDIDO: data.ITENS_PEDIDO.createMany.data,
        };
        banco.pedidos.push(pedido);
        return pedido;
      }),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async ({ where, data }: any) => {
        await cederVez();
        const pedido = banco.pedidos.find(
          (p) => p.CD_PEDIDO === where.CD_PEDIDO,
        );
        if (!pedido || pedido.TP_STATUS !== where.TP_STATUS) {
          return { count: 0 };
        }
        pedido.TP_STATUS = data.TP_STATUS;
        return { count: 1 };
      }),
    },
    iTENS_PEDIDO: {
      findMany: jest.fn(async ({ where }: any) =>
        banco.pedidos
          .find((p) => p.CD_PEDIDO === where.CD_PEDIDO)
          .ITENS_PEDIDO.map((i: any) => ({
            CD_VARIACAO: i.CD_VARIACAO,
            QT_ITEM: i.QT_ITEM,
          })),
      ),
    },
    vARIACOES_PRODUTO: {
      findMany: jest.fn(async () => {
        await cederVez();
        return [
          {
            CD_VARIACAO: 1,
            CD_SKU: 'SKU-1',
            QT_ESTOQUE: banco.estoque,
            PRODUTOS: {
              NM_PRODUTO: 'Brinco',
              VL_PRECO: 100,
              VL_PRECO_PROMOCIONAL: null,
              SN_ATIVO: banco.ativo,
            },
          },
        ];
      }),
      // UPDATE ... WHERE: confere (estoque e produto ativo) e grava junto.
      updateMany: jest.fn(async ({ where, data }: any) => {
        await cederVez();
        if (where.CD_VARIACAO !== 1) return { count: 0 };
        if (where.PRODUTOS && banco.ativo !== where.PRODUTOS.SN_ATIVO) {
          return { count: 0 };
        }
        if (where.QT_ESTOQUE && banco.estoque < where.QT_ESTOQUE.gte) {
          return { count: 0 };
        }
        banco.estoque +=
          data.QT_ESTOQUE.increment ?? -data.QT_ESTOQUE.decrement;
        return { count: 1 };
      }),
    },
    pROMOCOES: {
      findUnique: jest.fn(async ({ where }: any) => {
        await cederVez();
        return banco.cupom && banco.cupom.DS_CODIGO === where.DS_CODIGO
          ? { ...banco.cupom }
          : null;
      }),
      // Faz o que o banco faz num UPDATE ... WHERE: confere a condição e
      // grava no mesmo passo, sem ninguém entrar no meio.
      updateMany: jest.fn(async ({ where, data }: any) => {
        await cederVez();
        const cupom = banco.cupom;
        if (!cupom || cupom.CD_PROMOCAO !== where.CD_PROMOCAO) {
          return { count: 0 };
        }
        if ('SN_ATIVO' in where && cupom.SN_ATIVO !== where.SN_ATIVO) {
          return { count: 0 };
        }
        if ('QT_USOS_ATUAL' in where) {
          const filtro = where.QT_USOS_ATUAL;
          if (filtro === null) {
            if (cupom.QT_USOS_ATUAL !== null) return { count: 0 };
          } else if (cupom.QT_USOS_ATUAL === null) {
            return { count: 0 };
          } else if ('lt' in filtro && !(cupom.QT_USOS_ATUAL < filtro.lt)) {
            return { count: 0 };
          } else if ('gt' in filtro && !(cupom.QT_USOS_ATUAL > filtro.gt)) {
            return { count: 0 };
          }
        }
        cupom.QT_USOS_ATUAL =
          typeof data.QT_USOS_ATUAL === 'number'
            ? data.QT_USOS_ATUAL
            : cupom.QT_USOS_ATUAL +
              (data.QT_USOS_ATUAL.increment ?? -data.QT_USOS_ATUAL.decrement);
        return { count: 1 };
      }),
    },
  };

  // Transação de mentira com rollback: se a função lançar, desfaz só o que
  // ESTA transação mudou (por diferença, pra não apagar o que outra
  // transação intercalada gravou).
  prisma.$transaction = jest.fn(async (fn: any) => {
    const desfazer: (() => void)[] = [];
    const tx = {
      ...prisma,
      vARIACOES_PRODUTO: {
        ...prisma.vARIACOES_PRODUTO,
        updateMany: async (args: any) => {
          const antes = banco.estoque;
          const r = await prisma.vARIACOES_PRODUTO.updateMany(args);
          const diferenca = banco.estoque - antes;
          desfazer.push(() => (banco.estoque -= diferenca));
          return r;
        },
      },
      pROMOCOES: {
        ...prisma.pROMOCOES,
        updateMany: async (args: any) => {
          const r = await prisma.pROMOCOES.updateMany(args);
          const passo =
            args.data.QT_USOS_ATUAL?.increment ??
            -(args.data.QT_USOS_ATUAL?.decrement ?? 0);
          if (r.count && passo) {
            desfazer.push(() => (banco.cupom!.QT_USOS_ATUAL -= passo));
          }
          return r;
        },
      },
      pEDIDOS: {
        ...prisma.pEDIDOS,
        create: async (args: any) => {
          const pedido = await prisma.pEDIDOS.create(args);
          desfazer.push(() =>
            banco.pedidos.splice(banco.pedidos.indexOf(pedido), 1),
          );
          return pedido;
        },
      },
    };
    try {
      return await fn(tx);
    } catch (erro) {
      desfazer.reverse().forEach((f) => f());
      throw erro;
    }
  });

  const superFrete = {
    calcularFrete: jest.fn(async () => [PAC, RETIRADA]),
    reservarEnvio: jest.fn(async () => null),
  };
  const pagamento = {
    criarPreferencia: jest.fn(async () => ({ checkoutUrl: 'http://mp' })),
  };
  const email = { avisarPedido: jest.fn() };

  const service = new PedidosService(
    prisma,
    pagamento as any,
    superFrete as any,
    email as any,
  );

  return { service, banco, prisma, superFrete, pagamento };
}

const pedidoDe = (cliente: number, extra: Record<string, any> = {}): any => ({
  CD_ENDERECO: cliente,
  itens: [{ CD_VARIACAO: 1, QT_ITEM: 1 }],
  CD_SERVICO_FRETE: 1,
  ...extra,
});

beforeEach(() => esquecerColunaCupom());

describe('PedidosService.checkout — frete calculado só no servidor', () => {
  it('recusa checkout sem CD_SERVICO_FRETE e com VL_FRETE zero (ataque)', async () => {
    const { service, banco } = montar();

    await expect(
      service.checkout(
        1,
        pedidoDe(1, { CD_SERVICO_FRETE: undefined, VL_FRETE: 0 }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(banco.pedidos).toHaveLength(0);
    expect(banco.estoque).toBe(5);
  });

  it('o DTO exige CD_SERVICO_FRETE e descarta VL_FRETE', async () => {
    const semServico = plainToInstance(CheckoutDto, {
      CD_ENDERECO: 1,
      itens: [{ CD_VARIACAO: 1, QT_ITEM: 1 }],
      VL_FRETE: 0,
    });
    const erros = await validate(semServico, { whitelist: true });
    expect(erros.map((e) => e.property)).toContain('CD_SERVICO_FRETE');
    expect((semServico as any).VL_FRETE).toBeUndefined();

    const negativo = plainToInstance(CheckoutDto, {
      CD_ENDERECO: 1,
      itens: [{ CD_VARIACAO: 1, QT_ITEM: 1 }],
      CD_SERVICO_FRETE: -1,
    });
    expect((await validate(negativo)).map((e) => e.property)).toContain(
      'CD_SERVICO_FRETE',
    );
  });

  it('ignora VL_FRETE do corpo e cobra o frete que o servidor calculou', async () => {
    const { service, banco, superFrete } = montar();

    await service.checkout(1, pedidoDe(1, { VL_FRETE: 0 }));

    expect(superFrete.calcularFrete).toHaveBeenCalledWith('40000-000', 100);
    expect(banco.pedidos[0].VL_FRETE).toBe(20);
    expect(banco.pedidos[0].VL_SUBTOTAL).toBe(100);
    expect(banco.pedidos[0].VL_TOTAL).toBe(120);
  });

  it('recusa serviço que não está entre as opções daquele endereço', async () => {
    const { service, banco } = montar();

    await expect(
      service.checkout(1, pedidoDe(1, { CD_SERVICO_FRETE: 99 })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(banco.pedidos).toHaveLength(0);
  });

  it('SuperFrete fora do ar: entrega é recusada, nunca passa com frete zero', async () => {
    const { service, banco, superFrete } = montar();
    superFrete.calcularFrete.mockResolvedValue([RETIRADA]);

    await expect(service.checkout(1, pedidoDe(1))).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(banco.pedidos).toHaveLength(0);
    expect(banco.estoque).toBe(5);
  });

  it('SuperFrete fora do ar: a retirada continua funcionando', async () => {
    const { service, banco, superFrete } = montar();
    superFrete.calcularFrete.mockResolvedValue([RETIRADA]);

    await service.checkout(1, pedidoDe(1, { CD_SERVICO_FRETE: 0 }));

    expect(banco.pedidos[0].VL_FRETE).toBe(0);
    expect(banco.pedidos[0].VL_TOTAL).toBe(100);
    expect(banco.pedidos[0].DS_SNAPSHOT_ENDERECO.DS_METODO_ENVIO).toBe(
      'RETIRADA',
    );
    expect(superFrete.reservarEnvio).not.toHaveBeenCalled();
  });

  it('recusa opção de frete com preço ilegível', async () => {
    const { service, banco, superFrete } = montar();
    superFrete.calcularFrete.mockResolvedValue([
      { ...PAC, preco: NaN },
      RETIRADA,
    ]);

    await expect(service.checkout(1, pedidoDe(1))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(banco.pedidos).toHaveLength(0);
  });

  it('frete grátis só vale quando o servidor devolve preço zero', async () => {
    const { service, banco, superFrete } = montar();
    superFrete.calcularFrete.mockResolvedValue([
      { ...PAC, preco: 0 },
      RETIRADA,
    ]);

    await service.checkout(1, pedidoDe(1));

    expect(banco.pedidos[0].VL_FRETE).toBe(0);
    expect(banco.pedidos[0].VL_TOTAL).toBe(100);
  });
});

describe('PedidosService.checkout — cupom dentro da transação', () => {
  it('duas compras simultâneas com cupom de uso único: só uma vira pedido', async () => {
    const { service, banco, prisma } = montar({ cupom: {} });

    const resultados = await Promise.allSettled([
      service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' })),
      service.checkout(2, pedidoDe(2, { DS_CODIGO_PROMOCIONAL: 'UNICO' })),
    ]);

    const aprovados = resultados.filter((r) => r.status === 'fulfilled');
    const recusados = resultados.filter((r) => r.status === 'rejected');

    expect(aprovados).toHaveLength(1);
    expect(recusados).toHaveLength(1);
    expect(recusados[0].reason).toBeInstanceOf(BadRequestException);
    expect(recusados[0].reason.message).toMatch(/limite de uso/);

    expect(banco.pedidos).toHaveLength(1);
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(1);
    // A compra recusada não baixou estoque: só 1 peça saiu.
    expect(banco.estoque).toBe(4);
    expect(prisma.vARIACOES_PRODUTO.updateMany).toHaveBeenCalledTimes(1);
    // As duas passaram na conferência de fora da transação: quem barrou foi
    // o updateMany condicional.
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it('aplica o desconto calculado no servidor e conta o uso', async () => {
    const { service, banco } = montar({ cupom: { QT_LIMITE_USO: 3 } });

    await service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' }));

    expect(banco.pedidos[0].VL_DESCONTO).toBe(10);
    expect(banco.pedidos[0].VL_TOTAL).toBe(110);
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(1);
  });

  it('limite nulo é sem limite', async () => {
    const { service, banco } = montar({
      cupom: { QT_LIMITE_USO: null, QT_USOS_ATUAL: 500 },
    });

    await service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' }));

    expect(banco.pedidos).toHaveLength(1);
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(501);
  });

  it('contador nulo conta como zero e respeita o limite', async () => {
    const { service, banco } = montar({ cupom: { QT_USOS_ATUAL: null } });

    await service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' }));
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(1);

    await expect(
      service.checkout(2, pedidoDe(2, { DS_CODIGO_PROMOCIONAL: 'UNICO' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(banco.pedidos).toHaveLength(1);
  });

  it('cupom desativado entre a conferência e a transação aborta tudo', async () => {
    const { service, banco, prisma } = montar({ cupom: {} });
    const lerCupom = prisma.pROMOCOES.findUnique.getMockImplementation();
    let leituras = 0;
    prisma.pROMOCOES.findUnique.mockImplementation(async (args: any) => {
      leituras += 1;
      // Depois da primeira leitura (fora da transação), o admin desativa.
      if (leituras === 2) banco.cupom!.SN_ATIVO = 0;
      return lerCupom(args);
    });

    await expect(
      service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' })),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(banco.pedidos).toHaveLength(0);
    expect(banco.estoque).toBe(5);
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(0);
    expect(prisma.vARIACOES_PRODUTO.updateMany).not.toHaveBeenCalled();
  });

  it('pedido mínimo é conferido com o subtotal do servidor', async () => {
    const { service, banco } = montar({ cupom: { VL_PEDIDO_MINIMO: 150 } });

    await expect(
      service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(banco.pedidos).toHaveLength(0);
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(0);
  });

  it('cupom de frete grátis zera o frete, mas não o preço das peças', async () => {
    const { service, banco } = montar({
      cupom: { TP_PROMOCAO: 'FRETE_GRATIS', VL_DESCONTO: null },
    });

    await service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' }));

    expect(banco.pedidos[0].VL_FRETE).toBe(0);
    expect(banco.pedidos[0].VL_DESCONTO).toBe(0);
    expect(banco.pedidos[0].VL_TOTAL).toBe(100);
  });

  it('o preview do carrinho não conta uso', async () => {
    const { service, banco } = montar({ cupom: {} });

    const preview = await service.previewCupom('UNICO', 100);

    expect(preview).toEqual({
      desconto: 10,
      freteGratis: false,
      tipo: 'PERCENTUAL',
    });
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(0);
  });
});

describe('PedidosService.checkout — produto inativo não é vendido', () => {
  it('recusa produto desativado mesmo com o CD_VARIACAO mandado direto', async () => {
    const { service, banco, prisma } = montar();
    banco.ativo = 'N';

    await expect(service.checkout(1, pedidoDe(1))).rejects.toThrow(
      /não está mais disponível/,
    );

    expect(banco.pedidos).toHaveLength(0);
    expect(banco.estoque).toBe(5);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('SN_ATIVO nulo também não vende (a loja só mostra o que está "S")', async () => {
    const { service, banco } = montar();
    banco.ativo = null;

    await expect(service.checkout(1, pedidoDe(1))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(banco.pedidos).toHaveLength(0);
  });

  it('produto desativado entre a leitura e a transação: nada é gravado e o cupom não é gasto', async () => {
    const { service, banco, prisma } = montar({ cupom: {} });
    const lerVariacoes =
      prisma.vARIACOES_PRODUTO.findMany.getMockImplementation();
    prisma.vARIACOES_PRODUTO.findMany.mockImplementation(async (args: any) => {
      const lido = await lerVariacoes(args);
      // O admin desativa logo depois de o checkout ler o produto.
      banco.ativo = 'N';
      return lido;
    });

    await expect(
      service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' })),
    ).rejects.toThrow(/indisponível ou sem estoque/);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(banco.pedidos).toHaveLength(0);
    expect(banco.estoque).toBe(5);
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(0);
  });

  it('última peça vendida entre a leitura e a transação: recusa sem deixar estoque negativo', async () => {
    const { service, banco, prisma } = montar();
    const lerVariacoes =
      prisma.vARIACOES_PRODUTO.findMany.getMockImplementation();
    prisma.vARIACOES_PRODUTO.findMany.mockImplementation(async (args: any) => {
      const lido = await lerVariacoes(args);
      banco.estoque = 0;
      return lido;
    });

    await expect(service.checkout(1, pedidoDe(1))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(banco.estoque).toBe(0);
    expect(banco.pedidos).toHaveLength(0);
  });

  it('variação que não existe é recusada', async () => {
    const { service, banco, prisma } = montar();
    prisma.vARIACOES_PRODUTO.findMany.mockResolvedValue([]);

    await expect(
      service.checkout(
        1,
        pedidoDe(1, { itens: [{ CD_VARIACAO: 999, QT_ITEM: 1 }] }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(banco.pedidos).toHaveLength(0);
  });
});

describe('PedidosService.checkout — total mínimo do pedido', () => {
  it('cupom de 100% com retirada (total zero) é recusado com mensagem clara, sem gastar o cupom', async () => {
    const { service, banco } = montar({ cupom: { VL_DESCONTO: 100 } });

    await expect(
      service.checkout(
        1,
        pedidoDe(1, { CD_SERVICO_FRETE: 0, DS_CODIGO_PROMOCIONAL: 'UNICO' }),
      ),
    ).rejects.toThrow(/abaixo do mínimo de R\$ 1,00/);

    expect(banco.pedidos).toHaveLength(0);
    expect(banco.estoque).toBe(5);
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(0);
  });

  it('valor fixo maior que a compra nunca gera total negativo: o desconto para no subtotal e o pedido é recusado', async () => {
    const { service, banco } = montar({
      cupom: { TP_PROMOCAO: 'VALOR_FIXO', VL_DESCONTO: 500 },
    });

    await expect(
      service.checkout(
        1,
        pedidoDe(1, { CD_SERVICO_FRETE: 0, DS_CODIGO_PROMOCIONAL: 'UNICO' }),
      ),
    ).rejects.toThrow(/abaixo do mínimo/);
    expect(banco.pedidos).toHaveLength(0);

    await expect(service.previewCupom('UNICO', 100)).resolves.toMatchObject({
      desconto: 100,
    });
  });

  it('total abaixo do mínimo (R$ 0,50) também é recusado', async () => {
    const { service, banco } = montar({ cupom: { VL_DESCONTO: 99.5 } });

    await expect(
      service.checkout(
        1,
        pedidoDe(1, { CD_SERVICO_FRETE: 0, DS_CODIGO_PROMOCIONAL: 'UNICO' }),
      ),
    ).rejects.toThrow(/abaixo do mínimo/);
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(0);
  });

  it('cupom maior que a compra com entrega passa: o cliente paga o frete', async () => {
    const { service, banco } = montar({
      cupom: { TP_PROMOCAO: 'VALOR_FIXO', VL_DESCONTO: 500 },
    });

    await service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' }));

    expect(banco.pedidos[0].VL_DESCONTO).toBe(100);
    expect(banco.pedidos[0].VL_FRETE).toBe(20);
    expect(banco.pedidos[0].VL_TOTAL).toBe(20);
  });

  it('cupom que vira 100% entre a conferência e a transação: tudo é desfeito', async () => {
    const { service, banco, prisma } = montar({ cupom: {} });
    const lerCupom = prisma.pROMOCOES.findUnique.getMockImplementation();
    let leituras = 0;
    prisma.pROMOCOES.findUnique.mockImplementation(async (args: any) => {
      leituras += 1;
      // Depois da conferência de fora, o admin troca o cupom pra 100%.
      if (leituras === 2) banco.cupom!.VL_DESCONTO = 100;
      return lerCupom(args);
    });

    await expect(
      service.checkout(
        1,
        pedidoDe(1, { CD_SERVICO_FRETE: 0, DS_CODIGO_PROMOCIONAL: 'UNICO' }),
      ),
    ).rejects.toThrow(/abaixo do mínimo/);

    expect(banco.pedidos).toHaveLength(0);
    expect(banco.estoque).toBe(5);
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(0);
  });
});

describe('PedidosService.checkout — cupom gravado no pedido e devolvido no cancelamento', () => {
  it('grava CD_PROMOCAO no pedido, com select que não pede a coluna nova', async () => {
    const { service, banco, prisma } = montar({ cupom: { QT_LIMITE_USO: 3 } });

    await service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' }));

    expect(banco.pedidos[0].CD_PROMOCAO).toBe(9);
    const { select } = prisma.pEDIDOS.create.mock.calls[0][0];
    expect(select.CD_PROMOCAO).toBeUndefined();
    expect(select.VL_TOTAL).toBe(true);
    expect(select.ITENS_PEDIDO).toBe(true);
  });

  it('pedido sem cupom não manda CD_PROMOCAO nem consulta a coluna', async () => {
    const { service, banco, prisma } = montar();

    await service.checkout(1, pedidoDe(1));

    expect('CD_PROMOCAO' in banco.pedidos[0]).toBe(false);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('migração pendente: o pedido com cupom sai normalmente, só sem guardar o cupom', async () => {
    const { service, banco } = montar({ cupom: { QT_LIMITE_USO: 3 } });
    banco.temColuna = false;

    await service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' }));

    expect(banco.pedidos).toHaveLength(1);
    expect('CD_PROMOCAO' in banco.pedidos[0]).toBe(false);
    expect(banco.pedidos[0].VL_DESCONTO).toBe(10);
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(1);
  });

  it('quem desiste e finaliza de novo com cupom de uso único consegue: o pendente anterior devolve o uso', async () => {
    const { service, banco } = montar({ cupom: {} });

    await service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' }));
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(1);

    await service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' }));

    expect(banco.pedidos.map((p) => p.TP_STATUS)).toEqual([
      'CANCELADO',
      'PENDENTE',
    ]);
    // Um uso só, e uma peça só fora do estoque.
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(1);
    expect(banco.estoque).toBe(4);
  });

  it('migração pendente: cancelar o pendente anterior devolve o estoque e não quebra', async () => {
    const { service, banco } = montar({ cupom: { QT_LIMITE_USO: 5 } });
    banco.temColuna = false;

    await service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' }));
    await service.checkout(1, pedidoDe(1, { DS_CODIGO_PROMOCIONAL: 'UNICO' }));

    expect(banco.pedidos.map((p) => p.TP_STATUS)).toEqual([
      'CANCELADO',
      'PENDENTE',
    ]);
    expect(banco.estoque).toBe(4);
    // Sem a coluna não há como saber qual cupom devolver: o uso fica gasto,
    // como era antes.
    expect(banco.cupom!.QT_USOS_ATUAL).toBe(2);
  });
});

describe('PedidosService.checkout — desconto do Pix de verdade', () => {
  it('Pix: o desconto sai das peças, o frete não, e o pagamento fica só no Pix', async () => {
    const { service, banco, pagamento } = montar({ pix: 10 });

    await service.checkout(1, pedidoDe(1, { TP_METODO_PAGAMENTO: 'PIX' }));

    // 100 de peças - 10% = 90, mais 20 de frete.
    expect(banco.pedidos[0].VL_DESCONTO).toBe(10);
    expect(banco.pedidos[0].VL_TOTAL).toBe(110);
    expect(banco.pedidos[0].TP_METODO_PAGAMENTO).toBe('PIX');
    expect(pagamento.criarPreferencia).toHaveBeenCalledWith(
      expect.anything(),
      { somentePix: true },
    );
  });

  it('cartão paga o preço cheio e não restringe o pagamento', async () => {
    const { service, banco, pagamento } = montar({ pix: 10 });

    await service.checkout(1, pedidoDe(1, { TP_METODO_PAGAMENTO: 'CARTAO' }));

    expect(banco.pedidos[0].VL_DESCONTO).toBe(0);
    expect(banco.pedidos[0].VL_TOTAL).toBe(120);
    expect(pagamento.criarPreferencia).toHaveBeenCalledWith(
      expect.anything(),
      { somentePix: false },
    );
  });

  it('sem escolher o método, nada de desconto', async () => {
    const { service, banco } = montar({ pix: 10 });

    await service.checkout(1, pedidoDe(1));

    expect(banco.pedidos[0].VL_TOTAL).toBe(120);
  });

  it('o desconto vem da configuração da loja: sem percentual, pedir Pix não dá desconto', async () => {
    const { service, banco, pagamento } = montar({ pix: null });

    await service.checkout(1, pedidoDe(1, { TP_METODO_PAGAMENTO: 'PIX' }));

    expect(banco.pedidos[0].VL_TOTAL).toBe(120);
    expect(banco.pedidos[0].TP_METODO_PAGAMENTO).toBeUndefined();
    expect(pagamento.criarPreferencia).toHaveBeenCalledWith(
      expect.anything(),
      { somentePix: false },
    );
  });

  it('com cupom: o Pix desconta sobre o que sobrou depois do cupom', async () => {
    const { service, banco } = montar({ pix: 10, cupom: { QT_LIMITE_USO: 3 } });

    await service.checkout(
      1,
      pedidoDe(1, {
        TP_METODO_PAGAMENTO: 'PIX',
        DS_CODIGO_PROMOCIONAL: 'UNICO',
      }),
    );

    // cupom 10 -> 90; Pix 10% de 90 = 9; desconto 19; total 81 + 20 de frete.
    expect(banco.pedidos[0].VL_DESCONTO).toBe(19);
    expect(banco.pedidos[0].VL_TOTAL).toBe(101);
  });

  it('retirada com Pix: sem frete, só as peças com desconto', async () => {
    const { service, banco } = montar({ pix: 10 });

    await service.checkout(
      1,
      pedidoDe(1, { TP_METODO_PAGAMENTO: 'PIX', CD_SERVICO_FRETE: 0 }),
    );

    expect(banco.pedidos[0].VL_TOTAL).toBe(90);
  });

  it('o DTO só aceita PIX ou CARTAO', async () => {
    const dto = plainToInstance(CheckoutDto, {
      ...pedidoDe(1),
      TP_METODO_PAGAMENTO: 'BOLETO',
    });
    const erros = await validate(dto);
    expect(erros.some((e) => e.property === 'TP_METODO_PAGAMENTO')).toBe(true);
  });
});
