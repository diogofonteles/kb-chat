import { openStudyStore } from '../src/adapters/sqlite/sqlite-study-store.js';

/** study.db in memory, as the app opens it (KBC-200, ADR 0043). */
export const memoryStudyStore = () => openStudyStore(':memory:');
