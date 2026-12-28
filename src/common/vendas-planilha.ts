import { createHash } from 'crypto';

/**
 * Leitura das linhas da planilha de vendas antigas (aba "Vendas" do admin).
 * O navegador lê o arquivo (.xlsx ou .csv), o usuário confere o mapeamento das
 * colunas e manda cada linha como veio ("R$ 49,09", "01/03/2025", "A Pagar").
 * É aqui, no servidor, que cada valor é limpo e validado: nada que vem do
 * navegador entra no banco sem passar por estas funções.
 */

export type ValorBruto = string | number | boolean | null | undefined;

export interface LinhaBruta {
  /** Número da linha na planilha (1ª linha de dados = 1). */
  linha?: ValorBruto;
  id?: ValorBruto;
  data?: ValorBruto;
  produto?: ValorBruto;
  codigo?: ValorBruto;
  cliente?: ValorBruto;
  qtd?: ValorBruto;
  valorTotal?: ValorBruto;
  valorUnitario?: ValorBruto;
  parcelas?: ValorBruto;
  /** Coluna "Forma / Situação" (Pago, A Pagar, Troca). */
  formaSituacao?: ValorBruto;
  /** Coluna "Status" (Recebido, Pendente, Troca). */
  status?: ValorBruto;
  /** Forma de pagamento de verdade (Pix, Dinheiro...), se a planilha tiver. */
  pagamento?: ValorBruto;
  mes?: ValorBruto;
  ano?: ValorBruto;
  observacao?: ValorBruto;
}

export type Situacao = 'RECEBIDO' | 'PENDENTE' | 'TROCA' | 'CANCELADA';
export type Pagamento = 'DINHEIRO' | 'PIX' | 'CREDITO' | 'DEBITO' | 'OUTRO';

export interface VendaNormalizada {
  DT_VENDA: string | null; // AAAA-MM-DD
  NM_CLIENTE: string | null;
  NM_PRODUTO: string;
  DS_CODIGO: string | null;
  QT_ITEM: number;
  VL_UNITARIO: number | null;
  VL_TOTAL: number;
  NR_PARCELAS: number;
  TP_PAGAMENTO: Pagamento | null;
  TP_SITUACAO: Situacao;
  DS_OBSERVACAO: string | null;
  DS_CHAVE_IMPORTACAO: string;
}

export type ResultadoLinha =
  | { ok: true; venda: VendaNormalizada }
  | { ok: false; erro: string };

export const SITUACOES: Situacao[] = [
  'RECEBIDO',
  'PENDENTE',
  'TROCA',
  'CANCELADA',
];
export const PAGAMENTOS: Pagamento[] = [
  'DINHEIRO',
  'PIX',
  'CREDITO',
  'DEBITO',
  'OUTRO',
];

const vazio = (v: ValorBruto): boolean =>
  v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

const semAcento = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const texto = (v: ValorBruto): string | null => {
  if (vazio(v)) return null;
  return String(v).trim().replace(/\s+/g, ' ');
};

/**
 * Dinheiro como aparece na planilha: "R$ 49,09", "-R$ 49,99", "1.234,56",
 * "49.09", 49.09, "(50,00)" (negativo). Devolve null se estiver vazio e
 * lança se tiver conteúdo que não é número.
 */
export function lerDinheiro(v: ValorBruto): number | null {
  if (vazio(v)) return null;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('valor inválido');
    return Math.round(v * 100) / 100;
  }

  let s = String(v).trim();
  let negativo = false;
  if (/^\(.*\)$/.test(s)) {
    negativo = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/R\$/gi, '').replace(/\s+/g, '');
  if (s.startsWith('-') || s.endsWith('-')) {
    negativo = true;
    s = s.replace(/^-|-$/g, '');
  }
  if (!/^\d[\d.,]*$/.test(s)) throw new Error(`valor "${String(v)}" inválido`);

  // Último separador (. ou ,) com 1 ou 2 dígitos depois é o decimal; os
  // outros são separador de milhar. "1.234" (3 dígitos) é milhar.
  const ultimo = Math.max(s.lastIndexOf(','), s.lastIndexOf('.'));
  let inteiro = s;
  let decimal = '';
  if (ultimo >= 0) {
    const depois = s.slice(ultimo + 1);
    if (depois.length === 1 || depois.length === 2) {
      inteiro = s.slice(0, ultimo);
      decimal = depois;
    }
  }
  inteiro = inteiro.replace(/[.,]/g, '');
  const n = Number(`${inteiro}${decimal ? `.${decimal}` : ''}`);
  if (!Number.isFinite(n)) throw new Error(`valor "${String(v)}" inválido`);
  const valor = Math.round(n * 100) / 100;
  return negativo ? -valor : valor;
}

