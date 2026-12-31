import { describe, expect, it } from 'vitest';
import { createTurnContextAssembler } from '@agent-assistant/turn-context';
import { createConnectivityLayer } from '@agent-assistant/connectivity';

import { runByohLocalProof } from './byoh-local-proof.js';
import type {
  ProofRelayTransport,
  RelayChannelMessage,
  RelaySubscription,
} from './byoh-local-proof.js';
import { createRelayValidationHandler } from './validation-specialist.js';
import type { ExecutionAdapter, ExecutionRequest, ExecutionResult } from '../types.js';

function createAdapter(resultFactory?: (request: ExecutionRequest) => ExecutionResult): ExecutionAdapter {
  return {
    backendId: 'claude-code',
    describeCapabilities() {
      return {
        toolUse: 'native-iterative',
        structuredToolCalls: true,
        continuationSupport: 'none',
        approvalInterrupts: 'none',
        traceDepth: 'minimal',
        attachments: false,
        maxContextStrategy: 'large',
      };
    },
    negotiate(request) {
      if (request.requirements?.attachments === 'required') {
        return {
          supported: false,
          degraded: false,
          reasons: [
            {
              code: 'attachments_unsupported',
              message: 'Attachments are not supported in the local proof slice.',
              severity: 'blocking',
            },
          ],
          effectiveCapabilities: this.describeCapabilities(),
        };
      }

      if (request.requirements?.approvalInterrupts === 'preferred') {
        return {
          supported: true,
          degraded: true,
          reasons: [
            {
              code: 'approval_interrupt_unsupported',
              message: 'Approval interrupts are not available in this proof slice.',
              severity: 'warning',
            },
          ],
          effectiveCapabilities: this.describeCapabilities(),
        };
      }

      return {
        supported: true,
        degraded: false,
        reasons: [],
        effectiveCapabilities: this.describeCapabilities(),
      };
    },
    async execute(request) {
      return (
        resultFactory?.(request) ?? {
          backendId: 'claude-code',
          status: 'completed',
          output: {
            text: `Handled: ${request.message.text}`,
          },
          trace: {
            summary: {
              startedAt: '2026-04-15T12:00:00.000Z',
              completedAt: '2026-04-15T12:00:01.000Z',
              stepCount: 1,
              toolCallCount: request.tools?.length ?? 0,
              degraded: false,
            },
          },
        }
      );
    },
  };
}

function createInMemoryRelayTransport(options?: {
  dropValidationVerdict?: boolean;
  dropExecutionResult?: boolean;
  failPublishForType?: string;
}): ProofRelayTransport & {
  published: RelayChannelMessage[];
  registeredAgents: string[];
} {
  const subscribers = new Map<
    string,
    Array<{
      agentId: string;
      filter?: (message: RelayChannelMessage) => boolean;
      queued: RelayChannelMessage[];
      waiters: Array<{
        resolve: (message: RelayChannelMessage) => void;
        reject: (error: Error) => void;
        timer?: ReturnType<typeof setTimeout>;
      }>;
      active: boolean;
    }>
  >();
  const published: RelayChannelMessage[] = [];
  const registeredAgents: string[] = [];
  let nextEventId = 1;

  const deliver = (message: RelayChannelMessage) => {
    for (const subscriber of subscribers.get(message.channel) ?? []) {
      if (!subscriber.active) {
        continue;
      }
      if (subscriber.filter && !subscriber.filter(message)) {
        continue;
      }

      const waiter = subscriber.waiters.shift();
      if (waiter) {
        if (waiter.timer) {
          clearTimeout(waiter.timer);
        }
        waiter.resolve(message);
      } else {
        subscriber.queued.push(message);
      }
    }
  };

  return {
    published,
    registeredAgents,
    async registerAgent(input) {
      registeredAgents.push(input.agentId);
      if (!subscribers.has(input.channel)) {
        subscribers.set(input.channel, []);
      }
    },
    async publish(input) {
      const message: RelayChannelMessage = {
        eventId: `evt-${nextEventId++}`,
        from: input.from ?? 'unknown',
        channel: input.channel,
        threadId: input.threadId,
        text: input.text,
        receivedAt: new Date(nextEventId * 1000).toISOString(),
      };
      published.push(message);

      const parsed = JSON.parse(message.text) as { type?: string };
      if (options?.failPublishForType === parsed.type) {
        throw new Error(`Failed to publish Relay message of type "${parsed.type}".`);
      }
      if (options?.dropExecutionResult && parsed.type === 'execution-result') {
        return { eventId: message.eventId, targets: [input.channel] };
      }
      if (!(options?.dropValidationVerdict && parsed.type === 'validation-verdict')) {
        deliver(message);
      }

      return { eventId: message.eventId, targets: [input.channel] };
    },
    subscribe(input): RelaySubscription {
      const subscriber = {
        agentId: input.agentId,
        filter: input.filter,
        queued: [] as RelayChannelMessage[],
        waiters: [] as Array<{
          resolve: (message: RelayChannelMessage) => void;
          reject: (error: Error) => void;
          timer?: ReturnType<typeof setTimeout>;
        }>,
        active: true,
      };
      subscribers.set(input.channel, [...(subscribers.get(input.channel) ?? []), subscriber]);

      return {
        waitForMessage(timeoutMs = 30_000) {
          const next = subscriber.queued.shift();
          if (next) {
            return Promise.resolve(next);
          }

          return new Promise<RelayChannelMessage>((resolve, reject) => {
            const waiter = { resolve, reject } as {
              resolve: (message: RelayChannelMessage) => void;
              reject: (error: Error) => void;
              timer?: ReturnType<typeof setTimeout>;
            };
            waiter.timer = setTimeout(() => {
              const index = subscriber.waiters.indexOf(waiter);
              if (index >= 0) {
                subscriber.waiters.splice(index, 1);
              }
              reject(
                new Error(
                  `Timed out waiting for Relay message on channel "${input.channel}" for "${subscriber.agentId}".`,
                ),
              );
            }, timeoutMs);
            subscriber.waiters.push(waiter);
          });
        },
        unsubscribe() {
          subscriber.active = false;
          for (const waiter of subscriber.waiters.splice(0)) {
            if (waiter.timer) {
              clearTimeout(waiter.timer);
            }
            waiter.reject(new Error(`Relay subscription for "${subscriber.agentId}" was closed.`));
          }
        },
      };
    },
  };
}

