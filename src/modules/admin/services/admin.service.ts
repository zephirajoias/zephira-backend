import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { USUARIO } from '@prisma/client';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import * as bcrypt from 'bcrypt';
import { PrismaService } from 'src/prisma/services/prisma.service';
import { CreateAdminDto, loginAdminDto } from '../dto/create-admin.dto';
import {
  UpdateAdminDto,
  UpdateMeuPerfilDto,
  UpdatePasswordDto,
} from '../dto/update-admin.dto';

@Injectable()
export class AdminService {
  // SOLUÇÃO 2: Tipagem flexível para acalmar o TypeScript
  private supabase: SupabaseClient<any, any, any>;

  constructor(
    private readonly prismaService: PrismaService,
    private jwtService: JwtService,
  ) {
    this.supabase = createClient(
      process.env.SUPABASE_URL as string,
      process.env.SUPABASE_SERVICE_ROLE_KEY as string,
    );
  }

  // Se createUser falhar porque o e-mail já existe no Supabase (ex: uma
  // migração anterior criou o usuário lá mas não terminou de salvar o
  // vínculo local por causa de timeout/instabilidade), retorna true em vez
  // de deixar a conta tentando recriar um usuário que já existe pra sempre.
  private ehErroDeEmailJaExistente(error: any): boolean {
    return (
      error?.code === 'email_exists' ||
      /already.*registered/i.test(error?.message ?? '')
    );
  }

  // Busca o usuário no Supabase Auth pelo e-mail. Só usado quando
  // createUser já disse que ele existe, então isso é sempre um "achar de
  // novo", não uma tentativa de adivinhar se existe.
  private async buscarUsuarioSupabasePorEmail(
    email: string,
  ): Promise<{ id: string } | null> {
    const { data, error } = await this.supabase.auth.admin.listUsers({
      page: 1,
      perPage: 200,
    });

    if (error) return null;

    return (
      data.users.find(
        (u: any) => u.email?.toLowerCase() === email.toLowerCase(),
      ) ?? null
    );
  }

  async create(createAdminDto: CreateAdminDto): Promise<USUARIO> {
    const verificarAdmin = await this.prismaService.uSUARIO.findUnique({
      where: { DS_EMAIL: createAdminDto.DS_EMAIL },
    });

    if (verificarAdmin) {
      throw new ConflictException(
        'Já existe um administrador com este e-mail.',
      );
    }

    const ADMIN = 'ADMIN';

    const salt = 10;
    const hashSenha = await bcrypt.hash(createAdminDto.DS_SENHA, salt);

    return this.prismaService.uSUARIO.create({
      data: {
        NM_USUARIO: createAdminDto.NM_USUARIO,
        DS_EMAIL: createAdminDto.DS_EMAIL,
        DS_SENHA_HASH: hashSenha,
        TP_PERFIL: ADMIN,
        NR_TELEFONE: createAdminDto.NR_TELEFONE,
        TS_CRIACAO: new Date(),
        TS_ATUALIZACAO: new Date(),
      },
    });
  }

  async updateAdmin(id: number, dto: UpdateAdminDto): Promise<USUARIO> {
    const admin = await this.prismaService.uSUARIO.findUnique({
      where: { CD_USUARIO: id },
    });

    if (!admin || admin.TP_PERFIL !== 'ADMIN') {
      throw new NotFoundException('Administrador não encontrado.');
    }

    const senhaHash = dto.DS_SENHA
      ? await bcrypt.hash(dto.DS_SENHA, 10)
      : undefined;

    return this.prismaService.uSUARIO.update({
      where: { CD_USUARIO: id },
      data: {
        NM_USUARIO: dto.NM_USUARIO,
        NR_TELEFONE: dto.NR_TELEFONE,
        TP_PERFIL: dto.TP_PERFIL,
        DS_SENHA_HASH: senhaHash,
        TS_ATUALIZACAO: new Date(),
      },
    });
  }

  async updateMeuPerfil(id: number, dto: UpdateMeuPerfilDto): Promise<USUARIO> {
    if (dto.DS_EMAIL) {
      const emailEmUso = await this.prismaService.uSUARIO.findUnique({
        where: { DS_EMAIL: dto.DS_EMAIL },
      });

      if (emailEmUso && emailEmUso.CD_USUARIO !== id) {
        throw new ConflictException('Este e-mail já está em uso.');
      }
    }

    return this.prismaService.uSUARIO.update({
      where: { CD_USUARIO: id },
      data: {
        NM_USUARIO: dto.NM_USUARIO,
        DS_EMAIL: dto.DS_EMAIL,
        TS_ATUALIZACAO: new Date(),
      },
    });
  }

  async deleteAdmin(id: number): Promise<void> {
    await this.prismaService.uSUARIO.delete({
      where: { CD_USUARIO: Number(id) },
    });
  }

