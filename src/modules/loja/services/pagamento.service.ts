import { Injectable, Logger } from '@nestjs/common';
import { MercadoPagoConfig, Payment, Preference } from 'mercadopago';
import { STATUS_PEDIDO } from '@prisma/client';
import { PrismaService } from 'src/prisma/services/prisma.service';
import { EmailService } from 'src/common/email/email.service';
import { acertarEstoqueDoPedido } from 'src/common/estoque-pedido';
import { CAMPOS_PEDIDO } from 'src/common/campos-pedido';

interface ItemPreferencia {
  CD_PEDIDO: number;
  ITENS_PEDIDO: {
    NM_PRODUTO_SNAPSHOT: string;
    QT_ITEM: number;
    VL_UNITARIO: unknown;
  }[];
  VL_FRETE?: unknown;
  VL_TOTAL: unknown;
}

// Pedido com desconto do Pix só pode ser pago por Pix: o resto do checkout
// do Mercado Pago (cartão, boleto, saldo) é escondido.
const TIPOS_FORA_DO_PIX = [
  'credit_card',
  'debit_card',
  'ticket',
  'atm',
  'account_money',
  'prepaid_card',
];

/** O que o webhook fez com o aviso. Todos estes respondem 200 pro Mercado Pago. */
export type ResultadoWebhook =
  | 'atualizado'
  | 'ja-processado'
  | 'ignorado'
  | 'divergencia'
  | 'alerta';

// Pedido que já foi pago em algum momento. Nenhum aviso do Mercado Pago
// muda o status de um pedido nesses estados.
const STATUS_JA_PAGO: STATUS_PEDIDO[] = [
  'PAGO',
  'PROCESSANDO',
  'ENVIADO',
  'ENTREGUE',
  'DEVOLVIDO',
];

const MP_APROVADO = ['approved'];
const MP_AGUARDANDO = ['pending', 'in_process', 'authorized'];
const MP_RECUSADO = ['rejected', 'cancelled'];
const MP_ESTORNO = ['refunded', 'charged_back', 'in_mediation'];

// Quantas vezes reler o pedido quando outro processo muda o status no meio.
const TENTATIVAS_WEBHOOK = 3;

const centavos = (valor: unknown) => Math.round(Number(valor ?? 0) * 100);

// O SDK do Mercado Pago rejeita com o corpo do erro ({ status, message }).
// 400/404 = o pagamento do aviso não existe (teste do painel, id inventado):
// reenviar não resolve. Qualquer outra falha é tratada como passageira.
function pagamentoNaoExiste(erro: unknown): boolean {
  const corpo = erro as { status?: unknown; statusCode?: unknown } | null;
  const status = Number(corpo?.status ?? corpo?.statusCode);
  return status === 400 || status === 404;
}

/**
 * Itens da preferência. A soma tem que dar exatamente o VL_TOTAL do pedido,
 * porque o webhook só marca PAGO se o valor pago cobre o total. O Mercado
 * Pago cobra a soma dos itens: mandando só as peças (como era), o frete
 * ficava de fora e o desconto do cupom não era abatido.
 *
 * Sem desconto: as peças + uma linha "Frete". Com desconto (ou qualquer
 * diferença de centavos): uma linha única com o total do pedido, já que a
 * preferência não aceita item com valor negativo.
 */
export function itensDaPreferencia(pedido: ItemPreferencia) {
  const frete = centavos(pedido.VL_FRETE);
  const total = centavos(pedido.VL_TOTAL);

  const itens = pedido.ITENS_PEDIDO.map((item) => ({
    id: String(pedido.CD_PEDIDO),
    title: item.NM_PRODUTO_SNAPSHOT,
    quantity: item.QT_ITEM,
    unit_price: centavos(item.VL_UNITARIO) / 100,
    currency_id: 'BRL',
  }));
  if (frete > 0) {
    itens.push({
      id: `${pedido.CD_PEDIDO}-frete`,
      title: 'Frete',
      quantity: 1,
      unit_price: frete / 100,
      currency_id: 'BRL',
    });
  }

  const soma = itens.reduce(
    (acc, item) => acc + centavos(item.unit_price) * item.quantity,
    0,
  );
  if (soma === total) return itens;

  return [
    {
      id: String(pedido.CD_PEDIDO),
      title: `Pedido #${pedido.CD_PEDIDO} - Zephira Joias`,
      quantity: 1,
      unit_price: total / 100,
      currency_id: 'BRL',
    },
  ];
}

