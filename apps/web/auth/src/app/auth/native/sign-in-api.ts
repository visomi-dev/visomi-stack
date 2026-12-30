import { Service, inject } from '@angular/core';

import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';

export type NativeSignInRequest = { app: string; redirect: string; challenge: string; state: string };

@Service({ autoProvided: false })
export class NativeSignInApi {
  private readonly http = inject(AuthHttp);

  validate(input: NativeSignInRequest): Promise<{ name: string }> {
    return this.http.request('POST', '/native/validate', input);
  }

  authorize(input: NativeSignInRequest): Promise<{ url: string }> {
    return this.http.request('POST', '/native/authorize', input);
  }
}
