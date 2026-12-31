import { describe, expect, it } from 'vitest';
import {
  buildHumanEvalOneShotPrompt,
  createAgentRelayHumanEvalExecutor,
  createOpenCodeHumanEvalExecutor,
} from '../src/evals/provider-executors.js';
import {
  AGENT_RELAY_EXECUTION_RESULT_TYPE,
  type AgentRelayExecutionEvent,
} from '@agent-assistant/harness/agent-relay';
import type { CliRunner } from '@agent-assistant/harness/worker-bridge';

describe('provider eval executors', () => {
  it('builds a one-shot prompt without exposing the human rubric', () => {
    const prompt = buildHumanEvalOneShotPrompt({
      id: 'smoke.case',
      suite: 'smoke',
      input: {
        message: 'Generate the thing.',
        systemPrompt: 'Use product conventions.',
        threadHistory: [{ role: 'user', content: 'prior' }],
      },
      expected: {
        must: ['Secret criterion'],
        mustNot: ['Secret anti-criterion'],
      },
    }, {
      productName: 'Ricky',
      instructions: ['Prefer concrete evidence.'],
    });

    expect(prompt).toContain('Ricky');
    expect(prompt).toContain('Use product conventions.');
    expect(prompt).toContain('Generate the thing.');
    expect(prompt).toContain('Prefer concrete evidence.');
    expect(prompt).not.toContain('Secret criterion');
    expect(prompt).not.toContain('Secret anti-criterion');
  });

  it('runs OpenCode-compatible CLI runners and normalizes output', async () => {
    let capturedModel: string | undefined;
    const runner: CliRunner = {
      id: 'opencode',
      async run(input) {
        capturedModel = input.model;
        return { status: 'completed', text: `answered: ${input.prompt}` };
      },
    };
    const executor = createOpenCodeHumanEvalExecutor({
      productName: 'Ricky',
      model: 'opencode/minimax-m2.5-free',
      runner,
    });

    const actual = await executor({
      id: 'smoke.opencode',
      suite: 'smoke',
      input: { message: 'hello' },
      expected: {},
    }, {
      providerMode: true,
      rootDir: '/tmp/project',
    });

    expect(capturedModel).toBe('opencode/minimax-m2.5-free');
    expect(actual).toMatchObject({
      ok: true,
      status: 'completed',
      model: 'opencode/minimax-m2.5-free',
      toolCalls: [],
    });
    expect(String((actual as { content?: unknown }).content)).toContain('hello');
  });

  it('fails OpenCode provider evals when the backend fails', async () => {
    const runner: CliRunner = {
      id: 'opencode',
      async run() {
        return {
          status: 'failed',
          error: "CLI 'opencode' timed out after 100ms",
          stderr: 'still thinking',
        };
      },
    };
    const executor = createOpenCodeHumanEvalExecutor({ runner });

    await expect(executor({
      id: 'smoke.opencode-failed',
      suite: 'smoke',
      input: { message: 'hello' },
      expected: { humanReviewRequired: true },
    }, {
      providerMode: true,
      rootDir: '/tmp/project',
    })).rejects.toThrow("CLI 'opencode' timed out");
  });

  it('uses an Agent Relay execution adapter for complex provider evals', async () => {
    const executor = createAgentRelayHumanEvalExecutor({
      productName: 'Ricky',
      adapter: {
        async execute(request) {
          expect(request.requirements?.toolUse).toBe('allowed');
          expect(request.instructions.systemPrompt).toContain('Use the broker.');
          return {
            backendId: 'agent-relay',
            status: 'completed',
            output: {
              text: 'relay answer',
              structured: {
                toolCalls: [{ name: 'workspace.read' }],
              },
            },
            metadata: {
              relay: {
                channelId: 'evals',
              },
            },
          };
        },
      },
    });

    const actual = await executor({
      id: 'smoke.relay',
      suite: 'smoke',
      input: { message: 'Use the broker.' },
      expected: {},
    }, {
      providerMode: true,
      rootDir: '/tmp/project',
    });

    expect(actual).toMatchObject({
      ok: true,
      status: 'completed',
      content: 'relay answer',
      toolCalls: [{ name: 'workspace.read' }],
      relay: { channelId: 'evals' },
    });
  });

  it('sends evals to the worker over the given relay transport', async () => {
    const listeners = new Set<(event: AgentRelayExecutionEvent) => void>();
    let shutdowns = 0;
    const executor = createAgentRelayHumanEvalExecutor({
      workerName: 'eval-worker',
      relay: {
        name: 'eval-runner',
        async start() {},
        async shutdown() {
          shutdowns += 1;
        },
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async sendMessage({ to, text }) {
          const { turnId, threadId, replyTo } = JSON.parse(text);
          queueMicrotask(() => {
            for (const listener of listeners) {
              listener({
                id: 'msg-1',
                from: to,
                to: replyTo.agentId,
                text: JSON.stringify({
                  type: AGENT_RELAY_EXECUTION_RESULT_TYPE,
                  turnId,
                  threadId,
                  executionResult: { backendId: 'w', status: 'completed', output: { text: 'done' } },
                }),
              });
            }
          });
          return { id: 'msg-0' };
        },
      },
    });

    const actual = await executor({
      id: 'smoke.transport',
      suite: 'smoke',
      input: { message: 'hello' },
      expected: {},
    }, {
      providerMode: true,
      rootDir: '/tmp/project',
    });

    expect(actual).toMatchObject({ ok: true, content: 'done', relay: { target: 'eval-worker' } });
    expect(shutdowns).toBe(1);
  });

  it('asks for a relay transport when none is configured', async () => {
    await expect(createAgentRelayHumanEvalExecutor()({
      id: 'smoke.unconfigured',
      suite: 'smoke',
      input: { message: 'hello' },
      expected: {},
    }, {
      providerMode: true,
      rootDir: '/tmp/project',
    })).rejects.toThrow('needs relay, adapter or adapterFactory');
  });

  it('fails Agent Relay provider evals when the adapter does not complete', async () => {
    const executor = createAgentRelayHumanEvalExecutor({
      adapter: {
        async execute() {
          return {
            backendId: 'agent-relay',
            status: 'failed',
            error: {
              code: 'timeout',
              message: 'Timed out waiting for Relay execution result.',
            },
          };
        },
      },
    });

    await expect(executor({
      id: 'smoke.relay-failed',
      suite: 'smoke',
      input: { message: 'Use the broker.' },
      expected: { humanReviewRequired: true },
    }, {
      providerMode: true,
      rootDir: '/tmp/project',
    })).rejects.toThrow(/Agent Relay eval failed: failed.*timeout/s);
  });
});
