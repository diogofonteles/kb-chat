import {
  studyDiagnosticAnswerSchema,
  studyDiagnosticSchema,
  studyProgressAdjustSchema,
  studyProgressSchema,
} from '@kb-chat/contracts';
import { levelViewOf } from '../access-levels/index.js';
import {
  STUDY_ACCESS,
  keyOf,
  topicParams,
  type Typed,
  type Wiring,
} from './study-http.js';

/** Mastery and progress (KBC-205): the panel, a state by hand, the initial diagnostic. */
export function registerProgress(typed: Typed, wiring: Wiring): void {
  registerPanel(typed, wiring);
  registerAdjust(typed, wiring);
  registerDiagnostic(typed, wiring);
  registerAnswer(typed, wiring);
}

function registerPanel(typed: Typed, wiring: Wiring): void {
  typed.get(
    '/api/v1/topics/:topic/study/progress',
    {
      config: { access: STUDY_ACCESS },
      schema: {
        params: topicParams,
        response: { 200: studyProgressSchema },
      },
    },
    (request) => {
      const { topic } = request.params;
      wiring.refuseWhenHidden(request, topic);
      return wiring.service.mastery.progress(
        keyOf(request, topic),
        levelViewOf(request, topic),
      );
    },
  );
}

function registerAdjust(typed: Typed, wiring: Wiring): void {
  typed.post(
    '/api/v1/topics/:topic/study/progress',
    {
      config: { access: wiring.aiConfig.access },
      schema: {
        params: topicParams,
        body: studyProgressAdjustSchema,
        response: { 200: studyProgressSchema },
      },
    },
    (request) => {
      const { topic } = request.params;
      wiring.refuseWhenHidden(request, topic);
      return wiring.service.mastery.adjust(
        keyOf(request, topic),
        request.body,
        levelViewOf(request, topic),
      );
    },
  );
}

function registerDiagnostic(typed: Typed, wiring: Wiring): void {
  const { service, aiConfig, turnOf } = wiring;
  typed.post(
    '/api/v1/topics/:topic/study/diagnostic',
    {
      config: aiConfig,
      schema: {
        params: topicParams,
        response: { 200: studyDiagnosticSchema },
      },
    },
    (request, reply) => {
      const { topic } = request.params;
      const turn = turnOf(request, reply, topic);
      return service.mastery.diagnose(keyOf(request, topic), turn);
    },
  );
}

function registerAnswer(typed: Typed, wiring: Wiring): void {
  const { service, aiConfig, turnOf } = wiring;
  typed.post(
    '/api/v1/topics/:topic/study/diagnostic/answers',
    {
      config: aiConfig,
      schema: {
        params: topicParams,
        body: studyDiagnosticAnswerSchema,
        response: { 200: studyDiagnosticSchema },
      },
    },
    (request, reply) => {
      const { topic } = request.params;
      const turn = turnOf(request, reply, topic);
      return service.mastery.answer(
        keyOf(request, topic),
        request.body.answer,
        turn,
      );
    },
  );
}
