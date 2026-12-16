import { DatePipe } from '@angular/common';
import { httpResource } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  studyCourseSchema,
  type StudyCourse,
  type StudyCourseInput,
  type StudyDiscipline,
} from '@kb-chat/contracts';
import { COURSE_URL } from '@core/api/study-course-api.js';
import { UiBanner, UiButton, UiPill } from '@ui/index.js';
import { CourseEditor } from './course-editor.js';
import { CourseImport, type CourseProposed } from './course-import.js';
import { CoursePlan } from './course-plan.js';
import {
  COURSE_LABELS,
  DEADLINE_LABELS,
  STATUS_LABELS,
} from './course-text.js';

type Mode = 'view' | 'import' | 'edit';

/**
 * "Meu curso" (KBC-207): the person's grid by semester, reading it from a curriculum PDF or
 * typing it, and "Estudar agora" across every goal.
 */
@Component({
  selector: 'app-course-page',
  imports: [
    DatePipe,
    RouterLink,
    UiBanner,
    UiButton,
    UiPill,
    CourseEditor,
    CourseImport,
    CoursePlan,
  ],
  templateUrl: './course-page.html',
  styleUrl: './course-page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CoursePage {
  protected readonly loaded = httpResource(() => COURSE_URL, {
    parse: (body) => studyCourseSchema.parse(body),
  });
  /** What the last save answered, ahead of a read in flight. */
  private readonly savedNow = signal<StudyCourse | null>(null);
  protected readonly state = computed(
    () =>
      this.savedNow() ?? (this.loaded.hasValue() ? this.loaded.value() : null),
  );
  protected readonly mode = signal<Mode>('view');
  /** The grid the editor starts from. */
  protected readonly draft = signal<StudyCourseInput | null>(null);
  protected readonly focus = signal<string | null>(null);
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly deadlineLabels = DEADLINE_LABELS;
  protected readonly labels = COURSE_LABELS;

  /** The grid by semester, in order. */
  protected readonly semesters = computed(() => {
    const disciplines = this.state()?.course?.disciplines ?? [];
    const numbers = [...new Set(disciplines.map((one) => one.semester))].sort(
      (a, b) => a - b,
    );
    return numbers.map((semester) => ({
      semester,
      disciplines: disciplines.filter((one) => one.semester === semester),
    }));
  });

  protected nameOf(key: string): string {
    return (
      this.state()?.course?.disciplines.find((one) => one.key === key)?.name ??
      key
    );
  }

  protected tone(one: StudyDiscipline): 'ok' | 'info' | 'muted' {
    return one.status === 'done'
      ? 'ok'
      : one.status === 'current'
        ? 'info'
        : 'muted';
  }

  protected startImport(): void {
    this.mode.set('import');
  }

  protected typeGrid(semester: number): void {
    this.draft.set({ name: '', semester, disciplines: [], blocks: [] });
    this.focus.set(null);
    this.mode.set('edit');
  }

  protected review(proposed: CourseProposed): void {
    const kept = this.state()?.course;
    this.draft.set({
      name: kept?.name ?? '',
      semester: proposed.semester,
      disciplines: [...proposed.disciplines],
      blocks: kept?.blocks ?? [],
    });
    this.focus.set(null);
    this.mode.set('edit');
  }

  /** Edits the saved grid; `focus` opens one discipline ("Revisar esta disciplina", BR-2). */
  protected edit(focus: string | null = null): void {
    const course = this.state()?.course;
    if (!course) return;
    this.draft.set({
      name: course.name,
      semester: course.semester,
      blocks: course.blocks,
      disciplines: course.disciplines.map((one) => ({
        key: one.key,
        name: one.name,
        semester: one.semester,
        status: one.status,
        requires: one.requires,
        topic: one.topic,
        weight: one.weight,
        deadlines: one.deadlines,
      })),
    });
    this.focus.set(focus);
    this.mode.set('edit');
  }

  protected saved(course: StudyCourse): void {
    this.savedNow.set(course);
    this.mode.set('view');
  }
}
