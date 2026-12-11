import {
  UnprocessableEntityException,
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { linkDaFoto } from 'src/common/personalizacao-foto';
import { CAMPOS_PEDIDO } from 'src/common/campos-pedido';
import {
  comFotoDoItem,
  SELECT_FOTO_DA_VARIACAO,
  SELECT_FOTO_DO_PRODUTO,
} from 'src/common/foto-item-pedido';
import { PrismaService } from 'src/prisma/services/prisma.service';
import { EmailService } from 'src/common/email/email.service';
import { acertarEstoqueDoPedido } from 'src/common/estoque-pedido';
import {
  ID_SERVICO_RETIRADA,
  SuperFreteService,
} from 'src/modules/loja/services/superfrete.service';
import { UpdatePedidoStatusDto } from '../dto/update-pedido-status.dto';

@Injectable()
export class PedidosService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly superFreteService: SuperFreteService,
    private readonly emailService: EmailService,
  ) {}

  async listaPedidos(page: number, limit: number): Promise<any> {
    const skip = (page - 1) * limit;

    const [pedidos, total] = await this.prismaService.$transaction([
      this.prismaService.pEDIDOS.findMany({
        skip,
        take: limit,
        orderBy: { TS_CRIACAO: 'desc' },
        select: {
          ...CAMPOS_PEDIDO,
          USUARIO: {
            select: { NM_USUARIO: true, DS_EMAIL: true },
          },
        },
      }),
      this.prismaService.pEDIDOS.count(),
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

  async pedidoDetalhes(cd_pedido: number): Promise<any> {
    const idPedido = Number(cd_pedido);

    if (isNaN(idPedido) || idPedido <= 0) {
      throw new BadRequestException(`ID do pedido inválido: ${cd_pedido}`);
    }

    const pedido = await this.prismaService.pEDIDOS.findUnique({
      where: { CD_PEDIDO: idPedido },
      select: {
        ...CAMPOS_PEDIDO,
        USUARIO: {
          select: {
            CD_USUARIO: true,
            NM_USUARIO: true,
            DS_EMAIL: true,
            NR_TELEFONE: true,
          },
        },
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
                    CD_PRODUTO: true,
                    NM_PRODUTO: true,
                    DS_SLUG: true,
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

    const itens = await Promise.all(
      pedido.ITENS_PEDIDO.map(comFotoDoItem).map(async (item: any) => {
        const personalizacao = item.DS_PERSONALIZACAO;
        if (!personalizacao?.FOTO) return item;
        return {
          ...item,
          DS_PERSONALIZACAO: {
            ...personalizacao,
            URL_FOTO: await linkDaFoto(personalizacao.FOTO),
          },
        };
      }),
    );

    return { ...pedido, ITENS_PEDIDO: itens };
  }

  async atualizaStatus(
    cd_pedido: number,
    dto: UpdatePedidoStatusDto,
  ): Promise<any> {
    const idPedido = Number(cd_pedido);

    if (isNaN(idPedido) || idPedido <= 0) {
      throw new BadRequestException(`ID do pedido inválido: ${cd_pedido}`);
    }

    const pedidoExistente = await this.prismaService.pEDIDOS.findUnique({
      where: { CD_PEDIDO: idPedido },
      select: CAMPOS_PEDIDO,
    });

    if (!pedidoExistente) {
      throw new NotFoundException('Pedido não encontrado.');
    }

    // Cancelar pelo admin devolve as peças pro estoque e o uso do cupom;
    // reabrir um pedido cancelado tira de novo (ver common/estoque-pedido.ts).
    return this.prismaService.$transaction(async (tx) => {
      // Só grava se o status ainda for o que foi lido. Dois cliques em
      // "cancelar", ou um webhook chegando junto, não podem devolver o
      // estoque e o cupom duas vezes.
      const { count } = await tx.pEDIDOS.updateMany({
        where: { CD_PEDIDO: idPedido, TP_STATUS: pedidoExistente.TP_STATUS },
        data: {
          TP_STATUS: dto.TP_STATUS,
          CD_RASTREIO: dto.CD_RASTREIO,
          TS_ATUALIZACAO: new Date(),
        },
      });
      if (count === 0) {
        throw new ConflictException(
          'O pedido mudou enquanto você editava. Atualize a página e tente de novo.',
        );
      }
      if (dto.TP_STATUS) {
        await acertarEstoqueDoPedido(
          tx,
          idPedido,
          pedidoExistente.TP_STATUS,
          dto.TP_STATUS,
        );
      }
      return tx.pEDIDOS.findUnique({
        where: { CD_PEDIDO: idPedido },
        select: CAMPOS_PEDIDO,
      });
    });
  }

  /**
   * Refaz a reserva do envio na SuperFrete (não cobra nada) para um pedido
   * que ficou sem ela: a reserva do checkout falha de vez em quando (a API
   * deles cai) e o erro só vai pro log, então o pedido pago ficava sem o
   * botão de etiqueta. O serviço (PAC, SEDEX...) não é guardado no pedido:
   * sem `servico`, escolhe o do preço mais próximo do frete cobrado.
   */
  async reservarEnvio(
    cd_pedido: number,
    nomeCompleto?: string,
    servico?: number,
  ): Promise<any> {
    const pedido = await this.prismaService.pEDIDOS.findUnique({
      where: { CD_PEDIDO: Number(cd_pedido) },
      select: {
        ...CAMPOS_PEDIDO,
        USUARIO: { select: { NM_USUARIO: true } },
        ITENS_PEDIDO: {
          select: {
            NM_PRODUTO_SNAPSHOT: true,
            QT_ITEM: true,
            VL_UNITARIO: true,
          },
        },
      },
    });

    if (!pedido) throw new NotFoundException('Pedido não encontrado.');

    const end = pedido.DS_SNAPSHOT_ENDERECO as any;
    if (!end || end.DS_METODO_ENVIO === 'RETIRADA') {
      throw new BadRequestException(
        'Esse pedido é retirada na loja: não tem envio para reservar.',
      );
    }
    if (pedido.TP_STATUS === 'CANCELADO') {
      throw new BadRequestException('Pedido cancelado.');
    }
    if (pedido.CD_RASTREIO) {
      throw new BadRequestException('Esse pedido já tem o envio reservado.');
    }

    // A SuperFrete recusa destinatário com um nome só ("Karen"). O admin pode
    // informar o nome completo na hora de reservar.
    const nome = (nomeCompleto?.trim() || pedido.USUARIO.NM_USUARIO || '').trim();
    if (nome.split(/\s+/).length < 2) {
      throw new BadRequestException(
        `A SuperFrete exige nome e sobrenome do destinatário. Recebi: "${nome}".`,
      );
    }

    let idServico = servico;
    if (idServico === undefined) {
      const opcoes = (
        await this.superFreteService.calcularFrete(
          end.NR_CEP,
          Number(pedido.VL_SUBTOTAL),
        )
      ).filter((o) => o.idServico !== ID_SERVICO_RETIRADA);
      if (!opcoes.length) {
        throw new ServiceUnavailableException(
          'A SuperFrete não respondeu agora. Tente de novo em alguns minutos.',
        );
      }
      const frete = Number(pedido.VL_FRETE);
      opcoes.sort(
        (a, b) => Math.abs(a.preco - frete) - Math.abs(b.preco - frete),
      );
      idServico = opcoes[0].idServico;
    }

    // O documento (CPF) não entra no snapshot do pedido: vem do endereço
    // salvo da cliente, o mesmo que o checkout usa.
    const enderecoSalvo = await this.prismaService.eNDERECO.findFirst({
      where: {
        CD_USUARIO: pedido.CD_USUARIO,
        NR_CEP: end.NR_CEP,
        NR_NUMERO: end.NR_NUMERO,
      },
      orderBy: { CD_ENDERECO: 'desc' },
      select: { DS_DOCUMENTO: true },
    });

    let envio: { cartId: string; preco: number } | null;
    try {
      envio = await this.superFreteService.reservarEnvio(
        idServico,
        {
          nome,
          cep: end.NR_CEP,
          endereco: end.NM_LOGRADOURO,
          numero: end.NR_NUMERO,
          bairro: end.NM_BAIRRO,
          cidade: end.NM_CIDADE,
          uf: end.DS_UF,
          documento: enderecoSalvo?.DS_DOCUMENTO,
        },
        pedido.ITENS_PEDIDO.map((item) => ({
          nome: item.NM_PRODUTO_SNAPSHOT,
          quantidade: item.QT_ITEM,
          valorUnitario: Number(item.VL_UNITARIO),
        })),
        Number(pedido.VL_TOTAL),
      );
    } catch (err) {
      throw new UnprocessableEntityException(
        `A SuperFrete recusou a reserva: ${String((err as Error)?.message ?? err).slice(0, 300)}`,
      );
    }
    if (!envio) {
      throw new ServiceUnavailableException('SuperFrete não configurada.');
    }

    await this.prismaService.pEDIDOS.update({
      where: { CD_PEDIDO: pedido.CD_PEDIDO },
      data: { CD_RASTREIO: envio.cartId, TS_ATUALIZACAO: new Date() },
      select: { CD_PEDIDO: true },
    });

    return { CD_RASTREIO: envio.cartId, idServico, preco: envio.preco };
  }

  /**
   * Compra a etiqueta de envio no SuperFrete usando a reserva feita no
   * checkout (armazenada em CD_RASTREIO). Ação explícita — cobra da conta
   * SuperFrete de verdade, então só deve ser chamada quando o admin clicar
   * no botão, nunca automaticamente.
   */
  async comprarEtiqueta(cd_pedido: number): Promise<any> {
    const idPedido = Number(cd_pedido);

    const pedido = await this.prismaService.pEDIDOS.findUnique({
      where: { CD_PEDIDO: idPedido },
      select: CAMPOS_PEDIDO,
    });

    if (!pedido) {
      throw new NotFoundException('Pedido não encontrado.');
    }

    if (!pedido.CD_RASTREIO) {
      throw new BadRequestException(
        'Esse pedido não tem um frete reservado no SuperFrete (o cliente pode não ter escolhido frete calculado no checkout).',
      );
    }

    const etiqueta = await this.superFreteService.comprarEtiqueta(
      pedido.CD_RASTREIO,
    );

    if (etiqueta.trackingCode) {
      await this.prismaService.pEDIDOS.update({
        where: { CD_PEDIDO: idPedido },
        data: {
          CD_RASTREIO: etiqueta.trackingCode,
          TS_ATUALIZACAO: new Date(),
        },
        select: { CD_PEDIDO: true },
      });
      void this.emailService.avisarPedido(
        idPedido,
        'enviado',
        etiqueta.trackingCode,
      );
    }

    return etiqueta;
  }
}
