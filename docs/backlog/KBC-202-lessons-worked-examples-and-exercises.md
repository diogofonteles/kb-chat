---
id: KBC-202
title: "Aulas com exemplo resolvido, prática guiada e exercícios corrigidos, escolhidos pelo tipo de assunto"
status: ready
slice: study-mode
outcome: cada assunto do percurso tem material pronto para estudar e praticar, não só para ler
depends_on: [KBC-201]
---

# KBC-202 — Aulas, exemplos resolvidos e exercícios

## Story
Como estudante, quero que cada assunto venha com explicação, exemplo resolvido, um exercício com apoio e outro sem apoio, corrigidos pelo tutor, para aprender fazendo e saber se entendi.

## Business rules
- BR-1: o formato segue o assunto e o estado da pessoa: assunto novo começa por exemplo resolvido e prática guiada (apoio retirado aos poucos); assunto já visto começa por recuperação (pergunta sem consulta).
- BR-2: tipos de atividade da primeira versão: explicação curta, exemplo resolvido comentado, exercício com passos faltando, exercício aberto, questão de múltipla escolha com justificativa, caso (ex.: caso clínico de erro inato do metabolismo).
- BR-3: todo exercício tem gabarito e critério de correção ancorados em fontes do acervo; a correção cita a fonte.
- BR-4: a correção classifica o erro em distração, lacuna conceitual ou falha de transferência (o uso disso fica no KBC-204 e no KBC-205).
- BR-5: a pessoa pode pedir "explique de outro jeito", "mais um exemplo" ou "mais difícil"; cada pedido mostra o custo como as outras chamadas.
- BR-6: listas intercaladas (assuntos misturados, sem rótulo) só aparecem depois que a pessoa viu ao menos dois assuntos relacionados.

## Functional requirements
- FR-1: gerar, por assunto, o conjunto de atividades de BR-1 e BR-2, guardado como a aula do KBC-200. (BR-1, BR-2)
- FR-2: corrigir respostas abertas com nota, comentário, a fonte e o tipo de erro. (BR-3, BR-4)
- FR-3: oferecer "outro jeito", "mais um exemplo" e "mais difícil". (BR-5)
- FR-4: gerar uma lista intercalada a partir de 2 ou mais assuntos estudados. (BR-6)

## Non-functional requirements
- NFR-1: corrigir uma resposta aberta custa até US$ 0,01 com modelo pago e responde em até 6 s.

## Acceptance criteria
- AC-1 (FR-1, BR-1): Given um assunto novo, Then a aula começa por exemplo resolvido e segue para um exercício com passos faltando.
- AC-2 (FR-1, BR-1): Given um assunto já estudado, Then a sessão começa por uma pergunta sem consulta.
- AC-3 (FR-2, BR-3, BR-4): Given uma resposta errada sobre o saldo de ATP da glicólise, Then a correção mostra a nota, o erro classificado e a fonte com página.
- AC-4 (FR-3, BR-5): Given "explique de outro jeito", Then vem uma nova explicação com o custo mostrado antes.
- AC-5 (FR-4, BR-6, negativo): Given só um assunto estudado, Then a lista intercalada não é oferecida.

## Test strategy
| AC | Level | Notes |
|---|---|---|
| AC-1, AC-2, AC-5 | unitário | Regras de escolha de atividade |
| AC-3, AC-4 | integração | LLM stub; gabarito de fixture |

## References
Proposta Es.tudo, "Repertório de métodos" · Dunlosky et al. (2013) · KBC-200, KBC-201

## Definition of ready
- [x] Story, scope and outcome stated
- [x] Every BR and FR covered by at least one AC; negative and edge cases present
- [x] NFRs measurable
