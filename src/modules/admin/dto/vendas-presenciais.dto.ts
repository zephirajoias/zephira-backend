import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PAGAMENTOS, SITUACOES } from 'src/common/vendas-planilha';

const DATA = /^\d{4}-\d{2}-\d{2}$/;

export class CriarVendaDto {
  @IsOptional()
  @Matches(DATA, { message: 'Data inválida (use AAAA-MM-DD).' })
  DT_VENDA?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  NM_CLIENTE?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  NM_PRODUTO: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  DS_CODIGO?: string;

  // Peça do catálogo. Com BL_BAIXAR_ESTOQUE = 'S' a venda tira do estoque.
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  CD_VARIACAO?: number;

  @IsOptional()
  @IsIn(['S', 'N'])
  BL_BAIXAR_ESTOQUE?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  QT_ITEM: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  VL_UNITARIO?: number;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-9999999)
  @Max(9999999)
  VL_TOTAL: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(48)
  NR_PARCELAS?: number;

  @IsOptional()
  @IsIn(PAGAMENTOS)
  TP_PAGAMENTO?: string;

  @IsOptional()
  @IsIn(SITUACOES)
  TP_SITUACAO?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  DS_OBSERVACAO?: string;
}

// Edição: peça do catálogo e quantidade não mudam depois (o estoque já foi
// ajustado); pra corrigir, cancele a venda e lance outra.
export class AtualizarVendaDto {
  @IsOptional()
  @Matches(DATA, { message: 'Data inválida (use AAAA-MM-DD).' })
  DT_VENDA?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  NM_CLIENTE?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  NM_PRODUTO?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  DS_CODIGO?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-9999999)
  @Max(9999999)
  VL_TOTAL?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(48)
  NR_PARCELAS?: number;

  @IsOptional()
  @IsIn(PAGAMENTOS)
  TP_PAGAMENTO?: string;

  @IsOptional()
  @IsIn(SITUACOES)
  TP_SITUACAO?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  DS_OBSERVACAO?: string;
}

export const MAX_LINHAS_POR_ENVIO = 200;

export class ImportarVendasDto {
  // Identifica o envio inteiro (várias levas de 200 linhas), pra poder desfazer.
  @IsString()
  @Matches(/^[a-z0-9-]{8,40}$/, { message: 'Lote inválido.' })
  lote: string;

  @IsArray()
  @ArrayMaxSize(MAX_LINHAS_POR_ENVIO)
  @IsObject({ each: true })
  linhas: Record<string, string | number | boolean | null>[];
}
