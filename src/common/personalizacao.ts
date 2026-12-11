import { BadRequestException } from '@nestjs/common';

/**
 * Colar personalizável (pedido da Thaís, 2026-12-03). O produto é marcado em
 * `PRODUTOS.DS_METADADOS.personalizavel`. A única personalização é
 * "Foto + Frase" (preço do próprio produto), a corrente é uma das duas
 * abaixo, e a cliente manda foto e frase pelo site ou depois pelo WhatsApp.
 * O que foi escolhido fica em `ITENS_PEDIDO.DS_PERSONALIZACAO`.
 */
export const CORRENTES = {
  FEMININA_45: 'Feminina — 45 cm',
  MASCULINA_60: 'Masculina — 60 cm',
  // Pulseira: só o modelo, sem medida de corrente (pedido da Thaís).
  FEMININO: 'Feminino',
  MASCULINO: 'Masculino',
} as const;

export type TipoPersonalizacao = 'COLAR' | 'PULSEIRA';
export const TIPOS_PERSONALIZACAO: TipoPersonalizacao[] = ['COLAR', 'PULSEIRA'];

// Quais opções cada tipo de produto aceita.
export const OPCOES_POR_TIPO: Record<
  TipoPersonalizacao,
  (keyof typeof CORRENTES)[]
> = {
  COLAR: ['FEMININA_45', 'MASCULINA_60'],
  PULSEIRA: ['FEMININO', 'MASCULINO'],
};

/** Guardado em `DS_METADADOS.tipoPersonalizacao`; sem ele vale COLAR. */
export function tipoDaPersonalizacao(metadados: unknown): TipoPersonalizacao {
  const tipo =
    typeof metadados === 'object' && metadados !== null
      ? (metadados as Record<string, unknown>).tipoPersonalizacao
      : undefined;
  return tipo === 'PULSEIRA' ? 'PULSEIRA' : 'COLAR';
}

export const ENVIOS = ['SITE', 'WHATSAPP'] as const;

export const TAMANHO_MAXIMO_FRASE = 120;

// Nome gerado pelo próprio servidor no upload. Qualquer outra coisa é
// recusada, pra ninguém apontar o pedido pra outro arquivo do Storage.
export const CHAVE_DE_FOTO = /^[0-9a-f-]{36}\.jpg$/;

export type EscolhaDePersonalizacao = {
  CORRENTE: keyof typeof CORRENTES;
  ENVIO: (typeof ENVIOS)[number];
  FRASE?: string;
  FOTO?: string;
};

export type PersonalizacaoDoItem = {
  TIPO: 'FOTO_FRASE';
  CORRENTE: string;
  ENVIO: (typeof ENVIOS)[number];
  FRASE?: string;
  FOTO?: string;
};

export function ehPersonalizavel(metadados: unknown): boolean {
  return (
    typeof metadados === 'object' &&
    metadados !== null &&
    (metadados as Record<string, unknown>).personalizavel === true
  );
}

/**
 * O que gravar no item do pedido. `undefined` = produto comum (uma escolha
 * mandada por engano é ignorada). Produto personalizável sem escolha
 * completa é recusado.
 */
export function personalizacaoDoItem(
  produto: { NM_PRODUTO: string; DS_METADADOS?: unknown },
  escolha: EscolhaDePersonalizacao | undefined,
): PersonalizacaoDoItem | undefined {
  if (!ehPersonalizavel(produto.DS_METADADOS)) return undefined;

  const nome = produto.NM_PRODUTO;
  const tipo = tipoDaPersonalizacao(produto.DS_METADADOS);
  if (!escolha || !OPCOES_POR_TIPO[tipo].includes(escolha.CORRENTE)) {
    throw new BadRequestException(
      `Escolha a personalização de "${nome}". Remova o item do carrinho e adicione de novo.`,
    );
  }

  const base = {
    TIPO: 'FOTO_FRASE' as const,
    CORRENTE: CORRENTES[escolha.CORRENTE],
  };
  if (escolha.ENVIO === 'WHATSAPP') return { ...base, ENVIO: 'WHATSAPP' };

  const frase = escolha.FRASE?.trim();
  if (
    escolha.ENVIO !== 'SITE' ||
    !frase ||
    frase.length > TAMANHO_MAXIMO_FRASE ||
    !CHAVE_DE_FOTO.test(escolha.FOTO ?? '')
  ) {
    throw new BadRequestException(
      `Envie a foto e a frase de "${nome}", ou escolha mandar pelo WhatsApp.`,
    );
  }
  return { ...base, ENVIO: 'SITE', FRASE: frase, FOTO: escolha.FOTO };
}
