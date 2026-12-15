---
id: KBC-204
title: "Tutor na conversa: pistas antes da resposta, diagnóstico do erro, outra explicação ou volta ao fundamento, e \"já sei isso\" provado"
status: ready
slice: study-mode
outcome: a conversa ensina em vez de só responder: o estudante chega à resposta com o mínimo de ajuda
depends_on: [KBC-202]
---

# KBC-204 — Modo tutor na conversa

## Story
Como estudante, quero conversar com um tutor ao lado da aula que me dê pistas, investigue onde travei e mude de estratégia quando eu não entendo, para aprender de verdade e não só copiar a resposta.

A Pesquisa com IA de hoje responde como pesquisadora (ADR 0006). O tutor reaproveita as ferramentas dela sobre o acervo, com outro comportamento.

## Business rules
- BR-1: diante de uma tentativa errada, o tutor dá a menor pista útil; a solução só aparece se a pessoa pedir ou depois de duas pistas.
- BR-2: o tipo de erro decide a intervenção: distração → só apontar a checagem; lacuna conceitual → reexplicar ou abrir um desvio curto para o pré-requisito; falha de transferência → casos variados.
- BR-3: quando muda de estratégia (ex.: de pergunta socrática para explicação direta), o tutor diz por quê em uma frase.
- BR-4: "Já sei isso" abre 1 a 3 perguntas de verificação; acertando, o assunto é marcado como dominado (KBC-205) e o percurso avança.
- BR-5: o tutor cita o acervo como a pesquisa e respeita o nível da pessoa (ADR 0036); fora do acervo, diz que está fora.
- BR-6: a pessoa alterna, na mesma conversa, entre "Tutor" e "Pesquisa"; o modo aparece na tela.

## Functional requirements
- FR-1: painel do tutor ao lado da aula (desktop) ou em folha (celular), com o contexto do assunto, do percurso e do estado da pessoa. (BR-5, BR-6)
- FR-2: comportamento de BR-1 a BR-3, com o tipo de erro registrado para o KBC-205. (BR-1, BR-2, BR-3)
- FR-3: fluxo "Já sei isso". (BR-4)

## Acceptance criteria
- AC-1 (BR-1): Given uma resposta errada, Then o tutor responde com uma pista e não com a solução.
- AC-2 (BR-1): Given duas pistas sem acerto, When a pessoa pede, Then o tutor mostra a solução comentada com fonte.
- AC-3 (BR-2): Given um erro classificado como lacuna em "Enzimas" durante "Glicólise", Then o tutor propõe um desvio curto para "Enzimas" e volta depois.
- AC-4 (BR-3): Given a troca de estratégia, Then a mensagem diz por quê.
- AC-5 (FR-3, BR-4): Given "Já sei isso" e 3 acertos, Then o assunto fica "dominado" e o percurso libera o próximo.
- AC-6 (BR-4, negativo): Given "Já sei isso" e um erro, Then o assunto não é marcado e a aula continua.
- AC-7 (BR-5, negativo): Given uma pergunta sem apoio no acervo, Then o tutor diz que o acervo não cobre e não inventa.

## Test strategy
| AC | Level | Notes |
|---|---|---|
| AC-1–AC-4, AC-7 | integração | Conversas gravadas com LLM stub; avaliação manual com IA real registrada em `docs/research/` |
| AC-5, AC-6 | E2E | Fluxo completo com IA fake |

## References
ADR 0006 (agente de pesquisa) · KBC-202 · proposta Es.tudo, "Regras de condução do tutor"

## Definition of ready
- [x] Story, scope and outcome stated
- [x] Every BR and FR covered by at least one AC; negative and edge cases present
- [x] NFRs measurable (latência e custo seguem a Pesquisa com IA)
