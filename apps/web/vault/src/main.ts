import '@visomi-stack/web-angular/app/strict-csp';

import { bootstrapApplication } from '@angular/platform-browser';

import { config } from './app/app.config.browser';

import { App } from '@visomi-stack/web-angular/app/app';

void bootstrapApplication(App, config);
