---
id: KBC-194
title: "Ao escolher uma pasta, marcar quais tipos entram: áudios, vídeos, textos, imagens"
status: in-progress
slice: complete-answers
outcome: quem adiciona uma pasta inteira escolhe, antes de incluir, quais tipos de arquivo entram, e o resto fica de fora com o motivo
depends_on: [KBC-184]
---

# KBC-194 — Escolher os tipos de uma pasta

## Story
Como dono, quero escolher quais tipos de arquivo de uma pasta entram (só os áudios, por exemplo), para não mandar milhares de fotos que não quero no acervo.

## Contexto
Em 28/11 o dono escolheu a pasta "TODOS OS MESTRES" (5.116 MP3, 2.600 JPG, 93 MP4, alguns textos) querendo só os áudios. A página só deixava tirar arquivo por arquivo; as fotos entraram na fila na frente das gravações. Pedido do dono em 29/11: "quero poder escolher, quando seleciono uma pasta completa, se quero subir só os arquivos de áudio, se devo incluir os textos, ou fotos, ou vídeos".

## Business rules
- BR-1: com arquivos escolhidos, a página mostra os tipos que há entre eles — Áudios, Vídeos, Textos, Imagens — cada um com quantos são, e cada um liga e desliga. Só aparece um tipo que existe na escolha.
- BR-2: todos começam ligados (como hoje). Um tipo desligado não entra: seus arquivos vão para "Não entram" com o motivo ("Você deixou as imagens de fora"), nada some em silêncio.
- BR-3: a contagem, a estimativa de custo e o botão "Incluir" seguem só o que entra.
- BR-4: limpar a escolha volta todos os tipos a ligados.
- BR-5: Imagens são os documentos de imagem (PNG, JPG, TIFF, WebP); Textos, os outros documentos (PDF, Office, EPUB, TXT…); Vídeos entram pelo som, como hoje.

## Acceptance criteria
- AC-1: dado uma pasta com áudios e fotos, quando a pessoa desliga Imagens, então só os áudios ficam em "Vão entrar", as fotos aparecem em "Não entram" com o motivo, e "Incluir" manda só os áudios.
- AC-2: dado só áudios escolhidos, então a escolha de tipos mostra só "Áudios".
- AC-3: dado todos os tipos desligados, então "Incluir" não fica disponível e nada é mandado.
- AC-4: religar um tipo traz os arquivos de volta para "Vão entrar"; "Limpar" religa todos.
- AC-5: a estimativa de custo conta só o que entra.

## Test strategy
Unitários do web (`content-files.spec.ts`, `add-content-page.spec.ts`); E2E do fluxo em `e2e/specs/` (Adicionar conteúdo) nas duas larguras.
