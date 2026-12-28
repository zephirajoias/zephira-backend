# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# Zephira — Backend (NestJS)

Loja de joias. API única (NestJS) que atende dois frontends Next.js
separados: o admin (`apps/admin`) e a loja pública (`apps/e-commerce`),
ambos no repositório `zephira-frontend` (pasta `apps/`).

Stack: NestJS 11, Prisma 6.12 (schema `Zephira` no Postgres), Supabase
(Postgres + Auth + Storage), Node 24.

> Este arquivo deve ser mantido atualizado. Sempre que um bug de
> arquitetura, uma instabilidade de infra ou uma convenção de dados for
> descoberta, registrar aqui — não deixar o conhecimento morrer no
> histórico da conversa.

## Comandos

- `npx nest start --watch` (`pnpm dev`) — servidor local com reload.
- `npx tsc -p tsconfig.build.json --noEmit` — checar compilação sem
  rodar nada; é o primeiro passo antes de considerar qualquer mudança
  pronta (ver "Jeito de testar mudanças nesse repo" abaixo).
- `npx jest` (`pnpm test`) — suíte de unidade (`**/*.spec.ts`, ao lado
  do arquivo testado; tudo com mock, nada toca banco nem serviço real).
  Tem que ficar verde: 17 suítes / 144 testes em 2026-11-14. Um arquivo só: `npx jest src/common/estoque-pedido.spec.ts`.
  `npx jest --watch` / `npx jest --coverage` pros equivalentes.
- `npx jest --config ./test/jest-e2e.json` — testes e2e (`test/`).
- `npx eslint "{src,test}/**/*.ts"` — lint **sem** `--fix`. O `pnpm lint`
  roda com `--fix` e reformata arquivos: só usar de propósito. O lint
  ainda não passa (ver "ESLint: o que sobra").
- `npx prisma generate` — regenerar o client Prisma depois de mexer em
  `prisma/schema.prisma` (já roda sozinho no `postinstall`/`build`).
- `npx prisma db execute --file prisma/sql/<arquivo>.sql --schema prisma/schema.prisma`
  — rodar uma migração SQL avulsa (ver "Migrações pendentes"; este
  projeto não usa `prisma migrate`, as migrações são SQL à mão em
  `prisma/sql/`).

## Arquitetura

- **Módulos por quem consome, não por entidade**: `admin` (CRUD completo
  atrás de `AdminJwtGuard`), `loja` (endpoints do cliente logado +
  alguns públicos como frete/cupom), `products` (catálogo público,
  cacheado), `auth` (login/registro de cliente), `paginas` (páginas
  institucionais editáveis), `telegram` (bot de cadastro). Ver "Onde as
  coisas ficam" abaixo para o detalhe de cada um.
- **`src/common`** reúne o que atravessa módulos: chaves JWT
  (`chaves-jwt.ts`), filtro de erro global (`filtro-erros.ts`), geração
  de slug (`slug.ts`), acerto de estoque por mudança de status de pedido
  (`estoque-pedido.ts` — ver seção "Estoque do pedido"), e-mail
  (`email/`), client Supabase (`supabase/`).
- **Prisma como única via de acesso a dado**, schema `Zephira`. Não há
  `prisma migrate` configurado — mudança de schema vira SQL manual em
  `prisma/sql/<data>-<nome>.sql` (`ADD COLUMN IF NOT EXISTS`, nunca
  destrutivo) + o `schema.prisma` atualizado a mão; ver "Migrações
  pendentes" pra saber o que já rodou em produção.
- **Dois sistemas de autenticação paralelos**: admin (`AdminJwtGuard`,
  login duplo bcrypt→Supabase, ver seção própria) e cliente
  (`UserJwtGuard`, `auth` module) — tokens RS256 assinados com chaves
  diferentes de propósito (não dá pra usar um token de admin num
  endpoint de loja ou vice-versa).
- **Efeitos colaterais de pedido são centralizados**, não espalhados
  pelos controllers: troca de estoque sempre por `acertarEstoqueDoPedido`,
  cancelamento de pendente por `PedidosExpiradosService` (cron), e-mail
  disparado só de dentro do fluxo de pedido/webhook — ver seções
  "Estoque do pedido", "Pedido pendente", "E-mails pro cliente".
- **Sem staging**: todo teste manual (criar produto, pedido, usuário,
  upload) mexe no Postgres de produção — sempre limpar depois (ver
  "Jeito de testar mudanças nesse repo").

## Onde as coisas ficam

- `src/modules/admin` — tudo que exige login de admin (produtos,
  categorias, pedidos, configurações, promoções, dashboard). Guard:
  `AdminJwtGuard`.
- `src/modules/loja` — endpoints do cliente logado (endereços, pedidos,
  perfil, frete, pagamento). Guard: `UserJwtGuard` (exceto frete/pagamento/
  cupom, que são públicos).
- `src/modules/products` — catálogo público (sem guard). É daqui que a
  loja busca produto/categoria pra exibir.
- `src/modules/auth` — login/registro de cliente (não confundir com login
  de admin, que fica dentro de `admin/services/admin.service.ts`).

## Convenções de dados — ARMADILHA CONHECIDA

Todo campo booleano-como-string no banco usa **`'S'`/`'N'`**, nunca
`'1'`/`'0'` e nunca boolean de verdade. Isso já causou uma leva de bugs
reais (setembro/2026): `SN_PRINCIPAL` (imagem de capa do produto) foi
gravado/filtrado com `'1'`/`'0'` em pelo menos 5 lugares diferentes
(criação de produto, listagem pública, listagem do admin, dashboard
"produto mais vendido", definir capa) — cada um quebrado de um jeito
diferente (imagem sumia da listagem, dashboard voltava vazio, etc). Ao
escrever qualquer query nova envolvendo `SN_PRINCIPAL`, `SN_ATIVO` etc,
**sempre usar `'S'`/`'N'`** e desconfiar de qualquer `'1'`/`'0'` que
aparecer.

`CATEGORIA.DS_SLUG` **não é único globalmente** — só é único entre irmãs
(mesma `CD_CATEGORIA_PAI`). Ex: "aco" existe embaixo de Brinco, Colar,
Pulseira etc, todos com o mesmo slug. Qualquer busca por categoria via
slug tem que ser hierárquica (resolve o pai pelo slug de topo primeiro,
depois o filho dentro dele) — nunca um `WHERE DS_SLUG = ?` solto, senão
mistura produtos de categorias diferentes. Ver
`ProductsService.buscaCategoriaPorSlug`.

## Autenticação de admin — sistema duplo

Admins antigos têm senha em `USUARIO.DS_SENHA_HASH` (bcrypt). Ao logar
(ou pedir "esqueci senha"), o backend migra silenciosamente pro Supabase
Auth, salvando o id em `USUARIO.CD_AUTH_SUPABASE`. Depois disso, login
passa a validar via `supabase.auth.signInWithPassword`.

Se a migração criar o usuário no Supabase mas falhar/cair antes de salvar
`CD_AUTH_SUPABASE` localmente (ex: timeout de rede — já aconteceu de
verdade), o código busca o usuário existente no Supabase por e-mail
(`listUsers` + filtro, já que a API não tem "buscar por e-mail" direto) e
linka em vez de travar tentando recriar um usuário que já existe. Ver
`AdminService.buscarUsuarioSupabasePorEmail` / `ehErroDeEmailJaExistente`.
Se esse padrão de "conta órfã no Supabase" reaparecer em outro fluxo,
reusar essa lógica.

As chaves de assinatura do JWT (RS256) vêm de `JWT_PRIVATE_KEY` /
`JWT_PUBLIC_KEY` (ver `src/common/chaves-jwt.ts`). Os arquivos em `keys/`
são só a reserva do desenvolvimento local e não entram na imagem Docker
(`.dockerignore`). Token assinado com uma chave que não é a do servidor
volta 401.

