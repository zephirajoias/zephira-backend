import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { personalizacaoDoItem } from 'src/common/personalizacao';
import { linkDaFoto } from 'src/common/personalizacao-foto';
import { CAMPOS_PEDIDO, pedidoTemColunaCupom } from 'src/common/campos-pedido';
import { EmailService } from 'src/common/email/email.service';
import {
  comFotoDoItem,
  SELECT_FOTO_DA_VARIACAO,
  SELECT_FOTO_DO_PRODUTO,
} from 'src/common/foto-item-pedido';
import { cancelarSePendente } from 'src/common/estoque-pedido';
import { PrismaService } from 'src/prisma/services/prisma.service';
import { CheckoutDto } from '../dto/checkout.dto';
import { PagamentoService } from './pagamento.service';
import { ID_SERVICO_RETIRADA, SuperFreteService } from './superfrete.service';

const emCentavos = (valor: number) => Math.round(valor * 100) / 100;

/**
 * Menor total que um pedido pode ter. Todo pedido é pago pelo Mercado Pago,
 * que não cria cobrança de R$ 0 e recusa valores muito baixos (o piso muda
 * por meio de pagamento). Um cupom de 100%, ou de valor fixo maior que a
 * compra, com retirada, daria total zero: o pedido nasceria PENDENTE sem
 * link de pagamento e ficaria travando a peça até expirar. Por isso o
 * checkout RECUSA (não reduz o desconto por conta própria): o cliente vê o
 * motivo e decide. Se a loja quiser pedido 100% grátis, precisa de um fluxo
 * próprio que não passe pelo Mercado Pago.
 */
export const VL_TOTAL_MINIMO_PEDIDO = 1;

function conferirTotalDoPedido(total: number): void {
  if (!Number.isFinite(total) || total < 0) {
    throw new BadRequestException(
      'Não foi possível calcular o total do pedido.',
    );
  }
  if (total < VL_TOTAL_MINIMO_PEDIDO) {
    throw new BadRequestException(
      `Com esse cupom o total do pedido fica abaixo do mínimo de R$ ${VL_TOTAL_MINIMO_PEDIDO.toFixed(2).replace('.', ',')} para pagamento. Retire o cupom ou adicione mais itens.`,
    );
  }
}

@Injectable()
export class PedidosService {
  private readonly logger = new Logger(PedidosService.name);

  constructor(
    private readonly prismaService: PrismaService,
    private readonly pagamentoService: PagamentoService,
    private readonly superFreteService: SuperFreteService,
    private readonly emailService: EmailService,
  ) {}