function dataValida(a: number, m: number, d: number): string | null {
  if (a < 2000 || a > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const teste = new Date(Date.UTC(a, m - 1, d));
  if (
    teste.getUTCFullYear() !== a ||
    teste.getUTCMonth() !== m - 1 ||
    teste.getUTCDate() !== d
  ) {
    return null;
  }
  return `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** "01/03/2025", "1/3/25", "2025-03-01", "2025-03-01T03:00:00Z" ou número serial do Excel. */
export function lerData(v: ValorBruto): string | null {
  if (vazio(v)) return null;

  if (typeof v === 'number') {
    // Serial do Excel (dias desde 30/12/1899). 36526 = 2000-01-01.
    if (v >= 36526 && v <= 73415) {
      const ms = Math.round((v - 25569) * 86400 * 1000);
      const d = new Date(ms);
      return dataValida(
        d.getUTCFullYear(),
        d.getUTCMonth() + 1,
        d.getUTCDate(),
      );
    }
    throw new Error(`data "${v}" inválida`);
  }

  const s = String(v).trim();
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s);
  if (m) {
    const ano = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const r = dataValida(ano, Number(m[2]), Number(m[1]));
    if (r) return r;
  }
  m = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(s);
  if (m) {
    const r = dataValida(Number(m[1]), Number(m[2]), Number(m[3]));
    if (r) return r;
  }
  throw new Error(`data "${s}" inválida`);
}

function lerInteiro(
  v: ValorBruto,
  padrao: number,
  nome: string,
  min: number,
  max: number,
): number {
  if (vazio(v)) return padrao;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${nome} "${String(v)}" inválido`);
  }
  return n;
}

const chaveTexto = (v: ValorBruto) =>
  semAcento(String(v ?? ''))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** "Recebido/Pago", "Pendente/A Pagar", "Troca", "Cancelada". */
export function lerSituacao(v: ValorBruto): Situacao | null {
  if (vazio(v)) return null;
  const s = chaveTexto(v);
  if (['recebido', 'pago', 'paga', 'quitado', 'ok'].includes(s)) {
    return 'RECEBIDO';
  }
  if (['pendente', 'a pagar', 'apagar', 'aberto', 'devendo'].includes(s)) {
    return 'PENDENTE';
  }
  if (['troca', 'devolucao', 'devolvido'].includes(s)) return 'TROCA';
  if (['cancelado', 'cancelada'].includes(s)) return 'CANCELADA';
  throw new Error(`situação "${String(v)}" não reconhecida`);
}

export function lerPagamento(v: ValorBruto): Pagamento | null {
  if (vazio(v)) return null;
  const s = chaveTexto(v);
  if (s.startsWith('dinheiro') || s === 'especie') return 'DINHEIRO';
  if (s.startsWith('pix')) return 'PIX';
  if (s.includes('credito') || s === 'cartao') return 'CREDITO';
  if (s.includes('debito')) return 'DEBITO';
  return 'OUTRO';
}

const limitar = (s: string | null, max: number, nome: string) => {
  if (s !== null && s.length > max) {
    throw new Error(`${nome} passa de ${max} caracteres`);
  }
  return s;
};

/**
 * Transforma uma linha bruta em venda pronta pro banco, ou diz por que não dá.
 * A chave de importação identifica a linha: mandar a mesma planilha de novo
 * não duplica nada.
 */
export function normalizarLinha(bruta: LinhaBruta): ResultadoLinha {
  try {
    const produto = limitar(texto(bruta.produto), 255, 'Produto');
    if (!produto) throw new Error('produto vazio');

    const qtd = lerInteiro(bruta.qtd, 1, 'quantidade', 1, 10000);
    const unitario = lerDinheiro(bruta.valorUnitario);
    let total = lerDinheiro(bruta.valorTotal);
    if (total === null) {
      if (unitario === null) throw new Error('sem valor');
      total = Math.round(unitario * qtd * 100) / 100;
    }
    if (Math.abs(total) > 9_999_999) throw new Error('valor grande demais');

    let data = lerData(bruta.data);
    if (!data && !vazio(bruta.mes) && !vazio(bruta.ano)) {
      const mes = lerInteiro(bruta.mes, 1, 'mês', 1, 12);
      const ano = lerInteiro(bruta.ano, 0, 'ano', 2000, 2100);
      data = dataValida(ano, mes, 1);
    }

    // "Status" (Recebido/Pendente/Troca) manda; sem ele, vale "Forma / Situação".
    const situacao =
      lerSituacao(bruta.status) ??
      lerSituacao(bruta.formaSituacao) ??
      'RECEBIDO';

    const cliente = limitar(texto(bruta.cliente), 120, 'Cliente');
    const codigo = limitar(texto(bruta.codigo), 60, 'Código');
    const identificador = !vazio(bruta.id)
      ? `id:${String(bruta.id).trim()}`
      : `linha:${String(bruta.linha ?? '')}`;

    const chave = createHash('sha1')
      .update(
        [identificador, data, produto, codigo, cliente, total]
          .map((p) => String(p ?? ''))
          .join('|'),
      )
      .digest('hex');

    return {
      ok: true,
      venda: {
        DT_VENDA: data,
        NM_CLIENTE: cliente,
        NM_PRODUTO: produto,
        DS_CODIGO: codigo,
        QT_ITEM: qtd,
        VL_UNITARIO: unitario,
        VL_TOTAL: total,
        NR_PARCELAS: lerInteiro(bruta.parcelas, 1, 'parcelas', 1, 48),
        TP_PAGAMENTO: lerPagamento(bruta.pagamento),
        TP_SITUACAO: situacao,
        DS_OBSERVACAO: texto(bruta.observacao),
        DS_CHAVE_IMPORTACAO: chave,
      },
    };
  } catch (e) {
    return { ok: false, erro: e instanceof Error ? e.message : String(e) };
  }
}
