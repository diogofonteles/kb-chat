---
id: KBC-200
title: "Modo de estudo (esqueleto): objetivo com metas, uma aula citada de um assunto do mapa e \"continuar de onde parei\""
status: ready
slice: study-mode
outcome: o estudante abre o acervo de Bioquímica, define o que quer conseguir fazer e estuda o primeiro assunto dentro do app, com fontes
depends_on: [KBC-199, KBC-142]
---

# KBC-200 — Modo de estudo (esqueleto)

## Story
Como estudante, quero transformar um acervo num objetivo de estudo ("dominar Bioquímica para a prova"), dizer o que vou conseguir fazer quando aprender e estudar o primeiro assunto numa aula com fontes, para estudar dentro do app e não só pesquisar.

Pedido do dono em 2026-12-15: o Es.tudo (plataforma pessoal de estudo com IA) nasce como modo de estudo dentro do Nova Alexandria. A proposta funcional completa está no documento "Es.tudo — Proposta de plataforma pessoal de estudo com IA", seções "Experiência de aprendizagem" e "O que o Nova Alexandria já cobre". Este item atravessa todas as camadas com o mínimo: objetivo → assunto → aula → retomada.

## Scope
**In:**
- ligar o modo de estudo num acervo (por pessoa; quem não liga não vê nada mudar);
- criar um objetivo com 3 a 6 perguntas de finalidade e um cartão de 3 a 8 metas "Vou conseguir…", gerados pela IA e editáveis;
- uma lista de assuntos vinda da árvore do mapa do acervo (KBC-140), na ordem da árvore;
- uma aula curta em texto para um assunto, gerada do dossiê do assunto, com citação por página;
- fechar a sessão com uma síntese do estudante e um registro "onde parei, próximo passo";
- tela "Estudar" que abre na próxima atividade.

**Out:** pré-requisitos e ordem (KBC-201), exercícios (KBC-202), revisão espaçada (KBC-203), tutor pedagógico (KBC-204), progresso (KBC-205), plano semanal (KBC-206).

## Business rules
- BR-1: o estado de estudo é da pessoa e fica no estado do app, nunca no vault (Q7). Apagar o objetivo apaga só o estado de estudo.
- BR-2: toda afirmação da aula que não seja exemplo ou analogia cita um trecho do acervo. Sem trecho suficiente, a aula diz o que falta e não inventa.
- BR-3: analogias e exemplos inventados aparecem marcados como "explicação do tutor", separados do que vem da fonte.
- BR-4: a aula usa a IA que a pessoa já tem (Sua IA ou a IA da aplicação, ADR 0016/0019), com o mesmo teto e a mesma cota; o custo estimado aparece antes de gerar.
- BR-5: o modo de estudo respeita o nível de acesso da pessoa no acervo (ADR 0036): a aula só usa o que ela pode ver.
- BR-6: uma aula gerada fica guardada; reabrir não gera de novo nem cobra.

## Functional requirements
- FR-1: o acervo deve ter a ação "Estudar este acervo", que abre a criação do objetivo. (BR-1)
- FR-2: a criação deve fazer as perguntas de finalidade (para quê, até quando, de onde parte, que materiais há) e propor o cartão de metas; a pessoa edita e confirma. (BR-4)
- FR-3: a tela "Estudar" deve mostrar o objetivo, a lista de assuntos e uma única próxima atividade com o motivo. (BR-1)
- FR-4: a aula deve ser gerada do dossiê do assunto e das fontes dele, com citações clicáveis e "Ver original" na página (KBC-199). (BR-2, BR-3, BR-5, BR-6)
- FR-5: ao fechar a aula, a pessoa escreve uma síntese curta; o tutor comenta em até 3 frases e o app grava onde parou e o próximo passo. (BR-1)
- FR-6: ao voltar ao objetivo, a tela abre com "Você parou em … · Próximo passo: …". (BR-1)

## Non-functional requirements
- NFR-1: uma aula começa a aparecer em até 5 s (streaming) e custa até US$ 0,15 com modelo pago; na assinatura, US$ 0.
- NFR-2: com o modo desligado, nenhuma tela do acervo muda (teste de regressão das telas existentes).

## Acceptance criteria
- AC-1 (FR-1, FR-2): Given o acervo Bioquímica, When a pessoa escolhe "Estudar este acervo" e responde às perguntas, Then vê um cartão de metas editável e confirma.
- AC-2 (FR-3): Given um objetivo criado, When abre "Estudar", Then vê a lista de assuntos da árvore e uma próxima atividade com o motivo.
- AC-3 (FR-4, BR-2): Given um assunto com dossiê, When gera a aula, Then cada afirmação da fonte tem citação com página, e o texto marcado como "explicação do tutor" não tem.
- AC-4 (BR-2, negativo): Given um assunto sem trechos suficientes, When gera a aula, Then a aula diz o que falta consultar e não inventa conteúdo.
- AC-5 (FR-5, FR-6): Given uma aula fechada com síntese, When a pessoa volta no dia seguinte, Then a tela mostra onde parou e o próximo passo.
- AC-6 (BR-5, negativo): Given uma pessoa com nível baixo num acervo com níveis, When gera a aula, Then nenhum trecho acima do nível dela é usado ou citado.
- AC-7 (BR-6): Given uma aula já gerada, When reaberta, Then aparece sem nova chamada de IA e sem gasto.
- AC-8 (NFR-2): Given o modo desligado, When a pessoa usa busca e pesquisa, Then nada muda.

## Test strategy
| AC | Level | Notes |
|---|---|---|
| AC-1, AC-2, AC-5 | E2E | IA fake; desktop 1440 e celular 390 |
| AC-3, AC-4, AC-7 | integração | Vault de fixture com mapa e dossiê; LLM stub |
| AC-6 | integração | Junto da suíte de vazamento (KBC-111) |
| AC-8 | E2E | Regressão das telas do acervo |

## References
Proposta Es.tudo (documento do projeto) · ADR 0016, 0019, 0036, 0039 · KBC-140, KBC-141, KBC-142, KBC-199

## Decisões assumidas (o dono pode mudar)
- D1: o estado de estudo fica num SQLite próprio (`study.db`) no diretório de estado, com ADR nova escrita na spec deste item.
- D2: o modo de estudo é ligado por pessoa e por acervo, não por permissão nova; um master pode escondê-lo do acervo.
- D3: a primeira versão é em texto; áudio vem no KBC-208.

## Definition of ready
- [x] Story, scope and outcome stated
- [x] Every BR and FR covered by at least one AC; negative and edge cases present
- [x] NFRs measurable