@Injectable()
export class PagamentoService {
  private readonly logger = new Logger(PagamentoService.name);
  private readonly client: MercadoPagoConfig | null;
  private readonly isConfigured: boolean;
  private readonly isSandbox: boolean;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly emailService: EmailService,
  ) {
    const accessToken = process.env.MERCADO_PAGO_ACCESS_TOKEN;
    this.isConfigured = Boolean(accessToken);
    this.isSandbox = process.env.MERCADO_PAGO_SANDBOX !== 'false';

    if (!this.isConfigured) {
      this.logger.warn(
        'Pagamento via Mercado Pago desabilitado: MERCADO_PAGO_ACCESS_TOKEN não configurado.',
      );
      this.client = null;
      return;
    }

    this.client = new MercadoPagoConfig({ accessToken: accessToken! });
  }

  async criarPreferencia(
    pedido: ItemPreferencia,
    opcoes: { somentePix?: boolean } = {},
  ): Promise<{
    preferenceId: string;
    checkoutUrl: string | null;
  } | null> {
    if (!this.client) return null;

    const preference = new Preference(this.client);
    const frontendUrl =
      process.env.USER_FRONTEND_URL ?? 'https://www.zephirajoias.com.br';
    const backendUrl =
      process.env.BACKEND_URL ?? 'https://zephira-backend.onrender.com';

    const result = await preference.create({
      body: {
        items: itensDaPreferencia(pedido),
        external_reference: String(pedido.CD_PEDIDO),
        back_urls: {
          success: `${frontendUrl}/minha-conta?pedido=${pedido.CD_PEDIDO}`,
          pending: `${frontendUrl}/minha-conta?pedido=${pedido.CD_PEDIDO}`,
          failure: `${frontendUrl}/carrinho`,
        },
        auto_return: 'approved',
        ...(opcoes.somentePix
          ? {
              payment_methods: {
                excluded_payment_types: TIPOS_FORA_DO_PIX.map((id) => ({ id })),
              },
            }
          : {}),
        notification_url: `${backendUrl}/pagamentos/webhook`,
      },
    });

    return {
      preferenceId: result.id!,
      checkoutUrl:
        (this.isSandbox ? result.sandbox_init_point : result.init_point) ??
        result.init_point ??
        null,
    };
  }

  /**
   * Trata um aviso de pagamento do Mercado Pago.
   *
   * Devolve o que foi feito quando o aviso está resolvido (o controller
   * responde 200). LANÇA erro quando não deu pra processar por causa
   * passageira (banco ou API do Mercado Pago fora): o controller responde
   * 5xx e o Mercado Pago reenvia.
   *
   * Regras:
   * - Pedido que já foi pago nunca volta pra PENDENTE/CANCELADO (nem de
   *   ENVIADO pra PAGO) por um aviso atrasado ou fora de ordem.
   * - "Aprovado" só vira PAGO se o valor pago cobre o total do pedido.
   * - Estorno e chargeback só geram alerta no log: quem decide o que fazer
   *   com o pedido (e com a peça) é a loja, no admin.
   * - Repetir o mesmo aviso, ou receber dois juntos, dá no mesmo resultado
   *   de receber um só.
   */
  async processarWebhook(paymentId: string): Promise<ResultadoWebhook> {
    if (!this.client) return 'ignorado';

    let dadosPagamento: Awaited<ReturnType<Payment['get']>>;
    try {
      dadosPagamento = await new Payment(this.client).get({ id: paymentId });
    } catch (erro) {
      if (pagamentoNaoExiste(erro)) {
        this.logger.warn(
          `Webhook ignorado: o Mercado Pago não conhece o payment ${paymentId}.`,
        );
        return 'ignorado';
      }
      throw erro;
    }

    const cdPedido = Number(dadosPagamento.external_reference);
    if (!Number.isInteger(cdPedido) || cdPedido <= 0) {
      this.logger.warn(
        `Webhook do Mercado Pago sem external_reference válido (payment ${paymentId}).`,
      );
      return 'ignorado';
    }

    const statusMp = dadosPagamento.status ?? '';

    for (let tentativa = 1; tentativa <= TENTATIVAS_WEBHOOK; tentativa++) {
      const pedido = await this.prismaService.pEDIDOS.findUnique({
        where: { CD_PEDIDO: cdPedido },
        select: CAMPOS_PEDIDO,
      });

      if (!pedido) {
        this.logger.warn(
          `Webhook do Mercado Pago referencia pedido inexistente: ${cdPedido}`,
        );
        return 'ignorado';
      }

      const statusAtual = pedido.TP_STATUS;
      const jaFoiPago =
        statusAtual !== null && STATUS_JA_PAGO.includes(statusAtual);

      if (MP_ESTORNO.includes(statusMp)) {
        this.logger.error(
          `ALERTA: payment ${paymentId} do pedido #${cdPedido} veio como "${statusMp}" (estorno/contestação) no Mercado Pago. O pedido continua ${statusAtual}; conferir e tratar no admin.`,
        );
        return 'alerta';
      }

      if (MP_AGUARDANDO.includes(statusMp)) {
        // Pagamento em andamento não muda nada: o pedido já nasce PENDENTE,
        // e um "pendente" atrasado não pode reabrir cancelado nem rebaixar pago.
        return 'ignorado';
      }

      let novoStatus: STATUS_PEDIDO;
      if (MP_APROVADO.includes(statusMp)) {
        if (jaFoiPago) return 'ja-processado';

        // Pedido que levou o desconto do Pix só vale se foi pago por Pix.
        if (
          pedido.TP_METODO_PAGAMENTO === 'PIX' &&
          dadosPagamento.payment_method_id !== 'pix'
        ) {
          this.logger.error(
            `DIVERGÊNCIA: pedido #${cdPedido} tem desconto de Pix, mas o payment ${paymentId} foi pago por ${dadosPagamento.payment_method_id ?? 'outro meio'}. NÃO marcado como pago; conferir no Mercado Pago.`,
          );
          return 'divergencia';
        }

        // Só aceita "aprovado" se o valor pago, em reais, cobre o total do
        // pedido. Pagamento menor não vira PAGO.
        const pago = centavos(dadosPagamento.transaction_amount);
        const devido = centavos(pedido.VL_TOTAL);
        const moeda = dadosPagamento.currency_id;
        if (pago < devido || (moeda && moeda !== 'BRL')) {
          this.logger.error(
            `DIVERGÊNCIA: payment ${paymentId} aprovado com ${moeda ?? 'BRL'} ${(pago / 100).toFixed(2)}, mas o pedido #${cdPedido} custa R$ ${(devido / 100).toFixed(2)}. Pedido NÃO marcado como pago; conferir no Mercado Pago.`,
          );
          return 'divergencia';
        }
        novoStatus = 'PAGO';
      } else if (MP_RECUSADO.includes(statusMp)) {
        if (statusAtual === 'CANCELADO') return 'ja-processado';
        if (jaFoiPago) {
          this.logger.warn(
            `Webhook ignorado: pedido #${cdPedido} já está ${statusAtual}, payment ${paymentId} veio ${statusMp}.`,
          );
          return 'ignorado';
        }
        novoStatus = 'CANCELADO';
      } else {
        this.logger.warn(
          `Status de pagamento desconhecido: ${statusMp} (payment ${paymentId})`,
        );
        return 'ignorado';
      }

      const atualizou = await this.prismaService.$transaction(async (tx) => {
        // Só grava se o status ainda for o que foi lido: o Mercado Pago
        // repete avisos, e dois ao mesmo tempo não podem mexer no estoque
        // (nem no cupom) duas vezes.
        const { count } = await tx.pEDIDOS.updateMany({
          where: { CD_PEDIDO: cdPedido, TP_STATUS: statusAtual },
          data: {
            TP_STATUS: novoStatus,
            TP_METODO_PAGAMENTO: dadosPagamento.payment_type_id ?? undefined,
            TS_ATUALIZACAO: new Date(),
          },
        });
        if (count === 0) return false;
        await acertarEstoqueDoPedido(tx, cdPedido, statusAtual, novoStatus);
        return true;
      });

      // Outro aviso (ou o admin) mudou o pedido entre a leitura e a
      // gravação: relê e decide de novo com o status atual.
      if (!atualizou) continue;

      if (novoStatus === 'PAGO') {
        void this.emailService.avisarPedido(cdPedido, 'pago');
      }

      this.logger.log(
        `Pedido #${cdPedido} atualizado para ${novoStatus} via webhook (payment ${paymentId}).`,
      );
      return 'atualizado';
    }

    throw new Error(
      `Pedido #${cdPedido} mudou ${TENTATIVAS_WEBHOOK} vezes durante o webhook (payment ${paymentId}).`,
    );
  }
}