  async checkout(cd_usuario: number, dto: CheckoutDto): Promise<any> {
    const [endereco, usuario] = await Promise.all([
      this.prismaService.eNDERECO.findUnique({
        where: { CD_ENDERECO: dto.CD_ENDERECO },
      }),
      this.prismaService.uSUARIO.findUnique({
        where: { CD_USUARIO: cd_usuario },
      }),
    ]);

    if (!endereco || endereco.CD_USUARIO !== cd_usuario) {
      throw new ForbiddenException('Endereço inválido ou não pertence a você.');
    }

    // O carrinho só é esvaziado depois do pagamento. Se o cliente desistiu no
    // Mercado Pago e está finalizando de novo, o pedido pendente anterior é
    // cancelado agora e devolve as peças; senão uma peça única daria
    // "estoque insuficiente" na segunda tentativa.
    const pendentesAnteriores = await this.prismaService.pEDIDOS.findMany({
      where: { CD_USUARIO: cd_usuario, TP_STATUS: 'PENDENTE' },
      select: { CD_PEDIDO: true },
    });
    for (const { CD_PEDIDO } of pendentesAnteriores) {
      await cancelarSePendente(this.prismaService, CD_PEDIDO);
    }

    // Sem repetição: dois colares iguais com fotos diferentes são dois itens
    // da mesma variação.
    const cdVariacoes = [...new Set(dto.itens.map((item) => item.CD_VARIACAO))];

    const variacoes = await this.prismaService.vARIACOES_PRODUTO.findMany({
      where: { CD_VARIACAO: { in: cdVariacoes } },
      include: { PRODUTOS: true },
    });

    if (variacoes.length !== cdVariacoes.length) {
      throw new BadRequestException(
        'Uma ou mais variações de produto não existem.',
      );
    }

    const variacoesPorId = new Map(variacoes.map((v) => [v.CD_VARIACAO, v]));

    let subtotal = 0;
    const itensParaCriar = dto.itens.map((item) => {
      const variacao = variacoesPorId.get(item.CD_VARIACAO)!;

      // Produto desativado no admin some da loja, mas o CD_VARIACAO continua
      // existindo: sem esta conferência dava pra comprar mandando o id direto.
      if (variacao.PRODUTOS.SN_ATIVO !== 'S') {
        throw new BadRequestException(
          `O produto "${variacao.PRODUTOS.NM_PRODUTO}" não está mais disponível.`,
        );
      }

      if (variacao.QT_ESTOQUE < item.QT_ITEM) {
        throw new BadRequestException(
          `Estoque insuficiente para o SKU ${variacao.CD_SKU}.`,
        );
      }

      const precoUnitario = Number(
        variacao.PRODUTOS.VL_PRECO_PROMOCIONAL ?? variacao.PRODUTOS.VL_PRECO,
      );
      const totalItem = precoUnitario * item.QT_ITEM;
      subtotal += totalItem;

      const personalizacao = personalizacaoDoItem(
        variacao.PRODUTOS,
        item.PERSONALIZACAO,
      );

      return {
        ...(personalizacao ? { DS_PERSONALIZACAO: personalizacao } : {}),
        CD_VARIACAO: variacao.CD_VARIACAO,
        NM_PRODUTO_SNAPSHOT: variacao.PRODUTOS.NM_PRODUTO,
        CD_SKU_SNAPSHOT: variacao.CD_SKU,
        QT_ITEM: item.QT_ITEM,
        VL_UNITARIO: precoUnitario,
        VL_TOTAL_ITEM: totalItem,
      };
    });

    subtotal = emCentavos(subtotal);

    for (const item of itensParaCriar) {
      const foto = item.DS_PERSONALIZACAO?.FOTO;
      if (foto && !(await linkDaFoto(foto))) {
        throw new BadRequestException(
          `Não achei a foto de "${item.NM_PRODUTO_SNAPSHOT}". Envie de novo.`,
        );
      }
    }

    // O frete NUNCA vem do corpo da requisição: o servidor sempre recalcula
    // a partir do serviço escolhido, do CEP do endereço e do subtotal dele.
    // Antes, um checkout sem CD_SERVICO_FRETE passava com o VL_FRETE que o
    // cliente mandasse (inclusive zero).
    if (
      typeof dto.CD_SERVICO_FRETE !== 'number' ||
      !Number.isInteger(dto.CD_SERVICO_FRETE)
    ) {
      throw new BadRequestException('Escolha uma opção de frete ou retirada.');
    }
    const cdServicoFrete = dto.CD_SERVICO_FRETE;
    // Retirada na loja: sem frete e sem reserva de envio na SuperFrete.
    const ehRetirada = cdServicoFrete === ID_SERVICO_RETIRADA;
    const freteBase = ehRetirada
      ? 0
      : await this.freteDoServico(cdServicoFrete, endereco.NR_CEP, subtotal);

    // Desconto do Pix: só vale quando o cliente escolhe pagar por Pix. O
    // percentual vem de Configurações Gerais, a conta é feita aqui, e o
    // desconto incide sobre as peças (depois do cupom), nunca sobre o frete.
    const pixPercentual =
      dto.TP_METODO_PAGAMENTO === 'PIX' ? await this.percentualPix() : 0;
    const descontoDoPix = (base: number) =>
      pixPercentual > 0 ? emCentavos((base * pixPercentual) / 100) : 0;

    // Confere o cupom cedo só pra recusar antes de abrir a transação. O que
    // vale é a conferência de dentro da transação, junto com o uso do cupom.
    let gravaCupomNoPedido = false;
    if (dto.DS_CODIGO_PROMOCIONAL) {
      const previa = await this.validarCupom(
        dto.DS_CODIGO_PROMOCIONAL,
        subtotal,
      );
      conferirTotalDoPedido(
        emCentavos(
          subtotal -
            previa.desconto -
            descontoDoPix(subtotal - previa.desconto) +
            (previa.freteGratis ? 0 : freteBase),
        ),
      );
      // Conferido fora da transação: lá dentro, uma consulta que falha
      // derruba o pedido inteiro. Sem a coluna (migração pendente), o pedido
      // sai igual, só sem guardar qual cupom usou.
      gravaCupomNoPedido = await pedidoTemColunaCupom(this.prismaService);
    } else {
      conferirTotalDoPedido(
        emCentavos(subtotal - descontoDoPix(subtotal) + freteBase),
      );
    }

    const pedido = await this.prismaService.$transaction(async (tx: any) => {
      let desconto = 0;
      let frete = freteBase;
      let cdPromocao: number | null = null;

      // Primeiro passo da transação: se o cupom não puder ser usado, nada
      // mais acontece (nem estoque, nem pedido).
      if (dto.DS_CODIGO_PROMOCIONAL) {
        const cupom = await this.consumirCupom(
          tx,
          dto.DS_CODIGO_PROMOCIONAL,
          subtotal,
        );
        desconto = cupom.desconto;
        cdPromocao = cupom.cdPromocao;
        if (cupom.freteGratis) frete = 0;
      }

      // O desconto do Pix entra em VL_DESCONTO junto com o do cupom, então
      // VL_TOTAL = subtotal - VL_DESCONTO + frete continua valendo e o webhook
      // do Mercado Pago confere o valor certo.
      desconto = emCentavos(desconto + descontoDoPix(subtotal - desconto));

      // Lança (e desfaz o uso do cupom) se o total ficar negativo, zerado
      // ou abaixo do mínimo: ver VL_TOTAL_MINIMO_PEDIDO.
      const total = emCentavos(subtotal - desconto + frete);
      conferirTotalDoPedido(total);

      for (const item of dto.itens) {
        // Existência, produto ativo e estoque conferidos no próprio UPDATE:
        // o produto pode ter sido desativado, ou a última peça vendida,
        // depois da leitura lá de cima.
        const resultado = await tx.vARIACOES_PRODUTO.updateMany({
          where: {
            CD_VARIACAO: item.CD_VARIACAO,
            QT_ESTOQUE: { gte: item.QT_ITEM },
            PRODUTOS: { SN_ATIVO: 'S' },
          },
          data: { QT_ESTOQUE: { decrement: item.QT_ITEM } },
        });

        if (resultado.count === 0) {
          throw new BadRequestException(
            `Um dos itens ficou indisponível ou sem estoque (variação ${item.CD_VARIACAO}). Atualize o carrinho.`,
          );
        }
      }

      const pedidoCriado = await tx.pEDIDOS.create({
        data: {
          // Qual cupom o pedido usou, pra devolver o uso se for cancelado
          // (ver common/estoque-pedido.ts).
          ...(gravaCupomNoPedido && cdPromocao !== null
            ? { CD_PROMOCAO: cdPromocao }
            : {}),
          CD_USUARIO: cd_usuario,
          VL_SUBTOTAL: subtotal,
          VL_DESCONTO: desconto,
          VL_FRETE: frete,
          VL_TOTAL: total,
          TP_STATUS: 'PENDENTE',
          // 'PIX' só quando o desconto foi aplicado: o webhook usa isso pra
          // recusar pagamento por outro meio num pedido com desconto de Pix.
          TP_METODO_PAGAMENTO:
            pixPercentual > 0
              ? 'PIX'
              : dto.TP_METODO_PAGAMENTO === 'PIX'
                ? undefined
                : dto.TP_METODO_PAGAMENTO,
          DS_SNAPSHOT_ENDERECO: {
            NR_CEP: endereco.NR_CEP,
            NM_LOGRADOURO: endereco.NM_LOGRADOURO,
            NR_NUMERO: endereco.NR_NUMERO,
            DS_COMPLEMENTO: endereco.DS_COMPLEMENTO,
            NM_BAIRRO: endereco.NM_BAIRRO,
            NM_CIDADE: endereco.NM_CIDADE,
            DS_UF: endereco.DS_UF,
            // Sem coluna própria de propósito (evita outra migração
            // pendente) — "RETIRADA" | "ENVIO". Ver ehRetirada acima.
            DS_METODO_ENVIO: ehRetirada ? 'RETIRADA' : 'ENVIO',
          },
          TS_CRIACAO: new Date(),
          TS_ATUALIZACAO: new Date(),
          ITENS_PEDIDO: {
            createMany: { data: itensParaCriar },
          },
        },
        select: { ...CAMPOS_PEDIDO, ITENS_PEDIDO: true },
      });

      return pedidoCriado;
    });

    let checkoutUrl: string | null = null;
    try {
      const preferencia = await this.pagamentoService.criarPreferencia(
        pedido,
        { somentePix: pixPercentual > 0 },
      );
      checkoutUrl = preferencia?.checkoutUrl ?? null;
    } catch (err) {
      this.logger.error(
        `Falha ao criar preferência de pagamento para o pedido #${pedido.CD_PEDIDO}`,
        err as Error,
      );
    }

    if (!ehRetirada && usuario) {
      try {
        const envio = await this.superFreteService.reservarEnvio(
          cdServicoFrete,
          {
            nome: usuario.NM_USUARIO,
            cep: endereco.NR_CEP,
            endereco: endereco.NM_LOGRADOURO,
            numero: endereco.NR_NUMERO,
            bairro: endereco.NM_BAIRRO,
            cidade: endereco.NM_CIDADE,
            uf: endereco.DS_UF,
            documento: endereco.DS_DOCUMENTO,
          },
          pedido.ITENS_PEDIDO.map((item: any) => ({
            nome: item.NM_PRODUTO_SNAPSHOT,
            quantidade: item.QT_ITEM,
            valorUnitario: Number(item.VL_UNITARIO),
          })),
          Number(pedido.VL_TOTAL),
        );

        if (envio) {
          await this.prismaService.pEDIDOS.update({
            where: { CD_PEDIDO: pedido.CD_PEDIDO },
            data: { CD_RASTREIO: envio.cartId },
            select: { CD_PEDIDO: true },
          });
        }
      } catch (err) {
        this.logger.error(
          `Falha ao reservar envio no SuperFrete para o pedido #${pedido.CD_PEDIDO}`,
          err as Error,
        );
      }
    }

    void this.emailService.avisarPedido(pedido.CD_PEDIDO, 'recebido');

    return { ...pedido, checkoutUrl };
  }

