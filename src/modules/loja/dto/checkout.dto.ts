import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  Matches,
  MaxLength,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CHAVE_DE_FOTO,
  CORRENTES,
  ENVIOS,
  TAMANHO_MAXIMO_FRASE,
} from 'src/common/personalizacao';

export class PersonalizacaoDto {
  @IsIn(Object.keys(CORRENTES))
  CORRENTE: keyof typeof CORRENTES;

  @IsIn(ENVIOS)
  ENVIO: (typeof ENVIOS)[number];

  @IsOptional()
  @IsString()
  @MaxLength(TAMANHO_MAXIMO_FRASE)
  FRASE?: string;

  @IsOptional()
  @Matches(CHAVE_DE_FOTO)
  FOTO?: string;
}

export class CheckoutItemDto {
  @IsInt()
  @IsPositive()
  CD_VARIACAO: number;

  @IsInt()
  @IsPositive()
  QT_ITEM: number;

  // Só pra colar personalizável.
  @IsOptional()
  @ValidateNested()
  @Type(() => PersonalizacaoDto)
  PERSONALIZACAO?: PersonalizacaoDto;
}

export class CheckoutDto {
  @IsInt()
  @IsPositive()
  CD_ENDERECO: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CheckoutItemDto)
  itens: CheckoutItemDto[];

  // 'PIX' = paga com o desconto do Pix (e só por Pix); 'CARTAO' = preço
  // cheio. O desconto é calculado no servidor, nunca vem do cliente.
  @IsOptional()
  @IsIn(['PIX', 'CARTAO'])
  TP_METODO_PAGAMENTO?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  DS_CODIGO_PROMOCIONAL?: string;

  // Obrigatório: 0 = retirada na loja, qualquer outro = serviço da
  // SuperFrete. O valor do frete NUNCA vem do cliente (não existe VL_FRETE
  // aqui de propósito): o servidor recalcula a partir do serviço escolhido.
  @Type(() => Number)
  @IsInt()
  @Min(0)
  CD_SERVICO_FRETE: number;
}
