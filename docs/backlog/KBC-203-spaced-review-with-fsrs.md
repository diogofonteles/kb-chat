---
id: KBC-203
title: "Revisão espaçada: cartões e perguntas abertas agendados pelo FSRS, com revisão do dia em poucos minutos"
status: ready
slice: study-mode
outcome: o que foi estudado continua lembrado semanas depois, com revisões curtas no dia certo
depends_on: [KBC-202]
---

# KBC-203 — Revisão espaçada (FSRS)

## Story
Como estudante, quero que o app crie cartões do que estudei e me peça para lembrar no dia certo, para reter o conteúdo até a prova e depois dela.

## Business rules
- BR-1: cartões nascem de cada aula fechada (até 8 por aula) e de erros corrigidos; a pessoa edita, apaga ou cria os seus.
- BR-2: tipos: pergunta curta, lacuna, pergunta aberta (corrigida pela IA, BR-3 do KBC-202) e "explique com suas palavras".
- BR-3: o agendamento usa o FSRS (biblioteca aberta `ts-fsrs`) com as notas de nova tentativa, difícil, bom e fácil; uma pergunta aberta recebe a nota da correção, que a pessoa pode mudar.
- BR-4: cada cartão guarda a fonte (trecho e página) de onde veio; "Ver fonte" abre o trecho.
- BR-5: a revisão do dia mostra quantos cartões vencem e quanto tempo leva; a pessoa pode fazer só uma parte e o resto volta amanhã com prioridade.
- BR-6: uma data de prova no objetivo faz os cartões daquele percurso revisarem antes dela.

## Functional requirements
- FR-1: gerar cartões ao fechar a aula e a partir de erros. (BR-1, BR-2, BR-4)
- FR-2: tela "Revisar" com a fila do dia, tempo estimado e as quatro notas. (BR-3, BR-5)
- FR-3: editar, suspender e apagar cartões. (BR-1)
- FR-4: levar em conta a data de prova do objetivo. (BR-6)

## Non-functional requirements
- NFR-1: a fila do dia de 500 cartões abre em até 300 ms; responder um cartão fechado não chama IA.

## Acceptance criteria
- AC-1 (FR-1, BR-1, BR-4): Given uma aula fechada sobre Enzimas, Then surgem até 8 cartões, cada um com "Ver fonte".
- AC-2 (FR-2, BR-3): Given um cartão respondido como "bom" pela terceira vez, Then o próximo vencimento segue o FSRS (teste com sementes conhecidas da biblioteca).
- AC-3 (BR-5): Given 40 cartões vencidos e a pessoa para depois de 10, Then os 30 restantes aparecem primeiro amanhã.
- AC-4 (FR-4, BR-6): Given uma prova em 10 dias, Then nenhum cartão do percurso fica agendado para depois da prova sem ter sido revisado antes dela.
- AC-5 (FR-3, negativo): Given um cartão apagado, Then ele não volta na fila.

## Test strategy
| AC | Level | Notes |
|---|---|---|
| AC-2, AC-3, AC-4 | unitário | Relógio fixo; FSRS com parâmetros padrão |
| AC-1, AC-5 | integração + E2E | Celular 390 é o caso principal |

## References
`ts-fsrs` (open-spaced-repetition) · proposta Es.tudo, "Repertório de métodos"

## Definition of ready
- [x] Story, scope and outcome stated
- [x] Every BR and FR covered by at least one AC; negative and edge cases present
- [x] NFRs measurable
