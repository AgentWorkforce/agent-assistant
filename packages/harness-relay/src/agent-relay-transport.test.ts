import type { AgentRelayExecutionEvent } from '@agent-assistant/harness/agent-relay';
import type * as RelaySdk from '@agent-relay/sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createAgentRelayTransport } from './agent-relay-transport.js';

type RawEvent = { type: string; [key: string]: unknown };

/** In-memory stand-in for the server side of the SDK's messaging client. */
const server = vi.hoisted(() => ({
  agents: new Map<string, string>(),
  channels: new Set<string>(),
  members: [] as string[],
  sent: [] as Array<Record<string, unknown>>,
  handlers: new Set<(event: RawEvent) => void>(),
  relayOptions: [] as Array<Record<string, unknown>>,
  disconnects: 0,
  failJoin: false,
  failRelease: false,
}));

// The real AgentRelay runs over fake messaging, so registration, event names
// and envelopes come from the SDK.
vi.mock('@agent-relay/sdk', async (importOriginal) => {
  const sdk = await importOriginal<typeof RelaySdk>();
  const fail = (code: string) => Object.assign(new Error(code), { code });

  const agentMessaging = (token: string) => ({
    agents: {
      me: async () => {
        const name = [...server.agents].find(([, value]) => value === token)?.[0];
        if (!name) throw fail('agent_token_invalid');
        return { id: `id-${name}`, name };
      },
    },
    channels: {
      create: async ({ name }: { name: string }) => {
        if (server.channels.has(name)) throw fail('name_conflict');
        server.channels.add(name);
      },
      join: async (name: string) => {
        if (server.failJoin) throw fail('join_failed');
        server.members.push(name);
      },
    },
    messages: {
      direct: async (input: Record<string, unknown>) => {
        server.sent.push({ kind: 'direct', ...input });
        return { messageId: 'msg-direct' };
      },
      send: async (input: Record<string, unknown>) => {
        server.sent.push({ kind: 'channel', ...input });
        return { messageId: 'msg-channel' };
      },
    },
    events: {
      connect: () => {},
      disconnect: async () => {
        server.disconnects += 1;
      },
      on: (_type: string, handler: (event: RawEvent) => void) => {
        server.handlers.add(handler);
        return () => server.handlers.delete(handler);
      },
    },
  });

  const workspaceMessaging = {
    agents: {
      register: async ({ name }: { name: string }) => {
        if (server.agents.has(name)) throw fail('name_conflict');
        server.agents.set(name, `token-${name}`);
        return { id: `id-${name}`, name, token: `token-${name}` };
      },
      release: async ({ name, deleteAgent }: { name: string; deleteAgent?: boolean }) => {
        if (server.failRelease) throw fail('transport_error');
        if (deleteAgent) server.agents.delete(name);
        return {};
      },
    },
    events: { connect: () => {}, disconnect: async () => {}, on: () => () => {} },
  };

  return {
    ...sdk,
    AgentRelay: class extends sdk.AgentRelay {
      constructor(options: RelaySdk.AgentRelayOptions) {
        super({
          ...options,
          messaging: workspaceMessaging as unknown as RelaySdk.RelayMessaging,
          createAgentMessaging: (token) =>
            agentMessaging(token) as unknown as RelaySdk.RelayMessaging,
        });
        server.relayOptions.push({ ...options });
      }
    },
  };
});

function emit(event: RawEvent): void {
  for (const handler of [...server.handlers]) handler(event);
}

function message(from: string, text: string, id = 'msg-1') {
  return { id, messageId: id, text, from: { name: from } };
}

const options = { workspaceKey: 'rk_test', name: 'worker' };

