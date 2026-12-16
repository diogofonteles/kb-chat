# Backlog — Nova Alexandria (`kb-chat`)

Resultado perseguido (`docs/product/brief.md`): o dono pesquisa o acervo pelo navegador **≥ 3 sessões/semana**; **≥ 50%** das buscas abrem um documento; gasto de IA ≤ US$ 1/dia.

## Story map

| Atividade → | Perguntar | Refinar | Ler | Obter síntese | Organizar a sessão |
|---|---|---|---|---|---|
| **Esqueleto andando** | Caixa de pergunta + 3 modos (KBC-001) | — (stub: sem filtros) | Painel com o corpo do documento (KBC-001) | — (stub: botão ausente) | Acervo fixo por env (KBC-001) |
| **Release 1** | Sugestões de assunto no início (KBC-006) | Chips com contagens, cópias agrupadas, "Fora do tema" oculto (KBC-002) | Destaque do trecho, resumo, "Veja também", selos OCR/áudio (KBC-003) | Responder com IA: custo, citações, teto (KBC-004) | Seletor de acervo, histórico da sessão, temas, gasto do dia (KBC-005); log de uso (KBC-006) |
| **Release 2** | Autocomplete | Ordenação, data | Anotações | Conversa multi-turno, "resposta profunda" com kb find | Login de convidados, teto por pessoa, hospedagem |

O esqueleto atravessa todos os componentes: SPA → API → QMD MCP → vault → painel.

## Itens (ordem de execução)

### Modo de estudo (Es.tudo), começando por Bioquímica (pedido de 2026-12-15)

Pedido do dono: o Es.tudo, plataforma pessoal de estudo com IA, nasce como modo de estudo dentro do Nova Alexandria, e não como app separado. O primeiro uso é a disciplina de Bioquímica da faculdade, com os materiais enviados pelo próprio app (página Adicionar conteúdo, KBC-184). O Nova Alexandria já cobre a biblioteca (enviar, converter, buscar, citar, IA com teto); estes itens acrescentam a escola: objetivo, percurso, aulas e exercícios, revisão espaçada, tutor, progresso e plano. A ordem abaixo é a de execução: cada item deixa o estudo de Bioquímica utilizável um passo além do anterior.

| Atividade → | Trazer o material | Definir o objetivo | Saber o que estudar | Estudar e praticar | Lembrar | Tirar dúvidas | Ver o progresso | Encaixar no tempo |
|---|---|---|---|---|---|---|---|---|
| **Esqueleto** | Citação pela página e pelo slide (KBC-199) | Objetivo e metas (KBC-200) | Assuntos do mapa (KBC-200) | Aula citada (KBC-200) | — | — | "Onde parei" (KBC-200) | — |
| **Release 1 do estudo** | — | — | Percurso com pré-requisitos (KBC-201) | Exemplos e exercícios (KBC-202) | FSRS (KBC-203) | Tutor (KBC-204) | Domínio e painel (KBC-205) | Plano da semana (KBC-206) |
| **Depois** | — | Grade do curso (KBC-207) | — | — | Revisão sem rede (KBC-208) | — | — | Áudio no celular (KBC-208) |

| ID | Título | Fatia | Status | Depende de |
|---|---|---|---|---|
| [KBC-199](KBC-199-course-materials-cited-by-page.md) | **Prioridade 1.** Materiais da faculdade pelo app: PDF e slides citados pela página ou pelo slide, e "Ver original" abre nela | study-mode | ready | KBC-148, KBC-149, KBC-184 |
| [KBC-200](KBC-200-study-mode-walking-skeleton.md) | **Prioridade 2.** Modo de estudo (esqueleto): objetivo com metas, aula citada de um assunto do mapa e "continuar de onde parei" | study-mode | ready | KBC-199, KBC-142 |
| [KBC-201](KBC-201-study-path-with-prerequisites.md) | Percurso: pré-requisitos, ordem e profundidade pela finalidade, a partir da ementa e do mapa | study-mode | ready | KBC-200 |
| [KBC-202](KBC-202-lessons-worked-examples-and-exercises.md) | Aulas com exemplo resolvido, prática guiada e exercícios corrigidos | study-mode | ready | KBC-201 |
| [KBC-203](KBC-203-spaced-review-with-fsrs.md) | Revisão espaçada com FSRS: cartões e perguntas abertas | study-mode | ready | KBC-202 |
| [KBC-204](KBC-204-tutor-mode-in-the-conversation.md) | Tutor na conversa: pistas, diagnóstico do erro, outra explicação e "já sei isso" | study-mode | ready | KBC-202 |
| [KBC-205](KBC-205-mastery-diagnostic-and-progress.md) | Domínio e progresso: diagnóstico inicial, estado por assunto e painel por meta | study-mode | ready | KBC-203, KBC-204 |
| [KBC-206](KBC-206-weekly-plan-by-time-and-device.md) | Plano da semana pelo tempo e pelo aparelho | study-mode | ready | KBC-205 |
| [KBC-207](KBC-207-course-grid-and-several-goals.md) | Grade do curso e vários objetivos, com provas no calendário | study-mode | ready | KBC-206 |
| [KBC-208](KBC-208-study-on-the-phone-installable-and-audio.md) | Estudar no celular: instalável, revisão sem rede e aulas em áudio | study-mode | ready | KBC-203, KBC-206 |

Decisões assumidas (o dono pode mudar): D1, o estado de estudo fica num `study.db` próprio no diretório de estado, nunca no vault (ADR a escrever na spec do KBC-200); D2, o modo é ligado por pessoa e por acervo, sem permissão nova; D3, a IA é a que a pessoa já usa (Sua IA ou a IA da aplicação), com o mesmo teto e a mesma cota; D4, estes itens vêm antes dos demais `ready`, porque o dono começa a estudar Bioquímica agora.

### Prioridade máxima: redesign v2 (pedido de 2026-11-15)

Pedido do dono: levar o app inteiro para a UI/UX v2 desenhada no Figma ("Nova Alexandria — UI", páginas `v2 ·`) e criar itens para as funcionalidades que a v2 idealizou e ainda não existem. O plano, o conceito, os tokens, a regra de áudio, a estratégia e a barra de qualidade estão em [`docs/design/redesign-v2.md`](../design/redesign-v2.md). Estes itens vêm antes de todos os outros `ready`, na ordem abaixo: primeiro a fundação e a casca, depois as áreas, depois as funcionalidades novas.

| Atividade → | Entrar | Navegar | Perguntar e achar | Ler e conferir | Ouvir | Preparar | Configurar | Acompanhar | Compartilhar e seguir |
|---|---|---|---|---|---|---|---|---|---|
| **Esqueleto v2** | Tema revisado, componentes, Entrar e páginas públicas (KBC-124) | Casca: barra superior, Sua biblioteca, player e navegação do celular (KBC-125) | — | — | — | — | — | — | — |
| **Áreas v2** | — | — | Home e busca (KBC-126) | Documento e Pesquisa com IA com a fonte ao lado (KBC-127) | Biblioteca (KBC-128); Player, Fila e Marcadores (KBC-129) | Preparar, Faixas e Limites (KBC-130) | Pessoais e Assistente (KBC-131); administração e mídia (KBC-132) | — | — |
| **Funcionalidades da v2** | — | Busca global com sugestões e recentes (KBC-134) | Página do assunto (KBC-137) | — | Favoritas (KBC-052), Fila "A seguir" (KBC-053), Playlists (KBC-054), Pastas e fixar (KBC-055), Página do autor (KBC-059) | — | — | Notificações (KBC-133) | Compartilhar link (KBC-136); Seguir autor (KBC-135) |

| ID | Título | Fatia | Status | Depende de |
|---|---|---|---|---|
| [KBC-124](KBC-124-v2-foundation-sign-in-and-public-pages.md) | **Prioridade.** Redesign v2 (esqueleto): tema revisado, Figtree e componentes base, com Entrar e as páginas públicas já na v2 | ui-v2-skeleton | ready | — |
| [KBC-125](KBC-125-v2-shell.md) | **Prioridade.** Casca v2: barra superior, Sua biblioteca, barra do player e navegação do celular com mini player | ui-v2-skeleton | ready | KBC-124 |
| [KBC-126](KBC-126-v2-conversation-home-and-search.md) | Conversa e busca v2: home de streaming, Melhor resultado e filtros em chips | ui-v2-areas | ready | KBC-125 |
| [KBC-127](KBC-127-v2-document-and-ai-research.md) | Documento como página e Pesquisa com IA com a fonte aberta ao lado (460) ou em folha (85%) | ui-v2-areas | ready | KBC-125 |
| [KBC-128](KBC-128-v2-media-library.md) | Biblioteca de mídia v2: cabeçalho com capa, tabela, atenção, grade e seleção | ui-v2-areas | ready | KBC-125 |
| [KBC-129](KBC-129-v2-player-queue-and-bookmarks.md) | Player como "Tocando agora" expandido, painel direito, Fila de processamento e Meus marcadores | ui-v2-areas | ready | KBC-125 |
| [KBC-130](KBC-130-v2-prepare-tracks-and-bounds.md) | Preparar, Faixas e Limites v2: stepper, editor com a onda e barra de aprovar | ui-v2-areas | ready | KBC-125 |
| [KBC-131](KBC-131-v2-settings-page-personal-and-wizard.md) | Configurações como página: Conta, Sua IA, Preferências, Acessos, Sobre e o Assistente | ui-v2-areas | ready | KBC-125 |
| [KBC-132](KBC-132-v2-settings-admin-and-media.md) | Configurações de administração e mídia: Pessoas em tabela, modais com abas, IA da aplicação, Auditoria, Transcritores, Termos, Groq e Perfis de voz | ui-v2-areas | ready | KBC-131 |
| [KBC-133](KBC-133-notifications.md) | Notificações no sino: áudio processado, faixas para validar, falhas e pedidos de acesso | ui-v2-features | ready | KBC-125 |
| [KBC-134](KBC-134-global-search-suggestions-and-recents.md) | Busca global: sugestões enquanto digita, buscas recentes e teclado | ui-v2-features | ready | KBC-125 |
| [KBC-137](KBC-137-subject-pages.md) | Página do assunto com prateleiras | ui-v2-features | ready | KBC-127 |
| [KBC-136](KBC-136-share-links.md) | Compartilhar link de documento, de áudio no tempo e de trecho, só para quem tem acesso | ui-v2-features | ready | KBC-127, KBC-129 |
| [KBC-135](KBC-135-follow-authors.md) | Seguir autor, com novidades na home e no sino (revê o "Out" do KBC-059; o dono confirma) | ui-v2-features | ready | KBC-059, KBC-133, KBC-129 |
| [KBC-151](KBC-151-who-speaks-in-the-audio-source.md) | Quem fala na fonte de áudio para quem só ouve (pendência do KBC-150) | ui-v2-areas | draft | KBC-150 |
| [KBC-155](KBC-155-audio-source-one-control.md) | Fonte de áudio com um controle só (a barra do player) e citações da mesma faixa agrupadas | ui-v2-areas | ready | KBC-150, KBC-154 |
| [KBC-156](KBC-156-cited-passage-whole-sentence.md) | Trecho citado de uma faixa cobre a frase inteira (≥ 8 s ou ≥ 12 palavras, até 45 s), nunca um pedaço de 1 s | complete-answers | ready | KBC-099, KBC-150 |
| [KBC-159](KBC-159-media-speakers-permission-retire.md) | Aposentar a permissão "Ver quem fala na transcrição" (`media-speakers`), sem efeito desde o KBC-151 | ui-v2-areas | ready | KBC-151 |
| [KBC-161](KBC-161-search-several-collections.md) | Buscar e pesquisar em vários acervos de uma vez, só por escolha explícita (padrão: o acervo em uso, KBC-152) | ui-v2-areas | draft | KBC-152 |
| [KBC-164](KBC-164-land-on-new-conversation-and-split-create.md) | Entrar sempre numa conversa nova (abrir, entrar, recarregar) e separar "+ Nova conversa" do "+" de "Novo acervo" em Acervos | ui-v2-areas | ready | KBC-125, KBC-126 |

