import { randomUUID } from 'node:crypto';

import type { ExecutionRequest } from '@agent-assistant/harness';
import { createAgentRelayExecutionAdapter } from '@agent-assistant/harness/agent-relay';
import {
  createBashCliRunner,
  createRelayWorkerBridge,
} from '@agent-assistant/harness/worker-bridge';
import { afterEach, describe, expect, it } from 'vitest';

import { createAgentRelayTransport, type AgentRelayTransport } from './agent-relay-transport.js';

// Opt-in: needs a Relay server and a workspace on it. See the package README.
const workspaceKey = process.env.HARNESS_RELAY_E2E_WORKSPACE_KEY;
const baseUrl = process.env.HARNESS_RELAY_E2E_BASE_URL;

function request(text: string): ExecutionRequest {
  const turnId = `turn-${randomUUID()}`;
  return {
    assistantId: 'e2e',
    turnId,
    message: { id: turnId, text, receivedAt: new Date().toISOString() },
    instructions: { systemPrompt: '' },
  };
}

describe.skipIf(!workspaceKey || !baseUrl)('harness over a real Relay server', () => {
  const transports: AgentRelayTransport[] = [];

  function connect(role: string, channels?: string[]): AgentRelayTransport {
    const transport = createAgentRelayTransport({
      workspaceKey: workspaceKey!,
      baseUrl,
      name: `${role}-${randomUUID()}`,
      channels,
    });
    transports.push(transport);
    return transport;
  }

  afterEach(async () => {
    await Promise.all(transports.splice(0).map((transport) => transport.shutdown()));
  });

  it('runs concurrent requests on a worker and returns each result to its caller', async () => {
    const worker = connect('worker');
    const bridge = await createRelayWorkerBridge({
      relay: worker,
      runner: createBashCliRunner({ script: 'printf "echo: "; cat' }),
    });
    const adapter = createAgentRelayExecutionAdapter({
      relay: connect('orchestrator'),
      workerName: worker.name,
      timeoutMs: 15_000,
    });
    const texts = ['"quotes" \\ and\nnewlines é', 'x'.repeat(200_000)];

    const results = await Promise.all(texts.map((text) => adapter.execute(request(text))));
    bridge.dispose();

    expect(results.map((result) => result.output?.text)).toEqual(
      texts.map((text) => `echo: ${text}`),
    );
  }, 30_000);

  it('fails at once for an unknown worker and times out for a silent one', async () => {
    const silent = connect('silent');
    await silent.start();
    const relay = connect('orchestrator');

    const unknown = await createAgentRelayExecutionAdapter({
      relay,
      workerName: `missing-${randomUUID()}`,
      timeoutMs: 15_000,
    }).execute(request('hello'));
    const timedOut = await createAgentRelayExecutionAdapter({
      relay,
      workerName: silent.name,
      timeoutMs: 1_000,
    }).execute(request('hello'));

    expect(unknown.error).toMatchObject({ code: 'backend_execution_error', retryable: true });
    expect(timedOut.error).toMatchObject({ code: 'timeout', retryable: true });
  }, 30_000);

  it('delivers channel messages to members other than the sender', async () => {
    const channel = `e2e-${randomUUID()}`;
    const sender = connect('sender', [channel]);
    const member = connect('member', [channel]);
    const received: string[] = [];
    for (const transport of [sender, member]) {
      transport.onEvent((event) => received.push(`${transport.name} ${event.to} ${event.text}`));
      await transport.start();
    }

    await sender.sendMessage({ to: `#${channel}`, text: 'hello' });

    await expect.poll(() => received).toEqual([`${member.name} #${channel} hello`]);
  }, 30_000);
});
