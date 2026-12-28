import { webcrypto } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createConnectivityLayer } from './index.js';
import { randomUUID as browserRandomUUID } from './random-uuid.browser.js';

const UUID_V4 = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('random ids', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('emits signals without globalThis.crypto (Node 18)', async () => {
    vi.stubGlobal('crypto', undefined);
    const signal = createConnectivityLayer().emit({
      threadId: 'thread-1',
      source: 'specialist:reviewer',
      audience: 'coordinator',
      messageClass: 'confidence',
      signalClass: 'confidence.high',
      priority: 'normal',
      confidence: 0.9,
      summary: 'Ready for synthesis',
    });
    expect(signal.id).toMatch(/^sig_/);
    expect(signal.id).toMatch(UUID_V4);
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