Itens que já existiam e que a v2 desenhou (sobem de prioridade junto, na ordem: KBC-052, KBC-053, KBC-054, KBC-055, KBC-059): ver a seção "Fase 2" abaixo. Cada um ganhou a nota "Redesign v2" com o ponto de entrada na casca nova.

Decisões assumidas pelo padrão recomendado (o dono pode mudar), em `docs/design/redesign-v2.md` › Decisões: D1, troca área por área sem feature flag; D2, "Escuro (revisado)" como tema padrão; D3, os textos novos do Figma entram como estão; D4, só as páginas `v2 ·` valem como referência.

### Resposta completa e correta no Profundo (pedido de 2026-11-16)

Pedido do dono: a Pesquisa com IA, a partir do Profundo, deve devolver sempre uma resposta completa e correta sobre o assunto, sem o estudante precisar conhecer o acervo. O caminho é um **mapa do acervo** feito antes da pergunta e verificado por código:
- trechos com os ensinamentos;
- uma árvore de assuntos com sinônimos;
- um dossiê por assunto.

Ele é atualizado a cada documento que entra e montado localmente, com a assinatura, para o acervo que já existe. A análise está em [`docs/research/2026-11-16-complete-answers-deep.md`](../research/2026-11-16-complete-answers-deep.md). O KBC-120 foi ampliado: o patch do QMD vale para todos no modo "Tudo". O mapa segue por inteiro o padrão de wiki compilado de Karpathy: dossiês como artigos do wiki do kb, páginas de entidade, índice, respostas que se acumulam e lint com modelo (análise, §2a). A entrada das fontes (conversão estruturada, originais guardados e proveniência) está em [`docs/research/2026-11-16-source-to-raw.md`](../research/2026-11-16-source-to-raw.md).

| ID | Título | Fatia | Status | Depende de |
|---|---|---|---|---|
| [KBC-138](KBC-138-study-answer-key-and-coverage.md) | Gabarito de estudo: medir quanto a resposta do Profundo cobre | complete-answers | ready | — |
| [KBC-139](KBC-139-kb-map-sections-and-propositions.md) | Mapa (1): seções com os ensinamentos, o contexto e o autor | complete-answers | ready | KBC-138 |
| [KBC-140](KBC-140-kb-map-subject-tree.md) | Mapa (2): árvore de assuntos com sinônimos, revisada pelo dono | complete-answers | ready | KBC-139 |
| [KBC-141](KBC-141-kb-map-subject-dossiers-and-check.md) | Mapa (3): dossiê por assunto e a checagem de completude | complete-answers | ready | KBC-140 |
| [KBC-142](KBC-142-kb-map-update-on-insert.md) | Mapa (4): todo documento que entra (faixa, documento ou link do app) compõe o mapa sozinho, sem travar em um arquivo | complete-answers | in-review | KBC-141 |
| [KBC-143](KBC-143-kb-map-local-backfill.md) | Mapa (5): mapear localmente o acervo existente com a assinatura e subir | complete-answers | in-review | KBC-142 |
| [KBC-144](KBC-144-deep-research-guided-by-the-map.md) | Profundo guiado pelo mapa, com cobertura por aspecto | complete-answers | ready | KBC-143, KBC-120 |
| [KBC-145](KBC-145-citation-verification.md) | Verificação de citações | complete-answers | ready | KBC-144 |
| [KBC-146](KBC-146-full-term-search.md) | Busca completa por termos na tela de Buscar | complete-answers | ready | — |
| [KBC-147](KBC-147-compounding-answers-and-model-lint.md) | Wiki que se acumula: respostas boas viram páginas, e lint com modelo | complete-answers | ready | KBC-141, KBC-144 |
| [KBC-148](KBC-148-structured-conversion-originals-provenance.md) | Da fonte ao raw: conversão estruturada (Docling, MarkItDown, Firecrawl), originais e proveniência, com a reconversão do acervo (antes do backfill KBC-143) | complete-answers | ready | — |
| [KBC-149](KBC-149-upload-documents-and-links.md) | Enviar documento e link pelo app, com o mesmo tratamento de um texto | complete-answers | in-review | KBC-148, KBC-142 |
| [KBC-184](KBC-184-add-content-page.md) | Adicionar conteúdo: uma página para arquivos, pastas, links, áudio e vídeo, com teto e andamento | complete-answers | in-review | KBC-148, KBC-149 |
| [KBC-185](KBC-185-web-search-for-collections.md) | Pesquisar na web para montar um acervo: assunto, quantidade, tipos e autores, sem repetir | complete-answers | in-review | KBC-149, KBC-184 |
| [KBC-186](KBC-186-recordings-lists-and-estimate.md) | Gravações por link, canais e playlists com escolha, vídeo como transcrição e estimativa de custo | complete-answers | in-review | KBC-149, KBC-184 |
| [KBC-187](KBC-187-remove-from-collection.md) | Remover um documento do acervo pelo app, e trazer de volta | complete-answers | in-review | KBC-149, KBC-184 |
| [KBC-189](KBC-189-transcriber-that-wakes-by-itself.md) | Transcritores: o Mac que acorda sozinho aparece como tal, com o comando certo | complete-answers | ready | KBC-188 |
| [KBC-190](KBC-190-kb-steps-run-to-the-end.md) | Um passo do kb que demora termina; só o que travou é interrompido | complete-answers | in-review | KBC-188 |
| [KBC-191](KBC-191-publication-failures-on-screen.md) | Transcritores: o que falhou conta como falhou, com o motivo em português | complete-answers | in-progress | KBC-190 |
| [KBC-193](KBC-193-upload-restarts-when-stalled.md) | Um envio parado no meio recomeça sozinho de onde parou | complete-answers | done | KBC-184 |
| [KBC-194](KBC-194-folder-kinds-choice.md) | Ao escolher uma pasta, marcar quais tipos entram: áudios, vídeos, textos, imagens | complete-answers | done | KBC-184 |
| [KBC-195](KBC-195-vault-files-readable-in-production.md) | A produção lê todo o acervo: textos, mapa e wiki que só o dono lia no Mac | complete-answers | done | KBC-148, KBC-100 |
| [KBC-196](KBC-196-research-model-always-shown.md) | A conversa mostra sempre o modelo que faz a pesquisa | complete-answers | in-progress | KBC-007, KBC-027 |
| [KBC-197](KBC-197-oversized-node-splits-itself.md) | Mapa: um assunto grande demais para um dossiê se divide sozinho (ou compila por partes) | complete-answers | in-review | KBC-142, KBC-143 |

Decisões assumidas (o dono pode mudar), na análise, §7:
- D1: a completude vem do mapa, verificado por `kb-map check`;
- D2: o dono revisa a árvore;
- D3: `tools/kb-map` neste repositório;
- D4: a meta de 95 % dos aspectos;
- D5: o backfill na assinatura.

### Prioridade: faixas transcritas como documentos do acervo (pedido de 2026-11-05)

Pedido do dono, prioridade: cada faixa transcrita vira um documento do acervo, classificado pelo `kb` como os textos (complemento: "usar o kb para fazer o index e classificacao"), pesquisável pela IA, e a referência abre a transcrição no trecho com o player ao lado. ADR [0035](../adr/0035-tracks-as-kb-documents.md) (substitui o §4 da 0024); tela T22. Vem antes dos demais itens `ready`.