## Estoque do pedido

O estoque sai quando o pedido é criado (PENDENTE) e volta quando ele vira
CANCELADO, seja pelo aviso (webhook) do Mercado Pago, seja pelo admin. Se
um pedido cancelado volta a ser pago (o Mercado Pago deixa o cliente
tentar de novo depois de um cartão recusado), as peças saem de novo.
DEVOLVIDO (reembolso) não devolve estoque sozinho. Toda troca de status
tem que passar por `acertarEstoqueDoPedido` (`src/common/estoque-pedido.ts`)
na mesma transação. O webhook ignora aviso de "recusado" ou "pendente"
chegando atrasado para um pedido que já está pago.

**O status tem que ser gravado com `updateMany ... where TP_STATUS = <o
que foi lido>`** e `acertarEstoqueDoPedido` só roda se `count === 1`. É
isso que impede dois avisos (ou dois cliques do admin) de devolver o
estoque e o cupom em dobro. Webhook, `cancelarSePendente` e
`admin atualizaStatus` fazem assim; o admin responde 409 se o pedido mudou
no meio. Não trocar por `update` simples.

**O uso do cupom anda junto com o estoque** (`acertarCupomDoPedido`, dentro
de `acertarEstoqueDoPedido`): volta quando o pedido entra em CANCELADO
(admin, webhook, expiração de 24h e o pendente anterior cancelado num
checkout novo) e é contado de novo se o cancelado acabar pago. O
decremento é `updateMany` com `QT_USOS_ATUAL > 0`, nunca fica negativo.
Depende de `PEDIDOS.CD_PROMOCAO` (ver "PEDIDOS: toda consulta com select").

Pedido abandonado (o cliente nunca paga, não chega webhook) é cancelado
sozinho depois de 24h: ver "Pedido pendente".

## Webhook do Mercado Pago

`POST /pagamentos/webhook` → `PagamentoService.processarWebhook`. Regras
(2026-11-14, cobertas por `pagamento.service.spec.ts`):

- **Resposta**: 200 pra aviso que não é de pagamento, pagamento que o
  Mercado Pago não conhece (400/404 na consulta, ex: teste do painel),
  pedido inexistente, aviso repetido/já processado, divergência de valor e
  estorno. **500** quando o processamento falha (banco ou API do Mercado
  Pago fora): o Mercado Pago reenvia. Antes respondia 200 pra tudo e um
  aviso perdido deixava pedido pago como PENDENTE até expirar.
- **Status só anda pra frente**: pedido que já foi pago (PAGO, PROCESSANDO,
  ENVIADO, ENTREGUE, DEVOLVIDO) não muda por aviso nenhum. "Pendente" nunca
  muda nada (nem reabre cancelado). "Recusado" só cancela PENDENTE.
  "Aprovado" marca PAGO a partir de PENDENTE ou CANCELADO.
- **Valor**: aprovado só vira PAGO se `transaction_amount` (em BRL) cobre
  `VL_TOTAL`. Senão loga `DIVERGÊNCIA` e o pedido fica como está.
- **Estorno/chargeback** (`refunded`, `charged_back`, `in_mediation`): só
  loga `ALERTA`. Não cancela, não devolve estoque nem cupom: a loja decide
  no admin. Não existe canal de alerta além do log do container.
- **Simultâneos**: se o `updateMany` condicional der `count 0`, relê o
  pedido e decide de novo (até 3 vezes; depois lança, e o MP reenvia).
- **Não confere a assinatura `x-signature`** do Mercado Pago. O que protege
  é que o status vem sempre da consulta à API deles pelo id, nunca do corpo
  do aviso.

**A preferência cobra exatamente `VL_TOTAL`** (`itensDaPreferencia`): peças
+ linha "Frete", ou uma linha única com o total quando há desconto. Até
2026-11-14 a preferência mandava só as peças: o frete não era cobrado e o
desconto do cupom não era abatido. Com frete, o cliente pagava menos que o
total e o webhook (corretamente) não marcava PAGO. **Não confirmado em
produção** (sem acesso ao banco nesta correção): vale conferir no admin e
no Mercado Pago se há pedidos com frete que ficaram PENDENTE/CANCELADO
mesmo pagos.

## PEDIDOS: toda consulta com select (migração do cupom)

`PEDIDOS.CD_PROMOCAO` está no `schema.prisma`, mas a coluna só existe
depois de `prisma/sql/2026-11-14-cupom-no-pedido.sql`. Mesmo problema de
Configurações Gerais: sem `select`, o Prisma pede todas as colunas e
**qualquer** consulta em PEDIDOS quebraria (checkout, Minha Conta, admin,
webhook, e-mail). Por isso:

- Toda leitura e toda escrita que devolve linha usa `select: CAMPOS_PEDIDO`
  ou `{ ...CAMPOS_PEDIDO, <relações> }` (`src/common/campos-pedido.ts`),
  que não inclui `CD_PROMOCAO`. `campos-pedido.spec.ts` varre `src/` e
  falha se alguma chamada `pEDIDOS.find*/create/update/upsert/delete`
  estiver sem `select`.
- `CD_PROMOCAO` só é lido/gravado depois de `pedidoTemColunaCupom`, que
  pergunta ao `information_schema` (e guarda a resposta; "não existe" é
  reconferido a cada 1 min, então a API percebe a migração sem reiniciar).
  Não usar try/catch pra isso: dentro de uma transação do Postgres, uma
  consulta que falha derruba a transação inteira.
- Sem a coluna: o pedido sai normalmente, o cupom é contado, só não é
  devolvido no cancelamento (comportamento de antes).
- Mesmo depois de a migração rodar, manter o `select`: é o que deixa a
  próxima coluna nova entrar sem derrubar nada.

## Foto do item no detalhe do pedido

`GET /loja/pedidos/:id` (Minha Conta) e `GET admin/pedidos/:id` devolvem
`DS_URL_FOTO` em cada item de `ITENS_PEDIDO` (`src/common/foto-item-pedido.ts`,
2026-11-18): foto da própria variação, senão a capa do produto (foto geral,
principal primeiro), senão `null`. A foto vem da variação **atual**, não de
um snapshot: variação apagada = sem foto. A listagem de pedidos não traz foto
(só o detalhe). E-mail do pedido ainda não mostra foto.

## Retirada na loja (sem frete)

Pedido da Thaís (2026-11-05): além das opções da SuperFrete, o carrinho
sempre mostra "Retirada (apenas Salvador) — a combinar com o vendedor",
frete R$ 0. `SuperFreteService.calcularFrete` sempre inclui essa opção
sintética (`ID_SERVICO_RETIRADA = 0`) no fim da lista — mesmo se a
SuperFrete não estiver configurada ou a API deles falhar, o carrinho
nunca fica sem nenhuma opção. Em `PedidosService.checkout`, `CD_SERVICO_FRETE
=== 0` pula a reserva de envio na SuperFrete (sem isso tentaria reservar
um frete real pra um pedido que não vai ser enviado) e marca
`DS_SNAPSHOT_ENDERECO.DS_METODO_ENVIO: "RETIRADA"` (sem coluna própria
de propósito, pra não criar mais uma migração pendente). O admin
(`PedidoDetalheModal.tsx`) mostra "Retirada" em vez do endereço quando
essa chave existir; pedidos antigos não têm a chave e continuam
mostrando o endereço normal.

## Frete grátis a partir de um valor — tinha que calcular de verdade