  // % de desconto do Pix configurado na loja (0 = sem desconto).
  private async percentualPix(): Promise<number> {
    const config = await this.prismaService.cONFIGURACOES_LOJA.findUnique({
      where: { CD_CONFIGURACAO: 1 },
      select: { VL_DESCONTO_PIX_PERCENTUAL: true },
    });
    const pct = Number(config?.VL_DESCONTO_PIX_PERCENTUAL);
    return Number.isFinite(pct) && pct > 0 && pct < 100 ? pct : 0;
  }

  // Preço do serviço de entrega escolhido, sempre recalculado aqui. O
  // subtotal entra pro frete grátis (VL_FRETE_GRATIS_MINIMO), que só o
  // servidor aplica.
  private async freteDoServico(
    cdServico: number,
    cep: string,
    subtotal: number,
  ): Promise<number> {
    const opcoes = await this.superFreteService.calcularFrete(cep, subtotal);
    const entregas = opcoes.filter((o) => o.idServico !== ID_SERVICO_RETIRADA);

    // calcularFrete devolve só a retirada quando a SuperFrete está fora do
    // ar ou sem configuração. Pedido de entrega não passa sem frete calculado.
    if (entregas.length === 0) {
      throw new ServiceUnavailableException(
        'Não foi possível calcular o frete agora. Tente de novo em instantes ou escolha a retirada.',
      );
    }

    const escolhida = entregas.find((o) => o.idServico === cdServico);
    if (
      !escolhida ||
      !Number.isFinite(escolhida.preco) ||
      escolhida.preco < 0
    ) {
      throw new BadRequestException(
        'Opção de frete inválida ou expirada, recalcule o frete.',
      );
    }

    return emCentavos(escolhida.preco);
  }