| ID | Título | Fatia | Status | Depende de |
|---|---|---|---|---|
| [KBC-098](KBC-098-tracks-as-collection-documents.md) | Faixas transcritas como documentos do acervo: os 7 pontos do cartão, divididos em KBC-099 a KBC-101 | phase-2-research-media | split | KBC-068, KBC-069, KBC-008, KBC-017, KBC-020, KBC-030, KBC-038, KBC-045 |
| [KBC-099](KBC-099-track-document-cited-with-player.md) | **Prioridade.** Faixa vira documento pelo kb no Mac e a IA a cita; a referência abre a transcrição no trecho com o player ao lado (esqueleto; `media-research`) | phase-2-research-media | done | KBC-068, KBC-069, KBC-008, KBC-011, KBC-020, KBC-038, KBC-045 |
| [KBC-100](KBC-100-track-documents-always-up-to-date.md) | **Prioridade.** Documentos das faixas sempre em dia: regerar e remover a cada mudança (KBC-093 incluído), fila visível com o Mac desligado, faixas antigas, publicação automática na produção | phase-2-research-media | ready | KBC-099, KBC-073 |
| [KBC-101](KBC-101-tracks-in-exhaustive-research-and-see-also.md) | **Prioridade.** Faixas como documentos na busca e no Exaustivo: lista de documentos, facetas e contagens da busca (T2) com ♪ e sem repetir "Na fala", "Veja também", varredura e cobertura, filtros de autoria e origem, sub-acervos | phase-2-research-media | ready | KBC-099, KBC-030 |
| [KBC-114](KBC-114-automatic-vault-topic-and-background-transcriber.md) | **Urgente.** Pasta do acervo no vault criada sozinha pelo transcritor (`kb topic new`, sub-acervos), transcrições pendentes publicadas por um clique onde aparece "0 documentos", transcritor em background (LaunchAgent) com status no app | phase-2-research-media | ready | KBC-099, KBC-100, KBC-036, KBC-048 |
| [KBC-116](KBC-116-move-media-to-production.md) | Levar as mídias do Mac para a produção: pacote verificado por hash, importação repetível e incremental (só o que mudou, nada apagado), pessoas pelo e-mail, níveis sem abrir nada, conferência e rollback (ADR 0038) | release | in-progress | KBC-034, KBC-041, KBC-099, KBC-105, KBC-113 |

### Níveis de acesso por acervo (pedido de 2026-11-06)

Pedido do dono: por acervo, o master cadastra níveis de acesso ordenados (ex.: QS < CI < CDC < QM < QM+, distintos dos papéis master/membro); cada nível vê o seu e os de baixo; com níveis cadastrados, quem insere um documento ou áudio é obrigado a informar o nível; as pesquisas só alcançam o que está no nível da pessoa. ADR [0036](../adr/0036-access-levels-per-collection.md) (aceita em 2026-11-07); tela T24 e emendas em T3, T4, T9, T14, T15 e T20. Do KBC-103 em diante, criar níveis em produção é seguro: o que ainda não respeita níveis fica fechado para quem não é master nos acervos com níveis.

| Atividade → | Definir a escala | Dar nível às pessoas | Dar nível ao conteúdo | Achar e ler | Pesquisar com IA | Ouvir | Gerir e provar |
|---|---|---|---|---|---|---|---|
| **Esqueleto (KBC-103)** | Criar, renomear, reordenar; semente no mais baixo | No editor da pessoa | Documento no painel (masters) | Busca, facetas, sugestões, contagens, abrir, "Veja também" | — (fechada a não-masters) | — (fechada a não-masters) | Auditoria gravada |
| **Release 1 dos níveis** | — | Convite, perfis, aprovação, lote (KBC-109) | Áudio obrigatório no envio (KBC-105); "Sem nível" e lote (KBC-107) | Histórico de conversas (KBC-110) | Ferramentas, Exaustivo, MCP (KBC-104) | Biblioteca, "Na fala", player (KBC-105) | — |
| **Release 2 dos níveis** | Apagar, prévia, tirar todos (KBC-108) | — | Faixa com nível próprio (KBC-106) | — | Documentos de faixa (KBC-106) | Trecho restrito no player (KBC-106) | Histórico na tela (KBC-108); suíte de vazamento e recall (KBC-111) |

| ID | Título | Fatia | Status | Depende de |
|---|---|---|---|---|
| [KBC-103](KBC-103-collection-access-levels-walking-skeleton.md) | Níveis de acesso por acervo (esqueleto): escala, nível da pessoa e do documento, busca e leitura filtradas, auditoria; IA e mídia fechadas a não-masters nos acervos com níveis (`collection-levels`) | levels-walking-skeleton | ready | — |
| [KBC-104](KBC-104-research-within-the-person-level.md) | A pesquisa com IA só usa o que está no nível da pessoa: ferramentas, Exaustivo, cobertura e o MCP do Claude cedido e do Codex | levels-release-1 | ready | KBC-103 |
| [KBC-110](KBC-110-conversation-history-respects-current-level.md) | O histórico de conversas respeita o nível de hoje: fontes restritas mascaradas, aviso e espelho local trocado | levels-release-1 | ready | KBC-104 |
| [KBC-105](KBC-105-media-with-access-level.md) | Mídia com nível: obrigatório no envio, editável, e todas as superfícies de áudio filtradas | levels-release-1 | ready | KBC-103 |
| [KBC-107](KBC-107-unassigned-documents-and-bulk-levels.md) | Documentos novos sem nível: fila "Sem nível", classificar em lote, permissão `content-levels` | levels-release-1 | ready | KBC-103 |
| [KBC-109](KBC-109-levels-in-invites-profiles-and-approvals.md) | Nível no convite, nos perfis de convite, na aprovação de solicitações e em lote | levels-release-1 | ready | KBC-103 |
| [KBC-108](KBC-108-manage-the-level-scale-and-history.md) | Gerir a escala: apagar com reatribuição, reordenar com prévia do impacto, tirar todos os níveis, "Histórico de níveis" | levels-release-2 | ready | KBC-103, KBC-105 |
| [KBC-106](KBC-106-tracks-with-their-own-level.md) | Faixas com nível próprio, trecho restrito no player e documentos de faixa (ADR 0035) com o nível | levels-release-2 | ready | KBC-105 |
| [KBC-111](KBC-111-prove-no-leakage-across-levels.md) | Prova de não vazamento: suíte em todas as rotas e eventos, teste de fronteira, recall e latência, modelo de ameaças | levels-release-2 | ready | KBC-104, KBC-105, KBC-106, KBC-110 |
| [KBC-120](KBC-120-search-recall-within-levels.md) | Recall da busca dentro do nível: o QMD devolve no máximo 20 por sub-busca (aberto pelo KBC-111 AC-4) | levels-release-2 | draft | KBC-111 |
| [KBC-121](KBC-121-track-documents-count-visible-tracks.md) | Documento de faixa sem a contagem de todas as faixas: novo modelo da ADR 0035 e republicação (aberto pelo KBC-111) | levels-release-2 | draft | KBC-111 |

Os itens estão `ready`; o dono aprovou em 2026-11-07 todas as decisões que estavam assumidas pelo padrão recomendado (nota em "Decisões de escopo"); a ordem na fila "A fazer" é do dono.

### Release 1