`VL_FRETE_GRATIS_MINIMO` (Configurações Gerais → Barra de Avisos) só
mudava o texto da barra da home — nunca zerava o preço de verdade no
carrinho. Reportado pela Thaís em 2026-11-05 ("fiz um teste acima de
R$280, mas não apareceu a opção grátis"). Corrigido: `GET
/frete/calcular` agora recebe `?subtotal=` (carrinho manda
`totalPrice`), `SuperFreteService.calcularFrete(cep, subtotal)` zera o
preço de todas as opções de transportadora (não a retirada, que já é
grátis) quando `subtotal >= VL_FRETE_GRATIS_MINIMO`. `PedidosService.checkout`
chama `calcularFrete` com o `subtotal` calculado no servidor (não o do
carrinho) — então o cliente não consegue forçar frete grátis mandando
um `CD_SERVICO_FRETE` com subtotal inventado. (Havia outro furo aqui,
fechado em 2026-11-13: ver "Checkout: nenhum valor em dinheiro vem do
cliente".)

## Brinde a partir de um valor (caixinha de joia)

Pedido da Thaís em 2026-11-05: aviso no carrinho (não na barra da home,
que é outro aviso, `VL_FRETE_GRATIS_MINIMO`) dizendo "Falta R$X pra
ganhar uma caixinha de joia de brinde" / "Parabéns! Ganhou a caixinha".
`VL_BRINDE_MINIMO` em `CONFIGURACOES_LOJA`, exposto em `GET
/configuracoes/publicas`, lido pelo carrinho da loja (`useLoja().config`)
e comparado com `totalPrice` no cliente — é só um aviso visual, não
mexe em preço nem em pedido, então não precisa de cálculo no servidor
como o frete grátis. Vazio/0 desliga o aviso. Migração em
`prisma/sql/2026-11-05-brinde-minimo.sql`.

## Desconto no Pix (vale de verdade desde 2026-12-11)

Pedido do Gustavo em 2026-11-11: mostrar, junto do preço do produto (card
de listagem e página do produto), quanto ficaria no Pix — só pro cliente
ter noção do valor antes de ir pro pagamento, igual ao "Nx sem juros" que
já existe do lado do preço. `VL_DESCONTO_PIX_PERCENTUAL` em
`CONFIGURACOES_LOJA` (%, mesmo padrão de `VL_BRINDE_MINIMO`/
`VL_FRETE_GRATIS_MINIMO` — vazio/0 desliga a linha), exposto em `GET
/configuracoes/publicas`. **É só informativo**: calculado no cliente
(`precoComDescontoPix` em `e-commerce/src/lib/formato.ts`), não muda
`VL_TOTAL` do pedido nem o valor cobrado no checkout — o checkout
continua indo pro Mercado Pago (Checkout Pro) exatamente como hoje, sem
nenhuma mudança no fluxo de pagamento. Se um dia esse desconto precisar
ser real (abater de verdade o valor cobrado), vai exigir repensar o
checkout pra saber o método de pagamento *antes* de gerar a preferência
— não é o caso agora. Migração em
`prisma/sql/2026-11-11-desconto-pix.sql`.

**Desde 2026-12-11 o desconto é real.** O carrinho pergunta "Pix" ou
"Cartão" quando há percentual configurado e manda `TP_METODO_PAGAMENTO`
(`PIX`/`CARTAO`) no checkout. `PedidosService.checkout` calcula o desconto no
servidor (`VL_DESCONTO_PIX_PERCENTUAL` de `CONFIGURACOES_LOJA`, lido por
`percentualPix`), sobre as peças depois do cupom, nunca sobre o frete, e soma
em `VL_DESCONTO` (sem coluna nova: `VL_TOTAL = subtotal - VL_DESCONTO + frete`
continua valendo, e o webhook confere o valor certo). Pedido com desconto
fica com `TP_METODO_PAGAMENTO = 'PIX'` e a preferência sai com
`excluded_payment_types` (tudo menos `bank_transfer`); o webhook recusa
(`divergencia`) aprovado de pedido `PIX` cujo `payment_method_id` não seja
`pix`. Sem percentual configurado, ou sem escolher o método, nada muda (preço
cheio, todos os meios). Depois do pagamento o webhook sobrescreve
`TP_METODO_PAGAMENTO` com o `payment_type_id` do Mercado Pago. O texto antigo
abaixo ("só informativo") vale só até essa data.

Desde 2026-12-10 a página do produto mostra o bloco `PrecosPagamento`
(`e-commerce/src/components/PrecosPagamento.tsx`): Pix em destaque, "No
crédito: até Nx de R$ sem juros" (usa `NR_PARCELAS_SEM_JUROS`) e "No débito:
à vista". O card de listagem destaca só o Pix. Sem juros inventados: o que
não está em Configurações Gerais não aparece. **Antes de a loja preencher o
percentual do Pix, o desconto precisa ser real no checkout** (hoje o Mercado
Pago cobra o valor cheio), senão a loja anuncia um preço que não cobra.
Em produção a coluna `VL_DESCONTO_PIX_PERCENTUAL` ainda não existe (migração
pendente), então a linha do Pix não aparece.

## Checkout: nenhum valor em dinheiro vem do cliente

Auditoria de 2026-11-13 achou que um checkout **sem** `CD_SERVICO_FRETE`
passava com o `VL_FRETE` que o cliente mandasse (inclusive zero).
Corrigido em `PedidosService.checkout`:

- `CheckoutDto` não tem mais `VL_FRETE` (o `whitelist` do `ValidationPipe`
  descarta se alguém mandar) e `CD_SERVICO_FRETE` é obrigatório: `0` =
  retirada, qualquer outro = serviço da SuperFrete.
- O frete sai de `freteDoServico`, que chama `calcularFrete(CEP do
  endereço, subtotal do servidor)` e exige que o serviço escolhido esteja
  entre as opções devolvidas. Frete grátis só existe quando o próprio
  `calcularFrete` devolve preço zero.
- SuperFrete fora do ar (`calcularFrete` devolve só a retirada): pedido de
  entrega é recusado com 503 e mensagem pedindo pra tentar de novo ou
  escolher retirada. Nunca passa com frete zero. A retirada continua
  funcionando.
- Preço de item, subtotal, desconto e total são sempre calculados no
  servidor e arredondados em centavos. O único valor que o cliente manda é
  o `VL_SUBTOTAL` do preview de cupom, que não grava nada.

Ao mexer no checkout, rodar `npx jest src/modules/loja/services/pedidos.service.spec.ts`
(cobre o ataque do frete e a corrida do cupom).

## Logs: nunca senha, token ou corpo de requisição

`admin.controller.ts` tinha `console.log(updatePasswordDto)` (senha atual
e nova em texto puro no log do container) e `console.log` do admin
recém-criado (com o hash). Removidos em 2026-11-13, junto com os
`console.log(err)` soltos. Regras:

- Nunca logar DTO, `req.body`, headers ou cookie. Pra logar um erro
  desconhecido, usar `erroParaLog(err)` de `src/common/mascarar-log.ts`
  (mascara campos tipo senha/token/authorization/cookie/cartão, Bearer,
  JWT e a query string de URLs). O filtro global já usa, e loga só o
  caminho da rota, sem a query.
- `src/common/logs-sem-segredo.spec.ts` falha se a troca de senha, o
  cadastro de admin, o login ou o filtro de erros deixarem senha/token
  chegar em `console`, no `Logger` ou em stdout.
- No admin (front), o interceptor de resposta do axios tira o corpo e o
  `Authorization` do erro (ver `apps/CLAUDE.md`).

## Cache do catálogo público

As 4 rotas de `/products` (`products.controller.ts`) respondem com
`Cache-Control: s-maxage=60, stale-while-revalidate=300` via
`respondeComCache`, pro Cloudflare de São Paulo guardar a resposta (a VPS
fica nos EUA, ida e volta ~0,45s). **Só funciona com uma Cache Rule no
Cloudflare** para `api.zephirajoias.com.br/products*` (o Cloudflare não
cacheia JSON por padrão). O CORS dessas respostas é fixo no endereço da
loja (`USER_FRONTEND_URL`) porque o cache não separa por `Origin`: sem
isso, uma resposta guardada a partir de um pedido do servidor (sem
Origin) faria o navegador da loja falhar por CORS. Consequência: essas
rotas não servem pra `localhost` apontando pra API de produção. Preço e
produto novo levam até ~1min pra aparecer; o checkout confere o estoque
direto no banco, então não é afetado. Nunca aplicar `respondeComCache` em
rota com dado por usuário.

## Erros da API

Todo erro passa pelo filtro global `src/common/filtro-erros.ts`. Controller
**não** devolve `res.status(409).send(err)` (era o padrão antigo, que vazava
detalhe do banco e fazia tudo parecer "conflito"): no `catch`, só `throw
err`. HttpException sai com o próprio status e corpo (os fronts leem
`message`), erro conhecido do Prisma vira 404/409 em português, e o resto
vira 500 genérico com o detalhe no log.

## Slug de produto e categoria

Gerado/limpo no backend (`src/common/slug.ts`), não confiar no que vem do
navegador. Produto: a partir do nome, único (`-2`, `-3`...). Categoria:
o admin digita, o backend só limpa (acento, espaço), porque o menu da loja
depende desses endereços.

## E-mails pro cliente

`src/common/email/email.service.ts`, via Resend (API HTTP, sem SDK).
Desligado enquanto `RESEND_API_KEY` não existir. Dispara em: pedido criado,
webhook marcando PAGO e compra da etiqueta (com o rastreio). Nunca lança
erro. O domínio do remetente (`EMAIL_REMETENTE`, padrão
`pedidos@zephirajoias.com.br`) precisa estar verificado no Resend: o DNS da
zephirajoias.com.br hoje declara que **não envia e-mail** (`v=spf1 -all`,
DMARC `p=reject`, MX nulo), então sem os registros do Resend tudo cai.

## Pedido pendente

`PedidosExpiradosService` cancela, a cada 30 min, pedido PENDENTE com mais
de 24h (devolve estoque). Ao criar pedido novo, os PENDENTES anteriores do
mesmo cliente são cancelados na hora: o carrinho da loja só esvazia depois
do pagamento, então quem desiste no Mercado Pago e finaliza de novo não
pode travar a própria peça. Webhook só marca PAGO se o valor pago cobre o
total.

## Foto por variação (cor/tamanho)

`IMAGENS_PRODUTO.CD_VARIACAO` (nulo = foto geral do produto; preenchido =
foto só dessa variação). Rotas: `GET`/`POST
admin/produtos/variacao/:cd_variacao/imagens` (listar/subir — mesmo
`processImageBuffer`/bucket das fotos gerais); apagar continua pela rota
genérica `DELETE admin/produtos/imagens/:cd_imagem`, que funciona pra
qualquer foto. **Foto de variação nunca vira capa do produto**:
`setImagemPrincipal` recusa (400) se a foto tiver `CD_VARIACAO`, e toda
consulta pública que escolhe a capa (listagem, "mais vendido", inventário
do admin) filtra `CD_VARIACAO IS NULL`. `buscaProdutoPorSlug` devolve
todas as fotos (gerais + de cada variação) com o campo `CD_VARIACAO`; a
loja (`Produto.tsx`) filtra pela variação escolhida e troca a galeria pra
essas fotos, caindo nas gerais se a variação não tiver foto própria.
Cadastrar uma cor é igual a cadastrar um tamanho (mesmo campo de texto em
`VARIACOES_PRODUTO.DS_TAMANHO`) — não existe uma coluna "cor" separada.

## Páginas institucionais editáveis

Tabela `PAGINA_INSTITUCIONAL` (`DS_SLUG` fixo: sobre, como-comprar,
trocas, garantia, faq, contato). Pública: `GET
paginas-institucionais/:slug`. Admin: `GET`/`PUT
admin/paginas-institucionais[/:slug]`. `DS_CONTEUDO` é texto com
formatação mínima (`## título`, `- item`, `**negrito**`,
`[texto](link)` — ver `lib/conteudo.tsx`, duplicado em admin e
e-commerce porque são apps/repos diferentes), **exceto** o slug `faq`,
onde é um JSON `[{"p","r"}, ...]`. O front (apps/e-commerce) sempre tem
um texto de reserva embutido em cada página — se a API ou a tabela
falhar, a página nunca fica em branco, só deixa de mostrar o texto
editado.

