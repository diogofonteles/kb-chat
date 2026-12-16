import { bootstrapApplication } from '@angular/platform-browser';
import { App } from './app/app.js';
import { appConfig } from './app/app.config.js';

bootstrapApplication(App, appConfig).catch((err: unknown) =>
  console.error(err),
);

// KBC-208 FR-1: the shell kept for the installed app with no network (public/sw.js).
if ('serviceWorker' in navigator)
  navigator.serviceWorker.register('/sw.js').catch((err: unknown) => {
    console.warn('service worker not registered', err);
  });
