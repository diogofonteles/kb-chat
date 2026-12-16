import { HttpErrorResponse } from '@angular/common/http';
import { apiErrorSchema, type ApiErrorCode } from '@kb-chat/contracts';

/** Client-side failure kinds next to the API's own codes. */
export type UiErrorCode = ApiErrorCode | 'OFFLINE';

/** Text responses (the streamed answer) carry the error envelope as a JSON string. */
function parseBody(body: unknown): unknown {
  if (typeof body !== 'string') return body;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

/**
 * Who hears of a failure read as INTERNAL ("Algo deu errado do nosso lado"): a reply outside
 * the contract may mean this tab runs an app older than the server (KBC-123 AC-4).
 */
let internalErrorListener: ((err: unknown) => void) | null = null;

/** Listens to INTERNAL failures (one listener, the app's version check); returns the stop. */
export function listenToInternalErrors(
  listener: (err: unknown) => void,
): () => void {
  internalErrorListener = listener;
  return () => {
    if (internalErrorListener === listener) internalErrorListener = null;
  };
}

/**
 * Tells the listener later, never inside the caller: this runs in `computed()` too, and a
 * reactive read must not start a request or write a signal.
 */
function internal(err: unknown): 'INTERNAL' {
  queueMicrotask(() => internalErrorListener?.(err));
  return 'INTERNAL';
}

/** Reads the contract's error envelope; a network failure (status 0) or a gateway error is OFFLINE. */
export function toUiErrorCode(err: unknown): UiErrorCode {
  // rxResource wraps non-Error failures (HttpErrorResponse is one) and keeps the original as `cause`.
  if (
    !(err instanceof HttpErrorResponse) &&
    err instanceof Error &&
    err.cause instanceof HttpErrorResponse
  ) {
    return toUiErrorCode(err.cause);
  }
  if (!(err instanceof HttpErrorResponse)) return internal(err);
  if (err.status === 0 || err.status === 502 || err.status === 504)
    return 'OFFLINE';
  const parsed = apiErrorSchema.safeParse(parseBody(err.error));
  return parsed.success ? parsed.data.error.code : internal(err);
}

/** The field a 400 names (`details.field` of the API's error envelope), if any. */
export function refusedFieldOf(err: unknown): string | null {
  if (!(err instanceof HttpErrorResponse) || err.status !== 400) return null;
  const parsed = apiErrorSchema.safeParse(parseBody(err.error));
  const details = parsed.success ? parsed.data.error.details : null;
  return typeof details === 'object' &&
    details !== null &&
    'field' in details &&
    typeof details.field === 'string'
    ? details.field
    : null;
}

/** The field a refusal names, whatever its status (a level refused with 403, KBC-106). */
export function fieldOf(err: unknown): string | null {
  const details = errorDetailsOf(err);
  return typeof details === 'object' &&
    details !== null &&
    'field' in details &&
    typeof details.field === 'string'
    ? details.field
    : null;
}

/** The `details` of the API's error envelope, null when the error has none. */
export function errorDetailsOf(err: unknown): unknown {
  if (!(err instanceof HttpErrorResponse)) return null;
  const parsed = apiErrorSchema.safeParse(parseBody(err.error));
  return parsed.success ? (parsed.data.error.details ?? null) : null;
}

const MESSAGES: Record<UiErrorCode, () => string> = {
  OFFLINE: () =>
    $localize`:@@error.offline:Não consegui falar com o servidor. Verifique sua internet e tente de novo.`,
  SEARCH_UNAVAILABLE: () =>
    $localize`:@@error.searchUnavailable:A busca está indisponível agora. Tente de novo em instantes.`,
  INDEX_MISSING: () =>
    $localize`:@@error.indexMissing:Este acervo ainda não tem índice de busca. Rode kb index no terminal.`,
  TOPIC_NOT_FOUND: () =>
    $localize`:@@error.topicNotFound:Este acervo não existe mais no vault.`,
  DOCUMENT_NOT_FOUND: () =>
    $localize`:@@error.documentNotFound:Este documento não está mais no acervo (foi removido ou movido para a quarentena).`,
  VALIDATION_FAILED: () =>
    $localize`:@@error.validation:A pergunta não pôde ser enviada. Revise o texto e tente de novo.`,
  LLM_NOT_CONFIGURED: () =>
    $localize`:@@error.llmNotConfigured:Nenhum provedor de IA está configurado. Escolha um em ⚙ Configurações.`,
  LLM_INSUFFICIENT_CREDIT: () =>
    $localize`:@@error.llmCredit:Os créditos da OpenRouter acabaram. Adicione em openrouter.ai/settings/credits.`,
  DAILY_CAP_REACHED: () =>
    $localize`:@@error.dailyCap:Limite de gasto com IA de hoje atingido. Ele volta a zero à meia-noite; o valor se ajusta em ⚙ Configurações.`,
  NOT_FOUND: () =>
    $localize`:@@error.notFound:Este endereço não existe no servidor.`,
  ANSWER_IN_PROGRESS: () =>
    $localize`:@@error.answerInProgress:Esta resposta ainda está sendo escrita.`,
  RATE_LIMITED: () =>
    $localize`:@@error.rateLimited:Muitos pedidos em pouco tempo. Espere um instante e tente de novo.`,
  FORBIDDEN_HOST: () =>
    $localize`:@@error.forbiddenHost:Acesso recusado pelo servidor.`,
  UNAUTHENTICATED: () =>
    $localize`:@@error.unauthenticated:Sua sessão terminou. Entre de novo.`,
  FORBIDDEN: () =>
    $localize`:@@error.forbidden:Você não tem permissão para isto. Peça a um master.`,
  NOT_INVITED: () =>
    $localize`:@@error.notInvited:Seu acesso ainda não foi liberado; peça a um master.`,
  CSRF_REJECTED: () =>
    $localize`:@@error.csrf:O pedido foi recusado por segurança. Recarregue a página e tente de novo.`,
  LAST_MASTER: () =>
    $localize`:@@error.lastMaster:Deve restar ao menos um master.`,
  OWNER_PROTECTED: () =>
    $localize`:@@error.ownerProtected:A conta do dono não pode ser rebaixada nem removida.`,
  ALREADY_INVITED: () =>
    $localize`:@@error.alreadyInvited:Este e-mail já foi convidado.`,
  AUTH_UNAVAILABLE: () =>
    $localize`:@@error.authUnavailable:Não consegui confirmar o login com o Google agora. Tente de novo em instantes.`,
  INVALID_CODE: () =>
    $localize`:@@error.invalidCode:Esse código não confere ou já venceu. Confira os 6 dígitos ou peça um novo.`,
  REQUEST_EXPIRED: () =>
    $localize`:@@error.requestExpired:Esta tela ficou aberta tempo demais. Entre com o Google de novo para pedir acesso.`,
  ALREADY_REQUESTED: () =>
    $localize`:@@error.alreadyRequested:Sua solicitação está em análise.`,
  REQUEST_COOLDOWN: () =>
    $localize`:@@error.requestCooldown:Sua solicitação foi recusada há pouco. Tente de novo amanhã.`,
  HOUSE_QUOTA_EXHAUSTED: () =>
    $localize`:@@error.houseQuota:Suas pesquisas com IA de hoje acabaram. Volte amanhã ou conecte a sua própria IA.`,
  AI_CAPACITY_EXHAUSTED: () =>
    $localize`:@@error.aiCapacity:A IA gratuita da aplicação está sem capacidade agora. Tente mais tarde ou conecte a sua própria IA.`,
  PROVIDER_UNAVAILABLE: () =>
    $localize`:@@error.providerUnavailable:O OpenRouter não respondeu agora. Tente de novo em instantes.`,
  MEDIA_NOT_FOUND: () =>
    $localize`:@@error.mediaNotFound:Esta mídia não está mais no acervo ou você não tem acesso a ela.`,
  MEDIA_NOT_READY: () =>
    $localize`:@@error.mediaNotReady:Esta mídia ainda não está pronta para tocar.`,
  PAYLOAD_TOO_LARGE: () =>
    $localize`:@@error.payloadTooLarge:O arquivo é maior do que o permitido.`,
  MEDIA_CONFLICT: () =>
    $localize`:@@error.mediaConflict:Esta mídia mudou enquanto você agia. Atualize a lista e tente de novo.`,
  DOCUMENT_REMOVED: () =>
    $localize`:@@error.documentRemoved:Um master tirou este documento do acervo. Peça a um master para trazê-lo de volta.`,
  DOCUMENT_DUPLICATE: () =>
    $localize`:@@error.documentDuplicate:O mesmo documento já está no acervo, ou a caminho dele. Este pode ficar de fora.`,
  MEDIA_DUPLICATE: () =>
    $localize`:@@error.mediaDuplicate:Este arquivo já está no acervo.`,
  STORAGE_FULL: () =>
    $localize`:@@error.storageFull:Não há espaço para guardar o arquivo agora. Fale com o dono.`,
  MEDIA_QUOTA_EXCEEDED: () =>
    $localize`:@@error.mediaQuota:Este envio passa da sua cota. Fale com um master para aumentar.`,
  MEDIA_UPLOAD_EXPIRED: () =>
    $localize`:@@error.mediaUploadExpired:Este envio expirou. Envie de novo.`,
  UNSUPPORTED_MEDIA_TYPE: () =>
    $localize`:@@error.unsupportedMediaType:O envio veio num formato que a API não lê. Recarregue a página e tente de novo.`,
  BOOKMARK_LIMIT: () =>
    $localize`:@@error.bookmarkLimit:Você chegou ao limite de 1.000 marcadores nesta mídia. Apague algum para marcar outro.`,
  VIEW_CHANGED: () =>
    $localize`:@@error.viewChanged:Esta aba estava em outra visão. Recarregando…`,
  STUDY_PATH_CYCLE: () =>
    $localize`:@@error.studyPathCycle:Essa dependência fecharia um ciclo no percurso.`,
  STUDY_INTERLEAVING_UNAVAILABLE: () =>
    $localize`:@@error.studyInterleaving:A lista intercalada aparece depois que você estudar dois assuntos relacionados.`,
  STUDY_LESSON_FULL: () =>
    $localize`:@@error.studyLessonFull:Esta aula já tem todas as atividades que cabem nela.`,
  NOT_WHILE_ACTING: () =>
    $localize`:@@error.notWhileActing:Isto só a própria pessoa pode fazer.`,
  TOPIC_EXISTS: () =>
    $localize`:@@error.topicExists:Já existe um acervo com esse nome.`,
  CONSENT_REQUIRED: () =>
    $localize`:@@error.consentRequired:Registre o consentimento antes de cadastrar o perfil de voz.`,
  VOICE_LIST_LOST: () =>
    $localize`:@@error.voiceListLost:A lista de revogações se perdeu. Nenhum perfil pode ser calculado até o dono conferir (runbook, seção 11).`,
  VOICE_LIST_EXPOSED: () =>
    $localize`:@@error.voiceListExposed:A lista de revogações pode ter sido alterada. Nenhum perfil pode ser calculado até o dono conferir (runbook, seção 11).`,
  VOICE_LIST_NOT_WRITTEN: () =>
    $localize`:@@error.voiceListNotWritten:O consentimento foi revogado e o perfil foi apagado, mas a lista de revogações não foi gravada. Veja "Perfis de voz".`,
  MEDIA_SPEND_CAP: () =>
    $localize`:@@error.mediaSpendCap:O limite de gasto da mídia foi atingido; a análise não rodou.`,
  STUDY_DIAGNOSTIC_NO_PATH: () =>
    $localize`:@@error.studyDiagnosticNoPath:Monte o percurso antes do diagnóstico: as perguntas saem dos assuntos dele.`,
  STUDY_DIAGNOSTIC_MOVED: () =>
    $localize`:@@error.studyDiagnosticMoved:O diagnóstico avançou em outra aba. Mostramos a pergunta em que ele está.`,
  STUDY_COURSE_UNREADABLE: () =>
    $localize`:@@error.studyCourseUnreadable:Não consegui ler disciplinas neste arquivo. Ele pode ser uma imagem digitalizada ou não ser uma matriz curricular; você pode digitar a grade.`,
  STUDY_DEADLINE_PAST: () =>
    $localize`:@@error.studyDeadlinePast:A data da prova ou da entrega já passou. Escolha hoje ou um dia depois.`,
  STUDY_NO_VOICE: () =>
    $localize`:@@error.studyNoVoice:A IA que você usa não tem voz. Para ouvir a aula, escolha OpenAI ou Gemini em ⚙ Configurações. Nada foi cobrado.`,
  STUDY_SYNC_OTHER_PERSON: () =>
    $localize`:@@error.studySyncOtherPerson:Estas respostas são de outra pessoa. Elas esperam até essa pessoa entrar de novo neste aparelho.`,
  STUDY_TUTOR_CHANGED: () =>
    $localize`:@@error.studyTutorChanged:A conversa com o tutor mudou em outra aba. Recarregamos para você continuar de onde ela está.`,
  EDIT_STALE: () =>
    $localize`:@@error.editStale:Outra pessoa mudou esta edição; recarregue para ver.`,
  EDIT_VERSION_REQUIRED: () =>
    $localize`:@@error.editVersionRequired:Recarregue a página para continuar esta edição.`,
  PLAN_REFUSED: () =>
    $localize`:@@error.planRefused:Uma das opções escolhidas não está disponível. Confira as opções e tente de novo.`,
  TRACKS_INVALID: () =>
    $localize`:@@error.tracksInvalid:Há faixas com problema. Corrija e tente de novo.`,
  CORRECTION_CONFLICT: () =>
    $localize`:@@error.correctionConflict:Esta palavra mudou enquanto você corrigia. Confira o texto.`,
  TRANSCRIPT_CHANGED: () =>
    $localize`:@@error.transcriptChanged:A transcrição foi refeita. Confira a palavra no texto novo.`,
  CORRECTION_INVALID: () =>
    $localize`:@@error.correctionInvalid:Use até 80 caracteres, numa linha só.`,
  GROQ_UNAVAILABLE: () =>
    $localize`:@@error.groqUnavailable:O Groq não está ligado ou está sem chave. Veja "Groq de reserva" nas Configurações.`,
  TERMS_OVER_LIMIT: () =>
    $localize`:@@error.termsOverLimit:A lista passou do limite do transcritor. Remova alguns termos.`,
  LEVEL_CODE_TAKEN: () =>
    $localize`:@@error.levelCodeTaken:Já existe um nível com esse código.`,
  LEVELS_PENDING: () =>
    $localize`:@@error.levelsPending:Este acervo tem níveis de acesso: isto ainda não está disponível para você nele.`,
  LEVEL_REQUIRED: () => $localize`:@@error.levelRequired:Escolha o nível.`,
  LEVEL_ABOVE_YOURS: () =>
    $localize`:@@error.levelAboveYours:Este nível está acima do seu. Escolha o seu ou um abaixo.`,
  LEVEL_BELOW_RECORDING: () =>
    $localize`:@@error.levelBelowRecording:A faixa não pode ficar abaixo do nível da gravação.`,
  EDIT_ABOVE_YOUR_LEVEL: () =>
    $localize`:@@error.editAboveYourLevel:Esta gravação tem faixas acima do seu nível. Só quem tem todos os níveis dela pode editá-la.`,
  LEVELS_CHANGED: () =>
    $localize`:@@error.levelsChanged:A escala mudou. Confira de novo.`,
  WEB_SEARCH_NOT_CONNECTED: () =>
    $localize`:@@error.webSearchNotConnected:A pesquisa na web não está ligada.`,
  WEB_SEARCH_KEY_REJECTED: () =>
    $localize`:@@error.webSearchKeyRejected:O Firecrawl não aceitou esta chave. Nada foi salvo.`,
  WEB_SEARCH_NO_CREDITS: () =>
    $localize`:@@error.webSearchNoCredits:Os créditos da pesquisa na web acabaram.`,
  WEB_SEARCH_UNAVAILABLE: () =>
    $localize`:@@error.webSearchUnavailable:Não consegui falar com o Firecrawl. Tente de novo em instantes.`,
  INTERNAL: () =>
    $localize`:@@error.internal:Algo deu errado do nosso lado. Tente de novo.`,
};

export const errorMessage = (code: UiErrorCode): string => MESSAGES[code]();
