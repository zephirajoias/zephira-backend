import { comFotoDoItem } from './foto-item-pedido';

const item = (variacao: unknown) =>
  ({ CD_ITEM: 1, QT_ITEM: 1, VARIACOES_PRODUTO: variacao }) as any;

describe('comFotoDoItem', () => {
  it('usa a foto da própria variação quando ela existe', () => {
    const r: any = comFotoDoItem(
      item({
        DS_TAMANHO: 'Dourado',
        IMAGENS_PRODUTO: [{ DS_URL: 'https://x/variacao.jpg' }],
        PRODUTOS: {
          NM_PRODUTO: 'Brinco',
          IMAGENS_PRODUTO: [{ DS_URL: 'https://x/capa.jpg' }],
        },
      }),
    );

    expect(r.DS_URL_FOTO).toBe('https://x/variacao.jpg');
  });

  it('sem foto da variação, cai na capa do produto', () => {
    const r: any = comFotoDoItem(
      item({
        DS_TAMANHO: 'Prata',
        IMAGENS_PRODUTO: [],
        PRODUTOS: {
          NM_PRODUTO: 'Brinco',
          IMAGENS_PRODUTO: [{ DS_URL: 'https://x/capa.jpg' }],
        },
      }),
    );

    expect(r.DS_URL_FOTO).toBe('https://x/capa.jpg');
  });

  it('sem nenhuma foto, ou com a variação apagada, devolve nulo', () => {
    expect(
      (
        comFotoDoItem(
          item({ IMAGENS_PRODUTO: [], PRODUTOS: { IMAGENS_PRODUTO: [] } }),
        ) as any
      ).DS_URL_FOTO,
    ).toBeNull();
    expect((comFotoDoItem(item(null)) as any).DS_URL_FOTO).toBeNull();
  });

  it('não deixa as listas de imagens no item, mas mantém o resto', () => {
    const r: any = comFotoDoItem(
      item({
        DS_TAMANHO: 'Dourado',
        CD_SKU: 'SKU-1',
        IMAGENS_PRODUTO: [{ DS_URL: 'a' }],
        PRODUTOS: {
          NM_PRODUTO: 'Brinco',
          DS_SLUG: 'brinco',
          IMAGENS_PRODUTO: [{ DS_URL: 'b' }],
        },
      }),
    );

    expect(r.VARIACOES_PRODUTO).toEqual({
      DS_TAMANHO: 'Dourado',
      CD_SKU: 'SKU-1',
      PRODUTOS: { NM_PRODUTO: 'Brinco', DS_SLUG: 'brinco' },
    });
    expect(r.QT_ITEM).toBe(1);
  });
});
