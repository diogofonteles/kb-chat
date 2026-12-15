---
id: KBC-199
title: "Materiais da faculdade pelo app: PDF e slides citados pela página ou pelo slide, e \"Ver original\" abre nela"
status: ready
slice: study-mode
outcome: o estudante confere qualquer afirmação da IA na página exata do material que enviou
depends_on: [KBC-148, KBC-149, KBC-184]
---

# KBC-199 — Materiais da faculdade citados pela página

## Story
Como estudante que envia apostilas, slides e livros da faculdade pela página "Adicionar conteúdo", quero que cada citação diga a página (ou o slide) de onde veio e que "Ver original" abra nela, para conferir a fonte como num trabalho acadêmico.

Pedido do dono em 2026-12-15: começar o modo de estudo pela disciplina de Bioquímica, "fazer o ingest direto pela aplicação, adicionando material da faculdade". Hoje a conversão de PDF já grava marcadores `<!-- página N -->` (ADR 0040), mas a API não os usa: a citação nomeia só o documento.

## Business rules
- BR-1: uma citação de um trecho que veio de PDF mostra "p. N"; de uma apresentação, "slide N". Um trecho que cruza páginas mostra o intervalo ("p. 12–13").
- BR-2: a página é a do arquivo original (a do leitor de PDF), não a impressa no rodapé. Quando as duas diferem e a conversão souber a impressa, a impressa aparece entre parênteses.
- BR-3: documentos sem paginação (texto, link, transcrição) continuam citados como hoje.
- BR-4: "Ver original" abre o PDF original guardado (`raw/_originals/`) na página citada; slides abrem no slide.
- BR-5: o acervo de um curso aceita foto de página impressa e de quadro; a foto vale como uma página.

## Functional requirements
- FR-1: a conversão de apresentações (PPTX, Google Slides exportado em PDF) deve gravar um marcador por slide, como o PDF já faz por página. (BR-1)
- FR-2: a busca e as ferramentas da pesquisa devem devolver, para cada trecho, a página ou o intervalo de páginas a partir dos marcadores do documento. (BR-1, BR-3)
- FR-3: a resposta da IA, as fontes e o painel do documento devem mostrar a página ao lado do título. (BR-1, BR-2)
- FR-4: "Ver original" deve abrir o original na página (`#page=N` no visualizador de PDF do navegador). (BR-4)
- FR-5: documentos já convertidos antes dos marcadores de slide ganham a página na próxima reconversão (`kb-map reconvert`), sem perder citações antigas. (BR-3)

## Non-functional requirements
- NFR-1: achar a página de um trecho não acrescenta mais de 5 ms ao p95 da busca (Q1/Q2).

## Acceptance criteria
- AC-1 (FR-2, FR-3, BR-1): Given um PDF de 40 páginas enviado pelo app, When a IA cita um trecho da página 12, Then a fonte mostra "p. 12".
- AC-2 (FR-1, BR-1): Given uma apresentação de 30 slides, When a IA cita o slide 7, Then a fonte mostra "slide 7".
- AC-3 (FR-4, BR-4): Given a citação "p. 12", When a pessoa toca "Ver original", Then o PDF original abre na página 12.
- AC-4 (BR-1): Given um trecho que começa no fim da página 12 e termina na 13, Then a fonte mostra "p. 12–13".
- AC-5 (BR-3, negativo): Given um link da web, When citado, Then não aparece página nenhuma.
- AC-6 (BR-5): Given a foto de uma página impressa, When citada, Then a fonte mostra "p. 1" e "Ver original" abre a foto.

## Test strategy
| AC | Level | Notes |
|---|---|---|
| AC-1, AC-4, AC-5 | unitário + integração | Vault de fixture com marcadores |
| AC-2 | unitário (Python) | Conversor de slides com arquivo de fixture |
| AC-3, AC-6 | E2E | Desktop 1440 e celular 390 |

## References
ADR 0040 · `tools/kb-map/src/kb_map/convert/converters.py` (`PAGE_MARKER`) · KBC-148, KBC-149, KBC-184

## Decisões assumidas (o dono pode mudar)
- O primeiro acervo de estudo é "Bioquímica", criado pela página Adicionar conteúdo com os materiais da faculdade.

## Definition of ready
- [x] Story, scope and outcome stated
- [x] Every BR and FR covered by at least one AC; negative and edge cases present
- [x] NFRs measurable