## Foto de categoria

`PUT admin/categorias/:id/imagem` troca `CATEGORIA.DS_URL_IMAGEM` (apaga
a foto antiga do Storage). Usada hoje nos 4 círculos "Navegue por
Categorias" da home (loja cai numa foto de banco de imagem enquanto não
subir a própria, só pra essas 4 categorias — ver `e-commerce/src/app/page.tsx`).

## Imagens da home e texto do rodapé

Banner do topo, as 2 fotos de "Combinações Perfeitas" e o texto do rodapé
(embaixo da logo) eram fixos no código do e-commerce (fotos de banco de
imagem) — agora editáveis em admin → Configurações Gerais →
"Imagens da Home"/"Texto do Rodapé".

O banner do topo é um **carrossel**: cada foto pode ter um link próprio
(categoria, produto, página), guardado como JSON em
`CONFIGURACOES_LOJA.DS_BANNERS_HOME` (`[{"url","link"}, ...]` — ver
`BannerHomeSlide` em `configuracoes.service.ts`). Gerido à parte do resto
do formulário de Configurações Gerais, cada ação chama a API na hora:
`GET`/`POST admin/configuracoes/banner-home` (listar/adicionar — o POST
leva arquivo + `link` no mesmo multipart), `DELETE
admin/configuracoes/banner-home/:indice` (remover), `PUT
admin/configuracoes/banner-home/mover` (reordenar, body `{de, para}`).
Banner redimensionado pra até 2000px de largura. A loja renderiza com
`components/BannerCarousel.tsx` (cliente, gira sozinho a cada 6s, troca
de foto com fade, bolinhas de navegação, cada foto é um `<Link>` quando
tem `link`).

As 2 fotos de "Combinações Perfeitas" continuam no modelo simples (uma
URL fixa cada): colunas `DS_URL_FOTO_COMBINACAO_1/2`, upload por
`POST admin/configuracoes/combinacao-1|combinacao-2`
(`ConfiguracoesService.uploadImagemHome`, mesmo padrão de logo/favicon,
redimensionadas pra até 900px). Texto do rodapé: `DS_TEXTO_RODAPE`,
fluxo normal do formulário (`updateConfiguracoesGerais`). Migração de
todas essas colunas: `prisma/sql/2026-11-05-home-editavel.sql`. Em
branco, a loja continua com a foto/texto de reserva embutido no código
(mesmo padrão das páginas institucionais) — nunca fica em branco.
**Não trocar essas fotos/texto por conta própria sem pedido explícito
da loja** (ver `[[visual-da-home-nao-mexer]]`
na memória): são escolha visual da Thaís, só a infraestrutura de
deixar editável é técnica.

## Cupom de desconto no carrinho

O admin já tinha CRUD completo de cupons (`admin/produtos/promocoes` →
tabela `PROMOCOES`: código, tipo `PERCENTUAL`/`VALOR_FIXO`/`FRETE_GRATIS`,
validade, pedido mínimo, limite de uso) e o checkout já sabia validar e
aplicar `DS_CODIGO_PROMOCIONAL` (`PedidosService.checkout`) — só faltava o
campo no carrinho pra o cliente digitar o código (2026-11-13).