  /**
   * Usa o cupom dentro da transação do pedido: confere tudo de novo (ativo,
   * validade, pedido mínimo) e só conta o uso se ainda houver saldo. Se duas
   * compras chegarem juntas com um cupom de uso único, o banco deixa só uma
   * passar pelo updateMany; a outra recebe count 0 e a transação inteira é
   * desfeita.
   */
  private async consumirCupom(
    tx: any,
    codigo: string,
    subtotal: number,
  ): Promise<{ desconto: number; freteGratis: boolean; cdPromocao: number }> {
    const cupom = await this.validarCupom(codigo, subtotal, tx);
    const cdPromocao = cupom.promocao.CD_PROMOCAO;

    // Contador nulo (linha antiga) vira 0: NULL + 1 continua NULL no banco e
    // o limite nunca seria atingido.
    await tx.pROMOCOES.updateMany({
      where: { CD_PROMOCAO: cdPromocao, QT_USOS_ATUAL: null },
      data: { QT_USOS_ATUAL: 0 },
    });

    const { count } = await tx.pROMOCOES.updateMany({
      where: {
        CD_PROMOCAO: cdPromocao,
        SN_ATIVO: 1,
        // Limite nulo = sem limite de uso.
        ...(cupom.limiteUso !== null
          ? { QT_USOS_ATUAL: { lt: cupom.limiteUso } }
          : {}),
      },
      data: { QT_USOS_ATUAL: { increment: 1 } },
    });

    if (count === 0) {
      throw new BadRequestException(
        'Código promocional atingiu o limite de uso.',
      );
    }

    return {
      desconto: cupom.desconto,
      freteGratis: cupom.freteGratis,
      cdPromocao,
    };
  }

