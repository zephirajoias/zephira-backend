const OCULTO = '[oculto]';

// Nome de campo que nunca pode aparecer com valor num log.
const CHAVE_SENSIVEL =
  /senha|password|passwd|token|secret|segredo|authorization|cookie|api[_-]?key|private[_-]?key|card|cartao|cvv|security[_-]?code/i;

/**
 * Tira de um texto de log tudo que parece credencial: valor de campo
 * sensível (`"senha": "x"`, `password: 'x'`, `token=x`), cabeçalho Bearer,
 * JWT solto e a query string de URLs (pode levar `code`/`token`).
 */
export function mascararTexto(texto: string): string {
  return (
    texto
      // Bearer e JWT antes dos campos: em "Authorization: Bearer x" a regra
      // de campo pararia no "Bearer" e deixaria o token passar.
      .replace(/Bearer\s+[\w.~+/=-]+/gi, `Bearer ${OCULTO}`)
      .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, OCULTO)
      .replace(
        /(["']?[\w-]*(?:senha|password|passwd|token|secret|segredo|authorization|cookie|api[_-]?key|private[_-]?key|card|cartao|cvv|security[_-]?code)[\w-]*["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;&}\]]+)/gi,
        `$1${OCULTO}`,
      )
      .replace(/(\/[^\s?"']*)\?[^\s"']+/g, `$1?${OCULTO}`)
  );
}

/** Cópia do objeto com os campos sensíveis trocados por "[oculto]". */
export function mascararObjeto<T>(valor: T, nivel = 0): T {
  if (valor === null || typeof valor !== 'object' || nivel > 6) return valor;
  if (Array.isArray(valor)) {
    return valor.map((item) => mascararObjeto(item, nivel + 1)) as T;
  }
  const copia: Record<string, unknown> = {};
  for (const [chave, item] of Object.entries(valor as object)) {
    copia[chave] = CHAVE_SENSIVEL.test(chave)
      ? OCULTO
      : mascararObjeto(item, nivel + 1);
  }
  return copia as T;
}

/** Texto seguro pra registrar um erro qualquer (mensagem/stack mascarados). */
export function erroParaLog(erro: unknown): string {
  if (erro instanceof Error) return mascararTexto(erro.stack ?? erro.message);
  if (typeof erro === 'string') return mascararTexto(erro);
  try {
    return mascararTexto(JSON.stringify(mascararObjeto(erro)));
  } catch {
    return 'erro não serializável';
  }
}