  async authAdmin(loginAdminDto: loginAdminDto) {
    // 1. Busca o usuário no banco local (Prisma)
    const user = await this.prismaService.uSUARIO.findUnique({
      where: { DS_EMAIL: loginAdminDto.DS_EMAIL },
    });

    if (!user) {
      throw new UnauthorizedException('Credenciais inválidas.');
    }

    // 2. VERIFICAÇÃO DE USUÁRIO ANTIGO (Ainda não migrado pro Supabase)
    if (!user.CD_AUTH_SUPABASE) {
      // 2.1 Verifica a senha usando a lógica antiga (bcrypt)
      const isPasswordMatching = await bcrypt.compare(
        loginAdminDto.DS_SENHA,
        user.DS_SENHA_HASH,
      );

      if (!isPasswordMatching) {
        throw new UnauthorizedException('Credenciais inválidas.');
      }

      // 2.2 Migração Silenciosa: Cria a conta dele no Supabase
      const { data: authData, error: authError } =
        await this.supabase.auth.admin.createUser({
          email: loginAdminDto.DS_EMAIL,
          password: loginAdminDto.DS_SENHA,
          email_confirm: true,
        });

      let supabaseUserId: string;

      if (!authError) {
        supabaseUserId = authData.user.id;
      } else if (this.ehErroDeEmailJaExistente(authError)) {
        // A conta já existe no Supabase (provavelmente uma migração
        // anterior que não terminou de salvar o vínculo local). Acha o
        // usuário e sincroniza a senha com a que acabou de ser validada
        // pelo bcrypt, pra garantir que os dois lados batem daqui pra frente.
        const existente = await this.buscarUsuarioSupabasePorEmail(
          loginAdminDto.DS_EMAIL,
        );

        if (!existente) {
          throw new ConflictException(
            `Erro ao migrar usuário: ${authError.message}`,
          );
        }

        await this.supabase.auth.admin.updateUserById(existente.id, {
          password: loginAdminDto.DS_SENHA,
        });

        supabaseUserId = existente.id;
      } else {
        throw new ConflictException(
          `Erro ao migrar usuário: ${authError.message}`,
        );
      }

      // 2.3 Atualiza o banco salvando o ID do Supabase
      await this.prismaService.uSUARIO.update({
        where: { CD_USUARIO: user.CD_USUARIO },
        data: { CD_AUTH_SUPABASE: supabaseUserId },
      });
    } else {
      // 3. SE O USUÁRIO JÁ FOI MIGRADO (Ou é um usuário novo)
      // Valida a senha usando o cofre do Supabase
      const { error } = await this.supabase.auth.signInWithPassword({
        email: loginAdminDto.DS_EMAIL,
        password: loginAdminDto.DS_SENHA,
      });

      if (error) {
        throw new UnauthorizedException('Credenciais inválidas.');
      }
    }

    // 4. GERAÇÃO DO SEU JWT CUSTOMIZADO (NestJS)
    // Chegando aqui, a senha tá validada (seja pelo bcrypt ou pelo Supabase)
    const payload = {
      sub: user.CD_USUARIO,
      email: user.DS_EMAIL,
      roles: user.TP_PERFIL,
      name: user.NM_USUARIO,
    };

    const access_token = this.jwtService.sign(payload);

    // Decodificamos o token recém-criado para pegar o 'exp' gerado automaticamente
    const decoded: any = this.jwtService.decode(access_token);

    return {
      access_token,
      expires_at: decoded.exp, // Retorna o timestamp (ex: 1715832000)
      user: {
        name: user.NM_USUARIO,
        role: user.TP_PERFIL,
      },
    };
  }

  async findAdminByEmail(email: string): Promise<USUARIO> {
    const user = await this.prismaService.uSUARIO.findUnique({
      where: { DS_EMAIL: email },
    });

    if (!user) {
      throw new UnauthorizedException(
        'Esta conta Google não tem acesso administrativo.',
      );
    }

    if (user.TP_PERFIL !== 'ADMIN') {
      throw new UnauthorizedException(
        'Esta conta não tem privilégios de administrador.',
      );
    }

    return user;
  }

  generateAdminToken(user: USUARIO) {
    const payload = {
      sub: user.CD_USUARIO,
      email: user.DS_EMAIL,
      roles: user.TP_PERFIL,
      name: user.NM_USUARIO,
    };

    const access_token = this.jwtService.sign(payload);
    const decoded: any = this.jwtService.decode(access_token);

    return {
      access_token,
      expires_at: decoded.exp,
      user: {
        name: user.NM_USUARIO,
        role: user.TP_PERFIL,
      },
    };
  }

  async listaAdmin(): Promise<any> {
    const admin = await this.prismaService.uSUARIO.findMany({
      where: { TP_PERFIL: 'ADMIN' },
    });
    return admin;
  }

