import { REALTIME_PUBLISHER } from '@visomi-stack/backend-shared';
import { expect, it, vi } from 'vitest';

import { config, current, session, storage, user } from '../../../tests/support/auth-state';
import { authService } from '../../../tests/support/injection';

import { Sessions } from './service';

it('publishes only for sessions that were revoked, even if delivery fails', async () => {
  const other = { sid: 'synthetic-other-session' };
  const state = storage([[user], [session], [session, other], []]);
  const notifySession = vi.fn().mockRejectedValue(new Error('synthetic_delivery_failure'));
  const sessions = authService(Sessions, state.db, config, [
    { provide: REALTIME_PUBLISHER, useValue: { notifySession } },
  ]);

  await expect(sessions.closeSessions(session.sid, current)).resolves.toBe(false);

  expect(notifySession).toHaveBeenCalledExactlyOnceWith(other.sid);
});

it('lists the client platform and defaults sessions with older or invalid data to web', async () => {
  const state = storage([
    [
      { ...session, sess: { platform: 'linux', passport: { user: current } } },
      { ...session, sid: 'older-session', sess: {} },
      { ...session, sid: 'invalid-platform', sess: { platform: 'unknown', passport: {} } },
    ],
  ]);
  const sessions = authService(Sessions, state.db, config);

  await expect(sessions.listSessions(session.sid, current)).resolves.toEqual([
    expect.objectContaining({ current: true, method: current.method, platform: 'linux' }),
    expect.objectContaining({ current: false, method: undefined, platform: 'web' }),
    expect.objectContaining({ current: false, method: undefined, platform: 'web' }),
  ]);
});
