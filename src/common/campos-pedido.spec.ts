import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import {
  CAMPOS_PEDIDO,
  esquecerColunaCupom,
  pedidoTemColunaCupom,
} from './campos-pedido';

const RAIZ = join(__dirname, '..');

function arquivosTs(dir: string): string[] {
  return readdirSync(dir).flatMap((nome) => {
    const caminho = join(dir, nome);
    if (statSync(caminho).isDirectory()) return arquivosTs(caminho);
    return nome.endsWith('.ts') && !nome.endsWith('.spec.ts') ? [caminho] : [];
  });
}

// Texto da chamada, do "(" até o ")" que fecha.
function chamada(codigo: string, inicio: number): string {
  let nivel = 0;
  for (let i = inicio; i < codigo.length; i++) {
    if (codigo[i] === '(') nivel++;
    if (codigo[i] === ')' && --nivel === 0) return codigo.slice(inicio, i + 1);
  }
  return codigo.slice(inicio);
}

describe('consultas em PEDIDOS com a migração do cupom pendente', () => {
  it('CAMPOS_PEDIDO não inclui a coluna nova', () => {
    expect(Object.keys(CAMPOS_PEDIDO)).not.toContain('CD_PROMOCAO');
  });

  // Sem `select`, o Prisma pede todas as colunas do model (CD_PROMOCAO
  // junto) e a consulta quebra em produção até a migração rodar. Vale pra
  // leitura e pra create/update, que devolvem a linha.
  it('toda consulta que devolve linha de PEDIDOS tem select explícito', () => {
    const semSelect: string[] = [];
    const metodos =
      /pEDIDOS\s*\.\s*(findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|create|update|upsert|delete)\s*\(/g;

    for (const arquivo of arquivosTs(RAIZ)) {
      const codigo = readFileSync(arquivo, 'utf8');
      for (const achado of codigo.matchAll(metodos)) {
        const inicio = achado.index + achado[0].length - 1;
        if (!/\bselect\s*:/.test(chamada(codigo, inicio))) {
          const linha = codigo.slice(0, achado.index).split('\n').length;
          semSelect.push(`${relative(RAIZ, arquivo)}:${linha} (${achado[1]})`);
        }
      }
    }

    expect(semSelect).toEqual([]);
  });

  it('nenhum include traz PEDIDOS inteiro a partir de outra tabela', () => {
    const comInclude: string[] = [];
    for (const arquivo of arquivosTs(RAIZ)) {
      const codigo = readFileSync(arquivo, 'utf8');
      if (/\bPEDIDOS\s*:\s*true\b/.test(codigo)) {
        comInclude.push(relative(RAIZ, arquivo));
      }
    }
    expect(comInclude).toEqual([]);
  });
});

describe('pedidoTemColunaCupom', () => {
  beforeEach(() => esquecerColunaCupom());

  it('coluna existe: responde true e não pergunta de novo', async () => {
    const cliente = { $queryRaw: jest.fn(async () => [{ existe: 1 }]) };

    await expect(pedidoTemColunaCupom(cliente)).resolves.toBe(true);
    await expect(pedidoTemColunaCupom(cliente)).resolves.toBe(true);

    expect(cliente.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('coluna não existe: false, e volta a conferir depois de um tempo', async () => {
    const cliente = { $queryRaw: jest.fn(async () => [] as unknown[]) };
    const agora = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);

    await expect(pedidoTemColunaCupom(cliente)).resolves.toBe(false);
    await expect(pedidoTemColunaCupom(cliente)).resolves.toBe(false);
    expect(cliente.$queryRaw).toHaveBeenCalledTimes(1);

    // A migração rodou; passado o intervalo, a API percebe sem reiniciar.
    cliente.$queryRaw.mockResolvedValue([{ existe: 1 }]);
    agora.mockReturnValue(1_000_000 + 61_000);
    await expect(pedidoTemColunaCupom(cliente)).resolves.toBe(true);

    agora.mockRestore();
  });

  it('falha ao consultar conta como "não existe"', async () => {
    const cliente = {
      $queryRaw: jest.fn(async () => {
        throw new Error('sem conexão');
      }),
    };

    await expect(pedidoTemColunaCupom(cliente)).resolves.toBe(false);
  });
});
