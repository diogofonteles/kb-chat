---
id: KBC-205
title: "Domínio e progresso: diagnóstico inicial, estado por assunto com a evidência, e painel por meta do objetivo"
status: ready
slice: study-mode
outcome: o estudante vê, por meta, o que já consegue fazer sozinho, onde ainda precisa de ajuda e o que revisar
depends_on: [KBC-203, KBC-204]
---

# KBC-205 — Domínio, diagnóstico e progresso

## Story
Como estudante, quero que o app saiba o que eu já domino, prove isso com o que eu fiz e me mostre o progresso em cada meta, para pular o que sei e focar no que falta.

## Business rules
- BR-1: cada assunto tem um estado: novo, em construção (acerta com apoio), autônomo (acerta sozinho), transferido (resolve caso novo e explica a escolha).
- BR-2: um estado só sobe com evidência registrada (exercício, cartão, explicação, caso), e "autônomo" exige acertos em pelo menos dois dias diferentes.
- BR-3: o diagnóstico inicial, opcional, tem de 10 a 15 perguntas de dificuldade crescente sobre o percurso; marca assuntos como "já sei" ou "frágil".
- BR-4: o painel mostra, por meta, a fração dos assuntos dela em autônomo ou acima, e o que falta.
- BR-5: o estado nunca desce sozinho por tempo; esquecimento aparece como revisão vencida (KBC-203). A pessoa pode corrigir um estado à mão, e o painel diz que foi à mão.
- BR-6: para habilidades que a IA não observa bem (prática de laboratório, atendimento), o painel diz que a evidência precisa vir de fora e aceita um registro manual.

## Functional requirements
- FR-1: registrar evidências e calcular o estado por assunto. (BR-1, BR-2, BR-5)
- FR-2: diagnóstico inicial na criação do objetivo ou depois. (BR-3)
- FR-3: painel de progresso por meta e por assunto, com a última evidência. (BR-4, BR-6)

## Acceptance criteria
- AC-1 (BR-2): Given acertos sem apoio em "Enzimas" no mesmo dia, Then o estado fica "em construção"; Given acertos em outro dia, Then sobe para "autônomo".
- AC-2 (FR-2, BR-3): Given o diagnóstico com acertos em Bioenergética, Then o assunto fica "já sei" e sai da próxima atividade.
- AC-3 (FR-3, BR-4): Given uma meta com 5 assuntos, 2 autônomos, Then o painel mostra 2/5 e lista os 3 que faltam.
- AC-4 (BR-5): Given uma correção manual, Then o painel mostra "ajustado por você".
- AC-5 (BR-6): Given a meta "executar dosagem de glicose no laboratório", Then o painel diz que a IA não observa essa prática e oferece o registro manual.

## Test strategy
| AC | Level | Notes |
|---|---|---|
| AC-1, AC-4 | unitário | Relógio fixo |
| AC-2, AC-3, AC-5 | integração + E2E | |

## References
Proposta Es.tudo, "Progresso e plano adaptativo" · KBC-202, KBC-203, KBC-204

## Definition of ready
- [x] Story, scope and outcome stated
- [x] Every BR and FR covered by at least one AC; negative and edge cases present
- [x] NFRs measurable (nenhum além dos itens anteriores)