`PedidosService.validarCupom` (privado) tem as regras de verdade (ativo,
dentro da validade, dentro do limite de uso, pedido mínimo) e é chamado
pelo `previewCupom` (público, não grava nada) e pelo `checkout`.

No checkout o uso do cupom é o **primeiro passo da transação do pedido**
(`consumirCupom`): relê e reconfere o cupom com o `tx` e conta o uso com
um `updateMany` condicional (`QT_USOS_ATUAL < QT_LIMITE_USO`; limite nulo
= sem limite; contador nulo vira 0 antes). `count === 0` lança erro e a
transação inteira é desfeita, sem pedido e sem baixa de estoque. Antes
(até 2026-11-13) o limite era conferido fora da transação e duas compras
simultâneas passavam com um cupom de uso único. Não trocar esse
`updateMany` por ler-e-depois-gravar.

O pedido guarda o cupom usado em `PEDIDOS.CD_PROMOCAO` e o uso volta
quando o pedido é cancelado ou expira (ver "Estoque do pedido"). Quem
desiste no Mercado Pago e finaliza de novo não gasta dois usos: o pendente
anterior é cancelado antes e devolve o dele. Enquanto a migração
`2026-11-14-cupom-no-pedido.sql` não rodar, vale o comportamento antigo (o
uso não volta).

**Total mínimo do pedido: R$ 1,00** (`VL_TOTAL_MINIMO_PEDIDO` em
`pedidos.service.ts`). O desconto nunca passa do subtotal (total nunca
negativo), e um pedido cujo total fique abaixo do mínimo (cupom de 100% ou
valor fixo maior que a compra, com retirada) é **recusado** com mensagem
clara, dentro da transação, sem gastar o cupom. Decisão: recusar em vez de
reduzir o desconto por conta própria. Motivo: todo pedido passa pelo
Mercado Pago, que não cria cobrança de R$ 0; o pedido ficaria PENDENTE
sem link de pagamento, segurando a peça até expirar. O piso real do
Mercado Pago varia por meio de pagamento e não foi confirmado; R$ 1,00 é
um valor conservador. Cupom de 100% com entrega passa (o cliente paga o
frete). Pedido 100% grátis precisaria de um fluxo próprio, sem Mercado Pago.

**Produto inativo não é vendido**: o checkout confere `PRODUTOS.SN_ATIVO =
'S'` na leitura e de novo no `updateMany` do estoque (existência, ativo e
estoque no mesmo UPDATE, dentro da transação).

`POST /loja/cupons/validar` (sem guard, mesmo padrão de `/frete/calcular`
— o carrinho confere o cupom antes de pedir login) devolve só
`{ desconto, freteGratis, tipo }` pro carrinho mostrar o valor antes de
pagar. O checkout confere tudo de novo na hora de criar o pedido (preview
não é fonte de verdade — pedido mínimo pode mudar entre o preview e a
finalização, ex: cliente tira um item do carrinho).

## Descontão (promoção em massa)

`POST`/`DELETE admin/produtos/promocao-em-massa` (`produtos.controller.ts`,
antes das rotas curinga `produtos/:cd_produto`). Aplica ou tira um % de
desconto em `VL_PRECO_PROMOCIONAL` de várias peças de uma vez (todas as
ativas, ou de uma categoria), sempre recalculando a partir de `VL_PRECO` —
rodar de novo com outro % substitui, não acumula. Usa `$executeRaw`
porque o Prisma não faz `UPDATE` com valor de outra coluna via
`updateMany`. Tela: `apps/admin` → Promoções → Descontão.

## Bot do Telegram (cadastro de peças)

`src/modules/telegram`. A equipe manda as fotos da peça pro bot, escolhe a
categoria em botões, responde nome, preço, estoque e descrição (opcional)
e toca em Publicar: a peça entra na loja na hora, pelo mesmo
`ProdutosService.createProduto` do admin. Álbum de fotos vira um cadastro
só (espera 1,5s o álbum terminar); a legenda da foto vira o nome; "mesma
categoria da anterior" agiliza lote. Preço e estoque aceitam o jeito
brasileiro de digitar (`interpretar.ts`, com testes).

- Webhook: `POST /telegram/webhook`, registrado sozinho ao subir **só com
  `NODE_ENV=production`** (rodar local com o mesmo token apontaria o bot
  pro localhost). O Telegram manda o segredo no cabeçalho
  `X-Telegram-Bot-Api-Secret-Token`.
- Acesso: só IDs em `TELEGRAM_USUARIOS_PERMITIDOS`. Quem não está recebe o
  próprio ID pra pedir liberação.
- Rascunho fica na memória da API: deploy no meio de um cadastro perde o
  rascunho (a pessoa recomeça), e com mais de uma instância da API isso
  quebraria.

## Upload de imagem (padrão usado em todo lugar)

Multer (`FilesInterceptor`/`FileInterceptor`) → `sharp` processa/otimiza
→ sobe pro bucket Supabase Storage `imagens-produtos` → salva a URL
pública no Postgres. Prefixos usados: `produtos/` (fotos de produto),
`config/` (logo/favicon da loja).

**Se um upload multipart do frontend chegar vazio/quebrado no backend**,
o primeiro suspeito é o frontend, não aqui — ver nota em
`apps/CLAUDE.md` sobre o axios não poder ter `Content-Type` fixo na
instância.

## Infra — instabilidades conhecidas (não é bug do seu código)

- **Render (free tier)**, em processo de ser desligado (ver "Deploy"):
  dorme depois de ~15min sem uso e o primeiro request pode levar 60-100s+.
  Qualquer frontend que chama a API precisa de timeout (não deixar a UI
  presa em "Carregando..." pra sempre) — ver `apps/CLAUDE.md`.
- **Conexão direta com o Postgres da Supabase** (`db.<ref>.supabase.co`)
  só responde por IPv6 e falha de forma intermitente com `Can't reach
  database server`. Em produção a API usa o **session pooler**
  (`aws-1-us-east-1.pooler.supabase.com:5432`, usuário `postgres.<ref>`),
  que responde por IPv4. O `.env` local ainda usa a conexão direta: se um
  comando com Prisma falhar assim aqui, tentar de novo ou trocar pro
  pooler. O banco fica em us-east-1 (EUA), então cada consulta vinda do
  Brasil custa ~120 ms de ida e volta.
- **SuperFrete `/calculator` exige o campo `services`** desde set/2026.
  Sem ele a API responde "Nenhum frete válido encontrado" e o carrinho fica
  sem opção de frete. Hoje o código manda `1,2,3,17,31` (PAC, SEDEX,
  Jadlog, Mini Envios, Loggi).
- **API da SuperFrete falha com 502 de vez em quando** — confirmado
  2026-11-05, 2 chamadas seguidas falharam e a do meio funcionou normal
  (CEP válido, sem mudar nada). Reclamação da Thaís de "não encontramos
  opções de frete" era isso, não CEP fora de área. `SuperFreteService.request`
  agora tenta de novo uma vez (800ms de atraso) antes de desistir — cobre
  a maioria dos casos. Se voltar a acontecer, é a SuperFrete mesmo, não o
  nosso código.
- `FRONTEND_URL` no `.env` tem `/` no final — qualquer código que
  concatena esse valor com um path (ex: link de recuperação de senha)
  precisa tirar a barra final primeiro (`.replace(/\/+$/, '')`), senão
  gera URL com barra dupla.

## Jeito de testar mudanças nesse repo

- `npx tsc -p tsconfig.build.json --noEmit` pra checar compilação sem
  rodar nada.
