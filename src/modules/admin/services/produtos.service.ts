import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import sharp from 'sharp';
import { supabaseAdmin } from 'src/common/supabase/supabase.provider';
import { PrismaService } from 'src/prisma/services/prisma.service';
import { gerarSlugUnicoProduto } from 'src/common/slug';
import { CreateProdutoDto, CreateVariacaoDto } from '../dto/create-produto.dto';
import { UpdateVariacaoDto } from '../dto/update-produto.dto';

@Injectable()
export class ProdutosService {
  constructor(private readonly prismaService: PrismaService) {}

  private normalizeBigInt<T>(data: T): T {
    return JSON.parse(
      JSON.stringify(data, (_, value) =>
        typeof value === 'bigint' ? Number(value) : value,
      ),
    );
  }

  private async processImageBuffer(file: Express.Multer.File): Promise<Buffer> {
    let inputBuffer = file.buffer;

    const mimeType = file.mimetype?.toLowerCase() || '';
    const originalName = file.originalname?.toLowerCase() || '';
    const isHeic =
      mimeType === 'image/heic' ||
      mimeType === 'image/heif' ||
      originalName.endsWith('.heic');

    if (isHeic) {
      const heicConvert = require('heic-convert');
      // Transforma o HEIC em JPEG puro na memória
      inputBuffer = await heicConvert({
        buffer: file.buffer,
        format: 'JPEG',
        quality: 1, // Mantemos a qualidade em 100% aqui, o Sharp otimiza depois
      });
    }

    // Agora o Sharp recebe um buffer que ele sabe ler (JPEG nativo ou o JPEG convertido do HEIC)
    return await sharp(inputBuffer)
      .rotate() // Corrige orientação baseada no EXIF
      .jpeg({ quality: 80 })
      .toBuffer();
  }

  async createProduto(
    dto: CreateProdutoDto,
    files: Express.Multer.File[],
  ): Promise<any> {
    // 1️⃣ Validação básica
    if (!files || files.length === 0) {
      throw new BadRequestException('Pelo menos uma imagem do produto é obrigatória');
    }

    // 2️⃣ Processamento, conversão (Sharp) e upload de todas as imagens
    const uploadedFileNames: string[] = [];
    const imagensProcessadas: { fileName: string; publicUrl: string }[] = [];

    try {
      for (const file of files) {
        let buffer: Buffer;
        try {
          buffer = await this.processImageBuffer(file);
        } catch (err) {
          console.error('Erro ao processar imagem:', err);
          throw new BadRequestException('Falha ao processar arquivo de imagem');
        }

        const fileName = `produtos/${dto.DS_SLUG}-${Date.now()}-${Math.floor(Math.random() * 1000)}.jpg`;

        const { error: uploadError } = await supabaseAdmin.storage
          .from('imagens-produtos')
          .upload(fileName, buffer, {
            contentType: 'image/jpeg',
            upsert: false,
          });

        if (uploadError) {
          console.error(uploadError);
          throw new InternalServerErrorException('Falha no upload da imagem');
        }

        uploadedFileNames.push(fileName);

        const {
          data: { publicUrl },
        } = supabaseAdmin.storage.from('imagens-produtos').getPublicUrl(fileName);

        imagensProcessadas.push({ fileName, publicUrl });
      }
    } catch (error) {
      if (uploadedFileNames.length > 0) {
        await supabaseAdmin.storage.from('imagens-produtos').remove(uploadedFileNames);
      }
      throw error;
    }

    // 5️⃣ Parse das variações
    let variacoesProcessadas: any[] = [];
    try {
      variacoesProcessadas =
        typeof dto.variacoes === 'string'
          ? JSON.parse(dto.variacoes)
          : dto.variacoes;
    } catch {
      await supabaseAdmin.storage.from('imagens-produtos').remove(uploadedFileNames);
      throw new BadRequestException('Formato inválido das variações');
    }

    // 6️⃣ Conversões
    const precoFormatado = Number(dto.VL_PRECO);
    const categoriaId = Number(dto.CD_CATEGORIA);

    // Endereço gerado aqui a partir do nome (sem perder acento e sem
    // repetir), em vez de confiar no que veio do navegador.
    const slug = await gerarSlugUnicoProduto(this.prismaService, dto.NM_PRODUTO);

    // 7️⃣ TRANSAÇÃO (produto + variações)
    try {
      const produto = await this.prismaService.$transaction(async (tx: any) => {
        // 7.1️⃣ Cria o produto
        const produtoCriado = await tx.pRODUTOS.create({
          data: {
            NM_PRODUTO: dto.NM_PRODUTO,
            DS_SLUG: slug,
            DS_DESCRICAO: dto.DS_DESCRICAO,
            VL_PRECO: precoFormatado,
            SN_ATIVO: 'S',
            DS_METADADOS: {
              personalizavel: dto.SN_PERSONALIZAVEL === 'S',
              tipoPersonalizacao:
                dto.TP_PERSONALIZACAO === 'PULSEIRA' ? 'PULSEIRA' : 'COLAR',
            },
            TS_CRIACAO: new Date(),

            PRODUTOS_CATEGORIA: {
              create: {
                CD_CATEGORIA: categoriaId,
              },
            },

            IMAGENS_PRODUTO: {
              create: imagensProcessadas.map((img, index) => ({
                DS_URL: img.publicUrl,
                SN_PRINCIPAL: index === 0 ? dto.SN_PRINCIPAL : 'N',
                NR_ORDEM: index,
                TS_CRIACAO: new Date(),
              })),
            },
          },
          select: {
            CD_PRODUTO: true,
            DS_SLUG: true,
          },
        });

        const produtoId = produtoCriado.CD_PRODUTO;

        // 7.2️⃣ Cria variações com SKU gerado
        if (variacoesProcessadas.length > 0) {
          await tx.vARIACOES_PRODUTO.createMany({
            data: variacoesProcessadas.map((v: any) => {
              const sku = `${dto.DS_SLUG.toUpperCase()}-${produtoId}-${v.DS_TAMANHO}`;

              return {
                CD_PRODUTO: produtoId,
                CD_SKU: sku,
                DS_TAMANHO: v.DS_TAMANHO,
                QT_ESTOQUE: Number(v.QT_ESTOQUE),
                TS_CRIACAO: new Date(),
              };
            }),
          });
        }

        return produtoCriado;
      });

      return produto;
    } catch (error) {
      // 8️⃣ Rollback do Supabase se falhar
      await supabaseAdmin.storage.from('imagens-produtos').remove(uploadedFileNames);
      throw error;
    }
  }

