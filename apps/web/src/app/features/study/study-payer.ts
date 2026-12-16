import { computed, inject, type Signal } from '@angular/core';
import { SpendStore } from '@core/spend/spend-store.js';
import { SettingsStore } from '@features/settings/settings-store.js';

/**
 * Who pays for a study turn and how much is left today (KBC-200 BR-4), said before the
 * person starts one: a lesson, a path. Call in an injection context.
 */
export function studyPayer(): Signal<string> {
  const settings = inject(SettingsStore);
  const spend = inject(SpendStore);
  return computed(() => {
    const status = settings.aiStatus.hasValue()
      ? settings.aiStatus.value()
      : null;
    if (status?.source === 'app' && status.remainingToday !== null)
      return $localize`:@@study.payApp:Usa a IA da aplicação, gratuita: conta como 1 das ${status.remainingToday}:left: pesquisas que restam hoje.`;
    if (status?.source === 'app')
      return $localize`:@@study.payAppFree:Usa a IA da aplicação, sem custo para você.`;
    if (status?.source === 'own' && status.free)
      return $localize`:@@study.payOwnFree:Usa a sua IA, num modelo gratuito.`;
    if (!spend.configured())
      return $localize`:@@study.payNone:Nenhuma IA está configurada. Escolha uma em ⚙ Configurações.`;
    const today = spend.label();
    return today
      ? $localize`:@@study.payOwn:Usa a sua IA, como uma pesquisa rápida. Gasto com IA hoje: ${today}:spent: (o teto do dia).`
      : $localize`:@@study.payOwnPlain:Usa a sua IA, como uma pesquisa rápida, dentro do teto do dia.`;
  });
}
