---
id: KBC-208
title: "Estudar no celular: app instalável, revisão sem rede e aulas em áudio"
status: ready
slice: study-mode
outcome: o estudante aproveita tempos curtos fora do computador (ônibus, fila) para revisar e ouvir aulas
depends_on: [KBC-203, KBC-206]
---

# KBC-208 — Celular: instalável, offline e áudio

## Story
Como estudante, quero instalar o app no celular, revisar cartões sem rede e ouvir a aula em áudio, para estudar nos intervalos do dia.

## Scope
**In:**
- Manifesto e o primeiro service worker do app, só com a casca (HTML, JS, CSS, fontes, ícones) e a tela de revisão.
- A fila de revisão do dia guardada no aparelho para a pessoa logada.
- Respostas dadas sem rede guardadas em fila e enviadas quando a rede volta.
- "Ouvir esta aula": gera o áudio com o provedor de voz da pessoa, guarda no servidor e toca no player (KBC-041).

**Out:**
- Aulas, tutor, diagnóstico e plano sem rede.
- Baixar o áudio da aula para ouvir sem rede (fica com o KBC-056).
- Notificações push.
- Criar cartões sem rede.
- Vozes clonadas.

## Decisions (refinamento, 2026-12-16, opção recomendada)
- D1: o service worker segue a ADR 0026: escopo próprio e nenhuma resposta da API em cache além do que este item lista. Se o KBC-056 ainda não tiver entrado, este item cria o service worker e o 056 o estende.
- D2: a fila offline fica no IndexedDB, com a chave da pessoa.
  - Cada resposta leva um id gerado no aparelho e o momento em que foi dada.
  - O servidor aplica as respostas na ordem em que foram dadas e ignora um id repetido, então reenviar nunca conta duas vezes.
- D3: a voz vem dos provedores que têm síntese e que a pessoa já usa: OpenAI (chave própria ou da aplicação) e Gemini (chave própria, ADR 0018).
  - Assinatura Claude e modelos grátis do OpenRouter não têm voz: o botão diz isso e aponta para ⚙ Configurações.
  - O custo é estimado pelo número de caracteres e pelo preço do provedor.
- D4: o áudio fica no diretório de estado com a aula (nunca no vault) e some quando a aula é gerada de novo.

## Business rules
- BR-1: o app pode ser instalado na tela inicial (PWA). A instalação não muda o login nem os níveis de acesso.
- BR-2: a fila de revisão do dia fica disponível sem rede. As respostas sincronizam quando a rede volta, sem perder nenhuma e sem contar nenhuma duas vezes.
- BR-3: uma aula pode virar áudio (síntese de voz), com o custo mostrado antes, e toca no player que já existe (marcadores, velocidade, retomar).
- BR-4: o áudio de uma aula fica guardado; ouvir de novo não cobra.
- BR-5: o que fica no aparelho é só da pessoa logada. Sair da conta apaga a fila de revisão guardada e, antes, avisa se houver respostas ainda não enviadas.

## Functional requirements
- FR-1: manifesto e service worker para instalar o app e abrir a tela de revisão sem rede. (BR-1, BR-2)
- FR-2: fila de respostas offline com sincronização e o aviso "N respostas esperando a rede". (BR-2, BR-5)
- FR-3: "Ouvir esta aula" com o provedor de voz escolhido na Sua IA ou na IA da aplicação. (BR-3, BR-4)

## Non-functional requirements
- NFR-1: a casca e a tela de revisão abrem sem rede em até 2 s num celular de 390 px (Playwright, rede desligada).
- NFR-2: 50 respostas na fila sincronizam em até 10 s depois que a rede volta.
- NFR-3: o service worker não guarda em cache nenhuma resposta da API fora da fila de revisão do dia (verificado por um teste que lista o cache).

## Acceptance criteria
- AC-1 (FR-1, BR-1): Given o Chrome no Android, Then o app oferece instalar (manifesto válido e service worker ativo) e abre pelo ícone já logado.
- AC-2 (FR-2, BR-2): Given o celular sem rede, When a pessoa responde 10 cartões, Then as 10 respostas chegam ao servidor quando a rede volta, na ordem em que foram dadas.
- AC-3 (FR-3, BR-3, BR-4): Given uma aula, When a pessoa pede o áudio, Then vê o custo, ouve no player e, ao reabrir, toca sem nova cobrança.
- AC-4 (BR-2, negativo): Given uma resposta reenviada duas vezes (rede que cai no meio), Then o cartão é avaliado uma vez só.
- AC-5 (BR-2, borda): Given um cartão apagado em outro aparelho enquanto este estava sem rede, When a fila sincroniza, Then:
  - a resposta desse cartão é descartada;
  - a pessoa vê "1 resposta não foi aplicada: o cartão foi apagado";
  - as outras respostas são aplicadas normalmente.
- AC-6 (BR-5, negativo): Given respostas esperando a rede, When a pessoa clica em Sair, Then:
  - antes de sair, o app avisa quantas respostas serão perdidas;
  - depois de sair, o aparelho não guarda mais a fila dela;
  - outra pessoa que entre no mesmo aparelho não vê essa fila.
- AC-7 (FR-3, D3, negativo): Given a pessoa com um provedor sem voz, Then "Ouvir esta aula" explica que o provedor não tem voz e não cobra nada.
- AC-8 (BR-3, negativo): Given o limite de gasto do dia atingido (ADR 0016), Then o áudio não é gerado e a pessoa vê o limite, sem cobrança.
- AC-9 (BR-1, negativo): Given a sessão expirada enquanto o celular estava sem rede, When a rede volta, Then as respostas esperam o login da mesma pessoa e não são enviadas por outra conta.

## Test strategy
| AC | Level | Notes |
|---|---|---|
| AC-1, AC-2, AC-6 | E2E | Playwright com rede desligada (`context.setOffline`), celular 390 |
| AC-3, AC-7, AC-8 | integração | Provedor de voz fake, nunca um modelo pago |
| AC-4, AC-5, AC-9 | integração | Ids repetidos, cartão apagado, sessão expirada |
| NFR-3 | unitário | Lista o que o service worker guarda |

## References
- KBC-056 (mídia offline, ADR 0026)
- KBC-041 (player)
- ADR 0016, 0018, 0043
- Proposta Es.tudo, "Como o plano usa seu tempo"

## Definition of ready
- [x] Story, scope and outcome stated
- [x] Every BR and FR covered by at least one AC; negative and edge cases present
- [x] NFRs measurable