| ID | Título | Fatia | Status | Depende de |
|---|---|---|---|---|
| [KBC-001](KBC-001-walking-skeleton-search-and-read.md) | Perguntar e abrir um documento (esqueleto) | walking-skeleton | done | — |
| [KBC-002](KBC-002-filter-chips-and-grouped-results.md) | Filtrar resultados por facetas com contagens | release-1 | done | KBC-001 |
| [KBC-003](KBC-003-document-panel-highlight-and-see-also.md) | Ler com trecho destacado e "Veja também" | release-1 | done | KBC-001 |
| [KBC-004](KBC-004-grounded-ai-answer.md) | Responder com IA citando as fontes | release-1 | done | KBC-001 |
| [KBC-005](KBC-005-sidebar-topics-history-themes.md) | Lateral: acervo, histórico, temas e gasto | release-1 | done | KBC-001, KBC-004 |
| [KBC-006](KBC-006-start-suggestions-and-usage-log.md) | Sugestões iniciais e log de uso local | release-1 | done | KBC-002 |
| [KBC-008](KBC-008-conversational-research-agent.md) | IA que pesquisa o acervo e conversa com contexto | release-1 | done | KBC-004, KBC-005 |
| [KBC-007](KBC-007-onboarding-preferences-ai-provider.md) | Configurações sempre à mão, onboarding e provedor de IA (chave própria ou assinatura Claude/ChatGPT) | release-1 | done | KBC-005, KBC-008 |
| [KBC-011](KBC-011-faster-research.md) | Pesquisa mais rápida: perfis Rápido/Profundo, modelo por perfil, aprofundamento automático e resposta que aparece assim que começa | release-1 | in-review | KBC-008 |
| [KBC-010](KBC-010-google-login-and-permissions.md) | Login com conta Google e acesso por permissões (funcionalidades e acervos) | release-1 | done | KBC-007, KBC-008 |
| [KBC-012](KBC-012-deploy-oracle-cloud.md) | Publicar em produção na Oracle Cloud (Always Free): VM ARM, Compose, Caddy com HTTPS, deploy por merge em `main`, backup criptografado | release-1 | in-review | KBC-010 |
| [KBC-014](KBC-014-access-requests-and-code-sign-in.md) | Solicitar acesso, cadastro sem Google e entrada com código por e-mail ou SMS | release-1 | in-review | KBC-010 |
| [KBC-015](KBC-015-gmail-smtp-email-delivery.md) | Enviar os e-mails de código e de aprovação pelo SMTP do Gmail (produção 100% gratuita) | release-1 | done | KBC-014 |
| [KBC-016](KBC-016-rename-product-nova-alexandria.md) | Dar ao produto o nome "Nova Alexandria" em todo texto que a pessoa vê | release-1 | done | KBC-014, KBC-015 |
| [KBC-017](KBC-017-exhaustive-research.md) | Pesquisa exaustiva: busca literal sem teto (modos, páginas, filtros por autor e origem), leitura de livros inteiros e o perfil "Exaustivo" com compactação | release-1 | done | KBC-008, KBC-011 |
| [KBC-018](KBC-018-research-subagents.md) | Pesquisa exaustiva com sub-pesquisadores em paralelo (orquestrador e trabalhadores, contexto próprio, citações na resposta, progresso agrupado) | release-1 | done | KBC-017 |
| [KBC-020](KBC-020-authorship-mestre-laercio-and-other-authors.md) | Autoria: Mestre Laércio × outros autores (filtro e selos na busca, fontes agrupadas, ferramentas e prompt da IA que nunca misturam os dois) | release-1 | done | KBC-002, KBC-003, KBC-017 |
| [KBC-026](KBC-026-invitation-email.md) | E-mail de convite: enviar ao convidar (com opção de não enviar), status "Convite enviado em …" / "Ativo" na lista e "Reenviar convite" com limite | release-1 | done | KBC-010, KBC-014, KBC-015 |
| [KBC-022](KBC-022-house-ai-plan.md) | Plano da casa: a IA gratuita da aplicação, configurada pelo master na tela (OpenRouter por OAuth, modelos gratuitos ao vivo, cota diária por pessoa, política de acesso à IA por pessoa, chaves cifradas, produção sem chave no .env) | release-1 | done | KBC-007, KBC-010, KBC-017 |
| [KBC-023](KBC-023-own-ai-guided-setup.md) | Sua IA: cada pessoa traz a própria IA com um guia na tela (OpenRouter em um clique com modelos gratuitos, Gemini gratuito, Claude e OpenAI por chave de API, cartão "Quem atende você agora") | release-1 | done | KBC-007, KBC-022 |
| [KBC-024](KBC-024-lend-owner-claude-subscription.md) | Assinatura do Claude do dono cedida a pessoas específicas (só o dono cede, confirmação dos termos, nunca padrão, cota diária, aviso à pessoa, auditoria) | release-1 | done | KBC-007, KBC-022, KBC-023 |
| [KBC-027](KBC-027-sandboxed-codex-subscription.md) | Assinatura do ChatGPT (Codex) como IA da aplicação, com sandbox obrigatório (contêiner separado e executor, liga/desliga do master, cessão como a do Claude, prova em CI) | release-1 | done | KBC-007, KBC-022, KBC-024 |
| [KBC-028](KBC-028-preconfigured-invitation.md) | Convite pré-configurado: IA, permissões e preferências no convite, perfis de convite ("Aluno", "Pesquisador") com um padrão, "Aplicar perfil" a pessoas existentes | release-1 | in-review | KBC-010, KBC-022, KBC-026 |
| [KBC-029](KBC-029-history-on-submit.md) | A conversa aparece no histórico assim que a pergunta é enviada (turno pendente gravado pelo servidor, pesquisa que segue após recarregar, "pesquisando…", "interrompida", "falhou") | release-1 | in-review | KBC-005, KBC-008, KBC-011 |
| [KBC-031](KBC-031-subscription-reasons-and-lending-at-invite.md) | Assinatura do ChatGPT escolhível em produção (motivos corretos do cartão, "Testar conexão" pelo executor) e cessão de assinaturas no convite com a confirmação dos termos | release-1 | in-review | KBC-024, KBC-027, KBC-028 |
| [KBC-030](KBC-030-guaranteed-exhaustive-sweep.md) | Exaustivo garantido: o aplicativo planeja (ou usa o plano padrão), varre o conjunto inteiro em lotes em todos os provedores, mede a cobertura, mostra estimativa e progresso, e "Continuar varredura" retoma de onde parou | release-1 | in-review | KBC-017, KBC-018, KBC-020, KBC-022 |
| [KBC-032](KBC-032-public-tutorial.md) | Tutorial público com imagens: como usar cada funcionalidade, aberto sem login | release-1 | in-review | KBC-016, KBC-029, KBC-030, KBC-031 |
| [KBC-033](KBC-033-default-collection-hint.md) | Acervo padrão no editor de convite e de perfil: dica quando nenhum acervo está marcado, pré-seleção do único marcado e aviso quando o padrão é limpo | release-1 | in-review | KBC-028 |
| [KBC-009](KBC-009-build-and-grow-a-collection.md) | Montar ou ampliar um acervo (arquivos locais e web, contas Firecrawl/OpenRouter com saldos): feito por KBC-148, 149, 184, 185 e 186 | release-2 | in-review | KBC-007 |

### Fase 2 — acervo de mídia, fase A (do envio ao player com legenda e à busca)

Plano completo (fases A a E, custos e riscos): plano da fase 2 v3, publicado pelo dono; piloto em [`docs/research/2026-10-28-transcription-pilot.md`](../research/2026-10-28-transcription-pilot.md); ADRs [0022](../adr/0022-media-library-store-queue-and-streaming.md), [0023](../adr/0023-transcription-pull-worker-on-the-owners-mac.md) e [0024](../adr/0024-media-search-outside-the-vault.md).

| Atividade → | Enviar | Converter e guardar | Transcrever | Ouvir e ler | Achar |
|---|---|---|---|---|---|
| **Esqueleto (KBC-034)** | Um áudio por vez, até 500 MB | Fila confiável, AAC no worker com CPU limitada | — (stub: sem texto) | Player próprio com os controles básicos e Range | Lista "Mídia" do acervo |
| **Fase A** | Retomável, vídeo, cota, repetidos (KBC-035) | — | Mac do dono (KBC-036), termos editáveis (KBC-040), Groq de reserva (KBC-037) | Player completo: velocidade, teclado, tela de bloqueio, retomar, mini-player (KBC-041); pulos configuráveis (KBC-043), timer para dormir (KBC-046), encurtar silêncios (KBC-044), marcadores com nota (KBC-042); legendas e transcrição clicável (KBC-038), palavra a palavra (KBC-045) | "Na fala" na busca, no minuto exato (KBC-039) |
| **Biblioteca (pedido de 2026-10-29)** | — | — | — | Fila "A seguir", anterior/próxima, aleatório, repetir e continuar com a próxima (KBC-053); baixar para ouvir offline (KBC-056) e listas baixadas em dia (KBC-057) | Biblioteca só de mídia com continuar, recentes, filtros e marcar como ouvida (KBC-051); Favoritas (KBC-052); playlists (KBC-054), pastas e fixar (KBC-055), compartilhar com pessoas do app (KBC-058); página do autor (KBC-059) |
| **Fases B a E** | Importação em lote | Faixas e capítulos | Classificação | Compilados | Sinônimos, pesquisa com IA, coleções, compartilhamento, busca na web |

| ID | Título | Fatia | Status | Depende de |
|---|---|---|---|---|
| [KBC-034](KBC-034-media-walking-skeleton-upload-and-play.md) | Mídia (esqueleto): enviar um áudio, converter numa fila confiável e ouvir no navegador | phase-2-a | done | KBC-010, KBC-012 |
| [KBC-041](KBC-041-full-player-controls-resume-and-mini-player.md) | Player completo: velocidade, volume, atalhos de teclado, controles do sistema, retomar de onde parou e mini-player | phase-2-a | done | KBC-034 |
| [KBC-043](KBC-043-configurable-skip-intervals.md) | Intervalos de pulo configuráveis | phase-2-a | done | KBC-041 |
| [KBC-046](KBC-046-sleep-timer.md) | Timer para dormir | phase-2-a | done | KBC-041 |
| [KBC-042](KBC-042-bookmarks-with-notes.md) | Marcadores com nota | phase-2-a | done | KBC-041 |
| [KBC-061](KBC-061-house-quota-day-and-refund.md) | Cota diária da IA da aplicação: dia no Recife, estorno e "Tentar de novo" | phase-2-a | done | — |
| [KBC-060](KBC-060-masters-act-as-a-person.md) | Ver como outra pessoa (master, com auditoria) | phase-2-a | done | KBC-010 |
| [KBC-062](KBC-062-people-editor-keyboard-focus.md) | Pessoas e permissões: o foco fica na caixa marcada enquanto salva | phase-2-a | done | — |
| [KBC-048](KBC-048-collections-and-sub-collections.md) | Acervos e sub-acervos pela tela | phase-2-a | done | KBC-034 |
| [KBC-050](KBC-050-edit-media-details.md) | Editar as informações de um áudio: título, autoria e acervo | phase-2-a | ready | KBC-034 |
| [KBC-036](KBC-036-transcription-on-the-mac-worker.md) | Transcrição no Mac do dono: transcritor pareado, VAD e termos, JSON bruto, filtro de repetições, baixa confiança | phase-2-a | ready | KBC-034 |
| [KBC-038](KBC-038-player-subtitles-clickable-transcript.md) | Player com legendas e transcrição clicável | phase-2-a | ready | KBC-036, KBC-041 |
| [KBC-039](KBC-039-media-in-search-exact-minute.md) | Mídia na busca, no minuto exato | phase-2-a | ready | KBC-036, KBC-038 |
| [KBC-049](KBC-049-authors-per-collection.md) | Autores livres por acervo, com autor principal | phase-2-a | ready | KBC-048 |
| [KBC-044](KBC-044-skip-silences.md) | Encurtar silêncios (mapa de silêncios no worker) | phase-2-a | ready | KBC-041 |
| [KBC-045](KBC-045-word-by-word-highlight.md) | Destaque palavra a palavra | phase-2-a | ready | KBC-038 |
| [KBC-040](KBC-040-editable-term-list-and-retranscribe.md) | Lista de termos editável e "Transcrever de novo" | phase-2-a | ready | KBC-036 |
| [KBC-035](KBC-035-resumable-upload-quotas-video-duplicates.md) | Envio retomável, vídeo 720p, cota por pessoa e arquivos repetidos | phase-2-a | ready | KBC-034 |
| [KBC-118](KBC-118-resumable-upload-status-race.md) | Dois pedidos de status do envio retomável ao mesmo tempo nunca devolvem offset 0 para um arquivo inteiro (corrida no `uploadStatus`) | phase-2-a | in-progress | KBC-035 |
| [KBC-037](KBC-037-groq-transcription-fallback.md) | Groq como reserva da transcrição, com teto mensal | phase-2-a | ready | KBC-036 |
| [KBC-047](KBC-047-people-groups-with-permissions.md) | Grupos de pessoas com permissões e acervos | backlog | draft | KBC-028 |
| [KBC-051](KBC-051-media-library-home.md) | Biblioteca de mídia: continuar ouvindo, ouvidas recentemente, filtros, ordenação, grade ou lista e marcar como ouvida (`media-library`) | phase-2-library | ready | KBC-041 |
| [KBC-052](KBC-052-media-favorites.md) | Favoritas (`media-favorites`) | phase-2-library | ready | KBC-051 |
| [KBC-053](KBC-053-play-queue-shuffle-repeat.md) | Fila "A seguir", anterior/próxima, aleatório, repetir e continuar com a próxima (`media-queue`) | phase-2-library | ready | KBC-051 |
| [KBC-054](KBC-054-playlists.md) | Playlists (`media-playlists`) | phase-2-library | ready | KBC-051, KBC-053 |
| [KBC-055](KBC-055-playlist-folders-and-pins.md) | Pastas de playlists, ordem própria e fixar no topo (`media-library-organize`) | phase-2-library | ready | KBC-054 |
| [KBC-056](KBC-056-offline-downloads.md) | Baixar para ouvir offline: service worker, download retomável, tocar sem rede com legenda, Baixadas, licenças que expiram (`media-offline`, ADR 0026) | phase-2-library | ready | KBC-051, KBC-035 |
| [KBC-057](KBC-057-offline-lists-and-sync.md) | Offline de playlists e Favoritas, sincronização e ações feitas sem rede (`media-offline-lists`) | phase-2-library | ready | KBC-056, KBC-054, KBC-052, KBC-042 |
| [KBC-058](KBC-058-share-playlists-with-app-users.md) | Compartilhar playlists com pessoas do app, "pode ouvir" ou "pode editar" (`media-playlist-sharing`) | phase-2-library | ready | KBC-054 |
| [KBC-059](KBC-059-author-pages.md) | Página do autor na Biblioteca (`media-authors`) | phase-2-library | ready | KBC-051, KBC-049 |