  async painelAdmin(): Promise<{
    totalPedidos: number;
    novoPedidos: number;
    dashboard: any;
  }> {
    function toNumber(value: any): number {
      if (typeof value === 'bigint') return Number(value);
      return value ?? 0;
    }

    const resultadoRaw = await this.prismaService.$queryRaw<
      Array<{
        vl_vendas_atual: number;
        pc_crescimento_vendas: number;
        qt_pedidos_hoje: number;
        pc_crescimento_pedidos: number;
        qt_clientes_ativos: number;
        pc_crescimento_clientes: number;
        qt_alerta_estoque: number;
      }>
    >`WITH periodos AS (
    SELECT 
        DATE_TRUNC('month', CURRENT_DATE) AS inicio_mes_atual,
        DATE_TRUNC('month', CURRENT_DATE - INTERVAL '1 month') AS inicio_mes_anterior,
        DATE_TRUNC('month', CURRENT_DATE) - INTERVAL '1 second' AS fim_mes_anterior,
        CURRENT_DATE AS hoje,
        CURRENT_DATE - INTERVAL '1 day' AS ontem
),
metricas_vendas AS (
    SELECT
        COALESCE(
            SUM(
                CASE 
                    WHEN P."TS_CRIACAO" >= ps.inicio_mes_atual
                    THEN P."VL_TOTAL" 
                    ELSE 0 
                END
            ), 0
        ) AS VL_VENDAS_ATUAL,

        COALESCE(
            SUM(
                CASE 
                    WHEN P."TS_CRIACAO" >= ps.inicio_mes_anterior 
                     AND P."TS_CRIACAO" <= ps.fim_mes_anterior
                    THEN P."VL_TOTAL" 
                    ELSE 0 
                END
            ), 0
        ) AS VL_VENDAS_ANTERIOR
    FROM
        "Zephira"."PEDIDOS" P,
		periodos ps
    WHERE
        P."TP_STATUS" NOT IN ('CANCELADO', 'DEVOLVIDO')
),
metricas_pedidos AS(
	SELECT
		COUNT(CASE WHEN DATE("TS_CRIACAO") = ps.hoje THEN 1 END) as qt_pedidos_hoje,
		COUNT(CASE WHEN DATE("TS_CRIACAO") = ps.ontem THEN 1 END) as qt_pedidos_ontem
	FROM
		"Zephira"."PEDIDOS" P,
		periodos ps
),
metricas_clientes AS(
	SELECT
		COUNT(*) as qt_clientes_total,
		COUNT(CASE WHEN U."TS_CRIACAO" >= (NOW() - INTERVAL '30 days') THEN 1 END) as qt_clientes_novos
	FROM
		"Zephira"."USUARIO" U
	WHERE
		U."TP_PERFIL" = 'USUARIO'
),
metricas_estoque AS(
	SELECT
		COUNT(*) as qt_alerta_estoque
	FROM
		"Zephira"."VARIACOES_PRODUTO" VP
	WHERE
		VP."QT_ESTOQUE" <= 5
)
SELECT 
    -- 1. Vendas
    v.VL_VENDAS_ATUAL        AS vl_vendas_atual,
    CASE 
        WHEN v.VL_VENDAS_ANTERIOR = 0 THEN 100
        ELSE ROUND(
            ((v.VL_VENDAS_ATUAL - v.VL_VENDAS_ANTERIOR) / v.VL_VENDAS_ANTERIOR) * 100,
            1
        )
    END                     AS pc_crescimento_vendas,

    -- 2. Pedidos
    pe.qt_pedidos_hoje      AS qt_pedidos_hoje,
    CASE 
        WHEN pe.qt_pedidos_ontem = 0 THEN 100 
        ELSE ROUND(
            ((pe.qt_pedidos_hoje - pe.qt_pedidos_ontem)::DECIMAL / pe.qt_pedidos_ontem) * 100,
            1
        )
    END                     AS pc_crescimento_pedidos,

    -- 3. Clientes
    c.qt_clientes_total     AS qt_clientes_ativos,
    ROUND(
        (c.qt_clientes_novos::DECIMAL / NULLIF(c.qt_clientes_total, 0)) * 100,
        1
    )                       AS pc_crescimento_clientes,

    -- 4. Estoque
    e.qt_alerta_estoque     AS qt_alerta_estoque

FROM 
    metricas_vendas v, 
    metricas_pedidos pe, 
    metricas_clientes c, 
    metricas_estoque e`;

    // 2. Extrai o primeiro item do array (o objeto de métricas)
    const metricas = resultadoRaw[0] || {};

    // 3. Busca os outros dados que você já tinha (exemplos baseados no que conversamos antes)
    const totalPedidos = await this.prismaService.pEDIDOS.count();

    const trintaDiasAtras = new Date();
    trintaDiasAtras.setDate(trintaDiasAtras.getDate() - 30);
    const novoPedidos = await this.prismaService.pEDIDOS.count({
      where: { TS_CRIACAO: { gte: trintaDiasAtras } },
    });

    // 4. Retorna tudo estruturado
    return {
      totalPedidos: toNumber(totalPedidos),
      novoPedidos: toNumber(novoPedidos),
      dashboard: {
        vendas: {
          valorAtual: toNumber(metricas.vl_vendas_atual),
          porcentagemCrescimento: Number(metricas.pc_crescimento_vendas) || 0,
        },
        pedidos: {
          quantidadeHoje: toNumber(metricas.qt_pedidos_hoje),
          porcentagemCrescimento: Number(metricas.pc_crescimento_pedidos) || 0,
        },
        clientes: {
          totalAtivos: toNumber(metricas.qt_clientes_ativos),
          porcentagemNovos: Number(metricas.pc_crescimento_clientes) || 0,
        },
        estoque: {
          alertas: toNumber(metricas.qt_alerta_estoque),
        },
      },
    };
  }

