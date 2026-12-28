import {
  lerData,
  lerDinheiro,
  lerPagamento,
  lerSituacao,
  normalizarLinha,
} from './vendas-planilha';

describe('lerDinheiro', () => {
  it.each([
    ['R$ 49,09', 49.09],
    ['-R$ 49,99', -49.99],
    ['R$ 1.234,56', 1234.56],
    ['1.234', 1234],
    ['49.09', 49.09],
    ['(50,00)', -50],
    ['R$ 0,00', 0],
    [49.09, 49.09],
    [-94.21, -94.21],
    ['210', 210],
    ['R$ 210,00', 210],
  ])('%p vira %p', (entrada, saida) => {
    expect(lerDinheiro(entrada as string | number)).toBe(saida);
  });

  it('vazio devolve null e lixo lança', () => {
    expect(lerDinheiro('')).toBeNull();
    expect(lerDinheiro(null)).toBeNull();
    expect(() => lerDinheiro('abc')).toThrow();
    expect(() => lerDinheiro('12,34,56x')).toThrow();
  });
});

describe('lerData', () => {
  it.each([
    ['01/03/2025', '2025-03-01'],
    ['1/3/25', '2025-03-01'],
    ['27/02/2026', '2026-02-27'],
    ['2025-03-01', '2025-03-01'],
    ['2025-03-01T03:00:00.000Z', '2025-03-01'],
    [45717, '2025-03-01'], // serial do Excel
  ])('%p vira %p', (entrada, saida) => {
    expect(lerData(entrada as string | number)).toBe(saida);
  });

  it('data impossível lança, vazio é null', () => {
    expect(() => lerData('31/02/2025')).toThrow();
    expect(() => lerData('abc')).toThrow();
    expect(lerData('')).toBeNull();
  });
});

describe('lerSituacao e lerPagamento', () => {
  it('entende os rótulos da planilha da loja', () => {
    expect(lerSituacao('Recebido')).toBe('RECEBIDO');
    expect(lerSituacao('Pago')).toBe('RECEBIDO');
    expect(lerSituacao('A Pagar')).toBe('PENDENTE');
    expect(lerSituacao('Pendente')).toBe('PENDENTE');
    expect(lerSituacao('Troca')).toBe('TROCA');
    expect(lerSituacao('')).toBeNull();
    expect(() => lerSituacao('talvez')).toThrow();
  });

  it('forma de pagamento', () => {
    expect(lerPagamento('Pix')).toBe('PIX');
    expect(lerPagamento('Cartão de crédito')).toBe('CREDITO');
    expect(lerPagamento('Débito')).toBe('DEBITO');
    expect(lerPagamento('Dinheiro')).toBe('DINHEIRO');
    expect(lerPagamento('boleto')).toBe('OUTRO');
    expect(lerPagamento(null)).toBeNull();
  });
});

describe('normalizarLinha', () => {
  const linha = {
    linha: 6,
    id: 6,
    data: '01/03/2025',
    produto: 'CONJ FOLHADO ZJ',
    codigo: '086491',
    cliente: 'Maria (R)',
    qtd: 1,
    valorTotal: 'R$ 26,90',
    parcelas: 1,
    formaSituacao: 'Pago',
    status: 'Recebido',
    mes: 3,
    ano: 2025,
  };

  it('linha completa da planilha', () => {
    const r = normalizarLinha(linha);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.venda).toMatchObject({
      DT_VENDA: '2025-03-01',
      NM_CLIENTE: 'Maria (R)',
      NM_PRODUTO: 'CONJ FOLHADO ZJ',
      DS_CODIGO: '086491',
      QT_ITEM: 1,
      VL_TOTAL: 26.9,
      NR_PARCELAS: 1,
      TP_SITUACAO: 'RECEBIDO',
    });
  });

  it('troca com valor negativo continua negativa e como TROCA', () => {
    const r = normalizarLinha({
      ...linha,
      valorTotal: '-R$ 94,21',
      status: 'Troca',
      formaSituacao: 'Troca',
    });
    expect(r.ok && r.venda.VL_TOTAL).toBe(-94.21);
    expect(r.ok && r.venda.TP_SITUACAO).toBe('TROCA');
  });

  it('"A Pagar" na forma/situação e Pendente no status viram PENDENTE', () => {
    const r = normalizarLinha({
      ...linha,
      formaSituacao: 'A Pagar',
      status: 'Pendente',
    });
    expect(r.ok && r.venda.TP_SITUACAO).toBe('PENDENTE');
  });

  it('sem Status usa a coluna Forma / Situação', () => {
    const r = normalizarLinha({
      ...linha,
      status: undefined,
      formaSituacao: 'A Pagar',
    });
    expect(r.ok && r.venda.TP_SITUACAO).toBe('PENDENTE');
  });

  it('sem data usa o mês e o ano; sem nada fica sem data', () => {
    const a = normalizarLinha({ ...linha, data: '', mes: 4, ano: 2025 });
    expect(a.ok && a.venda.DT_VENDA).toBe('2025-04-01');
    const b = normalizarLinha({ ...linha, data: '', mes: '', ano: '' });
    expect(b.ok && b.venda.DT_VENDA).toBeNull();
  });

  it('sem valor total usa unitário vezes quantidade', () => {
    const r = normalizarLinha({
      ...linha,
      valorTotal: '',
      valorUnitario: 'R$ 10,50',
      qtd: 3,
    });
    expect(r.ok && r.venda.VL_TOTAL).toBe(31.5);
  });

  it('recusa linha sem produto, sem valor ou com valor ilegível, dizendo o motivo', () => {
    const semProduto = normalizarLinha({ ...linha, produto: '  ' });
    expect(semProduto).toEqual({ ok: false, erro: 'produto vazio' });
    const semValor = normalizarLinha({ ...linha, valorTotal: '' });
    expect(semValor).toEqual({ ok: false, erro: 'sem valor' });
    const lixo = normalizarLinha({ ...linha, valorTotal: 'abc' });
    expect(lixo.ok).toBe(false);
    const qtdRuim = normalizarLinha({ ...linha, qtd: 0 });
    expect(qtdRuim.ok).toBe(false);
  });

  it('a chave é a mesma ao reenviar a mesma linha e muda quando a linha muda', () => {
    const a = normalizarLinha(linha);
    const b = normalizarLinha({ ...linha });
    const c = normalizarLinha({ ...linha, id: 7, linha: 7 });
    const d = normalizarLinha({ ...linha, valorTotal: 'R$ 27,90' });
    const chave = (r: ReturnType<typeof normalizarLinha>) =>
      r.ok ? r.venda.DS_CHAVE_IMPORTACAO : '';
    expect(chave(a)).toBe(chave(b));
    expect(chave(a)).not.toBe(chave(c));
    expect(chave(a)).not.toBe(chave(d));
    expect(chave(a)).toHaveLength(40);
  });

  it('linhas idênticas sem ID só se diferenciam pelo número da linha', () => {
    const sem = { ...linha, id: undefined };
    const a = normalizarLinha({ ...sem, linha: 1 });
    const b = normalizarLinha({ ...sem, linha: 2 });
    expect(a.ok && b.ok && a.venda.DS_CHAVE_IMPORTACAO).not.toBe(
      b.ok && b.venda.DS_CHAVE_IMPORTACAO,
    );
  });
});
