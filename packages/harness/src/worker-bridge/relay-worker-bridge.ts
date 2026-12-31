import {
  AGENT_RELAY_EXECUTION_REQUEST_TYPE,
  AGENT_RELAY_EXECUTION_RESULT_TYPE,
  type AgentRelayExecutionEvent,
  type AgentRelayExecutionRequestMessage,
  type AgentRelayExecutionTransport,
} from "../adapter/agent-relay-adapter.js";
import type { ExecutionResult } from "../adapter/types.js";

import type { CliRunner } from "./cli-runner.js";

export interface RelayWorkerBridgeLogger {
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

export interface RelayWorkerBridgeConfig {
  /**
   * The worker's connection. The bridge starts it, which joins as
   * `relay.name`, and answers requests sent directly to that name. The caller
   * shuts it down: dispose() only stops handling requests.
   */
  relay: AgentRelayExecutionTransport;
  runner: CliRunner;
  /** Per-invocation timeout forwarded to the runner. */
  timeoutMs?: number;
  /** Default model for the runner. Per-request metadata could override. */
  model?: string;
  /** Working directory for the runner. */
  cwd?: string;
  /** Environment for the runner. Defaults to inheriting process.env. */
  env?: NodeJS.ProcessEnv;
  logger?: RelayWorkerBridgeLogger;
}

export interface RelayWorkerBridgeHandle {
  /** Stop handling requests. Does NOT shut down the relay. */
  dispose(): void;
}

const DEFAULT_TIMEOUT_MS = 120_000;

const consoleLogger: RelayWorkerBridgeLogger = {
  info(message, context) {
    console.info(`[byoh-worker] ${message}`, context ?? "");
  },
  warn(message, context) {
    console.warn(`[byoh-worker] ${message}`, context ?? "");
  },
  error(message, context) {
    console.error(`[byoh-worker] ${message}`, context ?? "");
  },
};

function buildPrompt(request: AgentRelayExecutionRequestMessage): string {
  const messageText =
    typeof request.request?.message?.text === "string"
      ? request.request.message.text
      : "";
  const systemPrompt =
    typeof request.request?.instructions?.systemPrompt === "string"
      ? request.request.instructions.systemPrompt
      : "";
  if (systemPrompt && messageText) {
    return `${systemPrompt}\n\n${messageText}`;
  }
  return messageText || systemPrompt;
}

/** Join as the worker and start handling execution requests. */
export async function createRelayWorkerBridge(
  config: RelayWorkerBridgeConfig,
): Promise<RelayWorkerBridgeHandle> {
  const logger = config.logger ?? consoleLogger;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const workerName = config.relay.name;
  const backendId = `byoh-worker:${config.runner.id}`;

  let disposed = false;

  const handleEvent = async (event: AgentRelayExecutionEvent): Promise<void> => {
    if (disposed) return;
    if (event.to !== workerName) return;

    let parsed: AgentRelayExecutionRequestMessage;
    try {
      parsed = JSON.parse(event.text) as AgentRelayExecutionRequestMessage;
    } catch {
      return;
    }
    if (parsed?.type !== AGENT_RELAY_EXECUTION_REQUEST_TYPE) return;

    const prompt = buildPrompt(parsed);
    logger.info("request", {
      turnId: parsed.turnId,
      threadId: parsed.threadId,
      promptPreview: prompt.slice(0, 80),
    });

    // CliRunner is a public interface — third-party runners may throw
    // rather than returning a typed failure. Also, built-in runners
    // could reject if their injected spawnFn throws synchronously.
    // Without this guard the rejection would propagate out of the
    // fire-and-forget `void handleEvent(event)` call site and crash the
    // long-running bridge process on Node 20+ default unhandledRejection
    // behavior. Catching here lets us send a well-formed failure result
    // back to the orchestrator so it doesn't wait until adapter timeout.
    let runnerResult: Awaited<ReturnType<CliRunner["run"]>>;
    try {
      runnerResult = await config.runner.run({
        prompt,
        timeoutMs,
        cwd: config.cwd,
        env: config.env,
        model: config.model,
      });
    } catch (error) {
      runnerResult = {
        status: "failed",
        error: `Runner '${config.runner.id}' threw: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    if (runnerResult.status === "completed") {
      logger.info("completed", {
        turnId: parsed.turnId,
        chars: runnerResult.text.length,
      });
    } else {
      logger.error("failed", {
        turnId: parsed.turnId,
        error: runnerResult.error,
      });
    }

    const executionResult = toExecutionResult(runnerResult, backendId);

    try {
      await config.relay.sendMessage({
        to: parsed.replyTo.agentId,
        text: JSON.stringify({
          type: AGENT_RELAY_EXECUTION_RESULT_TYPE,
          turnId: parsed.turnId,
          threadId: parsed.threadId,
          executionResult,
        }),
      });
    } catch (error) {
      logger.error("publish_failed", {
        turnId: parsed.turnId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const unsubscribe = config.relay.onEvent((event) => {
    void handleEvent(event);
  });

  // Subscribe first: requests queued for this name arrive as soon as it joins.
  try {
    await config.relay.start();
  } catch (error) {
    unsubscribe();
    throw error;
  }

  logger.info("registered", {
    workerName,
    cli: config.runner.id,
    cwd: config.cwd,
  });

  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unsubscribe();
    },
  };
}

function toExecutionResult(
  runnerResult: Awaited<ReturnType<CliRunner["run"]>>,
  backendId: string,
): ExecutionResult {
  if (runnerResult.status === "completed") {
    return {
      backendId,
      status: "completed",
      output: { text: runnerResult.text },
    };
  }
  return {
    backendId,
    status: "failed",
    error: {
      code: "backend_execution_error",
      message: runnerResult.error,
      retryable: false,
      ...(runnerResult.stderr || runnerResult.exitCode !== undefined
        ? {
            metadata: {
              ...(runnerResult.stderr ? { stderr: runnerResult.stderr } : {}),
              ...(runnerResult.exitCode !== undefined
                ? { exitCode: runnerResult.exitCode }
                : {}),
            },
          }
        : {}),
    },
  };
}
