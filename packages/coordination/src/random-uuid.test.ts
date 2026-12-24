import { webcrypto } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createConnectivityLayer } from '@agent-assistant/connectivity';

import { createCoordinator, createSpecialistRegistry } from './index.js';
import { randomUUID as browserRandomUUID } from './random-uuid.browser.js';

const UUID_V4 = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('random ids', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('executes plans without globalThis.crypto (Node 18)', async () => {
    vi.stubGlobal('crypto', undefined);
    const registry = createSpecialistRegistry();
    registry.register({
      name: 'researcher',
      description: 'researcher specialist',
      capabilities: ['researcher'],
      handler: {
        execute: async () => ({ specialistName: 'researcher', output: 'done', status: 'complete' }),
      },
    });
    const turn = await createCoordinator({
      registry,
      connectivity: createConnectivityLayer(),
      synthesis: { strategy: 'concatenate' },
    }).execute({
      intent: 'answer',
      steps: [{ specialistName: 'researcher', instruction: 'find facts' }],
    });
    expect(turn.turnId).toMatch(/^coord_/);
    expect(turn.turnId).toMatch(UUID_V4);
  });

  it('browser build falls back to getRandomValues outside secure contexts', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => webcrypto.getRandomValues(bytes),
    });
    const ids = new Set(Array.from({ length: 100 }, () => browserRandomUUID()));
    expect(ids.size).toBe(100);
    for (const id of ids) expect(id).toMatch(UUID_V4);
  });

  it('browser build uses crypto.randomUUID when present', () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'native-uuid' });
    expect(browserRandomUUID()).toBe('native-uuid');
  });
});