  async painelPedidos(): Promise<{
    dashboard: {
      pendentes: {
        quantidade: number;
        tendencia: number;
      };
      receitaHoje: {
        valor: number;
        tendencia: number;
      };
      aEnviar: {
        quantidade: number;
        tendencia: number;
      };
      devolucoes: {
        quantidade: number;
        tendencia: number;
      };
    };
  }> {
    const resultadoRaw = await this.prismaService.$queryRaw<
      Array<{
        qt_pendentes_hoje: number;
        pc_tendencia_pendentes: number;
        vl_receita_hoje: number;
        pc_tendencia_receita: number;
        qt_a_enviar: number;
        pc_tendencia_envio: number;
        qt_devolucoes: number;
        pc_tendencia_devolucoes: number;
      }>
    >`WITH periodos AS (
    SELECT 
        CURRENT_DATE AS hoje,
        CURRENT_DATE - INTERVAL '1 day' AS ontem
),
metricas_pendentes AS (
    SELECT
        COUNT(CASE WHEN P."TP_STATUS" = 'PENDENTE' AND DATE(P."TS_CRIACAO") = ps.hoje THEN 1 END) as qt_pendentes_hoje,
        COUNT(CASE WHEN P."TP_STATUS" = 'PENDENTE' AND DATE(P."TS_CRIACAO") = ps.ontem THEN 1 END) as qt_pendentes_ontem
    FROM
        "Zephira"."PEDIDOS" P,
        periodos ps
),
metricas_receita AS (
    SELECT
        COALESCE(
            SUM(
                CASE 
                    WHEN DATE(P."TS_CRIACAO") = ps.hoje 
                     AND P."TP_STATUS" NOT IN ('CANCELADO', 'DEVOLVIDO')
                    THEN P."VL_TOTAL" 
                    ELSE 0 
                END
            ), 0
        ) AS vl_receita_hoje,

        COALESCE(
            SUM(
                CASE 
                    WHEN DATE(P."TS_CRIACAO") = ps.ontem 
                     AND P."TP_STATUS" NOT IN ('CANCELADO', 'DEVOLVIDO')
                    THEN P."VL_TOTAL" 
                    ELSE 0 
                END
            ), 0
        ) AS vl_receita_ontem
    FROM
        "Zephira"."PEDIDOS" P,
        periodos ps
),
metricas_envio AS (
    SELECT
        -- Total acumulado na fila (Backlog)
        COUNT(CASE WHEN P."TP_STATUS" IN ('PAGO', 'PROCESSANDO') THEN 1 END) as qt_enviar_total,
        -- Base comparativa (ex: quantos entraram nessa fila ontem)
        COUNT(CASE WHEN P."TP_STATUS" IN ('PAGO', 'PROCESSANDO') AND DATE(P."TS_CRIACAO") = ps.ontem THEN 1 END) as qt_enviar_base
    FROM
        "Zephira"."PEDIDOS" P,
        periodos ps
),
metricas_devolucoes AS (
    SELECT
        COUNT(CASE WHEN P."TP_STATUS" = 'DEVOLVIDO' AND DATE(P."TS_ATUALIZACAO") = ps.hoje THEN 1 END) as qt_devolucoes_hoje,
        COUNT(CASE WHEN P."TP_STATUS" = 'DEVOLVIDO' AND DATE(P."TS_ATUALIZACAO") = ps.ontem THEN 1 END) as qt_devolucoes_ontem
    FROM
        "Zephira"."PEDIDOS" P,
        periodos ps
)
SELECT 
    -- 1. Pedidos Pendentes
    mp.qt_pendentes_hoje        AS qt_pendentes_hoje,
    CASE 
        WHEN mp.qt_pendentes_ontem = 0 THEN 0 -- Se ontem foi 0, crescimento é relativo
        ELSE ROUND(
            ((mp.qt_pendentes_hoje - mp.qt_pendentes_ontem)::DECIMAL / mp.qt_pendentes_ontem) * 100,
            1
        )
    END                         AS pc_tendencia_pendentes,

    -- 2. Receita Hoje
    mr.vl_receita_hoje          AS vl_receita_hoje,
    CASE 
        WHEN mr.vl_receita_ontem = 0 THEN 100 
        ELSE ROUND(
            ((mr.vl_receita_hoje - mr.vl_receita_ontem) / mr.vl_receita_ontem) * 100,
            1
        )
    END                         AS pc_tendencia_receita,

    -- 3. A Enviar (Backlog)
    me.qt_enviar_total          AS qt_a_enviar,
    CASE 
        WHEN me.qt_enviar_base = 0 THEN 0
        ELSE ROUND(
            ((me.qt_enviar_total - me.qt_enviar_base)::DECIMAL / me.qt_enviar_base) * 100,
            1
        )
    END                         AS pc_tendencia_envio,

    -- 4. Devoluções
    md.qt_devolucoes_hoje       AS qt_devolucoes,
    CASE 
        WHEN md.qt_devolucoes_ontem = 0 THEN 0 
        ELSE ROUND(
            ((md.qt_devolucoes_hoje - md.qt_devolucoes_ontem)::DECIMAL / md.qt_devolucoes_ontem) * 100,
            1
        )
    END                         AS pc_tendencia_devolucoes

FROM 
    metricas_pendentes mp, 
    metricas_receita mr, 
    metricas_envio me, 
    metricas_devolucoes md`;

    const metricas = resultadoRaw[0];

    const dashboard = {
      pendentes: {
        quantidade: Number(metricas.qt_pendentes_hoje),
        tendencia: Number(metricas.pc_tendencia_pendentes),
      },
      receitaHoje: {
        valor: Number(metricas.vl_receita_hoje),
        tendencia: Number(metricas.pc_tendencia_receita),
      },
      aEnviar: {
        quantidade: Number(metricas.qt_a_enviar),
        tendencia: Number(metricas.pc_tendencia_envio),
      },
      devolucoes: {
        quantidade: Number(metricas.qt_devolucoes),
        tendencia: Number(metricas.pc_tendencia_devolucoes),
      },
    };

    // Segurança defensiva
    if (!metricas) {
      return {
        dashboard: {
          pendentes: { quantidade: 0, tendencia: 0 },
          receitaHoje: { valor: 0, tendencia: 0 },
          aEnviar: { quantidade: 0, tendencia: 0 },
          devolucoes: { quantidade: 0, tendencia: 0 },
        },
      };
    }

    return {
      dashboard,
    };
  }