describe('AgentRelayTransport', () => {
  beforeEach(() => {
    server.agents.clear();
    server.channels.clear();
    server.members.length = 0;
    server.sent.length = 0;
    server.handlers.clear();
    server.relayOptions.length = 0;
    server.disconnects = 0;
    server.failJoin = false;
    server.failRelease = false;
  });

  it('registers its name once and passes the workspace options to the SDK', async () => {
    const transport = createAgentRelayTransport({ ...options, baseUrl: 'http://relay.test' });

    await Promise.all([transport.start(), transport.start()]);

    expect([...server.agents.keys()]).toEqual(['worker']);
    expect(server.relayOptions).toHaveLength(1);
    expect(server.relayOptions[0]).toMatchObject({
      workspaceKey: 'rk_test',
      baseUrl: 'http://relay.test',
    });
  });

  it('delivers direct, channel and thread messages to listeners added before start', async () => {
    const transport = createAgentRelayTransport(options);
    const events: AgentRelayExecutionEvent[] = [];
    transport.onEvent((event) => events.push(event));
    await transport.start();

    emit({ type: 'dmReceived', conversationId: 'dm_1', message: message('boss', 'direct', 'm1') });
    emit({ type: 'messageCreated', channel: 'work', message: message('boss', 'channel', 'm2') });
    emit({
      type: 'threadReply',
      channel: 'work',
      parentId: 'm2',
      message: message('boss', 'reply', 'm3'),
    });

    expect(events).toEqual([
      { id: 'm1', from: 'boss', to: 'worker', text: 'direct' },
      { id: 'm2', from: 'boss', to: '#work', text: 'channel' },
      { id: 'm3', from: 'boss', to: '#work', text: 'reply' },
    ]);
  });

  it('does not report its own messages', async () => {
    const transport = createAgentRelayTransport(options);
    const listener = vi.fn();
    transport.onEvent(listener);
    await transport.start();

    emit({ type: 'messageCreated', channel: 'work', message: message('worker', 'mine') });

    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps delivering when one listener throws, and stops after unsubscribe', async () => {
    const onError = vi.fn();
    const transport = createAgentRelayTransport({ ...options, onError });
    const listener = vi.fn();
    transport.onEvent(() => {
      throw new Error('listener bug');
    });
    const unsubscribe = transport.onEvent(listener);
    await transport.start();

    emit({ type: 'dmReceived', conversationId: 'dm_1', message: message('boss', 'one', 'm1') });
    unsubscribe();
    emit({ type: 'dmReceived', conversationId: 'dm_1', message: message('boss', 'two', 'm2') });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'listener bug' }));
  });

  it('sends direct messages to names and channel messages to #channels', async () => {
    const transport = createAgentRelayTransport(options);
    await transport.start();

    await expect(
      transport.sendMessage({ to: 'boss', text: 'hi', metadata: { turnId: 't1' } }),
    ).resolves.toEqual({ id: 'msg-direct' });
    await expect(transport.sendMessage({ to: '#work', text: 'hi all' })).resolves.toEqual({
      id: 'msg-channel',
    });

    expect(server.sent).toMatchObject([
      { kind: 'direct', to: 'boss', text: 'hi', metadata: { turnId: 't1' } },
      { kind: 'channel', channel: 'work', text: 'hi all' },
    ]);
  });

  it('rejects sends before start', async () => {
    await expect(
      createAgentRelayTransport(options).sendMessage({ to: 'boss', text: 'hi' }),
    ).rejects.toThrow('not started');
  });

  it('joins its channels, creating the missing ones', async () => {
    server.channels.add('existing');
    const transport = createAgentRelayTransport({ ...options, channels: ['existing', '#new'] });

    await transport.start();

    expect(server.members).toEqual(['existing', 'new']);
    expect(server.channels.has('new')).toBe(true);
  });

  it('frees its name on shutdown and can start again', async () => {
    const transport = createAgentRelayTransport(options);
    await transport.start();

    // The restart must wait for the name to be released.
    await Promise.all([transport.shutdown(), transport.start()]);
    expect(server.disconnects).toBe(1);
    expect(server.agents.has('worker')).toBe(true);

    await transport.shutdown();
    expect(server.agents.has('worker')).toBe(false);
  });

  it('reports a failed release and retries it before registering again', async () => {
    const onError = vi.fn();
    const transport = createAgentRelayTransport({ ...options, onError });
    await transport.start();
    server.failRelease = true;

    await transport.shutdown();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'transport_error' }));
    expect(server.agents.has('worker')).toBe(true);

    server.failRelease = false;
    await transport.start();
    await transport.shutdown();
    expect(server.agents.has('worker')).toBe(false);
  });

  it('frees its name when start fails after registering', async () => {
    server.failJoin = true;
    const transport = createAgentRelayTransport({ ...options, channels: ['work'] });

    await expect(transport.start()).rejects.toThrow('join_failed');

    expect(server.agents.has('worker')).toBe(false);
  });

  it('explains how to resolve a name that is already registered', async () => {
    server.agents.set('worker', 'token-of-someone-else');

    await expect(createAgentRelayTransport(options).start()).rejects.toThrow(/agentToken/);
    expect(server.agents.get('worker')).toBe('token-of-someone-else');
  });

  it('reconnects with a token and leaves that agent registered', async () => {
    server.agents.set('worker', 'saved-token');
    const transport = createAgentRelayTransport({ ...options, agentToken: 'saved-token' });

    await transport.start();
    await transport.shutdown();

    expect(server.disconnects).toBe(1);
    expect(server.agents.has('worker')).toBe(true);
  });

  it('refuses a token that belongs to another name', async () => {
    server.agents.set('someone-else', 'their-token');
    const transport = createAgentRelayTransport({ ...options, agentToken: 'their-token' });

    await expect(transport.start()).rejects.toThrow('"someone-else"');
    expect(server.agents.has('someone-else')).toBe(true);
  });
});
