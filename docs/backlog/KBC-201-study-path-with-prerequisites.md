---
id: KBC-201
title: "Percurso de estudo: assuntos com pré-requisitos, ordem e profundidade pela finalidade, a partir da ementa e do mapa do acervo"
status: ready
slice: study-mode
outcome: o estudante sabe o que estudar, em que ordem e até que profundidade, sem montar isso sozinho
depends_on: [KBC-200]
---

# KBC-201 — Percurso com pré-requisitos

## Story
Como estudante, quero que o objetivo vire um percurso com os assuntos na ordem certa, cada um com os seus pré-requisitos e a profundidade que a minha finalidade pede, para não estudar o que ainda não consigo entender nem gastar tempo com o que não preciso.

## Business rules
- BR-1: o percurso usa, nesta ordem, a ementa ou o plano de ensino que a pessoa enviou ao acervo, a árvore do mapa (KBC-140) e, sem os dois, a proposta da IA a partir das fontes; o percurso diz de onde veio.
- BR-2: cada assunto do percurso tem: pré-requisitos (outros assuntos), profundidade (essencial, intermediária, aprofundamento) e as metas do objetivo que ele serve.
- BR-3: a profundidade vem da finalidade do objetivo (ex.: "passar na prova de Bioquímica I" × "entender metabolismo para a clínica"); assuntos que não servem a nenhuma meta ficam como "opcional".
- BR-4: o percurso é um grafo sem ciclos; a ordem sugerida respeita os pré-requisitos.
- BR-5: a pessoa edita tudo (tirar, juntar, mudar a ordem, marcar "já sei"); a edição dela vence a sugestão e sobrevive a uma nova geração.
- BR-6: quando entra um documento novo no acervo, o percurso propõe mudanças, mas não muda sozinho.

## Functional requirements
- FR-1: gerar o percurso a partir de BR-1, com custo estimado antes. (BR-1, BR-2, BR-3)
- FR-2: mostrar o percurso como lista ordenada com selos de profundidade e, por assunto, "precisa de: …". (BR-2, BR-4)
- FR-3: editar o percurso, com recusa de ciclos e explicação. (BR-4, BR-5)
- FR-4: a próxima atividade da tela "Estudar" passa a ser o primeiro assunto liberado (pré-requisitos cumpridos ou marcados "já sei"). (BR-4)
- FR-5: avisar "O acervo mudou: 3 sugestões para o percurso" com aceitar ou ignorar. (BR-6)

## Acceptance criteria
- AC-1 (FR-1, BR-1): Given o acervo Bioquímica com a ementa da disciplina, When o percurso é gerado, Then segue os tópicos da ementa e diz "Baseado na ementa enviada".
- AC-2 (BR-1): Given um acervo sem ementa e com mapa, Then o percurso vem da árvore e diz isso.
- AC-3 (FR-2, BR-2): Given "Glicólise", Then o percurso mostra como pré-requisitos "Enzimas" e "Bioenergética", com a profundidade.
- AC-4 (BR-3): Given dois objetivos sobre o mesmo acervo com finalidades diferentes, Then a profundidade dos assuntos difere e há assuntos opcionais em um deles.
- AC-5 (FR-3, BR-4, negativo): Given a pessoa tenta pôr A como pré-requisito de B e B de A, Then a edição é recusada com a explicação.
- AC-6 (BR-5): Given um assunto removido pela pessoa, When o percurso é gerado de novo, Then o assunto continua fora.
- AC-7 (FR-5, BR-6): Given 5 documentos novos no acervo, Then aparece o aviso de sugestões e nada muda sem aceite.

## Test strategy
| AC | Level | Notes |
|---|---|---|
| AC-1–AC-4 | integração | LLM stub com respostas gravadas; ementa de fixture |
| AC-5, AC-6 | unitário | Grafo e mesclagem das edições |
| AC-7 | integração + E2E | Evento de documento novo |

## References
KBC-140 (árvore de assuntos) · KBC-200 · proposta Es.tudo, "Do objetivo ao percurso"

## Decisões assumidas (o dono pode mudar)
- A conciliação com a grade inteira do curso (várias disciplinas) fica no KBC-207.

## Definition of ready
- [x] Story, scope and outcome stated
- [x] Every BR and FR covered by at least one AC; negative and edge cases present
- [x] NFRs measurable (none beyond KBC-200's cost rule)