  async pedidosRecentes(): Promise<any[]> {
    const pedidos = await this.prismaService.$queryRaw<
      Array<{
        id: string;
        produto: string;
        usuario: string;
        data: string;
        valor: number;
        status: string;
        cor: string;
      }>
    >`SELECT
    '#ORD-' || p."CD_PEDIDO" AS id,
    COALESCE(
        (SELECT ip."NM_PRODUTO_SNAPSHOT"
         FROM "Zephira"."ITENS_PEDIDO" ip
         WHERE ip."CD_PEDIDO" = p."CD_PEDIDO"
         LIMIT 1),
         'Mix de Produtos'
    ) AS produto,
    u."NM_USUARIO" AS usuario,
    TO_CHAR(p."TS_CRIACAO", 'DD Mon') AS data,
    p."VL_TOTAL" AS valor,
    p."TP_STATUS" AS status,
    CASE
        WHEN p."TP_STATUS" = 'PENDENTE' THEN 'yellow'
        WHEN p."TP_STATUS" = 'ENVIADO' THEN 'blue'
        WHEN p."TP_STATUS" = 'ENTREGUE' THEN 'green'
        ELSE 'yellow'
    END as cor
FROM
    "Zephira"."PEDIDOS" p,
	"Zephira"."USUARIO" u
WHERE
	U."CD_USUARIO" = p."CD_USUARIO"
ORDER BY
    p."TS_CRIACAO" DESC
LIMIT 5;`;

    return pedidos;
  }

  async produtoMaisVendido(): Promise<any[]> {
    const maisVendido = await this.prismaService.$queryRaw<
      Array<{
        nm_produto: string;
        qt_total_vendida: string;
        ds_imagem_thumb: string;
      }>
    >`SELECT
    P."NM_PRODUTO",
    -- SUM de inteiro volta como bigint, que o JSON não sabe serializar
    -- (a rota respondia 500). Convertido aqui e de novo no código abaixo.
    SUM(IP."QT_ITEM")::int AS qt_total_vendida,
    (SELECT IMG."DS_URL" FROM "Zephira"."IMAGENS_PRODUTO" IMG
      WHERE IMG."CD_PRODUTO" = P."CD_PRODUTO" AND IMG."CD_VARIACAO" IS NULL
      ORDER BY IMG."SN_PRINCIPAL" DESC, IMG."NR_ORDEM" ASC
      LIMIT 1) AS "DS_IMAGEM_THUMB"
FROM
    "Zephira"."ITENS_PEDIDO" IP,
    "Zephira"."VARIACOES_PRODUTO" VP,
    "Zephira"."PRODUTOS" P,
    "Zephira"."PEDIDOS" PED
WHERE
    IP."CD_VARIACAO" = VP."CD_VARIACAO"
    AND VP."CD_PRODUTO" = P."CD_PRODUTO"
    AND IP."CD_PEDIDO" = PED."CD_PEDIDO"
    AND PED."TP_STATUS" NOT IN ('CANCELADO', 'DEVOLVIDO')
GROUP BY
    P."CD_PRODUTO",
    P."NM_PRODUTO"
ORDER BY
    qt_total_vendida DESC
LIMIT
    1;`;

    return maisVendido.map((linha) => ({
      ...linha,
      qt_total_vendida: Number(linha.qt_total_vendida),
    }));
  }

