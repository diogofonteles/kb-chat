---
id: KBC-193
title: "Um envio parado no meio recomeça sozinho de onde parou"
status: in-progress
slice: complete-answers
outcome: uma pasta enviada pela página Adicionar conteúdo nunca fica parada num arquivo; um envio sem progresso recomeça sozinho de onde a API parou
depends_on: [KBC-184]
---

# KBC-193 — Um envio parado no meio recomeça sozinho

## Story
Como dono, quero que o envio de uma pasta nunca pare para sempre num arquivo, para que as 7.856 gravações da UDV cheguem sem eu ficar olhando a fila.

## Contexto
Em 28/11 (localhost, Firefox, pasta num disco externo), o envio parou às 08:48 no meio de uma gravação de 2 MB e não voltou mais. O navegador ficou 15 min sem mandar nada desse arquivo, depois mandou 1 MB e ficou 30 s em silêncio. A API encerra uma parte calada há 30 s (`PART_IDLE_MS`) e guarda o que chegou. O cliente tus do navegador não tem prazo: ele esperou a resposta daquela parte para sempre, e como a página manda um arquivo por vez, a fila inteira parou. Uma hora depois a página já consultava a API de novo, mas o envio não se mexeu.

## Business rules
- BR-1: um envio (gravação ou documento) que fica 90 s sem mandar um byte e sem resposta da API recomeça sozinho, a partir do que a API já tem. Nada do que chegou é mandado de novo.
- BR-2: um envio que espera a rede voltar (o navegador diz que está offline) não recomeça: ele espera a rede, como hoje.
- BR-3: um envio que terminou, falhou ou foi tirado da lista não recomeça.
- BR-4: as novas tentativas do próprio tus continuam como hoje (até 60 s entre elas). A espera que o tus marca antes de tentar de novo não conta como silêncio: os 90 s contam de quando essa tentativa começa.
- BR-5: um documento cujos bytes já chegaram todos, perguntado de novo pelo navegador (a resposta da última parte se perdeu), é respondido como completo, como já acontece com uma gravação; enquanto uma parte ainda está chegando, a API responde "ocupado" e o navegador pergunta de novo.

## Acceptance criteria
- AC-1: dado um envio de gravação que mandou parte do arquivo, quando passam 90 s sem progresso, então ele é interrompido e começa de novo, e a página continua o mesmo envio (sem erro na linha).
- AC-2: o mesmo para um envio de documento (foto, PDF).
- AC-3: dado um envio que recebe progresso a cada poucos segundos, quando passam mais de 90 s no total, então ele nunca recomeça.
- AC-4: dado um envio de gravação que espera a rede voltar, quando passam 90 s, então ele não recomeça; quando a rede volta, ele segue.
- AC-5: dado um envio que terminou, falhou ou foi tirado da lista, quando passam 90 s, então nada recomeça.
- AC-6: dado um documento (uma foto) cuja última parte chegou mas cuja resposta o navegador não ouviu, quando ele recomeça, então a linha termina como enviada, não como erro.
- AC-7: dado um envio em que o tus marcou uma nova tentativa para daqui a 60 s, quando passam 145 s, então a vigia não o recomeçou antes de 90 s depois dessa tentativa.

## Test strategy
Unitários do web (Vitest, relógio falso, cliente tus falso) em `tus-upload.spec.ts`, `media-api.spec.ts` e `document-uploads-api.spec.ts`; unitário da API em `document-upload-service.test.ts` (AC-6); E2E em `media-upload-resume.spec.ts` com o tus-js-client real (AC-1).

## References
`apps/web/src/app/core/media/tus-upload.ts`, `media-api.ts` (`sendParts`), `apps/web/src/app/core/documents/document-uploads-api.ts` (`send`), `apps/api/src/adapters/media/fs-media-files.ts` (`PART_IDLE_MS`), `apps/api/src/modules/document-uploads/document-upload-service.ts` (`uploadStatus`).