### Edição de áudio em faixas (pedido de 2026-11-03)

Pedido do dono: receber um áudio e editá-lo, dividindo em faixas de pergunta e resposta com o melhor título, já identificando quem fala e quem responde, e passando tudo pela classificação do acervo com links para os assuntos relacionados. Começa por uma pesquisa (KBC-063) que alimenta as decisões dos demais; arquitetura na ADR [0029](../adr/0029-recording-edits-speakers-tracks-and-subjects.md) (aceita em 2026-11-03). A jornada é uma só: no envio a pessoa escolhe as etapas e acompanha cada uma, com as faixas aparecendo, na mesma tela onde revisa (KBC-072).

| Atividade → | Pesquisar | Separar vozes | Nomear quem fala | Validar e aprovar faixas | Aplicar | Classificar e achar |
|---|---|---|---|---|---|---|
| **Fatia** | Artigos, YouTube, repositórios de Fabio Akita, benchmark de produtos, custo por hora (KBC-063) | "Voz 1", "Voz 2" no Mac, sem guardar impressão de voz (KBC-064) | À mão, falantes por acervo (KBC-065); pela voz, só com consentimento (KBC-071) | Barra para arrastar início e fim, ouvir e aprovar (KBC-066); proposta pela IA com títulos e falantes pelo contexto (KBC-067) | Faixas como itens da Biblioteca, ao lado da gravação (KBC-068); escolhas no envio e progresso detalhado até a revisão (KBC-072) | Assuntos por faixa (KBC-069); na busca, nos filtros e no "Veja também" (KBC-070) |

| ID | Título | Fatia | Status | Depende de |
|---|---|---|---|---|
| [KBC-063](KBC-063-research-audio-editing-methods.md) | Pesquisa: dividir palestras em perguntas e respostas, identificar quem fala e titular com IA, prática, rápida e barata | phase-2-editing | ready | — |
| [KBC-064](KBC-064-speaker-diarization-on-the-mac-worker.md) | Separar as vozes de uma gravação no Mac do dono (`media-edit`) | phase-2-editing | ready | KBC-063, KBC-036, KBC-038 |
| [KBC-065](KBC-065-name-the-speakers-of-a-recording.md) | Dar nome às vozes: falantes por acervo e quem fala na transcrição (`media-speakers`) | phase-2-editing | ready | KBC-064, KBC-049 |
| [KBC-066](KBC-066-mark-tracks-and-play-by-track.md) | Validar as faixas antes de aplicar (barra sobre a onda, arrastar início e fim, ouvir, corrigir, desfazer, "Aprovar faixas") e ouvir por faixa (`media-tracks`) | phase-2-editing | ready | KBC-065, KBC-041, KBC-044 |
| [KBC-067](KBC-067-propose-qa-tracks-titles-and-speakers-with-ai.md) | Propor com IA as faixas, os títulos e quem fala, para revisão (`media-edit-ai`) | phase-2-editing | ready | KBC-063, KBC-066 |
| [KBC-068](KBC-068-publish-tracks-as-library-items.md) | Faixas como itens próprios da Biblioteca, cortadas sem recodificar, ao lado da gravação | phase-2-editing | ready | KBC-066, KBC-051 |
| [KBC-069](KBC-069-classify-tracks-by-subject.md) | Classificar faixas por assunto, com sugestão da IA (`media-classify`) | phase-2-editing | ready | KBC-068, KBC-067 |
| [KBC-070](KBC-070-subjects-in-search-and-filters.md) | Assuntos na busca, nos filtros e no "Veja também" (`media-subjects`) | phase-2-editing | ready | KBC-069, KBC-039 |
| [KBC-071](KBC-071-voice-profiles-with-consent.md) | Perfis de voz com consentimento para sugerir quem fala (`media-voice-profiles`) | phase-2-editing | ready | KBC-065, KBC-063 |
| [KBC-073](KBC-073-edit-tracks-after-approval.md) | Editar faixas depois de aprovadas: título, descrição, quem fala, assuntos e início e fim (mesmo id, recorte da gravação completa, posições e marcadores remapeados), apagar com restauração em 30 dias | phase-2-editing | ready | KBC-068, KBC-069, KBC-042, KBC-056 |
| [KBC-074](KBC-074-video-upload-720p-and-player-view.md) | Vídeo: envio, conversão para 720p e a visão de vídeo do player | later-video | ready | KBC-035, KBC-038 |
| [KBC-075](KBC-075-video-in-search.md) | Vídeo na busca: "Buscar em" com vídeos e referências que abrem o vídeo no ponto | later-video | ready | KBC-039, KBC-074 |
| [KBC-076](KBC-076-video-in-the-library.md) | Vídeo na Biblioteca: chip Áudio/Vídeo, selo "Vídeo" e grade com pôster | later-video | ready | KBC-051, KBC-074 |
| [KBC-077](KBC-077-offline-video.md) | Vídeo offline: baixar o vídeo em 720p ou só o áudio | later-video | ready | KBC-056, KBC-074 |
| [KBC-072](KBC-072-upload-with-editing-choices-and-live-progress.md) | Envio guiado em 4 passos: enviar e escolher, processar com as faixas aparecendo, validar faixas, aprovar; sair e continuar no mesmo passo | phase-2-editing | ready | KBC-064, KBC-065, KBC-066, KBC-067 |
| [KBC-096](KBC-096-library-search-by-track.md) | Busca da Biblioteca por faixa: a fala primeiro, só o que atende, abrindo no ponto exato | phase-2-a | ready | KBC-039, KBC-051, KBC-068, KBC-070 |
| [KBC-092](KBC-092-track-text-and-spoken-word-highlight.md) | Texto da faixa e destaque da palavra falada na tela de preparo (passos 2 e 3), com a transcrição completa a um toque | phase-2-editing | done | KBC-045, KBC-066, KBC-072, KBC-090 |
| [KBC-102](KBC-102-review-warning-without-reason.md) | O aviso "Reveja" da validação de faixas só aparece quando um título ainda diz um nome errado (bug: aviso velho, parte do nome dado, nome de outra voz) | phase-2-editing | in-progress | KBC-090, KBC-066, KBC-072 |
| [KBC-112](KBC-112-proposal-run-limited-to-accepted-amount.md) | A análise de faixas pela IA nunca gasta mais do que o valor aceito: para no valor e diz quanto falta (BUG-2 do QA do KBC-097) | phase-2-editing | ready | KBC-067, KBC-072, KBC-097 |
| [KBC-092](KBC-092-track-text-and-spoken-word-highlight.md) | Texto da faixa e destaque da palavra falada na tela de preparo (passos 2 e 3), com a transcrição completa a um toque | phase-2-editing | in-review | KBC-045, KBC-066, KBC-072, KBC-090 |
| [KBC-093](KBC-093-correct-transcript-words.md) | Corrigir palavras da transcrição na tela de preparo: clicar na palavra leva o áudio a ela e abre a correção, corrigir todas as ocorrências com prévia, histórico e desfazer (também em grupo), busca, legendas e faixas na mesma hora, reaplicar ao transcrever de novo (`media-correct`) | phase-2-editing | in-review | KBC-092, KBC-045, KBC-068, KBC-073 |
| [KBC-113](KBC-113-learn-from-corrections.md) | Aprender com as correções: cada palavra corrigida vira regra com o seu contexto, aplicada sozinha na próxima transcrição (marcada, com desfazer), e os nomes entram na lista de termos; o master vê e desliga (T21). Decisão do dono de 2026-11-09, substitui as sugestões | phase-2-editing | in-progress | KBC-093, KBC-040 |
| [KBC-115](KBC-115-select-many-words-to-correct.md) | Selecionar várias palavras para corrigir no Texto da faixa e na transcrição completa: arrastar (mouse e toque), Shift+clique e Shift+setas; a correção abre com todas e "Corrigir todas" procura a sequência inteira (pedido do dono de 2026-11-10) | phase-2-editing | in-progress | KBC-093, KBC-092, KBC-106 |

Todos prontos depois das decisões do dono de 2026-11-03 (nota em "Decisões de escopo").

Decisões do dono de 2026-11-07 (conversa) sobre o KBC-093: ficam os padrões de onde corrigir, quem corrige, reaplicar e confiança; entram no item "trocar todas as ocorrências" ("essa feature é importante, pois facilita a correção de palavras na transcrição") e o clique que leva o áudio à palavra e abre a correção; a palavra corrigida não entra sozinha na lista de termos, vira sugestão (KBC-113). ADR 0034 aceita, com emenda.