describe('runByohLocalProof', () => {
  const scenarios = [
    {
      name: 'completed-no-tools',
      scenario: { type: 'completed-no-tools', message: 'Validate the proof slice.' } as const,
      expectedValidationStatus: 'completed',
      expectedSignalClasses: ['confidence.high', 'handoff.ready'],
    },
    {
      name: 'completed-with-tools',
      scenario: {
        type: 'completed-with-tools',
        message: 'Validate the proof slice.',
        tools: [{ name: 'relay_lookup', description: 'Lookup relay evidence' }],
      } as const,
      expectedValidationStatus: 'completed',
      expectedSignalClasses: ['confidence.high', 'handoff.ready'],
    },
    {
      name: 'negotiation-rejected',
      scenario: {
        type: 'negotiation-rejected',
        message: 'Attempt attachment-heavy request.',
        requirements: { attachments: 'required' },
      } as const,
      expectedValidationStatus: 'unsupported',
      expectedSignalClasses: ['confidence.low', 'handoff.ready'],
    },
    {
      name: 'negotiation-degraded',
      scenario: {
        type: 'negotiation-degraded',
        message: 'Attempt approval-aware request.',
        requirements: { approvalInterrupts: 'preferred' },
      } as const,
      expectedValidationStatus: 'completed',
      expectedSignalClasses: ['escalation.uncertainty', 'handoff.ready'],
    },
  ];

  for (const testCase of scenarios) {
    it(`routes ${testCase.name} through a Relay-native round trip`, async () => {
      const relay = createInMemoryRelayTransport();

      const result = await runByohLocalProof(
        {
          assembler: createTurnContextAssembler(),
          adapter: createAdapter(),
          relay,
          relayConfig: {
            channelId: 'byoh-local-proof',
          },
          timeoutMs: 50,
        },
        testCase.scenario,
      );

      expect(result.executionResult.status).toBe(
        testCase.name === 'negotiation-rejected' ? 'unsupported' : 'completed',
      );
      expect(result.validationVerdict.validatedStatus).toBe(testCase.expectedValidationStatus);
      expect(result.identityPreserved).toBe(true);
      expect(result.relayCoordinated).toBe(true);
      expect(result.relayRoundTrip.resultPublished).toBe(true);
      expect(result.relayRoundTrip.verdictReceived).toBe(true);
      expect(relay.registeredAgents).toEqual(['orchestrator', 'validation-specialist']);
      expect(relay.published).toHaveLength(2);
      expect(JSON.parse(relay.published[0]!.text).type).toBe('execution-result');
      expect(JSON.parse(relay.published[1]!.text).type).toBe('validation-verdict');
      expect(result.signals.map((signal) => signal.signalClass)).toEqual(testCase.expectedSignalClasses);
    });
  }

  it('fails when Relay drops the specialist verdict, proving Relay is structurally required', async () => {
    const relay = createInMemoryRelayTransport({ dropValidationVerdict: true });

    await expect(
      runByohLocalProof(
        {
          assembler: createTurnContextAssembler(),
          adapter: createAdapter(),
          relay,
          relayConfig: {
            channelId: 'byoh-local-proof',
          },
          timeoutMs: 20,
        },
        {
          type: 'completed-with-tools',
          message: 'Validate the proof slice.',
          tools: [{ name: 'relay_lookup', description: 'Lookup relay evidence' }],
        },
      ),
    ).rejects.toThrow('Timed out waiting for Relay message');

    expect(relay.published).toHaveLength(2);
    expect(JSON.parse(relay.published[0]!.text).type).toBe('execution-result');
    expect(JSON.parse(relay.published[1]!.text).type).toBe('validation-verdict');
  });

  it('waits for the specialist to join before publishing the result', async () => {
    const relay = createInMemoryRelayTransport();
    let specialistJoined = false;
    const { registerAgent, publish } = relay;
    relay.registerAgent = async (input) => {
      await registerAgent(input);
      if (input.agentId === 'validation-specialist') {
        await new Promise((resolve) => setTimeout(resolve, 10));
        specialistJoined = true;
      }
    };
    relay.publish = async (input) => {
      expect(specialistJoined).toBe(true);
      return publish(input);
    };

    const result = await runByohLocalProof(
      {
        assembler: createTurnContextAssembler(),
        adapter: createAdapter(),
        relay,
        relayConfig: { channelId: 'byoh-local-proof' },
        timeoutMs: 1_000,
      },
      { type: 'completed-no-tools', message: 'Validate the proof slice.' },
    );

    expect(result.relayCoordinated).toBe(true);
  });

  it('surfaces specialist timeout failures instead of masking them behind orchestrator timeout', async () => {
    const relay = createInMemoryRelayTransport({ dropExecutionResult: true });

    await expect(
      runByohLocalProof(
        {
          assembler: createTurnContextAssembler(),
          adapter: createAdapter(),
          relay,
          relayConfig: {
            channelId: 'byoh-local-proof',
          },
          timeoutMs: 20,
        },
        {
          type: 'completed-no-tools',
          message: 'Validate the proof slice.',
        },
      ),
    ).rejects.toThrow('for "validation-specialist"');

    expect(relay.published).toHaveLength(1);
    expect(JSON.parse(relay.published[0]!.text).type).toBe('execution-result');
  });

  it('surfaces specialist publish failures to the orchestrator', async () => {
    const relay = createInMemoryRelayTransport({ failPublishForType: 'validation-verdict' });

    await expect(
      runByohLocalProof(
        {
          assembler: createTurnContextAssembler(),
          adapter: createAdapter(),
          relay,
          relayConfig: {
            channelId: 'byoh-local-proof',
          },
          timeoutMs: 20,
        },
        {
          type: 'completed-with-tools',
          message: 'Validate the proof slice.',
          tools: [{ name: 'relay_lookup', description: 'Lookup relay evidence' }],
        },
      ),
    ).rejects.toThrow('Failed to publish Relay message of type "validation-verdict".');
  });

  it('keeps concurrent proof runs thread-isolated on a shared channel', async () => {
    const relay = createInMemoryRelayTransport();

    const [completedResult, degradedResult] = await Promise.all([
      runByohLocalProof(
        {
          assembler: createTurnContextAssembler(),
          adapter: createAdapter(),
          relay,
          relayConfig: {
            channelId: 'shared-proof-channel',
          },
          timeoutMs: 50,
        },
        {
          type: 'completed-no-tools',
          message: 'Validate the proof slice.',
        },
      ),
      runByohLocalProof(
        {
          assembler: createTurnContextAssembler(),
          adapter: createAdapter(),
          relay,
          relayConfig: {
            channelId: 'shared-proof-channel',
          },
          timeoutMs: 50,
        },
        {
          type: 'negotiation-rejected',
          message: 'Attempt attachment-heavy request.',
          requirements: { attachments: 'required' },
        },
      ),
    ]);

    expect(completedResult.request.threadId).toBe('thread-completed-no-tools');
    expect(completedResult.validationVerdict.validatedStatus).toBe('completed');
    expect(degradedResult.request.threadId).toBe('thread-negotiation-rejected');
    expect(degradedResult.validationVerdict.validatedStatus).toBe('unsupported');
  });
});

describe('createRelayValidationHandler', () => {
  it('ignores execution-result messages from a different thread', async () => {
    const relay = createInMemoryRelayTransport();
    const handler = createRelayValidationHandler({
      connectivity: createConnectivityLayer(),
      relay,
      channelId: 'proof-channel',
      threadId: 'thread-expected',
      timeoutMs: 20,
    });

    const handlerPromise = handler.start();

    await relay.publish({
      channel: 'proof-channel',
      threadId: 'thread-foreign',
      from: 'orchestrator',
      text: JSON.stringify({
        type: 'execution-result',
        scenario: 'completed-no-tools',
        executionResult: {
          backendId: 'claude-code',
          status: 'completed',
          output: { text: 'foreign execution' },
        },
        turnId: 'turn-foreign',
        threadId: 'thread-foreign',
      }),
    });

    await expect(handlerPromise).rejects.toThrow('for "validation-specialist"');
    expect(relay.published).toHaveLength(1);
    expect(JSON.parse(relay.published[0]!.text).threadId).toBe('thread-foreign');
  });
});