  async estoqueBaixo(): Promise<any[]> {
    const estoque = await this.prismaService.$queryRaw<
      Array<{
        nm_produto: string;
        cd_sku: string;
        ds_tamanho: string;
        qt_estoque: number;
        ds_imagem_thumb: string;
      }>
    >`SELECT
	P."NM_PRODUTO",
	VP."CD_SKU",
	VP."DS_TAMANHO",
	VP."QT_ESTOQUE",
	-- Foto da própria variação (ex: a cor "Azul claro") se tiver; senão a
	-- capa geral do produto. Antes isso juntava IMAGENS_PRODUTO pelo produto
	-- sem LIMIT, o que duplicava a linha pra cada foto que o produto tinha.
	COALESCE(
		(SELECT img."DS_URL" FROM "Zephira"."IMAGENS_PRODUTO" img
		  WHERE img."CD_VARIACAO" = VP."CD_VARIACAO"
		  ORDER BY img."CD_IMAGEM" ASC LIMIT 1),
		(SELECT img."DS_URL" FROM "Zephira"."IMAGENS_PRODUTO" img
		  WHERE img."CD_PRODUTO" = P."CD_PRODUTO" AND img."CD_VARIACAO" IS NULL
		  ORDER BY img."SN_PRINCIPAL" DESC, img."NR_ORDEM" ASC LIMIT 1)
	) AS "DS_IMAGEM_THUMB"
FROM
	"Zephira"."VARIACOES_PRODUTO" VP,
	"Zephira"."PRODUTOS" P
WHERE
	1=1
	AND VP."CD_PRODUTO" = P."CD_PRODUTO"
	AND VP."QT_ESTOQUE" <= 15
ORDER BY VP."QT_ESTOQUE" ASC`;

    return estoque;
  }

  async pedidosDetalhes(): Promise<any[]> {
    const pedidos = await this.prismaService.$queryRaw<
      Array<{
        cd_pedido: number;
        ds_data_formatada: string;
        nm_usuario: string;
        ds_email: string;
        nm_produto_exibicao: string;
        vl_total: number;
        tp_metodo_pagamento: string;
        tp_status: string;
        ds_cor_status_css: string;
      }>
    >`SELECT
	P."CD_PEDIDO" AS cd_pedido,
	TO_CHAR(p."TS_CRIACAO", 'DD Mon') AS ds_data_formatada,
	U."NM_USUARIO" AS nm_usuario,
	U."DS_EMAIL" AS ds_email,
	COALESCE(
        (SELECT ip."NM_PRODUTO_SNAPSHOT"
         FROM "Zephira"."ITENS_PEDIDO" ip
         WHERE ip."CD_PEDIDO" = P."CD_PEDIDO"
         LIMIT 1),
         'Mix de Produtos'
    	) AS nm_produto_exibicao,
	P."VL_TOTAL" AS vl_total,
	P."TP_METODO_PAGAMENTO" AS tp_metodo_pagamento,
    P."TP_STATUS" AS tp_status,
	CASE
        WHEN P."TP_STATUS" = 'PENDENTE' THEN 'warning'
        WHEN P."TP_STATUS" = 'ENVIADO' THEN 'info'
        WHEN P."TP_STATUS" = 'ENTREGUE' THEN 'success'
        WHEN P."TP_STATUS" = 'CANCELADO' THEN 'danger'
        ELSE 'secondary'
    END as ds_cor_status_css
FROM
	"Zephira"."PEDIDOS" P,
	"Zephira"."USUARIO" U
WHERE
	P."CD_USUARIO" = U."CD_USUARIO"
ORDER BY
	P."TS_CRIACAO" DESC;`;

    return pedidos;
  }