### Fase 3 — processamento sem o Mac do dono (versão posterior)

Pedido do dono (2026-11-03): poder fazer tudo pelo app, sem depender do computador pessoal, para que outras pessoas usem os recursos, com a escolha de onde processar como parâmetro de configuração; vai numa versão posterior. Arquitetura proposta na ADR [0031](../adr/0031-processing-location-per-step.md) (proposta, espera as decisões do dono): cada etapa tem uma lista ordenada de locais (computador pareado, servidor, GPU alugada, provedor na nuvem) e o áudio só sai da nossa infraestrutura (VM e computadores pareados) em acervos marcados para isso; impressões de voz nunca saem.

| Atividade → | Decidir para onde o áudio pode ir | Escolher onde cada etapa roda | Transcrever | Separar vozes | Reconhecer quem fala | Faixas, títulos, assuntos | Mais pessoas processando | Operar |
|---|---|---|---|---|---|---|---|---|
| **Fatia** | Privacidade por acervo (KBC-078) | "Onde processar" por etapa, com custo e tetos (KBC-079) | Provedor na nuvem com teste de WER em pt-BR (KBC-080); GPU alugada em lote (KBC-085) | No servidor, sem o áudio sair (KBC-081); GPU alugada em lote (KBC-085) | No servidor, impressões sem sair (KBC-082) | Sem o modelo local (KBC-083) | Computadores de outras pessoas autorizadas (KBC-084) | Fila justa e cotas (KBC-086); saúde, alertas e troca entre locais (KBC-087) |

| ID | Título | Fatia | Status | Depende de |
|---|---|---|---|---|
| [KBC-078](KBC-078-collection-audio-privacy-for-external-processing.md) | Privacidade do áudio por acervo: só sai da nossa infraestrutura quando o acervo permite, etapa por etapa | phase-3-server-processing | draft | KBC-037, KBC-048 |
| [KBC-079](KBC-079-where-to-process-setting-and-dispatcher.md) | "Onde processar" por etapa: ordem de locais, reserva automática, estimativa de custo e tetos (`media-processing-settings`) | phase-3-server-processing | draft | KBC-078, KBC-036, KBC-037, KBC-064 |
| [KBC-083](KBC-083-text-ai-steps-never-need-the-mac.md) | Faixas, títulos, nomes pelo contexto e assuntos nunca dependem do Mac | phase-3-server-processing | ready | KBC-067, KBC-069 |
| [KBC-080](KBC-080-cloud-transcription-as-primary.md) | Transcrever sem o Mac: provedor na nuvem com teste de qualidade em pt-BR | phase-3-server-processing | draft | KBC-079, KBC-037, KBC-040 |
| [KBC-081](KBC-081-speaker-diarization-on-the-server.md) | Separar as vozes sem o Mac: diarização no servidor, sem o áudio sair | phase-3-server-processing | draft | KBC-079, KBC-064 |
| [KBC-082](KBC-082-voice-recognition-on-the-server.md) | Reconhecer quem fala sem o Mac: perfis de voz no servidor, impressões que nunca saem | phase-3-server-processing | draft | KBC-071, KBC-081 |
| [KBC-084](KBC-084-workers-for-other-authorised-people.md) | Outras pessoas autorizadas pareiam o próprio computador (macOS, Windows, Linux) (`media-worker-pair`) | phase-3-server-processing | draft | KBC-079, KBC-036, KBC-064 |
| [KBC-085](KBC-085-on-demand-gpu-for-bulk-processing.md) | GPU alugada sob demanda (Modal) para transcrever e separar vozes em lote | phase-3-server-processing | draft | KBC-079, KBC-078, KBC-080, KBC-081 |
| [KBC-086](KBC-086-fair-queue-and-processing-quotas.md) | Fila justa e cotas: vez por pessoa, prioridade, tetos por pessoa e por acervo | phase-3-server-processing | draft | KBC-079 |
| [KBC-087](KBC-087-processing-health-and-failover.md) | Saúde do processamento, alertas por e-mail e troca entre locais | phase-3-server-processing | draft | KBC-079 |

Os `draft` passam a `ready` quando o dono responder às decisões abertas da ADR 0031 (privacidade, consentimento, provedores, tetos, quem configura e quem pareia) e as telas novas ("Processamento", "Saúde do processamento", privacidade na edição do acervo) forem especificadas com o `product-designer`. O KBC-083 já está pronto: só garante que nada de texto exige o modelo local.

## Definição de pronto (global)