  // Regras do cupom (ativo, validade, limite, pedido mínimo). Usada pelo
  // preview do carrinho e pelo checkout; no checkout roda de novo dentro da
  // transação (`cliente` = tx), junto com consumirCupom.
  private async validarCupom(
    codigo: string,
    subtotal: number,
    cliente: any = this.prismaService,
  ): Promise<{
    promocao: { CD_PROMOCAO: number };
    desconto: number;
    freteGratis: boolean;
    tipo: string;
    limiteUso: number | null;
  }> {
    const promo = await cliente.pROMOCOES.findUnique({
      where: { DS_CODIGO: codigo },
    });

    if (!promo || promo.SN_ATIVO !== 1) {
      throw new BadRequestException('Código promocional inválido.');
    }

    const agora = new Date();
    if (promo.DT_INICIO > agora || (promo.DT_FIM && promo.DT_FIM < agora)) {
      throw new BadRequestException('Código promocional expirado.');
    }

    if (
      promo.QT_LIMITE_USO !== null &&
      (promo.QT_USOS_ATUAL ?? 0) >= promo.QT_LIMITE_USO
    ) {
      throw new BadRequestException(
        'Código promocional atingiu o limite de uso.',
      );
    }

    if (promo.VL_PEDIDO_MINIMO && subtotal < Number(promo.VL_PEDIDO_MINIMO)) {
      throw new BadRequestException(
        `Pedido mínimo para esse cupom: R$ ${Number(promo.VL_PEDIDO_MINIMO).toFixed(2)}.`,
      );
    }

    let desconto = 0;
    let freteGratis = false;

    switch (promo.TP_PROMOCAO) {
      case 'PERCENTUAL':
        desconto = subtotal * (Number(promo.VL_DESCONTO ?? 0) / 100);
        break;
      case 'VALOR_FIXO':
        desconto = Number(promo.VL_DESCONTO ?? 0);
        break;
      case 'FRETE_GRATIS':
        freteGratis = true;
        break;
      default:
        throw new BadRequestException(
          'Este tipo de cupom ainda não é suportado no checkout.',
        );
    }

    desconto = emCentavos(Math.min(Math.max(desconto, 0), subtotal));
    return {
      promocao: { CD_PROMOCAO: promo.CD_PROMOCAO },
      desconto,
      freteGratis,
      tipo: promo.TP_PROMOCAO,
      limiteUso: promo.QT_LIMITE_USO ?? null,
    };
  }

  // Preview pro carrinho: mesma validação do checkout, mas não grava nada
  // (não incrementa QT_USOS_ATUAL) — só confirma se o código é válido pra
  // esse subtotal e devolve o desconto pra mostrar na tela antes de pagar.
  async previewCupom(
    codigo: string,
    subtotal: number,
  ): Promise<{ desconto: number; freteGratis: boolean; tipo: string }> {
    const { desconto, freteGratis, tipo } = await this.validarCupom(
      codigo,
      subtotal,
    );
    return { desconto, freteGratis, tipo };
  }

  async meusPedidos(cd_usuario: number, page = 1, limit = 20): Promise<any> {
    const skip = (page - 1) * limit;

    const [pedidos, total] = await this.prismaService.$transaction([
      this.prismaService.pEDIDOS.findMany({
        where: { CD_USUARIO: cd_usuario },
        skip,
        take: limit,
        orderBy: { TS_CRIACAO: 'desc' },
        select: { ...CAMPOS_PEDIDO, ITENS_PEDIDO: true },
      }),
      this.prismaService.pEDIDOS.count({ where: { CD_USUARIO: cd_usuario } }),
    ]);

    return {
      data: pedidos,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async meuPedidoDetalhes(cd_usuario: number, cd_pedido: number): Promise<any> {
    const pedido = await this.prismaService.pEDIDOS.findUnique({
      where: { CD_PEDIDO: cd_pedido },
      select: {
        ...CAMPOS_PEDIDO,
        ITENS_PEDIDO: {
          include: {
            VARIACOES_PRODUTO: {
              select: {
                CD_VARIACAO: true,
                DS_TAMANHO: true,
                CD_SKU: true,
                ...SELECT_FOTO_DA_VARIACAO,
                PRODUTOS: {
                  select: {
                    DS_SLUG: true,
                    NM_PRODUTO: true,
                    ...SELECT_FOTO_DO_PRODUTO,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!pedido) {
      throw new NotFoundException('Pedido não encontrado.');
    }

    if (pedido.CD_USUARIO !== cd_usuario) {
      throw new ForbiddenException('Esse pedido não pertence a você.');
    }

    return { ...pedido, ITENS_PEDIDO: pedido.ITENS_PEDIDO.map(comFotoDoItem) };
  }
}
