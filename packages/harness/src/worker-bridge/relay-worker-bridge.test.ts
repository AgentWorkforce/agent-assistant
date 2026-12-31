import { afterEach, describe, expect, it } from "vitest";

import {
  AGENT_RELAY_EXECUTION_REQUEST_TYPE,
  createAgentRelayExecutionAdapter,
  type AgentRelayExecutionEvent,
  type AgentRelayExecutionTransport,
} from "../adapter/agent-relay-adapter.js";
import type { ExecutionRequest } from "../adapter/types.js";

import { createBashCliRunner } from "./bash-cli-runner.js";
import type { CliRunner } from "./cli-runner.js";
import {
  createRelayWorkerBridge,
  type RelayWorkerBridgeHandle,
} from "./relay-worker-bridge.js";

const WORKER_NAME = "bridge-worker";
const ORCHESTRATOR_NAME = "orchestrator";

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

/** Direct messages between named participants, delivered only to the recipient. */
class InMemoryRelay {
  private readonly inboxes = new Map<string, (event: AgentRelayExecutionEvent) => void>();
  private nextId = 1;

  connect(name: string): AgentRelayExecutionTransport {
    const listeners = new Set<(event: AgentRelayExecutionEvent) => void>();
    return {
      name,
      start: async () => {
        this.inboxes.set(name, (event) => listeners.forEach((listener) => listener(event)));
      },
      sendMessage: async ({ to, text }) => {
        const deliver = this.inboxes.get(to);
        if (!deliver) throw new Error(`Agent "${to}" not found`);
        const id = `msg-${this.nextId++}`;
        queueMicrotask(() => deliver({ id, from: name, to, text }));
        return { id };
      },
      onEvent: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
  }
}

function request(turnId: string): ExecutionRequest {
  return {
    assistantId: "harness-bridge-test",
    turnId,
    threadId: `thread-${turnId}`,
    message: {
      id: `m-${turnId}`,
      text: "hello from bridge test",
      receivedAt: new Date().toISOString(),
    },
    instructions: { systemPrompt: "You are a bridge smoke-test responder." },
  };
}

describe("createRelayWorkerBridge", () => {
  let bridge: RelayWorkerBridgeHandle | undefined;

  afterEach(() => {
    bridge?.dispose();
    bridge = undefined;
  });

  async function start(runner: CliRunner) {
    const relay = new InMemoryRelay();
    bridge = await createRelayWorkerBridge({
      relay: relay.connect(WORKER_NAME),
      runner,
      timeoutMs: 10_000,
      logger: silentLogger,
    });
    const adapter = createAgentRelayExecutionAdapter({
      relay: relay.connect(ORCHESTRATOR_NAME),
      workerName: WORKER_NAME,
      timeoutMs: 10_000,
    });
    return { relay, adapter };
  }

  it("runs a request through the CLI runner and returns its output", async () => {
    const { adapter } = await start(
      createBashCliRunner({ script: 'read -d "" prompt; echo "bash echoed: ${prompt:0:40}"' }),
    );

    const result = await adapter.execute(request("turn-1"));

    expect(result.status).toBe("completed");
    expect(result.output?.text).toMatch(/^bash echoed: You are a bridge/);
    expect(result.metadata?.relay).toMatchObject({
      target: WORKER_NAME,
      threadId: "thread-turn-1",
    });
  });

  it("returns a runner failure as a failed ExecutionResult", async () => {
    const { adapter } = await start(createBashCliRunner({ script: 'echo "boom" >&2; exit 7' }));

    const result = await adapter.execute(request("turn-fail"));

    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("backend_execution_error");
    expect(result.output).toBeUndefined();
  });

  it("returns a failed ExecutionResult when the runner throws", async () => {
    const { adapter } = await start({
      id: "throwing-test-runner",
      async run() {
        throw new Error("synthetic runner crash");
      },
    });

    const result = await adapter.execute(request("turn-throw"));

    expect(result.status).toBe("failed");
    expect(result.error?.message ?? "").toContain("synthetic runner crash");
    expect(result.error?.message ?? "").toContain("throwing-test-runner");
  });

  it("answers requests that arrive while it is joining", async () => {
    let listener: ((event: AgentRelayExecutionEvent) => void) | undefined;
    const sent: string[] = [];
    const relay: AgentRelayExecutionTransport = {
      name: WORKER_NAME,
      async start() {
        listener?.({
          id: "msg-queued",
          from: ORCHESTRATOR_NAME,
          to: WORKER_NAME,
          text: JSON.stringify({
            type: AGENT_RELAY_EXECUTION_REQUEST_TYPE,
            turnId: "turn-queued",
            threadId: "thread-queued",
            request: request("turn-queued"),
            replyTo: { agentId: ORCHESTRATOR_NAME, channelId: "c" },
            sentAt: new Date().toISOString(),
          }),
        });
      },
      async sendMessage({ to }) {
        sent.push(to);
        return { id: "msg-reply" };
      },
      onEvent(next) {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    };

    bridge = await createRelayWorkerBridge({
      relay,
      runner: { id: "ok", run: async () => ({ status: "completed", text: "ok" }) },
      logger: silentLogger,
    });

    await expect.poll(() => sent).toEqual([ORCHESTRATOR_NAME]);
  });

  it("ignores messages that are not execution requests", async () => {
    let runs = 0;
    const { relay } = await start({
      id: "counting",
      async run() {
        runs += 1;
        return { status: "completed", text: "ok" };
      },
    });
    const teammate = relay.connect("teammate");

    for (const text of ["hello", "null", '{"type":"other"}']) {
      await teammate.sendMessage({ to: WORKER_NAME, text });
    }
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(runs).toBe(0);
  });

  it("stops listening when the relay cannot start", async () => {
    let listening = false;
    const relay: AgentRelayExecutionTransport = {
      name: WORKER_NAME,
      start: async () => {
        throw new Error("name taken");
      },
      sendMessage: async () => ({ id: "unused" }),
      onEvent: () => {
        listening = true;
        return () => {
          listening = false;
        };
      },
    };

    await expect(
      createRelayWorkerBridge({
        relay,
        runner: createBashCliRunner({ script: "true" }),
        logger: silentLogger,
      }),
    ).rejects.toThrow("name taken");
    expect(listening).toBe(false);
  });
});