- Gates verdes: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm format:check` (cobertura ≥ 80% em linhas por projeto).
- E2E Playwright do fluxo tocado (API real com vault de fixture, LLM stub).
- Telas validadas em 1440 px e 390 px contra `docs/design/screens.md`; WCAG 2.2 AA (axe sem violações sérias).
- Textos de UI em pt-BR externalizados; nenhum termo interno do kb na tela.
- A API nunca escreve no vault; nenhum segredo em log ou resposta.
- **Toda funcionalidade nova tem permissão própria** (regra do dono, 2026-10-28): é liberada por pessoa (ou por grupo, com os perfis de convite e a aplicação em lote em "Pessoas e permissões"), nunca liga para todos sozinha; masters têm todas; o item diz qual permissão cria e a tela de pessoas a mostra.

### Barra de qualidade da fase 2 (vale para KBC-034 a KBC-041, além da definição global)

Pedido do dono (2026-10-28): código, infraestrutura e UI/UX de qualidade máxima; o player moderno, completo e sem bugs; testes criteriosos.

- **Cobertura:** ≥ 90% de linhas e de ramos no código novo de mídia (módulo `media` da API, `features/media` do web, worker), com limite por pasta na configuração do Vitest, para não esconder buraco na média do projeto.
- **Mutação:** Stryker nos núcleos de lógica pura (fila, leitura de Range, gerador de WebVTT, filtro de repetições, máquina de estados do player, mapa de atalhos), com nota ≥ 80%. Roda no item (não no CI) e o resultado entra no `qa.md`.
- **Propriedades:** fast-check onde a entrada é um espaço grande: cabeçalho Range, limites dos cues do WebVTT, filtro de repetições, formatação de tempo.
- **E2E de mídia de verdade:** áudios reais gerados por ffmpeg no setup do teste; as asserções conferem a reprodução (o `currentTime` anda, o pulo chega ao segundo certo), não só o DOM. Os specs de mídia rodam no **Google Chrome** (o Chromium do Playwright não decodifica AAC nem H.264) em 1440 px e 390 px e no **WebKit** (motor do Safari). Se o WebKit do Linux não tocar AAC no CI, ele roda no Mac antes da PR e o resultado entra no `qa.md`.
- **Estabilidade:** nenhuma espera fixa (`waitForTimeout`), só por condição; os specs de mídia passam 3 vezes seguidas (`--repeat-each=3`) antes da PR; nenhum teste desligado ou asserção afrouxada.
- **UI:** cada estado das telas T14 e T15 capturado nos três temas e nas duas larguras e conferido contra `docs/design/screens.md` na validação local; o review de toda PR com tela inclui o do `product-designer`; axe sem violações sérias ou críticas nos três temas.
- **Infraestrutura:** contêiner novo com limite de CPU e memória, healthcheck, usuário sem root, sistema de arquivos só leitura onde der e logs sem segredo; migração e rollback testados no Mac (staging) antes da produção.
- **Aparelhos reais (antes da produção):** o dono confere no iPhone (Safari) e num Android (Chrome) a tela de bloqueio, os botões do fone, a reprodução em segundo plano e o retomar. A mídia só liga em produção (`KB_CHAT_MEDIA=on`) depois do KBC-041.

## Decisões de escopo

- 2026-10-24: o dono autorizou seguir sem perguntas até a primeira versão publicada; revisa depois. Os padrões do kickoff valem como decisões.
- 2026-10-24 (revisão do dono): a "Responder com IA" de uma chamada (ADR 0004) não atinge o objetivo. Entra o KBC-008 (agente de pesquisa conversacional, ADR 0006) antes do KBC-007, e a conversa multi-turno sai da release 2 para a release 1. O KBC-007 ganha "Configurações" sempre acessível e a assinatura do Claude rodando o mesmo agente via MCP.
- 2026-10-24 (pedido do dono, "manter 100% do histórico"): o histórico sai do `localStorage` (50 conversas) e passa a ser guardado sem limite pela API local, com as conversas de busca e de pesquisa com IA. Emendas no KBC-005 (BR-1, AC-3, AC-4) e no KBC-008 (FR-1: rota `POST /api/v1/topics/:topic/research`, sem `mode`).
- 2026-10-24 (teste do dono, "achei um pouco demorado na resposta"): entra o KBC-011. O Sonnet passa a ser o modelo padrão da assinatura do Claude (configurável), a pesquisa ganha os perfis Rápido e Profundo e a resposta aparece assim que começa (ADR 0009).
- 2026-10-24: o dono tornou requisito o login com conta Google e o acesso a funcionalidades e acervos por permissão (KBC-010, ADR 0008). Entra antes do KBC-009 e substitui o "usuário único local" da ADR 0005.
- 2026-10-24 (pedido do dono): a produção vai para uma VM Always Free da OCI (KBC-012, ADR 0010). Só produção fica hospedada; o Mac do dono é o staging. Tudo pronto para rodar; a conta OCI, o domínio e os logins são do dono.
- 2026-10-25: o dono pediu que ninguém entre sem aprovação, com cadastro sem Google e entrada por código (KBC-014, ADR 0011). O SMS sai desligado até o dono escolher um provedor (nenhum é gratuito no Brasil).
- 2026-10-25: o dono quer a produção 100% gratuita e não vai comprar domínio. Os e-mails saem pelo SMTP do Gmail com senha de app (KBC-015, ADR 0012) e o site roda num subdomínio do DuckDNS; o Resend fica como alternativa para quando houver domínio.
- 2026-10-25: o dono deu ao produto o nome **Nova Alexandria** (KBC-016). Muda todo texto que a pessoa vê (site, e-mails, docs para o usuário); repositório, pacotes, variáveis e identificadores internos continuam `kb-chat`.
- 2026-10-25: o dono quer a pesquisa com IA "sem limitações" e espelhada no Claude (Grep, Read, compactação, sub-agentes). Entra o KBC-017 (ferramentas, filtros, paginação, perfil Exaustivo, ADR 0013) e, em seguida, o KBC-018 (sub-agentes); divisão confirmada pelo dono.
- 2026-10-26: o dono exige separar com clareza a obra de José Laércio do Egito (Mestre Laércio) dos livros de outros autores. O vault marca cada fonte com `author_group`; entra o KBC-020 (ADR 0015) na busca, nas fontes e na pesquisa com IA.
- 2026-10-26: o dono pediu que o convite de um master envie e-mail ao convidado, com status na lista e reenvio limitado (KBC-026). Antes, o convite só liberava o acesso.
- 2026-10-26: o dono decidiu que "nada deve ser configurado por nós via código; tudo pela UI do usuário", com custo muito baixo e transparente e poucos convidados. Entram o KBC-022 (plano da casa e política de acesso à IA por pessoa, ADR 0016), o KBC-023 (cada pessoa traz a própria IA, com guia na tela) e o KBC-024 (a assinatura do Claude do dono cedida por pessoa). No mesmo dia: o master escolhe, por pessoa, qual IA da aplicação a atende (plano da casa, assinatura do Claude, nenhuma) e pode conceder a uma, várias ou todas; a IA própria da pessoa vence, salvo se o master marcar "Usar sempre a IA da aplicação".
- 2026-10-27 (pedido do dono): "quando eu escreva uma pergunta e ela inicie a busca, aquela conversa já apareça no histórico". Entra o KBC-029: a pergunta é gravada no envio, o turno da pesquisa com IA roda no servidor até o fim mesmo se a página recarregar ou fechar (só "Parar" para) e o histórico mostra "pesquisando…", "interrompida" ou "falhou".
- 2026-10-27: em produção, um modelo gratuito no Exaustivo leu 38 de 2.555 documentos e escreveu uma cobertura falsa. O dono decidiu que, no Exaustivo, o aplicativo garante a varredura para todo provedor e mede a cobertura (KBC-030, ADR 0021); os sub-pesquisadores do KBC-018 saem do Exaustivo.
- 2026-10-27: o dono pediu uma página de tutorial com imagens, aberta sem login (KBC-032), com todas as funcionalidades; as capturas são geradas por script contra o servidor E2E.
- 2026-10-27 (relato do dono em produção): o "Acervo padrão" do convite parecia quebrado com nenhum acervo marcado. Entra o KBC-033: dica sob o campo, pré-seleção do único acervo marcado e aviso quando o padrão é limpo.
- 2026-10-27 (pedido do dono): fase 2, acervo de áudio e vídeo. Volume ainda desconhecido (planejado com 500 h e 2.000 h), maioria áudio de palestras, compartilhamento só entre usuários do app, custo conforme a proposta. Da Paneas, só conhecimento (sem código, servidores ou contas da empresa).
- 2026-10-28 (piloto e decisões do dono, plano v3): transcrever no Mac do dono, com o Groq de reserva (ADR 0023); gravações ruidosas pesquisáveis com aviso de baixa confiança; teto mensal de gasto da mídia de US$ 10; originais não guardados por padrão (só os insubstituíveis, em arquivo frio, depois); ordem das fases piloto → A → B → C → D → E. Transcrições indexadas fora do vault (ADR 0024). Fase A = KBC-034 a KBC-040, na ordem da tabela acima.
- 2026-10-28 (pedido do dono, "tudo de extrema qualidade; o player precisa ser muito bom, sem bug e com UI/UX moderna; testes criteriosos"): entram as telas T14 e T15 em `docs/design/screens.md`, a barra de qualidade da fase 2 acima e o KBC-041 (player completo), logo depois do KBC-034. O KBC-034 troca o player nativo pelo player próprio com os controles básicos e ganha "Remover" para masters; a velocidade sai do KBC-038 para o KBC-041. Fase A = KBC-034, KBC-041, KBC-036, KBC-038, KBC-039, KBC-040, KBC-035 e KBC-037.
- 2026-10-28 (regra do dono: "essa feature, assim como todas as outras que iremos desenvolver, devem ser liberadas por usuário (ou grupo de usuários)"): o KBC-034 ganha a permissão `media` ("Ouvir mídia"), além de `media-upload` ("Enviar áudios"); a regra entra na definição de pronto. Grupos de verdade (mudar o grupo muda todos os membros) viram o KBC-047, a decidir.
- 2026-10-28 (decisão do dono, "vamos implementar todos os recursos"; "esse player servirá também para os vídeos"): entram na fase A os marcadores com nota (KBC-042), os pulos configuráveis (KBC-043), encurtar silêncios por mapa calculado no worker (KBC-044), o destaque palavra a palavra (KBC-045) e o timer para dormir (KBC-046). O player é próprio e em camadas que servem áudio e vídeo (ADR 0025); o KBC-035 só acrescenta a visão de vídeo. Ordem da fase A: KBC-034, KBC-041, KBC-043, KBC-046, KBC-042, KBC-044, KBC-036, KBC-038, KBC-045, KBC-039, KBC-040, KBC-035, KBC-037. Marcadores são privados de cada pessoa até a fase D (compartilhamento).
- 2026-10-29 (pedido do dono, prioridade): criar acervos e sub-acervos pela tela, com permissão própria que pode ser dada a quem envia conteúdo (KBC-048), e informar o autor de cada conteúdo, com autores por acervo (KBC-049). Entram logo depois do KBC-042, antes do restante da fase A. Na mesma data o dono pôs a transcrição logo depois do KBC-048 e pediu editar as informações de um áudio (KBC-050), que entra junto dos acervos; a ordem da fase A passa a ser: KBC-042, KBC-048, KBC-050, KBC-036, KBC-038, KBC-039, KBC-049, KBC-044, KBC-045, KBC-040, KBC-035, KBC-037. Ainda em 2026-10-29 o dono pediu a mídia integrada à busca com o alcance escolhido (textos, áudios, vídeos) e as referências de mídia abrindo o player no ponto: entra no KBC-039, que passa a vir logo depois do KBC-038. Os acervos `udv` ("UDV") e `udv/palavra-do-mestre` ("Palavra do Mestre") foram criados à mão no vault nesse dia.
- 2026-10-29 (pedido do dono: "no caso dos audios e videos, deveremos ter uma interface como uma biblioteca de audio e video (vamos usar como modelo o spotfy) para navegarmos apenas naquela midia, poder criar playlists, salvar como favorito, salvar pra ouvir offline (pegue as features que temos no spotfy para que tenhamos tambem em nosso player), no caso teremos até mais coisas que o spotfy pois teremos a legenda em tempo real"; "isso deve valer para audio e video"): benchmark em [`docs/research/2026-10-29-media-library-benchmark.md`](../research/2026-10-29-media-library-benchmark.md) (o que fica, o que se adapta e o que sai do Spotify: recomendações, social, anúncios e Jam saem). Entram os KBC-051 a KBC-059 (Biblioteca, Favoritas, fila, playlists, pastas e fixar, offline, offline de listas, compartilhar playlists, página do autor), telas T16 a T19 e a ADR [0026](../adr/0026-offline-media-downloads.md) (proposta) para o offline. Cada item cria a própria permissão e vale para áudio e vídeo. A ordem na fila de execução fica para o dono decidir; os itens entram no fim da tabela.
- 2026-11-03 (pedido do dono): o master pode usar o app como qualquer outra pessoa, para ver o que ela vê, ajustar as configurações dela e reproduzir os bugs que ela relata (KBC-060, ADR 0027, que altera a 0008); entra como o próximo item, logo depois do KBC-042.
- 2026-11-03 (pedido do dono: "o app vai precisar ter a feature de receber um audio e fazer a edição dele: identificar as perguntas e respostas e divir em faixas (a pergunta junto com a resposta é uma faixa), identificando o melhor titulo para a faixa. Com base no conhecimento adquirido no sistema, e identificação das vozes, ao editar já identificar quem está falando / respondendo a pergunta. Isso tudo ao final deve passar pelo processo de classificação do acervo e links com os assuntos relacionados, para facilitar as buscas"): entram os KBC-063 a KBC-071 e a ADR [0029](../adr/0029-recording-edits-speakers-tracks-and-subjects.md) (proposta). No mesmo dia o dono pediu que a pesquisa venha primeiro ("busca em artigos, textos e em vídeos do youtube … uma pessoa que já tem experiência com isso é Fabio Akita"; "pesquisar no repositório público dele projetos que já façam isso"; "outros autores de vídeos no youtube … de forma prática, rápida e com o menor custo possível"): o KBC-063 abre a sequência e os demais dependem dele. Os itens vão para a coluna **Backlog** do quadro; a ordem na fila "A fazer" é do dono. Ordem sugerida entre eles: KBC-063, KBC-064, KBC-065, KBC-066, KBC-067, KBC-072, KBC-068, KBC-069, KBC-073, KBC-070, KBC-071. Decisões assumidas (o dono pode mudar): separar vozes de uma gravação sem guardar impressão de voz não é identificação biométrica; quem pergunta da plateia não é nomeado; trechos que não são pergunta e resposta viram faixas do tipo "Exposição"; a IA só propõe, uma pessoa publica. Ainda em 2026-11-03: o dono pediu UI/UX bem pensada, com as escolhas no envio (transcrição, quem fala, faixas) e um benchmark dos produtos que já fazem isso, colhendo o que funciona e o que não devemos reproduzir (entra o KBC-072 e a frente 6 do KBC-063), e o progresso da edição em detalhes, com as faixas já criadas e os nomes (KBC-072); o canal de Pedro Nauck (https://www.youtube.com/pedronauck) entrou nas referências do KBC-063. Respostas do dono às três decisões ("pode seguir com os padrões recomendados nas três decisões"): (1) perfis de voz só com consentimento específico de pessoas vivas, nunca da plateia, de autores falecidos só com autorização escrita de quem responde pela obra; (2) faixas ao lado da gravação completa; (3) modelo barato e pago pela IA da aplicação, no limite mensal da mídia de US$ 10, teto de US$ 0,25 por análise com a estimativa antes, e modelo local no Mac como padrão se a pesquisa achar um bom o bastante. Com isso a ADR 0029 foi aceita e os KBC-067 a KBC-072 passaram a `ready`. Ainda em 2026-11-03, o dono pediu a validação antes de aplicar ("o app deve mostrar o que a IA entendeu como faixas com a possibilidade de o user ouvir, e poder corrigir algo … uma barra onde ele pode arrastar o inicio e o fim da faixa") e que isso seja "um passo do input de audios": o envio passa a ser uma jornada guiada de 4 passos (enviar e escolher, processar, validar faixas, aprovar; KBC-072), o passo de validação é o KBC-066 (nada é cortado nem aplicado antes de "Aprovar faixas") e a ADR 0029 registra isso. Também em 2026-11-03 o dono pediu que as edições possam ser ajustadas depois de finalizadas ("alterar o nome da faixa, nome de quem fala, onde começa e termina a faixa e etc"): entra o KBC-073 com a análise de viabilidade; ficam editáveis título, descrição, quem fala, assuntos e início e fim (com recorte da gravação completa e remapeamento), apagar vira arquivar com restauração em 30 dias, e juntar e dividir fora da edição inteira ficam para depois; a ADR 0029 ganha as regras de id estável e de nunca apagar a gravação completa com faixas ativas.
- 2026-11-03 (pedido do dono: "vejo que estamos fazendo algumas features com análise diretamente pelo mac (por ser mais rápido) mas precisamos criar cards para que em um determinado momento possamos fazer tudo diretamente pelo app, sem depender do computador pessoal (isso poderá ser até um parâmetro de configuração, se for o caso), para que outras pessoas possam usar esses recursos / coloque isso como uma outra fase do projeto, para liberarmos em outra versão"): entra a **Fase 3 — processamento sem o Mac do dono** (fatia `phase-3-server-processing`, KBC-078 a KBC-087) e a ADR [0031](../adr/0031-processing-location-per-step.md) (proposta). Os itens vão para a coluna **Backlog** do quadro e saem numa versão posterior à fase 2; a ordem na fila "A fazer" é do dono. Ordem sugerida entre eles: KBC-078, KBC-079, KBC-083, KBC-080, KBC-081, KBC-086, KBC-087, KBC-082, KBC-084, KBC-085. A regra de hoje (o áudio não sai do Mac do dono nem do servidor para terceiros sem a marcação do dono) passa a ser uma marcação por acervo; impressões de voz nunca saem. Decisões abertas do dono, com o padrão recomendado: (1) o áudio pode sair da nossa infraestrutura só em acervos marcados por um master, etapa por etapa, padrão `Não`; (2) o master declara a base legal e quem envia vê o aviso; (3) Groq para transcrição, servidor para vozes e GPU alugada (Modal) só para lotes; (4) tetos: mídia US$ 10/mês, acervo US$ 5/mês, pessoa 5 h pagas/mês; (5) `media-processing-settings` só para masters e `media-worker-pair` dada por master a cada pessoa.
- "Publicação" da release 1 = merge em `develop` no GitHub privado `diogofonteles/kb-chat` e app rodando localmente (`pnpm dev`). A promoção para `main` é decisão do dono.
- 2026-11-03 (dono: "quero que você priorize a feature de envio de áudio e edição … coloque todas as tarefas relacionadas na frente"; "todo que for de vídeos será para uma versão posterior"; "crie os cards para tratar a parte de cada um nos vídeos posteriormente"): a cadeia do envio e da edição de áudio vai para o topo da fila (KBC-038, 064, 065, 044, 066, 067, 072, 051, 068, 069, 073, 039, 070, 071); os KBC-035, 039, 051 e 056 ficam só com áudio nesta versão, e as partes de vídeo viram os KBC-074 a KBC-077 (fatia `later-video`, coluna Backlog do quadro). O KBC-073 não espera o KBC-056: a troca da cópia offline vale quando o offline existir.
- 2026-11-05 (pedido do dono, prioridade: "cada transcrição de faixa deve virar um documento do acervo e consequentemente deve ser pesquisavel através de uma conversa"; complemento: "usar o kb para fazer o index e classificacao"): entra o KBC-098, dividido em KBC-099 (esqueleto), KBC-100 (sempre em dia) e KBC-101 (Exaustivo e "Veja também"), à frente dos demais. A ADR 0035 substitui o §4 da 0024: a faixa vai para o vault pelo transcritor do Mac, com `kb classify`, `kb link` e `kb index`; a API continua sem escrever no vault (Q7). A classificação do kb é automática por padrão; a confirmação humana fica como pergunta ao dono.
- 2026-11-06 (pedido do dono: "para cada acervo o usuario master deve poder cadastrar niveis de acesso … QS, CI, CDC, QM e QM+ (e com hierarquia …) … o usuario será obrigado a informar um nivel para o documento/audio que estiver inserindo … as pesquisas só poderao pesquisar em conteudos que estejam de acordo com o seu nivel"): entram os KBC-103 a KBC-111 e a ADR [0036](../adr/0036-access-levels-per-collection.md) (proposta): escalas, nível da pessoa e nível do item no estado do app (nunca no vault nem no frontmatter), uma visão filtrada por pessoa como único caminho até o conteúdo, filtro na consulta onde o índice é nosso (FTS5, catálogo) e no ponto de entrada dos acertos do QMD (que só filtra por coleção) com orçamento de candidatos adaptativo; auditoria append-only. Decisões assumidas com o padrão recomendado (o dono pode mudar antes do goal): (1) o conteúdo existente vai para o nível mais baixo quando a primeira escala é criada; (2) documento novo do kb fica "Sem nível", só para masters e quem tem `content-levels`, até ser classificado; (3) pessoa sem nível = o mais baixo; (4) quem envia não escolhe nível acima do seu; (5) respostas antigas da IA mantêm o texto e escondem as fontes que a pessoa não vê mais; (6) sub-acervo usa a escala do pai; (7) membros só veem nomes de níveis até o seu, ao enviar, e nenhum selo; (8) faixa herda o nível da gravação e pode ter um mais alto; (9) ao apagar um nível, conteúdo sobe e pessoas descem; (10) `content-levels` classifica documentos até o próprio nível; (11) nenhum nível no frontmatter. Regra para o que ainda não existe: playlists, compartilhamento, Favoritas, fila e offline (KBC-052 a KBC-058) escondem e não contam itens acima do nível de quem vê, e a licença offline ganha o motivo `level` (ADR 0026); os documentos de faixa (KBC-099 a KBC-101) passam pela regra de nível pela checagem do `media.db` (ADR 0035 §5).
- 2026-11-07 (respostas do dono, conversa: "aprovo todos, com exceção dos que citei acima"): (1) o BUG-2 do QA do KBC-097 vira o KBC-112: a análise de faixas pela IA fica limitada ao valor aceito, e uma janela perguntada de novo conta para o limite. (2) Níveis de acesso (KBC-103 a KBC-111, ADR 0036, agora aceita): todas as decisões assumidas ficam como estão. (3) Faixas como documentos (KBC-098 a KBC-101, ADR 0035, agora aceita): ficam os padrões (classificação sem confirmação, `media-research` não liga sozinha, player pausado em −2 s, gravação sem faixas vira um documento, baixa confiança pesquisável e marcada, sincronização a cada 30 min), menos um: **as faixas entram na lista de documentos da busca (T2), nas facetas e nas contagens** ("cada faixa transcrita é um «documento» do acervo"), com ♪, abrindo o T22, sem repetir "Na fala"; vai para o KBC-101, que muda de título e escopo (emenda na ADR 0035 e nas telas T2 e T22). (4) KBC-092: ficam os padrões; o clique na palavra continua reservado ao KBC-093, que vai levar o áudio à palavra e abrir a correção ao mesmo tempo. As respostas do KBC-093 (no ramo dele) entram com o item: "trocar todas as ocorrências" entra no escopo, a palavra corrigida vira sugestão para a lista de termos e o clique leva o áudio à palavra. Prioridade sem mudança.
- 2026-11-09 (pedido do dono, urgente: "isso de criar a pasta no vault deveria ser automatico … o app deveria identificar quais as transcricoes que ainda nao viraram doc e o usuario poder acionar isso … ligar o transcritor em background, mostrando no app esse status"): entra o KBC-114. Substitui o KBC-100 AC-12 (acervo sem pasta não publica): a autorização é implícita e o transcritor do Mac cria a pasta com `kb topic new`. Emendas nas ADRs 0035 e 0023.
- 2026-11-12 (KBC-111, ADR 0036 §12): regra para o que ainda não foi construído com os níveis. Favoritas, fila, playlists, pastas, offline, listas offline e compartilhamento (KBC-052 a KBC-058) leem a biblioteca pela visão da pessoa (`LevelView`/`seesMedia`), nunca por `listLibrary`/`listMedia` direto (o teste de fronteira recusa); uma faixa ou gravação que a pessoa deixa de ver some da lista sem dizer o título nem contar, e o offline revoga com o motivo `level` (ADR 0026, emenda da 0036); as rotas novas entram sozinhas na suíte de vazamento, e uma que não devolva conteúdo a ninguém precisa de exceção com motivo.
- 2026-11-25 (pedido do dono, prioridade: "preciso que todo o mecanismo atual de criar acervo e adicionar documentos (texto, áudio, pesquisa na web em vídeos e etc) esteja totalmente pronto no app"): entram KBC-184 a KBC-186 e o ADR 0041. No mesmo dia: pesquisa sem limite de fontes, que não repete e descarta o que não tem a ver; pasta inteira; estimativa antes de incluir; painel de andamento.
