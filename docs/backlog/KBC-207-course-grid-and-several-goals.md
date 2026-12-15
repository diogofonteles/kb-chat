---
id: KBC-207
title: "Grade do curso e vários objetivos: disciplinas concluídas, atuais e futuras, provas no calendário e o tempo dividido entre objetivos"
status: draft
slice: study-mode
outcome: o estudante concilia as disciplinas da faculdade e outros estudos num plano só
depends_on: [KBC-206]
---

# KBC-207 — Grade do curso e vários objetivos

## Story
Como estudante de Nutrição, quero trazer a grade do curso com as disciplinas que já fiz, as que curso agora e as próximas, e as datas de prova, para o plano equilibrar a faculdade com outros estudos e revisitar o que estudei mal.

## Business rules
- BR-1: a grade entra por upload (PDF da matriz curricular) ou à mão; cada disciplina pode virar um objetivo ligado a um acervo.
- BR-2: disciplinas concluídas viram objetivos de revisão opcionais; as futuras mostram pré-requisitos vindos das atuais.
- BR-3: provas e entregas entram como prazos nos objetivos e no plano (KBC-206).
- BR-4: a pessoa dá peso a cada objetivo; o plano divide o tempo por esse peso, respeitando os prazos.

## Functional requirements
- FR-1: importar a grade e criar objetivos por disciplina. (BR-1, BR-2)
- FR-2: calendário de provas e entregas. (BR-3)
- FR-3: pesos por objetivo no plano. (BR-4)

## Acceptance criteria
- AC-1 (FR-1): Given a matriz curricular em PDF, Then aparecem as disciplinas com o status de cada uma para a pessoa confirmar.
- AC-2 (BR-2): Given Bioquímica concluída e Nutrição Clínica futura, Then Nutrição Clínica mostra Bioquímica como base.
- AC-3 (FR-2, FR-3): Given duas provas na mesma semana e pesos 2:1, Then o plano reparte o tempo e cobre as duas antes das datas.

## Test strategy
| AC | Level | Notes |
|---|---|---|
| AC-1 | integração | PDF de fixture |
| AC-2, AC-3 | unitário | |

## References
Proposta Es.tudo, necessidade 1 (grade de uma formação) · KBC-201, KBC-206

## Definition of ready
- [x] Story, scope and outcome stated
- [ ] Every BR and FR covered by at least one AC; negative and edge cases present (falta caso negativo: refinar antes de `ready`)
- [x] NFRs measurable
