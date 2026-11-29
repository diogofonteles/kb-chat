---
id: KBC-195
title: "A produção lê todo o acervo: textos, mapa e wiki que só o dono lia no Mac"
status: in-progress
slice: complete-answers
outcome: a API da produção cataloga e pesquisa todos os documentos do cofre, não só os que tinham permissão de leitura
depends_on: [KBC-148, KBC-100]
---

# KBC-195 — A produção lê todo o acervo

## Story
Como dono, quero que a Pesquisa com IA da produção use todo o acervo, para que uma pergunta sobre o tempo na Trindade (Kether, Chokmah, Binah) encontre os textos do Mestre Laércio que tratam disso.

## Contexto
Em 29/11 o dono perguntou na produção como o tempo se apresenta na Trindade; a resposta leu 1 a 3 documentos e disse que os textos não tratam disso. No cofre há 194 textos do Mestre Laércio que citam Binah. Na produção o catálogo do Hermetismo tinha 226 entradas para 3.002 textos: 2.770 textos (e 171 arquivos do mapa, 118 da wiki, o index.md) estavam com permissão 600, de dono `ubuntu`, e a API roda como outro usuário (10001): "Permission denied". Origem: o `write_atomic` do kb-map grava por `tempfile.mkstemp`, que cria 0600, e a permissão ficava no arquivo final; o sync (`rsync -a`) copia a permissão. O openrsync do macOS não tem `--chmod`.

## Business rules
- BR-1: o que o kb-map escreve (documentos convertidos, mapa, wiki) fica legível por outros, como o umask permitir (0644 no umask 022).
- BR-2: antes de enviar, o sync dá leitura a todos (`go+r`, pastas `go+rx`) aos arquivos e pastas do cofre que ele envia e que só o dono lia; nada mais muda; o ensaio (`--dry-run`) só diz quantos.
- BR-3: na produção, depois do sync, a API lê todos os documentos do cofre.

## Acceptance criteria
- AC-1: dado o umask 022, quando o kb-map grava um documento, então ele fica 0644; com umask 077, fica 0600 (o umask manda).
- AC-2: dado um arquivo 0600 e uma pasta 0700 no cofre, quando o sync roda, então ficam 0644 e 0755 e a saída diz quantos.
- AC-3: dado o mesmo, quando o sync roda em ensaio, então nada muda e a saída diz quantos mudaria.
- AC-4: depois do sync, o catálogo do Hermetismo na produção tem tantos documentos quanto no Mac.

## Test strategy
pytest do kb-map (`test_write_atomic.py`); `deploy-scripts.test.ts` (sync-vault, KBC-195); conferência na produção (catálogo por acervo, como o app conta).
