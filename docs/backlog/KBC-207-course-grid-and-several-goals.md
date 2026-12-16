---
id: KBC-207
title: "Grade do curso e vários objetivos: disciplinas concluídas, atuais e futuras, provas no calendário e o tempo dividido entre objetivos"
status: ready
slice: study-mode
outcome: o estudante concilia as disciplinas da faculdade e outros estudos num plano só
depends_on: [KBC-206]
---

# KBC-207 — Grade do curso e vários objetivos

## Story
Como estudante de Nutrição, quero trazer a grade do curso com as disciplinas que já fiz, as que curso agora e as próximas, e as datas de prova, para o plano equilibrar a faculdade com outros estudos e revisitar o que estudei mal.

## Scope
**In:**
- Uma grade por pessoa ("Meu curso"), fora de qualquer acervo.
- Disciplinas com semestre, status (concluída, atual, futura) e pré-requisitos.
- Importar a matriz curricular em PDF ou digitar a grade.
- Ligar uma disciplina a um acervo que a pessoa vê, criando nele o objetivo (KBC-200) se ainda não existe.
- Provas e entregas com data em cada objetivo.
- Peso de 1 a 3 por objetivo.
- Um plano que escolhe a próxima atividade entre todos os objetivos. O plano do KBC-206 por acervo continua valendo dentro de cada um.

**Out:**
- Importar notas ou histórico escolar.
- Calendário externo (Google Agenda, iCal).
- Grade compartilhada entre pessoas.
- Mais de uma grade por pessoa.
- Disciplinas sem acervo ligado entram no plano só como prazo, sem atividade.

## Decisions (refinamento, 2026-12-16, opção recomendada)
- D1: a grade é da pessoa e fica no `study.db` (ADR 0043), nunca no vault. Os objetivos continuam um por pessoa e acervo.
- D2: a leitura do PDF usa a IA que já atende a pessoa (Sua IA ou IA da aplicação, ADR 0016), com o custo mostrado antes. Sem IA, a grade é digitada.
  - A matriz não diz o que a pessoa já cursou. Por isso o app pergunta o semestre atual e propõe o status (antes = concluída, igual = atual, depois = futura) para a pessoa confirmar.
- D3: o plano geral divide o tempo pelo peso e pela proximidade dos prazos. Dentro do acervo escolhido, a atividade é a do KBC-206.

## Business rules
- BR-1: a grade entra por upload (PDF da matriz curricular) ou à mão. Cada disciplina pode virar um objetivo ligado a um acervo que a pessoa vê.
- BR-2: disciplinas concluídas viram objetivos de revisão opcionais. As futuras mostram pré-requisitos vindos das concluídas e atuais.
- BR-3: provas e entregas entram como prazos nos objetivos e no plano (KBC-206). Uma data no passado não é aceita.
- BR-4: a pessoa dá peso a cada objetivo (1 a 3). O plano divide o tempo por esse peso, respeitando os prazos, e diz quando dois prazos não cabem.
- BR-5: nada da grade passa por cima do nível de acesso.
  - Um acervo que a pessoa não vê não aparece para ligar.
  - Uma disciplina ligada a um acervo que deixou de ser visível sai do plano com o aviso "acesso removido".

## Functional requirements
- FR-1: importar a grade (PDF ou à mão), revisar e confirmar as disciplinas com status e semestre. (BR-1, BR-2)
- FR-2: ligar disciplina a acervo, criando o objetivo. Disciplinas concluídas oferecem "Revisar esta disciplina". (BR-1, BR-2)
- FR-3: calendário de provas e entregas por objetivo. (BR-3)
- FR-4: pesos por objetivo e o plano geral "Estudar agora" entre todos os objetivos. (BR-4)

## Non-functional requirements
- NFR-1: o plano geral com 12 objetivos e 40 prazos responde em até 150 ms, sem IA.
- NFR-2: um PDF de 10 páginas vira a lista de disciplinas em até 60 s com o provedor de teste. O custo estimado aparece antes de enviar.
- NFR-3: a pessoa só lê e muda a própria grade: outra pessoa recebe 404. O "Ver como" de mestre segue a ADR 0027.

## Acceptance criteria
- AC-1 (FR-1, BR-1): Given a matriz curricular em PDF e "estou no 4º semestre", Then aparecem as disciplinas com semestre e o status proposto de cada uma para a pessoa confirmar ou mudar.
- AC-2 (BR-2): Given Bioquímica concluída e Nutrição Clínica futura com Bioquímica como pré-requisito, Then Nutrição Clínica mostra Bioquímica como base e Bioquímica oferece "Revisar esta disciplina".
- AC-3 (FR-3, FR-4, BR-3, BR-4): Given duas provas na mesma semana e pesos 2:1, Then o plano reparte o tempo nessa proporção e cobre as duas antes das datas.
- AC-4 (BR-4, borda): Given duas provas no mesmo dia e tempo que só cobre uma, Then o plano diz qual não está coberta e quanto falta, sem cortar nada em silêncio.
- AC-5 (FR-1, negativo): Given um PDF sem texto (digitalizado) ou que não é uma matriz, Then:
  - nada é criado;
  - a pessoa vê "não consegui ler disciplinas neste arquivo" e pode digitar a grade;
  - a IA não é cobrada de novo ao tentar digitar.
- AC-6 (BR-3, negativo): Given uma prova com data no passado, Then ela é recusada com a mensagem do campo.
- AC-7 (BR-5, NFR-3, negativo): Given um acervo acima do nível da pessoa, Then:
  - ele não aparece para ligar;
  - uma chamada direta com o slug dele responde 404;
  - a grade de outra pessoa responde 404.
- AC-8 (FR-1, D2, negativo): Given a pessoa sem IA disponível, Then o upload explica que precisa de IA para ler o PDF e a digitação continua disponível.

## Test strategy
| AC | Level | Notes |
|---|---|---|
| AC-1, AC-5, AC-8 | integração | PDF de fixture e provedor fake (nunca um modelo pago) |
| AC-2, AC-3, AC-4, AC-6 | unitário | Plano geral como função pura com relógio fixo |
| AC-7 | integração + sonda de vazamento | Pessoa de nível baixo e outra pessoa |
| AC-1, AC-3 | E2E | Celular 390 e desktop 1440 |

## References
- Proposta Es.tudo, necessidade 1 (grade de uma formação)
- KBC-200, KBC-201, KBC-206
- ADR 0016, 0027, 0043

## Definition of ready
- [x] Story, scope and outcome stated
- [x] Every BR and FR covered by at least one AC; negative and edge cases present
- [x] NFRs measurable
