---
id: KBC-208
title: "Estudar no celular: app instalável, revisão sem rede e aulas em áudio"
status: draft
slice: study-mode
outcome: o estudante aproveita tempos curtos fora do computador (ônibus, fila) para revisar e ouvir aulas
depends_on: [KBC-203, KBC-206]
---

# KBC-208 — Celular: instalável, offline e áudio

## Story
Como estudante, quero instalar o app no celular, revisar cartões sem rede e ouvir a aula em áudio, para estudar nos intervalos do dia.

## Business rules
- BR-1: o app pode ser instalado na tela inicial (PWA); a instalação não muda o login nem os níveis de acesso.
- BR-2: a fila de revisão do dia fica disponível sem rede; as respostas sincronizam quando a rede volta, sem perder nenhuma.
- BR-3: uma aula pode virar áudio (síntese de voz), com custo mostrado antes, e toca no player que já existe (marcadores, velocidade, retomar).
- BR-4: o áudio de uma aula fica guardado; ouvir de novo não cobra.

## Functional requirements
- FR-1: manifesto e service worker para instalar e abrir sem rede a tela de revisão. (BR-1, BR-2)
- FR-2: fila de respostas offline com sincronização. (BR-2)
- FR-3: "Ouvir esta aula" com provedor de voz escolhido na Sua IA ou na IA da aplicação. (BR-3, BR-4)

## Acceptance criteria
- AC-1 (FR-1, BR-1): Given o Chrome no Android, Then o app oferece instalar e abre pelo ícone já logado.
- AC-2 (FR-2, BR-2): Given o celular sem rede, When a pessoa responde 10 cartões, Then as 10 respostas chegam ao servidor quando a rede volta.
- AC-3 (FR-3, BR-3, BR-4): Given uma aula, When a pessoa pede o áudio, Then vê o custo, ouve no player e, ao reabrir, toca sem nova cobrança.

## Test strategy
| AC | Level | Notes |
|---|---|---|
| AC-1, AC-2 | E2E | Playwright com rede desligada |
| AC-3 | integração | Provedor de voz fake |

## References
KBC-056 (mídia offline) · KBC-041 (player) · proposta Es.tudo, "Como o plano usa seu tempo"

## Definition of ready
- [x] Story, scope and outcome stated
- [ ] Every BR and FR covered by at least one AC; negative and edge cases present (falta caso negativo: refinar antes de `ready`)
- [x] NFRs measurable
