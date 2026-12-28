import { HttpError } from '@visomi-stack/web-backend-shared';
import { inject } from '@visomi-stack/backend-shared';
import type { Request, Response } from 'express';

import { requirePrincipal } from '../shared/http';
import { SessionResponses } from '../sessions/response';
import { SecurityNotifications } from '../shared/notifications';

import { Google } from './service';
import { googleDestination, googleReply } from './redirect';
import type { CompleteGoogleInput, StartGoogleInput, UnlinkGoogleInput, VerifyGoogleEmailInput } from './contract';

export class GoogleController {
  private readonly google = inject(Google);
  private readonly notifications = inject(SecurityNotifications);
  private readonly responses = inject(SessionResponses);

  async startGoogle(request: Request, response: Response, input: StartGoogleInput) {
    const { intent, locale, returnTo, signUp } = input.body;

    if (this.google.usesRedirect) {
      const destination = googleDestination(locale ?? 'en', returnTo ?? null, signUp);
      const authorization = await this.google.startRedirect(request.sessionID, intent, destination, request.user);

      response.status(201).json(authorization);

      return;
    }

    if (locale !== undefined || returnTo !== undefined || signUp !== undefined) {
      throw new HttpError(400, 'request_invalid');
    }

    const pending = await this.google.start(request.sessionID, intent, request.user);

    response.status(201).json(pending);
  }

  async callback(request: Request, response: Response): Promise<void> {
    if (request.method !== 'GET') {
      response.sendStatus(404);

      return;
    }

    const queryStart = request.originalUrl.indexOf('?');
    const query = new URLSearchParams(queryStart === -1 ? '' : request.originalUrl.slice(queryStart + 1));
    const result = await this.google.callback(request.sessionID, googleReply(query), request.user);
    let { location } = result;

    if (result.user) {
      try {
        await this.responses.establish(request, result.user);
      } catch {
        location = result.failureLocation;
      }
    }

    response.redirect(303, location);
  }

  async pending(request: Request, response: Response): Promise<void> {
    const pending = await this.google.pending(request.sessionID);

    response.json(pending);
  }

  async completeGoogle(request: Request, response: Response, input: CompleteGoogleInput) {
    if (this.google.usesRedirect) {
      throw new HttpError(404, 'not_found');
    }

    const completed = await this.google.complete(
      request.sessionID,
      input.body.flowId,
      input.body.idToken,
      request.user,
    );

    if (completed.pending) {
      response.status(202).json(completed.pending);
    } else {
      await this.responses.send(request, response, completed.user);
    }
  }

  async verifyGoogleEmail(request: Request, response: Response, input: VerifyGoogleEmailInput) {
    const user = await this.google.emailComplete(request.sessionID, input.body.flowId, input.body.code, request.user);

    await this.responses.send(request, response, user);
  }

  async unlinkGoogle(request: Request, response: Response, input: UnlinkGoogleInput) {
    const user = requirePrincipal(request);
    const updated = await this.google.unlink(request.sessionID, user, input.params.id);
    const notificationSent = await this.notifications.notify(user.email, 'google_unlinked');

    await this.responses.send(request, response, updated, { notificationSent });
  }
}