  async deletaVariacao(cd_variacao: number): Promise<any> {
    const variacoes = await this.prismaService.vARIACOES_PRODUTO.delete({
      where: {
        CD_VARIACAO: Number(cd_variacao),
      },
    });

    return variacoes;
  }

  async deletaProduto(cd_produto: number): Promise<any> {
    const produto = await this.prismaService.pRODUTOS.delete({
      where: {
        CD_PRODUTO: Number(cd_produto),
      },
    });

    return produto;
  }

  async listaProdutos(page = 1, limit = 20): Promise<any> {
    const skip = (page - 1) * limit;

    const [produtos, total] = await this.prismaService.$transaction([
      this.prismaService.pRODUTOS.findMany({
        skip,
        take: limit,
        orderBy: { CD_PRODUTO: 'desc' },
        select: {
          CD_PRODUTO: true,
          NM_PRODUTO: true,
          IMAGENS_PRODUTO: {
            select: {
              DS_URL: true,
            },
          },
        },
      }),
      this.prismaService.pRODUTOS.count(),
    ]);

    return {
      data: produtos,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async createVariacao(
    dto: CreateVariacaoDto,
    produtoId: number,
  ): Promise<any> {
    const sku = `${dto.DS_SLUG.toUpperCase()}-${produtoId}-${dto.DS_TAMANHO}`;
    const variacao = await this.prismaService.vARIACOES_PRODUTO.create({
      data: {
        CD_PRODUTO: Number(produtoId),
        CD_SKU: sku,
        DS_TAMANHO: dto.DS_TAMANHO,
        QT_ESTOQUE: dto.QT_ESTOQUE,
      },
    });

    return variacao;
  }

  async editaVariacao(dto: UpdateVariacaoDto): Promise<any> {
    const variacao = await this.prismaService.vARIACOES_PRODUTO.update({
      where: {
        CD_VARIACAO: Number(dto.CD_VARIACAO),
      },
      data: {
        CD_SKU: dto.CD_SKU,
        DS_TAMANHO: dto.DS_TAMANHO,
        QT_ESTOQUE: dto.QT_ESTOQUE,
      },
    });

    return variacao;
  }

  // async updateProduto(cd_produto: number, dto: any): Promise<any> {
  //   const precoFormatado = dto.VL_PRECO ? Number(dto.VL_PRECO) : undefined;
  //   const categoriaId = dto.CD_CATEGORIA ? Number(dto.CD_CATEGORIA) : undefined;

  //   return await this.prismaService.$transaction(async (tx) => {
  //     const produto = await tx.pRODUTOS.update({
  //       where: { CD_PRODUTO: Number(cd_produto) },
  //       data: {
  //         NM_PRODUTO: dto.NM_PRODUTO,
  //         DS_DESCRICAO: dto.DS_DESCRICAO,
  //         VL_PRECO: precoFormatado,
  //         TS_ATUALIZACAO: new Date(),
  //       },
  //     });

  //     if (categoriaId) {
  //       // Remove categorias antigas e adiciona a nova (assumindo 1 categoria por produto por enquanto baseado no schema)
  //       await tx.pRODUTOS_CATEGORIA.deleteMany({
  //         where: { CD_PRODUTO: Number(cd_produto) },
  //       });

  //       await tx.pRODUTOS_CATEGORIA.create({
  //         data: {
  //           CD_PRODUTO: Number(cd_produto),
  //           CD_CATEGORIA: categoriaId,
  //         },
  //       });
  //     }

  //     return produto;
  //   });
  // }

  async updateProduto(cd_produto: any, dto: any): Promise<any> {
    // 1️⃣ Fail-Fast: Sanitização e Validação do ID
    const idProduto = Number(cd_produto);

    if (isNaN(idProduto) || idProduto <= 0) {
      throw new BadRequestException(
        `ID do produto inválido recebido: ${cd_produto}`,
      );
    }

    const precoFormatado = dto.VL_PRECO ? Number(dto.VL_PRECO) : undefined;
    const categoriaId = dto.CD_CATEGORIA ? Number(dto.CD_CATEGORIA) : undefined;

    // Preço promocional: a loja mostra "de R$ X por R$ Y" e o selo de
    // desconto, e o checkout cobra esse preço. Não veio = não mexe;
    // vazio/0/null = tira a promoção.
    let promocional: number | null | undefined;
    if (dto.VL_PRECO_PROMOCIONAL !== undefined) {
      promocional = Number(dto.VL_PRECO_PROMOCIONAL) > 0 ? Number(dto.VL_PRECO_PROMOCIONAL) : null;
      if (promocional !== null) {
        const precoNormal =
          precoFormatado ??
          Number(
            (
              await this.prismaService.pRODUTOS.findUnique({
                where: { CD_PRODUTO: idProduto },
                select: { VL_PRECO: true },
              })
            )?.VL_PRECO,
          );
        if (!(promocional < precoNormal)) {
          throw new BadRequestException(
            'O preço promocional precisa ser menor que o preço normal.',
          );
        }
      }
    }

    return await this.prismaService.$transaction(async (tx: any) => {
      // Mantém o que mais houver em DS_METADADOS.
      let metadados: Record<string, unknown> | undefined;
      if (
        dto.SN_PERSONALIZAVEL !== undefined ||
        dto.TP_PERSONALIZACAO !== undefined
      ) {
        const atual = await tx.pRODUTOS.findUnique({
          where: { CD_PRODUTO: idProduto },
          select: { DS_METADADOS: true },
        });
        metadados = {
          ...(atual?.DS_METADADOS ?? {}),
          ...(dto.SN_PERSONALIZAVEL !== undefined
            ? { personalizavel: dto.SN_PERSONALIZAVEL === 'S' }
            : {}),
          ...(dto.TP_PERSONALIZACAO !== undefined
            ? { tipoPersonalizacao: dto.TP_PERSONALIZACAO }
            : {}),
        };
      }

      const produto = await tx.pRODUTOS.update({
        where: { CD_PRODUTO: idProduto }, // Usa a variável limpa
        data: {
          DS_METADADOS: metadados,
          NM_PRODUTO: dto.NM_PRODUTO,
          DS_DESCRICAO: dto.DS_DESCRICAO,
          VL_PRECO: precoFormatado,
          VL_PRECO_PROMOCIONAL: promocional,
          TS_ATUALIZACAO: new Date(),
        },
      });

      if (categoriaId) {
        await tx.pRODUTOS_CATEGORIA.deleteMany({
          where: { CD_PRODUTO: idProduto }, // Usa a variável limpa
        });

        await tx.pRODUTOS_CATEGORIA.create({
          data: {
            CD_PRODUTO: idProduto, // Usa a variável limpa
            CD_CATEGORIA: categoriaId,
          },
        });
      }

      return produto;
    });
  }

  async uploadImagensProduto(
    cd_produto: number,
    files: Express.Multer.File[],
    ds_slug: string,
  ): Promise<any> {
    const uploadedImages: any[] = [];

    for (const file of files) {
      // Processamento e Conversão da Imagem com Sharp
      let buffer: Buffer;
      try {
        buffer = await this.processImageBuffer(file);
      } catch (err) {
        console.error('Erro ao processar imagem:', err);
        continue; // Pula essa imagem se der erro
      }

      const fileName = `produtos/${ds_slug}-${Date.now()}-${Math.floor(Math.random() * 1000)}.jpg`;

      const { error: uploadError } = await supabaseAdmin.storage
        .from('imagens-produtos')
        .upload(fileName, buffer, {
          contentType: 'image/jpeg',
          upsert: false,
        });

      if (uploadError) {
        console.error(uploadError);
        continue;
      }

      const {
        data: { publicUrl },
      } = supabaseAdmin.storage.from('imagens-produtos').getPublicUrl(fileName);

      const imagem = await this.prismaService.iMAGENS_PRODUTO.create({
        data: {
          CD_PRODUTO: Number(cd_produto),
          DS_URL: publicUrl,
          SN_PRINCIPAL: 'N',
          TS_CRIACAO: new Date(),
        },
      });

      uploadedImages.push(imagem);
    }

    return uploadedImages;
  }

  /** Fotos só dessa variação (ex: as fotos da cor "Azul claro" de um brinco). */
  async listaImagensVariacao(cd_variacao: number): Promise<any[]> {
    return this.prismaService.iMAGENS_PRODUTO.findMany({
      where: { CD_VARIACAO: Number(cd_variacao) },
      orderBy: { CD_IMAGEM: 'asc' },
      select: { CD_IMAGEM: true, DS_URL: true },
    });
  }

  /**
   * Sobe fotos presas a uma variação (uma cor, por exemplo): a loja troca a
   * galeria pra essas fotos quando o cliente escolhe essa variação. Mesmo
   * processamento (sharp) e bucket das fotos gerais do produto.
   */
  async uploadImagensVariacao(
    cd_variacao: number,
    files: Express.Multer.File[],
  ): Promise<any[]> {
    const variacao = await this.prismaService.vARIACOES_PRODUTO.findUnique({
      where: { CD_VARIACAO: Number(cd_variacao) },
      select: { CD_PRODUTO: true, DS_TAMANHO: true },
    });
    if (!variacao) {
      throw new BadRequestException('Variação não encontrada.');
    }

    const uploadedImages: any[] = [];
    for (const file of files) {
      let buffer: Buffer;
      try {
        buffer = await this.processImageBuffer(file);
      } catch (err) {
        console.error('Erro ao processar imagem:', err);
        continue;
      }

      const slugParte = variacao.DS_TAMANHO.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const fileName = `produtos/variacao-${cd_variacao}-${slugParte}-${Date.now()}-${Math.floor(Math.random() * 1000)}.jpg`;

      const { error: uploadError } = await supabaseAdmin.storage
        .from('imagens-produtos')
        .upload(fileName, buffer, { contentType: 'image/jpeg', upsert: false });

      if (uploadError) {
        console.error(uploadError);
        continue;
      }

      const {
        data: { publicUrl },
      } = supabaseAdmin.storage.from('imagens-produtos').getPublicUrl(fileName);

      const imagem = await this.prismaService.iMAGENS_PRODUTO.create({
        data: {
          CD_PRODUTO: variacao.CD_PRODUTO,
          CD_VARIACAO: Number(cd_variacao),
          DS_URL: publicUrl,
          SN_PRINCIPAL: 'N',
          TS_CRIACAO: new Date(),
        },
      });

      uploadedImages.push(imagem);
    }

    return uploadedImages;
  }

  async deleteImagemProduto(cd_imagem: number): Promise<any> {
    const imagem = await this.prismaService.iMAGENS_PRODUTO.findUnique({
      where: { CD_IMAGEM: Number(cd_imagem) },
    });

    if (!imagem) {
      throw new BadRequestException('Imagem não encontrada');
    }

    // Extrair o nome do arquivo da URL para deletar no Supabase
    // Exemplo de URL: https://xyz.supabase.co/storage/v1/object/public/imagens-produtos/produtos/slug-123.jpg
    const urlParts = imagem.DS_URL.split('/');
    const fileName = `produtos/${urlParts[urlParts.length - 1]}`;

    await supabaseAdmin.storage.from('imagens-produtos').remove([fileName]);

    return await this.prismaService.iMAGENS_PRODUTO.delete({
      where: { CD_IMAGEM: Number(cd_imagem) },
    });
  }

  async setImagemPrincipal(
    cd_imagem: number,
    cd_produto: number,
  ): Promise<any> {
    const imagem = await this.prismaService.iMAGENS_PRODUTO.findUnique({
      where: { CD_IMAGEM: Number(cd_imagem) },
      select: { CD_VARIACAO: true },
    });
    if (imagem?.CD_VARIACAO) {
      throw new BadRequestException(
        'Essa foto é de uma variação específica e não pode virar a capa do produto.',
      );
    }

    return await this.prismaService.$transaction(async (tx: any) => {
      // Remove principal só das fotos gerais do produto (CD_VARIACAO nulo):
      // a capa listada na loja nunca é uma foto de variação (cor/tamanho).
      // O valor de verdade usado em todo o resto do sistema é 'S'/'N', não
      // '1'/'0' — gravar '1' aqui deixava a imagem "principal" sem nenhuma
      // query de leitura reconhecer ela como capa.
      await tx.iMAGENS_PRODUTO.updateMany({
        where: { CD_PRODUTO: Number(cd_produto), CD_VARIACAO: null },
        data: { SN_PRINCIPAL: 'N' },
      });

      // Define a nova principal
      return await tx.iMAGENS_PRODUTO.update({
        where: { CD_IMAGEM: Number(cd_imagem) },
        data: { SN_PRINCIPAL: 'S' },
      });
    });
  }

  /**
   * "Descontão": aplica um % de desconto em cima do preço normal de várias
   * peças de uma vez (todas as ativas, ou só de uma categoria), preenchendo
   * VL_PRECO_PROMOCIONAL. Sempre recalcula a partir de VL_PRECO — rodar de
   * novo com outro percentual substitui o desconto anterior, não acumula.
   * Precisa de SQL cru: o Prisma não faz UPDATE com valor de outra coluna
   * (`SET x = y * 0.8`) via updateMany.
   */
  async aplicarPromocaoEmMassa(
    percentual: number,
    categoriaId?: number,
  ): Promise<{ produtosAfetados: number }> {
    if (!Number.isFinite(percentual) || percentual <= 0 || percentual > 90) {
      throw new BadRequestException(
        'O desconto precisa ser maior que 0% e no máximo 90%.',
      );
    }

    const fator = 1 - percentual / 100;
    const afetados = categoriaId
      ? await this.prismaService.$executeRaw`
          UPDATE "Zephira"."PRODUTOS"
             SET "VL_PRECO_PROMOCIONAL" = ROUND("VL_PRECO" * ${fator}, 2),
                 "TS_ATUALIZACAO" = now()
           WHERE "SN_ATIVO" = 'S'
             AND "CD_PRODUTO" IN (
               SELECT "CD_PRODUTO" FROM "Zephira"."PRODUTOS_CATEGORIA"
                WHERE "CD_CATEGORIA" = ${categoriaId}
             )`
      : await this.prismaService.$executeRaw`
          UPDATE "Zephira"."PRODUTOS"
             SET "VL_PRECO_PROMOCIONAL" = ROUND("VL_PRECO" * ${fator}, 2),
                 "TS_ATUALIZACAO" = now()
           WHERE "SN_ATIVO" = 'S'`;

    return { produtosAfetados: afetados };
  }

  /** Encerra o descontão: limpa o preço promocional (todas, ou por categoria). */
  async removerPromocaoEmMassa(
    categoriaId?: number,
  ): Promise<{ produtosAfetados: number }> {
    const afetados = categoriaId
      ? await this.prismaService.$executeRaw`
          UPDATE "Zephira"."PRODUTOS"
             SET "VL_PRECO_PROMOCIONAL" = NULL, "TS_ATUALIZACAO" = now()
           WHERE "VL_PRECO_PROMOCIONAL" IS NOT NULL
             AND "CD_PRODUTO" IN (
               SELECT "CD_PRODUTO" FROM "Zephira"."PRODUTOS_CATEGORIA"
                WHERE "CD_CATEGORIA" = ${categoriaId}
             )`
      : await this.prismaService.$executeRaw`
          UPDATE "Zephira"."PRODUTOS"
             SET "VL_PRECO_PROMOCIONAL" = NULL, "TS_ATUALIZACAO" = now()
           WHERE "VL_PRECO_PROMOCIONAL" IS NOT NULL`;

    return { produtosAfetados: afetados };
  }
}