  async estoqueDetalhes(): Promise<any[]> {
    const estoque = await this.prismaService.$queryRaw`
      SELECT
    vp."CD_VARIACAO",
    vp."DS_TAMANHO",
    p."CD_PRODUTO",
    p."NM_PRODUTO",
    p."DS_DESCRICAO",
    p."DS_SLUG",
    vp."CD_SKU",
    (
        -- Só as fotos gerais do produto: é o que o modal Editar Produto usa
        -- pra gerenciar/definir capa, e foto de variação não pode ser capa.
        SELECT json_agg(json_build_object('CD_IMAGEM', img."CD_IMAGEM", 'DS_URL', img."DS_URL", 'SN_PRINCIPAL', img."SN_PRINCIPAL"))
        FROM "Zephira"."IMAGENS_PRODUTO" img
        WHERE img."CD_PRODUTO" = p."CD_PRODUTO" AND img."CD_VARIACAO" IS NULL
    ) AS "IMAGENS",
    -- Capa geral do produto (nunca a foto de uma variação específica, senão
    -- a listagem mostraria a cor errada no card do produto).
    COALESCE(
        (SELECT img."DS_URL" FROM "Zephira"."IMAGENS_PRODUTO" img WHERE img."CD_PRODUTO" = p."CD_PRODUTO" AND img."CD_VARIACAO" IS NULL AND img."SN_PRINCIPAL" = 'S' LIMIT 1),
        (SELECT img."DS_URL" FROM "Zephira"."IMAGENS_PRODUTO" img WHERE img."CD_PRODUTO" = p."CD_PRODUTO" AND img."CD_VARIACAO" IS NULL LIMIT 1),
        '/placeholder.png'
    ) AS ds_imagem_thumb,
    c."CD_CATEGORIA",
    c."NM_CATEGORIA",
    p."VL_PRECO",
    p."VL_PRECO_PROMOCIONAL",
    CASE WHEN p."DS_METADADOS"->>'personalizavel' = 'true' THEN 'S' ELSE 'N' END AS "SN_PERSONALIZAVEL",
    COALESCE(p."DS_METADADOS"->>'tipoPersonalizacao', 'COLAR') AS "TP_PERSONALIZACAO",
    COALESCE(vp."QT_ESTOQUE", 0) AS "QT_ESTOQUE",
    CASE
        WHEN COALESCE(vp."QT_ESTOQUE", 0) <= 0 THEN 'Esgotado'
        WHEN COALESCE(vp."QT_ESTOQUE", 0) <= 5 THEN 'Estoque Baixo'
        ELSE 'Em Estoque'
    END AS ds_status_texto,
    CASE
        WHEN COALESCE(vp."QT_ESTOQUE", 0) <= 0 THEN 'esgotado'
        WHEN COALESCE(vp."QT_ESTOQUE", 0) <= 5 THEN 'baixo'
        ELSE 'ok'
    END AS ds_css_status
FROM
    "Zephira"."PRODUTOS" p
    LEFT JOIN "Zephira"."VARIACOES_PRODUTO" vp ON vp."CD_PRODUTO" = p."CD_PRODUTO"
    LEFT JOIN "Zephira"."PRODUTOS_CATEGORIA" pc ON pc."CD_PRODUTO" = p."CD_PRODUTO"
    LEFT JOIN "Zephira"."CATEGORIA" c ON c."CD_CATEGORIA" = pc."CD_CATEGORIA"
ORDER BY
    p."NM_PRODUTO" ASC,
    vp."CD_VARIACAO" ASC;
    `;

    return estoque as any[];
  }

  async categoriasPainel(): Promise<any[]> {
    const categorias = await this.prismaService.$queryRaw<
      Array<{
        TOTAL_CATEGORIAS: number;
        TOTAL_PRODUTOS: number;
        TOTAL_ATIVOS: number;
      }>
    >`SELECT 
	COUNT(C.*) TOTAL_CATEGORIAS,
	COUNT(PC.*) TOTAL_PRODUTOS,
	COUNT(C."SN_ATIVO") TOTAL_ATIVOS
FROM
	"Zephira"."CATEGORIA" C,
	"Zephira"."PRODUTOS_CATEGORIA" PC
WHERE
	PC."CD_CATEGORIA" = C."CD_CATEGORIA"
	AND C."SN_ATIVO" = 1`;

    return categorias;
  }

  async categoriaDetalhes(): Promise<any[]> {
    const categoriaDetalhes = await this.prismaService.$queryRaw<
      Array<{
        CD_CATEGORIA: number;
        NM_CATEGORIA: string;
        DS_SLUG: string;
        DS_URL_IMAGEM: string;
        QUANT_PRODUTO_CATEGORIA: number;
        SN_ATIVO: number;
        ds_css_status: string;
      }>
    >`SELECT 
	C."CD_CATEGORIA",
	C."NM_CATEGORIA",
	C."DS_SLUG",
	C."DS_URL_IMAGEM",
	(
		SELECT COUNT(*)
		FROM "Zephira"."PRODUTOS_CATEGORIA" PC
		WHERE PC."CD_CATEGORIA"=C."CD_CATEGORIA"
	) QUANT_PRODUTO_CATEGORIA,
	C."SN_ATIVO",
    CASE 
        WHEN C."SN_ATIVO" = 1 THEN 'success' 
        ELSE 'secondary' 
    END AS ds_css_status
FROM
	"Zephira"."CATEGORIA" C`;

    return categoriaDetalhes;
  }

  // async updatePassword(dto: UpdatePasswordDto) {
  //   // 1. Busca o usuário no banco
  //   const user = await this.prismaService.uSUARIO.findUnique({
  //     where: { DS_EMAIL: dto.email },
  //   });

  //   if (!user) {
  //     throw new NotFoundException('Usuário não encontrado.');
  //   }

  //   // 2. Compara a senha atual enviada com a senha hash do banco
  //   const isPasswordMatching = await bcrypt.compare(
  //     dto.currentPassword,
  //     user.DS_SENHA_HASH,
  //   );

  //   if (!isPasswordMatching) {
  //     throw new UnauthorizedException('A senha atual está incorreta.');
  //   }

  //   // 3. Verifica se a senha nova não é igual à antiga (opcional, mas boa prática)
  //   if (dto.currentPassword === dto.newPassword) {
  //     throw new UnauthorizedException(
  //       'A nova senha não pode ser igual à atual.',
  //     );
  //   }

  //   // 4. Gera o hash da nova senha
  //   const salt = await bcrypt.genSalt();
  //   const hashedNewPassword = await bcrypt.hash(dto.newPassword, salt);