- Pra testar de verdade contra a API rodando local (`npx nest start`),
  dá pra gerar um JWT de admin válido sem precisar de senha real:
  ```js
  const jwt = require('./node_modules/.pnpm/jsonwebtoken@9.0.3/node_modules/jsonwebtoken');
  const privateKey = require('fs').readFileSync('keys/private.pem', 'utf8');
  jwt.sign({ sub: 1, roles: 'ADMIN', email: 'teste@zephira.com' }, privateKey, { algorithm: 'RS256', expiresIn: '1h' });
  ```
- Testes que criam dado (produto, categoria, usuário, upload) devem
  **sempre limpar depois** (deletar do Postgres E do Supabase Storage/Auth
  se for o caso) — esse banco é o de produção, não tem staging separado.
- `npx next build` roda contra `.env.local`; pra simular o comportamento
  do Vercel sem uma env var configurada, renomear o `.env.local`
  temporariamente antes do build (e devolver o nome depois).

## Variáveis de ambiente esperadas (`.env`)

`DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`SUPABASE_ANON_KEY`, `FRONTEND_URL`, `USER_FRONTEND_URL`, `BACKEND_URL`,
`MERCADO_PAGO_ACCESS_TOKEN`, `MERCADO_PAGO_SANDBOX`, `SUPERFRETE_TOKEN`,
`SUPERFRETE_USER_AGENT` (+ `SUPERFRETE_REMETENTE_*`/`SUPERFRETE_PACOTE_*`
como fallback — o valor de verdade fica editável em Configurações Gerais
no admin, salvo em `CONFIGURACOES_LOJA`).

Só em produção: `NODE_ENV=production`, `PORT=3001`,
`TZ=America/Sao_Paulo`, `TRUST_PROXY_HOPS=2` (Cloudflare + nginx; sem
isso todo visitante aparece como 127.0.0.1 e o limite de 60 req/min vira
um contador único pra loja inteira), `JWT_PRIVATE_KEY`/`JWT_PUBLIC_KEY`
(PEM numa linha, com `\n` literal; lidas por `src/common/chaves-jwt.ts`,
que só cai nos arquivos de `keys/` quando a variável não existe).
Opcionais: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`GOOGLE_CALLBACK_URL_ADMIN`, `GOOGLE_CALLBACK_URL_USER` (sem elas o login
com Google fica desligado e o resto sobe normal). `GIT_SHA` vem do deploy. E-mail: `RESEND_API_KEY` (sem ela, nenhum e-mail
sai) e `EMAIL_REMETENTE` (opcional). `CANCELAR_PEDIDOS_EXPIRADOS=false`
desliga o cancelamento automático de pendentes.
Telegram: `TELEGRAM_BOT_TOKEN` (do @BotFather), `TELEGRAM_WEBHOOK_SECRET`
(gerado na VPS) e `TELEGRAM_USUARIOS_PERMITIDOS` (IDs separados por
vírgula). Sem token ou segredo, o bot fica desligado.

## Deploy (VPS da loja)

> **Atualização 2026-11-23: a VPS descrita abaixo quebrou (Cloudflare 523).**
> A Zephira passou a rodar na VPS pessoal do Gustavo, que divide o servidor
> com outros projetos (duzia, g-hub, n8n etc., não mexer neles). Lá: código
> em `/opt/zephira/back-end` e `/opt/zephira/front-end` (cópia do working
> tree, **não é clone git**), containers nas portas `127.0.0.1:3040`
> (API), `3041` (loja) e `3042` (admin) porque `3000`/`3001` são do g-hub,
> sites nginx `zephira-api|loja|admin`, `.env` só no servidor (chaves JWT
> novas, geradas lá; `DATABASE_URL` pelo session pooler; o admin recebe
> `JWT_PUBLIC_KEY` por `environment` no compose do servidor). O resto desta
> seção vale como referência, mas o deploy automático (`git pull` +
> secrets `VPS_*`) ainda aponta pra VPS antiga e **não funciona** na nova
> até ser refeito. HTTPS na nova: certbot, depois de apontar o DNS.

A VPS é da própria loja (Ubuntu 24.04, Docker + nginx + certbot). Ela
**também roda a stack de automação da loja** (n8n, Evolution API e um
Postgres, em `/root/automacao`, sites `n8n` e `evolution` no nginx). Não
mexer nessa stack nem nas portas dela (5678, 8080).

- Código em `/opt/zephira/back-end` (este repo) e `/opt/zephira/front-end`
  (repo `zephira-frontend`), clonados por HTTPS enquanto os repositórios
  forem públicos. Se virarem privados, a VPS precisa de uma deploy key por
  repositório (o GitHub não aceita a mesma chave em dois) e o `remote` de
  cada clone passa pra SSH.
- Containers: API em `127.0.0.1:3001`, loja em `:3000`, admin em `:3002`.
  Nada exposto direto; tudo passa pelo nginx.
- nginx: sites `zephira-api`, `zephira-loja` (sem www redireciona pra www)
  e `zephira-admin`, com HTTPS do **certbot/Let's Encrypt**, o mesmo
  esquema que o n8n já usa nesse servidor. `client_max_body_size 30m` na
  API por causa do upload de fotos.
- **Domínio novo: rodar o certbot logo depois de apontar o DNS.** O
  Cloudflare liga na porta 443 da VPS. Enquanto o nome não tem
  certificado, o nginx entrega o primeiro site com HTTPS que tiver, que é
  o do Evolution, e a página mostra "Welcome to the Evolution API". Isso
  aconteceu na troca de DNS de 2026-09-25. A ordem é: criar o site no
  nginx (porta 80), apontar o DNS e rodar
  `certbot --nginx -d <dominio> --non-interactive --redirect`.
  A renovação é automática (`certbot.timer`).
- **O domínio sem www redireciona (301) pro www no nginx** (`zephira-loja`,
  2026-12-19). Antes a loja abria nos dois, e quem entrava sem www não
  conseguia cadastrar, logar nem usar o carrinho: a API só libera CORS pro
  `USER_FRONTEND_URL` (www) e o erro na tela era só "Não foi possível
  concluir". Cópia do arquivo antigo em `/root/zephira-loja.nginx.bak-*` na VPS.
- O `.env` da API e o do front **existem só na VPS**. As chaves JWT de
  produção foram geradas lá e não saem de lá.
- O workflow `.github/workflows/deploy.yml` faz build + `docker build` em
  todo push. O deploy (SSH → `git pull` → `docker compose build` →
  `up -d --wait`) só roda com a variável de repositório `DEPLOY_ENABLED=true`
  e os secrets `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`. Depois ele confere se
  `https://api.zephirajoias.com.br/health` mostra o commit novo.
- Deploy manual, na VPS:
  ```bash
  cd /opt/zephira/back-end && git pull --ff-only
  export GIT_SHA=$(git rev-parse HEAD)
  docker compose build && docker compose up -d --wait
  ```
- A imagem é Debian slim (não Alpine) porque bcrypt, sharp e o engine do
  Prisma têm binário pronto pra glibc. O build sai em `dist/src/main.js`
  (o `jest.config.ts` na raiz empurra tudo um nível pra baixo).

## Histórico de mudanças relevantes

- **2026-09-24** — Análise completa do projeto (backend, admin, loja).
- **2026-09-25** — API, loja e admin empacotados em Docker e publicados na
  VPS da loja, ao lado da stack de automação. Chaves JWT passam a vir do
  ambiente, com par novo gerado na VPS. Banco pelo session pooler.
  `/health` devolve o commit. Frete da SuperFrete voltou a funcionar
  (campo `services`).
