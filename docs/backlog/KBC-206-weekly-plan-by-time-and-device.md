---
id: KBC-206
title: "Plano da semana pelo tempo e pelo aparelho: a próxima atividade cabe no tempo que tenho agora"
status: ready
slice: study-mode
outcome: o estudante informa quanto tempo tem e onde está, e o app escolhe a atividade certa; uma semana fora do plano não vira atraso acumulado
depends_on: [KBC-205]
---

# KBC-206 — Plano por tempo e aparelho

## Story
Como estudante com disponibilidade que muda, quero dizer quanto tempo tenho na semana e em cada sessão, para o app escolher o que cabe e replanejar quando eu fugir do plano.

## Business rules
- BR-1: a pessoa informa a disponibilidade da semana em blocos simples ("seg a sex, 30 min no celular"; "sábado, 2 h no computador"); o app pode sugerir pelo histórico.
- BR-2: ao abrir "Estudar", a pessoa confirma o tempo de agora (5, 15, 30, 60 min ou livre); o aparelho é detectado e pode ser trocado.
- BR-3: prioridade: revisões vencidas, prazos próximos (provas e entregas), próximo assunto liberado de cada objetivo pelo peso que a pessoa deu, atividades longas nos blocos maiores.
- BR-4: formato por bloco: até 10 min → cartões e pergunta rápida; 10 a 30 min → aula curta ou exercício; 30 min ou mais → aula completa, lista intercalada ou caso. No celular, nada que exija digitar texto longo em blocos curtos.
- BR-5: uma semana fora do plano não acumula: o app replaneja e diz o que foi adiado, o que foi cortado e o impacto na data da prova.
- BR-6: o app aprende quanto tempo cada tipo de atividade leva para a pessoa e ajusta as estimativas.

## Functional requirements
- FR-1: tela de disponibilidade da semana. (BR-1)
- FR-2: escolha de tempo e aparelho na entrada de "Estudar" e a próxima atividade com o motivo. (BR-2, BR-3, BR-4)
- FR-3: replanejamento semanal com o resumo do impacto. (BR-5)
- FR-4: estimativas por tipo de atividade a partir do histórico. (BR-6)

## Acceptance criteria
- AC-1 (FR-2, BR-4): Given 10 min no celular e 12 cartões vencidos, Then a próxima atividade é a revisão, com o tempo estimado.
- AC-2 (FR-2, BR-3): Given 60 min no computador, sem revisões e com prova em 5 dias, Then a atividade é do assunto da prova.
- AC-3 (FR-3, BR-5): Given uma semana sem estudo, Then o plano novo lista o adiado, o cortado e diz se a prova continua coberta.
- AC-4 (FR-4, BR-6): Given 10 aulas que levaram em média 25 min contra 15 estimados, Then a estimativa sobe.
- AC-5 (BR-4, negativo): Given 5 min no celular, Then não é oferecida resposta aberta longa.

## Test strategy
| AC | Level | Notes |
|---|---|---|
| AC-1–AC-5 | unitário | O planejador é uma função pura com relógio fixo |
| AC-1, AC-2 | E2E | Celular 390 e desktop 1440 |

## References
Proposta Es.tudo, "Como o plano usa seu tempo" · KBC-203, KBC-205

## Definition of ready
- [x] Story, scope and outcome stated
- [x] Every BR and FR covered by at least one AC; negative and edge cases present
- [x] NFRs measurable (planejamento sem IA, em até 100 ms)