  //   // 5. Atualiza no banco de dados
  //   await this.prismaService.uSUARIO.update({
  //     where: { DS_EMAIL: dto.email },
  //     data: {
  //       DS_SENHA_HASH: hashedNewPassword,
  //     },
  //   });

  //   return { message: 'Senha atualizada com sucesso!' };
  // }

  // ==========================================
  // RECUPERAÇÃO DE SENHA (Esqueci a Senha)
  // ==========================================
  // ==========================================
  // RECUPERAÇÃO DE SENHA (Esqueci a Senha - SÓ PARA ADMINS)
  // ==========================================
  async forgotPassword(email: string): Promise<{ message: string }> {
    // Busca o usuário pelo e-mail
    const user = await this.prismaService.uSUARIO.findUnique({
      where: { DS_EMAIL: email },
    });

    // REGRA DE OURO: O usuário tem que existir E ter o perfil de ADMIN.
    // Se for um cliente comum da loja tentando recuperar a senha pelo painel admin, nós ignoramos.
    if (!user || user.TP_PERFIL !== 'ADMIN') {
      // Retornamos a mensagem de sucesso falsa por padrão de segurança (evita Email Enumeration)
      return {
        message:
          'Se o e-mail estiver cadastrado como administrador, um link de recuperação foi enviado.',
      };
    }

    // MIGRACÃO SILENCIOSA PARA RECUPERAÇÃO DE SENHA
    // Se ele for um admin antigo que ainda não migrou pro Supabase:
    if (!user.CD_AUTH_SUPABASE) {
      const tempPassword = Math.random().toString(36).slice(-10) + 'A1@';

      const { data: authData, error: authError } =
        await this.supabase.auth.admin.createUser({
          email: user.DS_EMAIL,
          password: tempPassword,
          email_confirm: true,
        });

      // A senha temporária aqui é descartável (o fluxo inteiro existe pra
      // ele escolher uma senha nova no /resete-senha), então se a conta já
      // existir no Supabase (ex: uma tentativa anterior que criou lá mas
      // não terminou de salvar o vínculo local), só precisamos achar o ID
      // pra linkar — não precisa sincronizar senha nenhuma.
      const supabaseUserId = !authError
        ? authData.user?.id
        : this.ehErroDeEmailJaExistente(authError)
          ? (await this.buscarUsuarioSupabasePorEmail(user.DS_EMAIL))?.id
          : undefined;

      if (supabaseUserId) {
        // Salva o ID do Supabase no banco
        await this.prismaService.uSUARIO.update({
          where: { CD_USUARIO: user.CD_USUARIO },
          data: { CD_AUTH_SUPABASE: supabaseUserId },
        });
      }
    }

    // Agora pedimos pro Supabase enviar o e-mail!
    // Remove a barra final (o FRONTEND_URL no .env vem com "/" no fim),
    // senão o link sai com barra dupla e pode não bater com o allowlist
    // de Redirect URLs configurado no Supabase.
    const frontendUrl = (
      process.env.FRONTEND_URL || 'http://localhost:3000'
    ).replace(/\/+$/, '');

    const { error } = await this.supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${frontendUrl}/resete-senha`,
    });

    if (error) {
      console.error('Erro ao enviar e-mail pelo Supabase:', error.message);
    }

    return {
      message:
        'Se o e-mail estiver cadastrado como administrador, um link de recuperação foi enviado.',
    };
  }

  // ==========================================
  // TROCAR SENHA (Usuário logado no painel)
  // ==========================================
  async updatePassword(dto: UpdatePasswordDto) {
    const user = await this.prismaService.uSUARIO.findUnique({
      where: { DS_EMAIL: dto.email },
    });

    if (!user || !user.CD_AUTH_SUPABASE) {
      throw new NotFoundException('Usuário não encontrado ou não migrado.');
    }

    if (dto.currentPassword === dto.newPassword) {
      throw new UnauthorizedException(
        'A nova senha não pode ser igual à atual.',
      );
    }

    // 1. Tenta "logar" no Supabase para validar se a senha atual está correta
    const { error: signInError } = await this.supabase.auth.signInWithPassword({
      email: dto.email,
      password: dto.currentPassword,
    });

    if (signInError) {
      throw new UnauthorizedException('A senha atual está incorreta.');
    }

    // 2. A senha atual está certa! Atualiza a nova senha direto no cofre do Supabase
    const { error: updateError } =
      await this.supabase.auth.admin.updateUserById(user.CD_AUTH_SUPABASE, {
        password: dto.newPassword,
      });

    if (updateError) {
      throw new ConflictException(
        'Erro interno ao atualizar a senha no cofre.',
      );
    }

    // Não precisamos mais usar o bcrypt nem atualizar a coluna DS_SENHA_HASH!
    return { message: 'Senha atualizada com sucesso!' };
  }
  // findAll() {
  //   return `This action returns all admin`;
  // }

  // update(id: number, updateAdminDto: UpdateAdminDto) {
  //   return `This action updates a #${id} admin`;
  // }

  // remove(id: number) {
  //   return `This action removes a #${id} admin`;
  // }
}