- **2026-09-25** — DNS trocado: `www`, `admin` e `api` passam a responder
  pela VPS, com certificados do certbot. O domínio sem www ainda aponta
  pra Vercel, que redireciona pro www.
- **2026-09-25** — Listagem e "mais vendido" usam a primeira foto quando
  nenhuma está marcada como capa (40 produtos estavam assim). Cancelar
  pedido devolve o estoque.
- **2026-09-25** — Catálogo público com `Cache-Control` pro Cloudflare.
- **2026-09-26** — Filtro de erro global; e-mails de pedido (Resend,
  desligado até ter chave); pendente cancela em 24h e carrinho só esvazia
  depois do pagamento; webhook confere valor; busca por palavra (nome,
  slug e categoria); slug gerado no backend. Migração da fase 2 escrita em
  `prisma/sql/2026-09-26-melhorias.sql`, **ainda não aplicada**.
- **2026-09-28** — Bot do Telegram pra cadastrar peças (publica direto).
- **2026-09-30** — Descontão: desconto em massa (toda a loja ou por
  categoria) em `VL_PRECO_PROMOCIONAL`.
- **2026-10-16** — Sugestão de tamanho também pra Pulseira (15-21cm).
  Foto por variação: cada cor/tamanho pode ter fotos próprias, que a
  loja mostra no lugar das fotos gerais quando aquela variação é
  escolhida.
- **2026-11-04** — Páginas institucionais e foto de categoria editáveis
  no admin. Migração em `prisma/sql/2026-11-04-paginas-institucionais.sql`,
  **ainda não aplicada** (bloqueada pela permissão automática desta
  sessão — ver "Migrações pendentes" abaixo).

## Configurações Gerais — resiliente à migração pendente

`getConfiguracoesGerais`, `updateConfiguracoesGerais` e
`getConfiguracoesPublicas` tentam ler/gravar todos os campos e, se a
query falhar (coluna que a migração de 2026-09-26 ainda não criou),
caem pros campos estáveis (lista `CAMPOS_ESTAVEIS`/`CAMPOS_NOVOS` no
topo de `configuracoes.service.ts`). Sem isso, faltar uma coluna
quebrava a tela inteira de Configurações Gerais (nem abria, nem salvava
nada, nem o telefone) e o `/configuracoes/publicas` público (logo,
favicon, telefone da loja inteira) — descoberto em 2026-11-05 quando o
deploy do formulário novo derrubou esses dois na hora, mascarado por
alguns minutos pelo cache do Next no front. **Esse padrão (select
amplo tentado primeiro, fallback pros campos antigos) é o jeito certo
de adicionar campo novo em qualquer tabela que endpoint público ou tela
crítica já leem — nunca só acrescentar no select e confiar que a
migração já rodou.**

