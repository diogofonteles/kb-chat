---
id: KBC-197
title: "Mapa: um assunto grande demais para um dossiê se divide sozinho"
status: in-review
slice: complete-answers
outcome: nenhum assunto do mapa fica sem artigo porque cresceu demais; o mapa se divide ou compila por partes sozinho, sem `tree build --max-size` à mão e sem pagar de novo em todo job
depends_on: [KBC-142, KBC-143]
---

# KBC-197 — Um nó grande demais se divide sozinho

## Story
Como dono, quando insiro conteúdo no acervo, quero que um assunto que cresceu demais para caber num dossiê se reorganize sozinho, para que o mapa continue completo sem eu rodar nada à mão.

## Contexto
No backfill da UDV (30/11, 350 fontes, deepseek-v4-flash do `kb.toml`), os dossiês `chamadas-e-rituais` e `experiencias-e-testemunhos` falharam duas vezes com "the answer was cut at max_tokens (32000)": os nós tinham até 300 trechos (o limite de então). Foi resolvido à mão com `kb-map tree build udv --max-size 100` e `kb-map dossier udv`. Com o mapa automático (KBC-142), um assunto cresce a cada inserção, e o problema voltaria.

## Scope
**In:**
- o dossiê cortado pelo limite de resposta divide o seu nó e compila os filhos, no `dossier`, no `update` (com o catch-up) e no `backfill`;
- o limite padrão de trechos por nó cabe numa resposta (100);
- o update divide o nó que as suas próprias seções fizeram passar do limite;
- o nó que não pode ser dividido é compilado por partes.

**Out:** medir o limite com outros modelos; dividir sem corte os nós antigos acima de 100 (o `kb-map tree build` faz isso por comando).

## Business rules
- BR-1: um dossiê cuja resposta é cortada no `max_tokens` nas duas tentativas (16.000 e 32.000) divide o nó pelo caminho de refinamento da árvore, com os ids estáveis e as edições do dono respeitadas, e compila o nó e os filhos na mesma execução, dentro do orçamento, do teto de chamadas e do prazo da execução.
- BR-2: um nó tem no máximo `MAX_SIZE` (100) trechos. O update divide só o nó que recebeu seções suas e passou do limite; um nó que ele não tocou nunca é dividido às custas do job.
- BR-3: um nó fixado pelo dono (`pin`) nunca é dividido sozinho, nem no `tree build`.
- BR-4: um nó que não pode ser dividido (fixado, na profundidade máxima, com menos de 6 trechos, ou cuja divisão respondida não tirou nada dele) é compilado por partes: lotes de 100 trechos, um pedido por lote, os aspectos juntados pelo nome (sem diferença de maiúsculas e acentos) num só artigo; um lote ainda cortado é dividido ao meio. O dossiê guarda `parts`, o lote que coube (`part_size`) e o motivo (`unsplit`); enquanto o nó continuar indivisível, a próxima compilação vai direto por partes nesse tamanho, sem pagar de novo os cortes.
- BR-4a: uma divisão cuja chamada falhou não prova nada sobre o nó: uma queda do provedor deixa o nó indisponível (sem revisão, sem contar tentativa, divide de novo na próxima execução); uma resposta inaproveitável é falha do nó. Nenhuma das duas vai para partes. Uma divisão respondida (mesmo depois de uma tentativa cortada) que não tira nada do nó vai para partes.
- BR-5: um trecho sozinho que não cabe numa resposta faz o dossiê falhar com o motivo. No update, só as fontes da própria execução são culpadas: num filho criado pela divisão, os trechos que já estavam no mapa continuam mapeados e nunca vão para a revisão; um filho cujos próprios trechos falham sempre é contado sobre o seu conjunto de trechos, também numa execução que para num teto. Depois de 3 tentativas com o mesmo conjunto ele desiste e nunca deixa o check vermelho (o sync reteria o mapa inteiro do acervo): os trechos que não fecharam vão para a-revisar no nó e na fila de revisão, e o resto ganha artigo, sem chamada nova; quando isso não se sabe, o filho inteiro vai para a-revisar no pai, com uma proposta na fila. As fontes antigas continuam mapeadas e nada é pago de novo.
- BR-6: uma parada por orçamento ou por limite de uso durante a divisão não manda o nó para a revisão: a próxima execução continua de onde parou.

## Acceptance criteria
- AC-1 (BR-1): Given um nó com 12 trechos que não cabem numa resposta, When `compile_dossiers` roda, Then o nó se divide em Pêndulo e Fluxo e refluxo, os filhos têm dossiê exato e o check passa.
- AC-2 (BR-1): Given o mapa pronto, When um update (com catch-up) ou o backfill encontra um dossiê cortado, Then o nó se divide, a fonte fica mapeada e o check passa; a divisão sobrevive à falha de outro nó no mesmo update.
- AC-3 (BR-2): Given um nó com 100 trechos, When um update coloca nele mais 2, Then ele se divide e nenhum nó passa de 100.
- AC-4 (BR-2, negativo): Given um nó acima do limite, When um update coloca seções só em outro nó, Then não há chamada de divisão.
- AC-5 (BR-3, BR-4): Given um nó fixado grande demais, When o dossiê roda, Then ele é compilado em 2 partes, e a recompilação vai direto por partes, sem cortes.
- AC-6 (BR-5): Given um trecho que sozinho não cabe, When o dossiê roda, Then vai para a revisão com o motivo, com chamadas limitadas; no update, depois de 3 falhas, nenhum job paga de novo.
- AC-8 (BR-5): Given um filho recém-criado pela divisão que falha, When o update roda, Then só a fonte nova fica pendente, as antigas continuam mapeadas, e o check fecha verde quando o filho compila; se ele falhar sempre (mesmo em rodadas paradas num teto), depois de 3 tentativas os trechos que não fecharam vão para a-revisar (ou o filho inteiro, no pai), o check fica verde e nenhum catch-up paga por ele.
- AC-9 (BR-4a): Given uma queda no pedido de divisão, When o dossiê roda, Then o nó fica indisponível, sem `parts`, e a próxima execução o divide.
- AC-7 (BR-6): Given o teto de chamadas atingido antes da divisão, When o dossiê para, Then o nó não vai para a revisão e a próxima execução o divide.

## Test strategy
| AC | Level | Notes |
|---|---|---|
| AC-1 a AC-7 | unitário (pytest, `tools/kb-map/tests/test_split_oversized.py`) | Provedor fake: um dossiê com mais trechos que o limite responde cortado (`finish_reason: length`) |

## References
`tools/kb-map/src/kb_map/tree.py` (`MAX_SIZE`, `split_nodes`, `splittable`), `dossier.py` (`DossierTooLarge`, `PART_SIZE`, `_resolve_too_large`), `update.py`; ADR 0039 §12; `work/KBC-197/`.
