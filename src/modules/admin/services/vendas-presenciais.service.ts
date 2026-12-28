import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/services/prisma.service';
import {
  lerData,
  LinhaBruta,
  normalizarLinha,
} from 'src/common/vendas-planilha';
import {
  AtualizarVendaDto,
  CriarVendaDto,
  ImportarVendasDto,
} from '../dto/vendas-presenciais.dto';

const emCentavos = (valor: number) => Math.round(valor * 100) / 100;
const comoData = (s: string) => new Date(`${s}T00:00:00.000Z`);

export interface FiltroVendas {
  page: number;
  limit: number;
  q?: string;
  situacao?: string;
  origem?: string;
  de?: string;
  ate?: string;
}

@Injectable()
export class VendasPresenciaisService {
  constructor(private readonly prismaService: PrismaService) {}

  private dataOuErro(valor?: string): Date | null {
    if (!valor) return null;
    try {
      const s = lerData(valor);
      return s ? comoData(s) : null;
    } catch {
      throw new BadRequestException(`Data "${valor}" inválida.`);
    }
  }

  async listar(f: FiltroVendas) {
    const where: Prisma.VENDAS_PRESENCIAISWhereInput = {};

    if (f.situacao) where.TP_SITUACAO = f.situacao;
    if (f.origem) where.TP_ORIGEM = f.origem;
    const de = this.dataOuErro(f.de);
    const ate = this.dataOuErro(f.ate);
    if (de || ate) {
      where.DT_VENDA = { ...(de ? { gte: de } : {}), ...(ate ? { lte: ate } : {}) };
    }
    const q = f.q?.trim();
    if (q) {
      where.OR = [
        { NM_CLIENTE: { contains: q, mode: 'insensitive' } },
        { NM_PRODUTO: { contains: q, mode: 'insensitive' } },
        { DS_CODIGO: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [dados, total, porSituacao] = await this.prismaService.$transaction([
      this.prismaService.vENDAS_PRESENCIAIS.findMany({
        where,
        skip: (f.page - 1) * f.limit,
        take: f.limit,
        orderBy: [
          { DT_VENDA: { sort: 'desc', nulls: 'last' } },
          { CD_VENDA: 'desc' },
        ],
      }),
      this.prismaService.vENDAS_PRESENCIAIS.count({ where }),
      this.prismaService.vENDAS_PRESENCIAIS.groupBy({
        by: ['TP_SITUACAO'],
        where,
        orderBy: { TP_SITUACAO: 'asc' },
        _sum: { VL_TOTAL: true },
        _count: { _all: true },
      }),
    ]);

    // Totais do filtro inteiro (não só da página). Troca não entra na receita.
    const totais = { recebido: 0, pendente: 0, trocas: 0, cancelado: 0 };
    for (const linha of porSituacao) {
      const valor = Number(linha._sum?.VL_TOTAL ?? 0);
      if (linha.TP_SITUACAO === 'RECEBIDO') totais.recebido = valor;
      if (linha.TP_SITUACAO === 'PENDENTE') totais.pendente = valor;
      if (linha.TP_SITUACAO === 'TROCA') totais.trocas = valor;
      if (linha.TP_SITUACAO === 'CANCELADA') totais.cancelado = valor;
    }

    return {
      data: dados,
      totais,
      meta: {
        total,
        page: f.page,
        limit: f.limit,
        totalPages: Math.ceil(total / f.limit),
      },
    };
  }

  async criar(dto: CriarVendaDto) {
    const data = this.dataOuErro(dto.DT_VENDA) ?? comoData(hojeEmSalvador());
    const baixar = dto.BL_BAIXAR_ESTOQUE === 'S' && !!dto.CD_VARIACAO;
    const situacao = dto.TP_SITUACAO ?? 'RECEBIDO';
    if (baixar && (situacao === 'CANCELADA' || situacao === 'TROCA')) {
      throw new BadRequestException(
        'Só venda recebida ou pendente baixa o estoque.',
      );
    }

    return this.prismaService.$transaction(async (tx) => {
      if (dto.CD_VARIACAO) {
        const existe = await tx.vARIACOES_PRODUTO.findUnique({
          where: { CD_VARIACAO: dto.CD_VARIACAO },
          select: { CD_VARIACAO: true },
        });
        if (!existe) {
          throw new BadRequestException('Peça do catálogo não encontrada.');
        }
      }

      if (baixar) {
        // Confere e baixa no mesmo UPDATE: duas vendas da última peça não
        // passam as duas.
        const { count } = await tx.vARIACOES_PRODUTO.updateMany({
          where: {
            CD_VARIACAO: dto.CD_VARIACAO,
            QT_ESTOQUE: { gte: dto.QT_ITEM },
          },
          data: { QT_ESTOQUE: { decrement: dto.QT_ITEM } },
        });
        if (count === 0) {
          throw new BadRequestException(
            'Estoque insuficiente para essa quantidade.',
          );
        }
      }

      return tx.vENDAS_PRESENCIAIS.create({
        data: {
          DT_VENDA: data,
          NM_CLIENTE: dto.NM_CLIENTE?.trim() || null,
          NM_PRODUTO: dto.NM_PRODUTO.trim(),
          DS_CODIGO: dto.DS_CODIGO?.trim() || null,
          CD_VARIACAO: dto.CD_VARIACAO ?? null,
          BL_BAIXOU_ESTOQUE: baixar ? 'S' : 'N',
          QT_ITEM: dto.QT_ITEM,
          VL_UNITARIO:
            dto.VL_UNITARIO !== undefined ? emCentavos(dto.VL_UNITARIO) : null,
          VL_TOTAL: emCentavos(dto.VL_TOTAL),
          NR_PARCELAS: dto.NR_PARCELAS ?? 1,
          TP_PAGAMENTO: dto.TP_PAGAMENTO ?? null,
          TP_SITUACAO: situacao,
          DS_OBSERVACAO: dto.DS_OBSERVACAO?.trim() || null,
          TP_ORIGEM: 'MANUAL',
        },
      });
    });
  }

  async atualizar(id: number, dto: AtualizarVendaDto) {
    return this.prismaService.$transaction(async (tx) => {
      const venda = await tx.vENDAS_PRESENCIAIS.findUnique({
        where: { CD_VENDA: id },
      });
      if (!venda) throw new NotFoundException('Venda não encontrada.');

      const situacao = dto.TP_SITUACAO;
      let devolverEstoque = false;
      if (situacao && situacao !== venda.TP_SITUACAO) {
        if (venda.TP_SITUACAO === 'CANCELADA' && venda.CD_VARIACAO) {
          // A peça já voltou pro estoque; reabrir exigiria baixar de novo.
          throw new BadRequestException(
            'Venda cancelada não reabre. Lance uma venda nova.',
          );
        }
        devolverEstoque =
          venda.BL_BAIXOU_ESTOQUE === 'S' &&
          !!venda.CD_VARIACAO &&
          (situacao === 'CANCELADA' || situacao === 'TROCA');
      }

      if (devolverEstoque) {
        await tx.vARIACOES_PRODUTO.updateMany({
          where: { CD_VARIACAO: venda.CD_VARIACAO! },
          data: { QT_ESTOQUE: { increment: venda.QT_ITEM } },
        });
      }

      const data = dto.DT_VENDA ? this.dataOuErro(dto.DT_VENDA) : undefined;
      return tx.vENDAS_PRESENCIAIS.update({
        where: { CD_VENDA: id },
        data: {
          ...(data ? { DT_VENDA: data } : {}),
          ...(dto.NM_CLIENTE !== undefined
            ? { NM_CLIENTE: dto.NM_CLIENTE.trim() || null }
            : {}),
          ...(dto.NM_PRODUTO ? { NM_PRODUTO: dto.NM_PRODUTO.trim() } : {}),
          ...(dto.DS_CODIGO !== undefined
            ? { DS_CODIGO: dto.DS_CODIGO.trim() || null }
            : {}),
          ...(dto.VL_TOTAL !== undefined
            ? { VL_TOTAL: emCentavos(dto.VL_TOTAL) }
            : {}),
          ...(dto.NR_PARCELAS ? { NR_PARCELAS: dto.NR_PARCELAS } : {}),
          ...(dto.TP_PAGAMENTO ? { TP_PAGAMENTO: dto.TP_PAGAMENTO } : {}),
          ...(situacao ? { TP_SITUACAO: situacao } : {}),
          ...(dto.DS_OBSERVACAO !== undefined
            ? { DS_OBSERVACAO: dto.DS_OBSERVACAO.trim() || null }
            : {}),
          ...(devolverEstoque ? { BL_BAIXOU_ESTOQUE: 'N' } : {}),
          TS_ATUALIZACAO: new Date(),
        },
      });
    });
  }

  async remover(id: number) {
    return this.prismaService.$transaction(async (tx) => {
      const venda = await tx.vENDAS_PRESENCIAIS.findUnique({
        where: { CD_VENDA: id },
      });
      if (!venda) throw new NotFoundException('Venda não encontrada.');

      if (venda.BL_BAIXOU_ESTOQUE === 'S' && venda.CD_VARIACAO) {
        await tx.vARIACOES_PRODUTO.updateMany({
          where: { CD_VARIACAO: venda.CD_VARIACAO },
          data: { QT_ESTOQUE: { increment: venda.QT_ITEM } },
        });
      }
      await tx.vENDAS_PRESENCIAIS.delete({ where: { CD_VENDA: id } });
      return { removida: id };
    });
  }

  /**
   * Recebe uma leva de linhas da planilha. Cada linha é limpa por
   * `normalizarLinha`; as inválidas voltam com o motivo e as demais entram.
   * Reenviar a mesma planilha não duplica (chave única por linha).
   * Importar histórico NUNCA mexe no estoque.
   */
  async importar(dto: ImportarVendasDto, simular = false) {
    const validas: Prisma.VENDAS_PRESENCIAISCreateManyInput[] = [];
    const erros: { linha: number | null; motivo: string }[] = [];

    for (const bruta of dto.linhas) {
      const resultado = normalizarLinha(bruta as LinhaBruta);
      const numero = Number(bruta.linha);
      if (!resultado.ok) {
        erros.push({
          linha: Number.isFinite(numero) ? numero : null,
          motivo: resultado.erro,
        });
        continue;
      }
      const v = resultado.venda;
      validas.push({
        DT_VENDA: v.DT_VENDA ? comoData(v.DT_VENDA) : null,
        NM_CLIENTE: v.NM_CLIENTE,
        NM_PRODUTO: v.NM_PRODUTO,
        DS_CODIGO: v.DS_CODIGO,
        QT_ITEM: v.QT_ITEM,
        VL_UNITARIO: v.VL_UNITARIO,
        VL_TOTAL: v.VL_TOTAL,
        NR_PARCELAS: v.NR_PARCELAS,
        TP_PAGAMENTO: v.TP_PAGAMENTO,
        TP_SITUACAO: v.TP_SITUACAO,
        DS_OBSERVACAO: v.DS_OBSERVACAO,
        TP_ORIGEM: 'IMPORTACAO',
        DS_LOTE: dto.lote,
        DS_CHAVE_IMPORTACAO: v.DS_CHAVE_IMPORTACAO,
      });
    }

    // Modo "só conferir": diz o que aconteceria, sem gravar nada.
    if (simular) {
      const chaves = validas.map((v) => v.DS_CHAVE_IMPORTACAO as string);
      const existentes = chaves.length
        ? await this.prismaService.vENDAS_PRESENCIAIS.count({
            where: { DS_CHAVE_IMPORTACAO: { in: chaves } },
          })
        : 0;
      return {
        recebidas: dto.linhas.length,
        inseridas: validas.length - existentes,
        jaImportadas: existentes,
        erros,
      };
    }

    let inseridas = 0;
    if (validas.length) {
      const r = await this.prismaService.vENDAS_PRESENCIAIS.createMany({
        data: validas,
        skipDuplicates: true,
      });
      inseridas = r.count;
    }

    return {
      recebidas: dto.linhas.length,
      inseridas,
      jaImportadas: validas.length - inseridas,
      erros,
    };
  }

  async desfazerImportacao(lote: string) {
    if (!/^[a-z0-9-]{8,40}$/.test(lote)) {
      throw new BadRequestException('Lote inválido.');
    }
    const r = await this.prismaService.vENDAS_PRESENCIAIS.deleteMany({
      where: { DS_LOTE: lote, TP_ORIGEM: 'IMPORTACAO' },
    });
    return { removidas: r.count };
  }

  /** Online e presencial lado a lado, mês a mês. */
  async resumo() {
    const meses = await this.prismaService.$queryRaw<
      {
        mes: string;
        pedidos_online: number;
        online: number;
        vendas_presenciais: number;
        presencial: number;
        pendente: number;
        trocas: number;
      }[]
    >`
      WITH online AS (
        SELECT date_trunc('month', "TS_CRIACAO" AT TIME ZONE 'America/Sao_Paulo')::date AS mes,
               COUNT(*)::int AS pedidos,
               COALESCE(SUM("VL_TOTAL"), 0)::float8 AS valor
          FROM "Zephira"."PEDIDOS"
         WHERE "TP_STATUS" IN ('PAGO', 'PROCESSANDO', 'ENVIADO', 'ENTREGUE')
         GROUP BY 1
      ), presencial AS (
        SELECT date_trunc('month', "DT_VENDA")::date AS mes,
               (COUNT(*) FILTER (WHERE "TP_SITUACAO" = 'RECEBIDO'))::int AS vendas,
               COALESCE(SUM("VL_TOTAL") FILTER (WHERE "TP_SITUACAO" = 'RECEBIDO'), 0)::float8 AS recebido,
               COALESCE(SUM("VL_TOTAL") FILTER (WHERE "TP_SITUACAO" = 'PENDENTE'), 0)::float8 AS pendente,
               COALESCE(SUM("VL_TOTAL") FILTER (WHERE "TP_SITUACAO" = 'TROCA'), 0)::float8 AS trocas
          FROM "Zephira"."VENDAS_PRESENCIAIS"
         WHERE "DT_VENDA" IS NOT NULL
         GROUP BY 1
      )
      SELECT to_char(COALESCE(o.mes, p.mes), 'YYYY-MM') AS mes,
             COALESCE(o.pedidos, 0)::int AS pedidos_online,
             COALESCE(o.valor, 0)::float8 AS online,
             COALESCE(p.vendas, 0)::int AS vendas_presenciais,
             COALESCE(p.recebido, 0)::float8 AS presencial,
             COALESCE(p.pendente, 0)::float8 AS pendente,
             COALESCE(p.trocas, 0)::float8 AS trocas
        FROM online o
        FULL JOIN presencial p ON o.mes = p.mes
       ORDER BY COALESCE(o.mes, p.mes) DESC`;

    const semData = await this.prismaService.vENDAS_PRESENCIAIS.aggregate({
      where: { DT_VENDA: null, TP_SITUACAO: 'RECEBIDO' },
      _sum: { VL_TOTAL: true },
      _count: { _all: true },
    });

    return {
      meses,
      semData: {
        vendas: semData._count._all,
        valor: Number(semData._sum.VL_TOTAL ?? 0),
      },
    };
  }

  /** Busca peça do catálogo pra lançar venda ligada ao estoque. */
  async catalogo(q?: string) {
    const termo = q?.trim();
    if (!termo) return [];
    const variacoes = await this.prismaService.vARIACOES_PRODUTO.findMany({
      where: {
        PRODUTOS: { SN_ATIVO: 'S' },
        OR: [
          { PRODUTOS: { NM_PRODUTO: { contains: termo, mode: 'insensitive' } } },
          { CD_SKU: { contains: termo, mode: 'insensitive' } },
        ],
      },
      take: 15,
      select: {
        CD_VARIACAO: true,
        CD_SKU: true,
        DS_TAMANHO: true,
        QT_ESTOQUE: true,
        PRODUTOS: {
          select: {
            NM_PRODUTO: true,
            VL_PRECO: true,
            VL_PRECO_PROMOCIONAL: true,
          },
        },
      },
    });

    return variacoes.map((v) => ({
      CD_VARIACAO: v.CD_VARIACAO,
      NM_PRODUTO: v.PRODUTOS.NM_PRODUTO,
      DS_TAMANHO: v.DS_TAMANHO,
      DS_CODIGO: v.CD_SKU,
      QT_ESTOQUE: v.QT_ESTOQUE,
      VL_UNITARIO: Number(
        v.PRODUTOS.VL_PRECO_PROMOCIONAL ?? v.PRODUTOS.VL_PRECO,
      ),
    }));
  }
}

/** Data de hoje em Salvador (AAAA-MM-DD), pra não virar o dia às 21h (UTC). */
function hojeEmSalvador(): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Bahia',
  }).format(new Date());
}