**Pegadinha nova, achada no mesmo dia**: o fallback resolve o `findFirst`/
`findUnique` (leitura), mas um `upsert`/`update` sem `select` explícito
tenta devolver **todas** as colunas do model pra montar o retorno —
mesmo as que só estão em `update`/`create` por fora. Resultado: mesmo
excluindo os campos novos do `update`, o upsert de fallback continuava
tentando ler `VL_FRETE_GRATIS_MINIMO` etc pra responder, e quebrava de
novo — ou seja, **nenhum** save em Configurações Gerais funcionava (nem
nome, nem telefone, nem logo/favicon), não só os campos novos. Reportado
por Thaís em 2026-11-05 ("não consigo mudar nada dessa página, dá
erro"). Corrigido passando `select: CAMPOS_ESTAVEIS` em todo `upsert`/
`update` que grava nessa tabela (fallback de `updateConfiguracoesGerais`
e `uploadImagemMarca`). **Regra**: toda escrita Prisma numa tabela com
campo de migração pendente precisa de `select` explícito — não só a
leitura.

## Migrações pendentes (checar antes de assumir que um campo existe)

`2026-09-26-melhorias.sql`, `2026-11-04-paginas-institucionais.sql`,
`2026-11-05-home-editavel.sql` (banner/Combinações/rodapé da home) e
`2026-11-05-brinde-minimo.sql` já rodaram em produção (confirmado via
`information_schema.columns` direto no container). Falta rodar:

- `prisma/sql/2026-12-28-vendas-presenciais.sql` — tabela `VENDAS_PRESENCIAIS`
  (aba Vendas). Rodar **antes** de usar a aba; o resto do site não depende dela.

- `prisma/sql/2026-11-11-desconto-pix.sql` — `VL_DESCONTO_PIX_PERCENTUAL`
  (ver seção "Desconto no Pix (visual)"). Sem ela, salvar Configurações
  Gerais cai no fallback de `CAMPOS_ESTAVEIS` (perde só esse campo) e a
  loja simplesmente não mostra a linha de desconto no Pix.
- `prisma/sql/2026-11-14-cupom-no-pedido.sql` — `PEDIDOS.CD_PROMOCAO`
  (ver "PEDIDOS: toda consulta com select"). Sem ela, tudo funciona como
  antes; só a devolução do uso do cupom no cancelamento fica desligada.
  Pode rodar antes ou depois do deploy do código.

Nenhuma migração mexe em dado existente (só `ADD COLUMN IF NOT
EXISTS`/`CREATE TABLE IF NOT EXISTS`), então o site não quebra por
causa de uma pendente — só o recurso novo fica quieto. Rodar (uma vez
a conexão com o banco estiver disponível):
```bash
npx prisma db execute --file prisma/sql/<arquivo>.sql --schema prisma/schema.prisma
```
Na VPS, rodar de dentro do container (`docker cp` o arquivo + `docker
exec zephira-backend npx prisma db execute ...`) é mais confiável que a
máquina de desenvolvimento, que aqui tem conexão intermitente com a
porta 5432 do Supabase (ver "Infra — instabilidades conhecidas").
- **2026-11-05** — `prisma/schema.prisma` sincronizado com a migração de
  2026-09-26 (nunca tinha sido atualizado, só o SQL existia — por isso
  não compilava usar esses campos). Frete grátis, parcelas e dados da
  empresa viram editáveis em Configurações Gerais. `getConfiguracoesGerais`/
  `updateConfiguracoesGerais`/`getConfiguracoesPublicas` resilientes à
  migração pendente (ver seção acima).
- **2026-11-05** — Achado e corrigido um bug maior: `upsert`/`update` do
  Prisma sem `select` explícito tenta devolver todas as colunas do model
  pra montar o retorno, mesmo as que não entraram em `update`/`create` —
  por causa disso, **nenhum** save em Configurações Gerais funcionava
  (nem nome, nem logo/favicon), não só os campos da migração pendente.
  Corrigido com `select: CAMPOS_ESTAVEIS` em todo upsert dessa tabela.
  As duas migrações pendentes rodaram em produção (direto no container
  da VPS). Banner do topo, fotos de "Combinações Perfeitas" e texto do
  rodapé da home também viram editáveis (ver seção acima), e a foto
  quebrada do banner (Unsplash fora do ar) foi trocada.
- **2026-11-05** — Retirada na loja (sem frete) e frete grátis a partir
  de um valor calculado de verdade no carrinho (ver seções próprias).
  Brinde (caixinha de joia) a partir de um valor, aviso no carrinho —
  `VL_BRINDE_MINIMO`, migração ainda não rodada.
- **2026-11-11** — Desconto no Pix exibido junto do preço (card de
  produto e página do produto), só visual/informativo —
  `VL_DESCONTO_PIX_PERCENTUAL`, migração ainda não rodada (ver seção
  "Desconto no Pix (visual)"). Toast do admin centralizado em
  `admin/src/lib/toast.ts` (ver `apps/CLAUDE.md`). Corrigido o carrossel
  do banner da home, que forçava altura fixa em px e cortava a imagem
  nas laterais no celular — agora a caixa segue a proporção real da
  foto (ver `apps/CLAUDE.md`).
- **2026-11-13** — Correção dos 3 bloqueios da auditoria de prontidão:
  frete forjado no checkout, corrida no limite de uso do cupom e senha em
  texto puro no log (ver "Checkout: nenhum valor em dinheiro vem do
  cliente", "Cupom de desconto no carrinho" e "Logs"). As 4 suítes de
  teste quebradas voltaram a rodar (as duas do admin foram pra junto dos
  arquivos em `controllers/` e `services/`). `POST /auth/login` passou a
  usar `throw err` como o resto da API.
- **2026-11-14** — Segunda leva da auditoria: webhook do Mercado Pago
  responde 500 em falha e não rebaixa pedido pago; preferência passa a
  cobrar o `VL_TOTAL` (frete e desconto incluídos); uso do cupom volta no
  cancelamento (`PEDIDOS.CD_PROMOCAO`, migração pendente); produto inativo
  não é vendido; total mínimo de R$ 1,00; `admin atualizaStatus` com
  gravação condicional (409 em conflito); ESLint sem os falsos erros de
  fim de linha (ver seções próprias).

## ESLint: o que sobra

Fim de linha resolvido por configuração em 2026-11-14 (`endOfLine: 'auto'`
no `.prettierrc` e na regra `prettier/prettier` do `eslint.config.mjs`,
mais `.editorconfig`): o back-end caiu de ~6.000 pra 775 erros e 120
avisos, sem reformatar arquivo nenhum. O que sobra é real e está assim
(`npx eslint "{src,test}/**/*.ts"`), 354 em `*.spec.ts` e 421 fora:

- `no-unsafe-member-access` 259, `no-unsafe-assignment` 188,
  `no-unsafe-call` 41, `no-unsafe-return` 38 (+120 avisos de
  `no-unsafe-argument`): uso de `any` (`req`, retorno do Prisma tipado
  como `any`, mocks nos testes). Tipar de verdade, aos poucos.
- `prettier/prettier` 118: formatação de verdade (linha longa etc.) em
  arquivos antigos, principalmente `telegram/`, `email.service.ts` e
  `produtos.service.ts`. `--fix` resolve, mas reformata; fazer num commit
  só de formatação.
- `no-useless-catch` 80: `try { ... } catch (err) { throw err; }` nos
  controllers. Mecânico, mas são 80 lugares: commit próprio.
- `require-await` 48 (41 em mocks de teste), `unbound-method` 2,
  `no-require-imports` 1 (`heic-convert` carregado sob demanda, de
  propósito).

Não usar `eslint-disable` em massa pra zerar isso.

## Esgotado some da vitrine (2026-12-28)

`ProductsService.listaProdutos` (home, busca, sitemap) e `buscaCategoriaPorSlug`
só devolvem peça com alguma variação com `QT_ESTOQUE > 0` (o `count` da
paginação usa o mesmo filtro). A peça **não é apagada**: continua no banco e no
admin, e volta sozinha quando o estoque é reposto. O link direto
(`buscaProdutoPorSlug`) continua abrindo, com o aviso de esgotado, pra não
quebrar link já compartilhado. A vitrine tem cache de ~1 min (Cloudflare).

## Vendas presenciais e importação de planilha (2026-12-28)

Aba **Vendas** do admin (`apps/admin/src/app/(admin)/vendas`), API em
`admin/vendas-presenciais` (`VendasPresenciaisController/Service`). Tabela
`VENDAS_PRESENCIAIS` (migração `prisma/sql/2026-12-28-vendas-presenciais.sql`,
**só cria tabela nova**). Situações: `RECEBIDO`, `PENDENTE`, `TROCA`,
`CANCELADA`. Valor de troca pode ser negativo; **troca e pendente não entram
no total "recebido"** (decisão a confirmar com a loja). Aba "Resumo" junta
pedidos do site pagos (`PAGO`/`PROCESSANDO`/`ENVIADO`/`ENTREGUE`, pelo mês de
`TS_CRIACAO`) com as vendas presenciais recebidas, mês a mês.

- Venda lançada à mão pode ser ligada a uma peça do catálogo
  (`CD_VARIACAO` + `BL_BAIXAR_ESTOQUE='S'`): baixa o estoque com `updateMany ...
  QT_ESTOQUE >= qtd` na mesma transação. Excluir ou cancelar devolve o estoque
  uma vez só (`BL_BAIXOU_ESTOQUE` vira `'N'`). Venda cancelada não reabre.
- **Importação**: o admin lê o .xlsx/.csv no navegador
  (`apps/admin/src/lib/planilha-vendas.ts`, `read-excel-file` + `papaparse`), o
  usuário confere o mapeamento das colunas e manda as linhas em levas de 150 pra
  `POST importar` (`?simular=1` só confere, sem gravar). A limpeza de cada valor
  ("R$ 49,09", datas, "A Pagar") é no servidor: `src/common/vendas-planilha.ts`
  (testado). A mesma planilha enviada de novo **não duplica** (chave única por
  linha, `DS_CHAVE_IMPORTACAO`), e a importação inteira pode ser desfeita pelo
  lote (`DELETE importacoes/:lote`). **Importar histórico nunca mexe no estoque.**
- Colunas da planilha da loja: ID, Data, Produto, Código, Cliente, Qtd, Valor
  Total, Parcelas, Forma / Situação (Pago/A Pagar/Troca), Valor Unitário, Status
  (Recebido/Pendente/Troca), Mês, Ano, Observações. Sem Data usa Mês/Ano (dia 1);
  sem nenhum dos dois fica "sem data". Não há coluna de forma de pagamento.
- O Dockerfile do admin usa `pnpm install --frozen-lockfile`: ao deployar,
  mandar `package.json` e `pnpm-lock.yaml` junto.

## Colar personalizável (2026-12-03)

Pedido da Thaís. O produto é marcado no admin ("Colar personalizável",
`PRODUTOS.DS_METADADOS.personalizavel`). Única personalização: "Foto +
Frase", sem preço próprio (vale o preço do produto). Corrente: Feminina
45 cm ou Masculina 60 cm. A cliente envia foto e frase pelo site ou depois
pelo WhatsApp. Regras em `src/common/personalizacao.ts` (o front repete as
chaves das correntes em `e-commerce/src/lib/personalizacao.ts`); o checkout
exige a escolha em produto marcado e grava em
`ITENS_PEDIDO.DS_PERSONALIZACAO`. A mesma variação pode vir em duas linhas
do pedido (fotos diferentes). O produto continua precisando de ao menos uma
variação, que controla o estoque.

Foto: `POST /loja/personalizacao/foto` (sem login, 10/min), reprocessada e
guardada no bucket **privado** `personalizacoes` (criado no primeiro envio).
O admin vê por link assinado de 1h no detalhe do pedido. Fotos de carrinho
abandonado ficam no bucket (não há limpeza).

**Pulseira personalizável (2026-12-10):** o produto personalizável tem um tipo
em `DS_METADADOS.tipoPersonalizacao` (`COLAR`, o padrão, ou `PULSEIRA`),
escolhido no admin (`TP_PERSONALIZACAO`). Pulseira oferece só "Feminino" e
"Masculino" (sem medida), colar continua com Feminina 45 cm / Masculina
60 cm. O servidor recusa opção de outro tipo (`OPCOES_POR_TIPO`).

`prisma/sql/2026-12-03-personalizacao.sql` rodou em produção e o recurso foi
publicado em 2026-12-04. Em um banco novo, a migração tem que rodar antes do
código: as consultas de `ITENS_PEDIDO` pedem a coluna.
