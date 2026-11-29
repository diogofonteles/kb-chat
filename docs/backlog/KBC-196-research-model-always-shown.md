---
id: KBC-196
title: "A conversa mostra sempre o modelo que faz a pesquisa"
status: in-progress
slice: complete-answers
outcome: quem pesquisa vê, durante e depois da resposta, o nome do modelo que respondeu, também no Codex
depends_on: [KBC-007, KBC-027]
---

# KBC-196 — A conversa mostra sempre o modelo que faz a pesquisa

## Story
Como dono, quero ver na tela da conversa qual modelo está fazendo a pesquisa, para saber de onde vem cada resposta e comparar a qualidade entre modelos.

## Contexto
Em 29/11 o dono pediu: "mostrar sempre na tela da conversa qual o modelo está sendo usado para fazer a pesquisa". Hoje o rodapé diz "Respondido por codex" quando a pesquisa roda no Codex (assinatura do ChatGPT emprestada): o app não passa modelo ao `codex exec` e o Codex usa o padrão dele, que o fluxo JSON não informa. O padrão é o primeiro modelo listado do catálogo do Codex (`codex debug models`, menor `priority` com `visibility: list`): na produção, `gpt-6.1-terra`; no Mac, `gpt-6.2-sol`. Conferido rodando `codex exec` sem configuração. O modelo aparece só no rodapé, depois da resposta.

## Business rules
- BR-1: a pesquisa no Codex sem modelo escolhido em Configurações roda com o modelo padrão do catálogo do Codex, passado explicitamente (`--model`), e a conversa mostra esse nome. Também vale para a passada profunda sem modelo próprio.
- BR-2: o catálogo é lido no máximo uma vez por hora, no sandbox ou no Mac. Se não puder ser lido, a pesquisa segue como hoje, com o padrão do Codex, e mostra "codex".
- BR-3: enquanto a pesquisa roda, a conversa mostra o modelo ao lado do andamento. Ao terminar, o rodapé segue com "Respondido por <modelo>".
- BR-4: conversas antigas mostram o que foi gravado.

## Acceptance criteria
- AC-1: dado o Codex sem modelo escolhido e um catálogo cujo primeiro listado é `gpt-x`, quando a pessoa pesquisa, então o Codex roda com `--model=gpt-x` e o início e o fim da pesquisa trazem `gpt-x`.
- AC-2: dado um modelo escolhido em Configurações, então ele é o usado e o catálogo não é lido.
- AC-3: dado um catálogo ilegível ou um comando que falha, então a pesquisa roda sem `--model` e mostra "codex".
- AC-4: dadas duas pesquisas na mesma hora, então o catálogo é lido uma vez.
- AC-5: dado o sandbox, quando a API pede o modelo padrão, então o runner responde com o primeiro listado do catálogo do Codex dele.
- AC-6: enquanto a resposta chega, a tela mostra "Modelo: <nome>" no andamento, a 1440 e a 390 px. Ao fim, o rodapé mostra "Respondido por <nome>".

## Test strategy
Vitest da API (`codex-cli-runner`, `runner-server`, um teste do catálogo); spec do web (`research-message.spec.ts`); E2E do fluxo de pesquisa com o modelo na tela.
