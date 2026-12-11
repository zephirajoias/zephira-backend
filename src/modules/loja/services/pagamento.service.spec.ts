import { Logger } from '@nestjs/common';
import { Preference } from 'mercadopago';
import { esquecerColunaCupom } from 'src/common/campos-pedido';
import { PagamentoController } from '../controllers/pagamento.controller';
import { itensDaPreferencia, PagamentoService } from './pagamento.service';

const mockGet = jest.fn();
jest.mock('mercadopago', () => ({
  MercadoPagoConfig: jest.fn(),
  Preference: jest.fn(),
  Payment: jest.fn().mockImplementation(() => ({
    get: (...args: unknown[]) => mockGet(...args),
  })),
}));

// Cada acesso ao "banco" cede a vez, pra dois avisos se intercalarem como
// duas requisições de verdade.
const cederVez = () => new Promise<void>((resolve) => setImmediate(resolve));

function montar(pedido: Record<string, any> = {}) {
  const banco = {
    pedido: {
      CD_PEDIDO: 7,
      TP_STATUS: 'PENDENTE' as string | null,
      VL_TOTAL: 120,
      CD_PROMOCAO: 9 as number | null,
      TP_METODO_PAGAMENTO: null as string | null,
      ...pedido,
    },
    estoque: 4,
    usosDoCupom: 1,
    foraDoAr: false,
  };

  const cair = () => {
    if (banco.foraDoAr) throw new Error("Can't reach database server");
  };

  const prisma: any = {
    $queryRaw: jest.fn(async () => [{ existe: 1 }]),
    pEDIDOS: {
      findUnique: jest.fn(async ({ where }: any) => {
        await cederVez();
        cair();
        return where.CD_PEDIDO === banco.pedido.CD_PEDIDO
          ? { ...banco.pedido }
          : null;
      }),
      // UPDATE ... WHERE: confere e grava no mesmo passo.
      updateMany: jest.fn(async ({ where, data }: any) => {
        await cederVez();
        cair();
        if (banco.pedido.TP_STATUS !== where.TP_STATUS) return { count: 0 };
        banco.pedido.TP_STATUS = data.TP_STATUS;
        if (data.TP_METODO_PAGAMENTO) {
          banco.pedido.TP_METODO_PAGAMENTO = data.TP_METODO_PAGAMENTO;
        }
        return { count: 1 };
      }),
    },
    iTENS_PEDIDO: {
      findMany: jest.fn(async () => [{ CD_VARIACAO: 1, QT_ITEM: 1 }]),
    },
    vARIACOES_PRODUTO: {
      updateMany: jest.fn(async ({ data }: any) => {
        await cederVez();
        banco.estoque +=
          data.QT_ESTOQUE.increment ?? -data.QT_ESTOQUE.decrement;
        return { count: 1 };
      }),
    },
    pROMOCOES: {
      updateMany: jest.fn(async ({ where, data }: any) => {
        await cederVez();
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

  const email = { avisarPedido: jest.fn() };
  const service = new PagamentoService(prisma, email as any);
  return { service, banco, prisma, email };
}

const pagamento = (status: string, extra: Record<string, any> = {}) => ({
  status,
  external_reference: '7',
  transaction_amount: 120,
  currency_id: 'BRL',
  payment_type_id: 'credit_card',
  ...extra,
});

describe('PagamentoService.processarWebhook', () => {
  let erro: jest.SpyInstance;

  beforeEach(() => {
    process.env.MERCADO_PAGO_ACCESS_TOKEN = 'token-de-teste';
    esquecerColunaCupom();
    mockGet.mockReset();
    erro = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('aprovado com valor certo marca PAGO e avisa o cliente', async () => {
    const { service, banco, email } = montar();
    mockGet.mockResolvedValue(pagamento('approved'));

    await expect(service.processarWebhook('1')).resolves.toBe('atualizado');

    expect(banco.pedido.TP_STATUS).toBe('PAGO');
    expect(banco.estoque).toBe(4);
    expect(banco.usosDoCupom).toBe(1);
    expect(email.avisarPedido).toHaveBeenCalledTimes(1);
  });

  it('o mesmo aviso repetido não faz nada da segunda vez', async () => {
    const { service, banco, email, prisma } = montar();
    mockGet.mockResolvedValue(pagamento('approved'));

    await service.processarWebhook('1');
    await expect(service.processarWebhook('1')).resolves.toBe('ja-processado');

    expect(banco.pedido.TP_STATUS).toBe('PAGO');
    expect(prisma.pEDIDOS.updateMany).toHaveBeenCalledTimes(1);
    expect(email.avisarPedido).toHaveBeenCalledTimes(1);
  });

  it('dois avisos de aprovado ao mesmo tempo: um grava, o outro só confirma', async () => {
    const { service, banco, email } = montar();
    mockGet.mockResolvedValue(pagamento('approved'));

    const resultados = await Promise.all([
      service.processarWebhook('1'),
      service.processarWebhook('1'),
    ]);

    expect([...resultados].sort()).toEqual(['atualizado', 'ja-processado']);
    expect(banco.pedido.TP_STATUS).toBe('PAGO');
    expect(email.avisarPedido).toHaveBeenCalledTimes(1);
  });

  it('dois avisos de recusado ao mesmo tempo devolvem estoque e cupom uma vez só', async () => {
    const { service, banco } = montar();
    mockGet.mockResolvedValue(pagamento('rejected'));

    const resultados = await Promise.all([
      service.processarWebhook('1'),
      service.processarWebhook('1'),
    ]);

    expect([...resultados].sort()).toEqual(['atualizado', 'ja-processado']);
    expect(banco.pedido.TP_STATUS).toBe('CANCELADO');
    expect(banco.estoque).toBe(5);
    expect(banco.usosDoCupom).toBe(0);
  });

  it.each([
    ['PAGO', 'rejected'],
    ['PAGO', 'cancelled'],
    ['PAGO', 'pending'],
    ['ENVIADO', 'rejected'],
    ['ENVIADO', 'approved'],
    ['ENTREGUE', 'approved'],
    ['DEVOLVIDO', 'approved'],
    ['CANCELADO', 'pending'],
    ['CANCELADO', 'in_process'],
  ])(
    'aviso fora de ordem não mexe no pedido (%s recebe %s)',
    async (statusDoPedido, statusMp) => {
      const { service, banco, prisma, email } = montar({
        TP_STATUS: statusDoPedido,
      });
      mockGet.mockResolvedValue(pagamento(statusMp));

      await expect(service.processarWebhook('1')).resolves.toMatch(
        /ignorado|ja-processado/,
      );

      expect(banco.pedido.TP_STATUS).toBe(statusDoPedido);
      expect(banco.estoque).toBe(4);
      expect(banco.usosDoCupom).toBe(1);
      expect(prisma.pEDIDOS.updateMany).not.toHaveBeenCalled();
      expect(email.avisarPedido).not.toHaveBeenCalled();
    },
  );

  it('aprovado com valor menor que o total: registra a divergência e NÃO marca pago', async () => {
    const { service, banco, email } = montar();
    mockGet.mockResolvedValue(
      pagamento('approved', { transaction_amount: 100 }),
    );

    await expect(service.processarWebhook('1')).resolves.toBe('divergencia');

    expect(banco.pedido.TP_STATUS).toBe('PENDENTE');
    expect(email.avisarPedido).not.toHaveBeenCalled();
    expect(erro).toHaveBeenCalledWith(expect.stringContaining('DIVERGÊNCIA'));
    expect(erro).toHaveBeenCalledWith(expect.stringContaining('100.00'));
    expect(erro).toHaveBeenCalledWith(expect.stringContaining('120.00'));
  });

  it('aprovado em outra moeda não marca pago', async () => {
    const { service, banco } = montar();
    mockGet.mockResolvedValue(pagamento('approved', { currency_id: 'ARS' }));

    await expect(service.processarWebhook('1')).resolves.toBe('divergencia');
    expect(banco.pedido.TP_STATUS).toBe('PENDENTE');
  });

  it('um centavo a menos já é divergência; valor igual ou maior passa', async () => {
    const menos = montar();
    mockGet.mockResolvedValue(
      pagamento('approved', { transaction_amount: 119.99 }),
    );
    await expect(menos.service.processarWebhook('1')).resolves.toBe(
      'divergencia',
    );

    const mais = montar();
    mockGet.mockResolvedValue(
      pagamento('approved', { transaction_amount: 125 }),
    );
    await expect(mais.service.processarWebhook('1')).resolves.toBe(
      'atualizado',
    );
  });

  it.each(['refunded', 'charged_back', 'in_mediation'])(
    'estorno/chargeback (%s) só alerta: não cancela nem devolve estoque',
    async (statusMp) => {
      const { service, banco, prisma } = montar({ TP_STATUS: 'PAGO' });
      mockGet.mockResolvedValue(pagamento(statusMp));

      await expect(service.processarWebhook('1')).resolves.toBe('alerta');

      expect(banco.pedido.TP_STATUS).toBe('PAGO');
      expect(banco.estoque).toBe(4);
      expect(banco.usosDoCupom).toBe(1);
      expect(prisma.pEDIDOS.updateMany).not.toHaveBeenCalled();
      expect(erro).toHaveBeenCalledWith(expect.stringContaining('ALERTA'));
    },
  );

  it('recusado cancela o pendente; aprovado depois reabre, tira a peça e conta o cupom de novo', async () => {
    const { service, banco, email } = montar();

    mockGet.mockResolvedValue(pagamento('rejected'));
    await service.processarWebhook('1');
    expect(banco.pedido.TP_STATUS).toBe('CANCELADO');
    expect(banco.estoque).toBe(5);
    expect(banco.usosDoCupom).toBe(0);

    mockGet.mockResolvedValue(pagamento('approved'));
    await service.processarWebhook('2');
    expect(banco.pedido.TP_STATUS).toBe('PAGO');
    expect(banco.estoque).toBe(4);
    expect(banco.usosDoCupom).toBe(1);
    expect(email.avisarPedido).toHaveBeenCalledTimes(1);

    // O aviso atrasado do cartão recusado não derruba o pedido pago.
    mockGet.mockResolvedValue(pagamento('rejected'));
    await expect(service.processarWebhook('1')).resolves.toBe('ignorado');
    expect(banco.pedido.TP_STATUS).toBe('PAGO');
    expect(banco.usosDoCupom).toBe(1);
  });

  it('API do Mercado Pago fora do ar: lança erro (o MP reenvia)', async () => {
    const { service, banco } = montar();
    mockGet.mockRejectedValue({ status: 503, message: 'unavailable' });

    await expect(service.processarWebhook('1')).rejects.toBeDefined();
    expect(banco.pedido.TP_STATUS).toBe('PENDENTE');
  });

  it('banco fora do ar: lança erro (o MP reenvia)', async () => {
    const { service, banco } = montar();
    mockGet.mockResolvedValue(pagamento('approved'));
    banco.foraDoAr = true;

    await expect(service.processarWebhook('1')).rejects.toThrow(
      /reach database/,
    );
  });

  it('pagamento que o Mercado Pago não conhece é evento inválido, sem erro', async () => {
    const { service, prisma } = montar();
    mockGet.mockRejectedValue({ status: 404, message: 'Payment not found' });

    await expect(service.processarWebhook('123456')).resolves.toBe('ignorado');
    expect(prisma.pEDIDOS.findUnique).not.toHaveBeenCalled();
  });

  it('pedido inexistente, referência inválida e status desconhecido são ignorados', async () => {
    const { service, banco } = montar();

    mockGet.mockResolvedValue(
      pagamento('approved', { external_reference: '999' }),
    );
    await expect(service.processarWebhook('1')).resolves.toBe('ignorado');

    mockGet.mockResolvedValue(
      pagamento('approved', { external_reference: 'abc' }),
    );
    await expect(service.processarWebhook('1')).resolves.toBe('ignorado');

    mockGet.mockResolvedValue(pagamento('status_novo'));
    await expect(service.processarWebhook('1')).resolves.toBe('ignorado');

    expect(banco.pedido.TP_STATUS).toBe('PENDENTE');
  });

  it('pedido mudando sem parar durante o aviso: lança erro em vez de desistir calado', async () => {
    const { service, prisma } = montar();
    mockGet.mockResolvedValue(pagamento('approved'));
    prisma.pEDIDOS.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.processarWebhook('1')).rejects.toThrow(/mudou/);
    expect(prisma.pEDIDOS.findUnique).toHaveBeenCalledTimes(3);
  });
});

describe('PagamentoController.webhook', () => {
  const resposta = () => {
    const res: any = { status: jest.fn().mockReturnThis(), send: jest.fn() };
    return res;
  };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('200 pra aviso que não é de pagamento ou vem sem id, sem processar', async () => {
    const service = { processarWebhook: jest.fn() };
    const controller = new PagamentoController(service as any);

    const semTipo = resposta();
    await controller.webhook({ type: 'merchant_order' }, {}, semTipo);
    const semId = resposta();
    await controller.webhook({ type: 'payment' }, {}, semId);

    expect(semTipo.status).toHaveBeenCalledWith(200);
    expect(semId.status).toHaveBeenCalledWith(200);
    expect(service.processarWebhook).not.toHaveBeenCalled();
  });

  it('200 quando o aviso foi resolvido (inclusive já processado)', async () => {
    const service = {
      processarWebhook: jest.fn(async () => 'ja-processado'),
    };
    const controller = new PagamentoController(service as any);
    const res = resposta();

    await controller.webhook({ type: 'payment', data: { id: 55 } }, {}, res);

    expect(service.processarWebhook).toHaveBeenCalledWith('55');
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('500 quando o processamento falha, pro Mercado Pago reenviar', async () => {
    const service = {
      processarWebhook: jest.fn(async () => {
        throw new Error("Can't reach database server");
      }),
    };
    const controller = new PagamentoController(service as any);
    const res = resposta();

    await controller.webhook({}, { topic: 'payment', id: '55' }, res);

    expect(res.status).toHaveBeenCalledWith(500);
  });
});

describe('itensDaPreferencia — o Mercado Pago cobra exatamente o total do pedido', () => {
  const somar = (itens: { unit_price: number; quantity: number }[]) =>
    Math.round(
      itens.reduce((acc, i) => acc + i.unit_price * i.quantity * 100, 0),
    ) / 100;
  const pecas = [
    { NM_PRODUTO_SNAPSHOT: 'Brinco', QT_ITEM: 2, VL_UNITARIO: 49.9 },
    { NM_PRODUTO_SNAPSHOT: 'Colar', QT_ITEM: 1, VL_UNITARIO: 100 },
  ];

  it('inclui o frete como item (antes ficava de fora da cobrança)', () => {
    const itens = itensDaPreferencia({
      CD_PEDIDO: 7,
      ITENS_PEDIDO: pecas,
      VL_FRETE: 20,
      VL_TOTAL: 219.8,
    });

    expect(itens.map((i) => i.title)).toEqual(['Brinco', 'Colar', 'Frete']);
    expect(somar(itens)).toBe(219.8);
  });

  it('com cupom, cobra o total já com desconto numa linha só', () => {
    const itens = itensDaPreferencia({
      CD_PEDIDO: 7,
      ITENS_PEDIDO: pecas,
      VL_FRETE: 20,
      VL_TOTAL: 199.82,
    });

    expect(itens).toHaveLength(1);
    expect(somar(itens)).toBe(199.82);
  });

  it('retirada sem cupom: só as peças', () => {
    const itens = itensDaPreferencia({
      CD_PEDIDO: 7,
      ITENS_PEDIDO: pecas,
      VL_FRETE: 0,
      VL_TOTAL: 199.8,
    });

    expect(itens.map((i) => i.title)).toEqual(['Brinco', 'Colar']);
    expect(somar(itens)).toBe(199.8);
  });
});

describe('PagamentoService — desconto do Pix', () => {
  beforeEach(() => {
    process.env.MERCADO_PAGO_ACCESS_TOKEN = 'token-de-teste';
    esquecerColunaCupom();
    mockGet.mockReset();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  const pedidoPix = { TP_METODO_PAGAMENTO: 'PIX', VL_TOTAL: 110 };

  it('pedido com desconto de Pix pago por Pix vira PAGO', async () => {
    const { service, banco } = montar(pedidoPix);
    mockGet.mockResolvedValue(
      pagamento('approved', {
        transaction_amount: 110,
        payment_method_id: 'pix',
        payment_type_id: 'bank_transfer',
      }),
    );

    await expect(service.processarWebhook('1')).resolves.toBe('atualizado');
    expect(banco.pedido.TP_STATUS).toBe('PAGO');
  });

  it('pedido com desconto de Pix pago no cartão NÃO vira PAGO', async () => {
    const { service, banco } = montar(pedidoPix);
    mockGet.mockResolvedValue(
      pagamento('approved', {
        transaction_amount: 110,
        payment_method_id: 'visa',
        payment_type_id: 'credit_card',
      }),
    );

    await expect(service.processarWebhook('1')).resolves.toBe('divergencia');
    expect(banco.pedido.TP_STATUS).toBe('PENDENTE');
  });

  it('pedido sem desconto de Pix continua aceitando cartão', async () => {
    const { service, banco } = montar();
    mockGet.mockResolvedValue(
      pagamento('approved', { payment_method_id: 'visa' }),
    );

    await expect(service.processarWebhook('1')).resolves.toBe('atualizado');
    expect(banco.pedido.TP_STATUS).toBe('PAGO');
  });

  it('a preferência de um pedido com desconto de Pix esconde tudo menos o Pix', async () => {
    const criar = jest.fn(async () => ({ id: 'pref', init_point: 'http://mp' }));
    (Preference as unknown as jest.Mock).mockImplementation(() => ({
      create: criar,
    }));
    const { service } = montar();
    const pedido = {
      CD_PEDIDO: 7,
      VL_TOTAL: 110,
      VL_FRETE: 0,
      ITENS_PEDIDO: [
        { NM_PRODUTO_SNAPSHOT: 'Brinco', QT_ITEM: 1, VL_UNITARIO: 110 },
      ],
    };

    await service.criarPreferencia(pedido, { somentePix: true });
    await service.criarPreferencia(pedido);

    const comPix = (criar.mock.calls[0] as any)[0].body;
    const normal = (criar.mock.calls[1] as any)[0].body;
    const excluidos = comPix.payment_methods.excluded_payment_types.map(
      (t: { id: string }) => t.id,
    );
    expect(excluidos).toEqual(
      expect.arrayContaining(['credit_card', 'debit_card', 'ticket', 'account_money']),
    );
    expect(excluidos).not.toContain('bank_transfer');
    expect(normal.payment_methods).toBeUndefined();
  });
});
