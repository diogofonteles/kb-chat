import { inject } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { Router, type CanMatchFn, type Routes } from '@angular/router';
import { SessionStore } from '@core/auth/session-store.js';
import { filter, map, take } from 'rxjs';

/** Study mode lives in "Pesquisa com IA" (KBC-200 D2): without it the address is not there. */
export const canStudy: CanMatchFn = () => {
  const session = inject(SessionStore);
  const router = inject(Router);
  return toObservable(session.state).pipe(
    filter((state) => state.kind !== 'loading'),
    take(1),
    map(() => (session.can('research') ? true : router.parseUrl('/'))),
  );
};

/** /acervos/:slug/estudar (KBC-200) and /estudar, the course grid (KBC-207), in the chat page's layout. */
export const STUDY_ROUTES: Routes = [
  {
    path: 'acervos/:slug/estudar',
    canMatch: [canStudy],
    title: $localize`:@@route.studyTitle:Estudar — Nova Alexandria`,
    loadComponent: () => import('./study-page.js').then((m) => m.StudyPage),
  },
  {
    path: 'estudar',
    canMatch: [canStudy],
    title: $localize`:@@route.courseTitle:Meu curso — Nova Alexandria`,
    loadComponent: () => import('./course-page.js').then((m) => m.CoursePage),
  },
];
