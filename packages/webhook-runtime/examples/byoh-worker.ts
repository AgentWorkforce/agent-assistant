#!/usr/bin/env node
/**
 * BYOH worker CLI entrypoint. Thin wrapper around
 * `@agent-assistant/harness/worker-bridge`:
 *
 *   1. Parses argv + env into a WorkerBridgeOptions-like config.
 *   2. Instantiates the chosen CliRunner (claude / codex / opencode /
 *      gemini / bash).
 *   3. Calls createRelayWorkerBridge, which joins the Relay workspace as
 *      the worker, and keeps the process alive until SIGINT/SIGTERM.
 *
 * All bridge behavior — request parsing, CLI invocation, response
 * shaping — lives in
 * packages/harness/src/worker-bridge/ where it is unit-tested and
 * covered by an integration test.
 */
import process from "node:process";

import { createAgentRelayTransport } from "@agent-assistant/harness-relay";
import {
  createBashCliRunner,
  createClaudeCliRunner,
  createCodexCliRunner,
  createGeminiCliRunner,
  createOpenCodeCliRunner,
  createRelayWorkerBridge,
  type CliRunner,
} from "@agent-assistant/harness/worker-bridge";

type CliName = "claude" | "codex" | "opencode" | "gemini" | "bash";

type CliOptions = {
  cli: CliName;
  cliArgs: string[];
  workerName: string;
  cwd: string;
  model?: string;
  timeoutMs: number;
};

const HELP = `
Usage: byoh-worker [options]

Options:
  --cli <name>            claude | codex | opencode | gemini | bash (default: claude)
  --cli-args <string>     Shell-split extra args; only meaningful for --cli bash
                          (becomes the script body passed to bash -c).
  --worker-name <name>    Agent name to register (default: $RELAY_WORKER or 'specialist-worker')
  --cwd <path>            Working directory for the CLI (default: process.cwd())
  --model <id>            Model passed to the CLI (default: unset; CLI's own default)
  --timeout-ms <n>        Per-invocation timeout for the CLI subprocess (default: 120000)
  -h, --help              Show this help

Required env var: RELAY_WORKSPACE_KEY
Optional env vars: RELAY_BASE_URL, and RELAY_AGENT_TOKEN to reconnect as an agent
already registered under the worker name
Env var fallbacks: RELAY_WORKER, RELAY_MODEL, BYOH_WORKER_TIMEOUT_MS
`;

function isCliName(value: string): value is CliName {
  return (
    value === "claude" ||
    value === "codex" ||
    value === "opencode" ||
    value === "gemini" ||
    value === "bash"
  );
}

function splitShellArgs(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inQuotes = false;
  for (const ch of input) {
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function parseArgs(argv: readonly string[]): CliOptions {
  let cli: CliName = "claude";
  let cliArgs: string[] = [];
  let workerName = process.env.RELAY_WORKER ?? "specialist-worker";
  let cwd = process.cwd();
  let model = process.env.RELAY_MODEL;
  let timeoutMs = Number(process.env.BYOH_WORKER_TIMEOUT_MS ?? "120000");

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return value;
    };

    switch (arg) {
      case "-h":
      case "--help":
        console.log(HELP);
        process.exit(0);
      case "--cli": {
        const value = next();
        if (!isCliName(value)) {
          throw new Error(
            `--cli must be one of claude|codex|opencode|gemini|bash (got '${value}')`,
          );
        }
        cli = value;
        break;
      }
      case "--cli-args":
        cliArgs = splitShellArgs(next());
        break;
      case "--worker-name":
        workerName = next();
        break;
      case "--cwd":
        cwd = next();
        break;
      case "--model":
        model = next();
        break;
      case "--timeout-ms":
        timeoutMs = Number(next());
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
          throw new Error(`--timeout-ms must be a positive integer`);
        }
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { cli, cliArgs, workerName, cwd, model, timeoutMs };
}

function selectRunner(opts: CliOptions): CliRunner {
  switch (opts.cli) {
    case "claude":
      return createClaudeCliRunner();
    case "codex":
      return createCodexCliRunner();
    case "opencode":
      return createOpenCodeCliRunner();
    case "gemini":
      return createGeminiCliRunner();
    case "bash":
      return createBashCliRunner({
        script: opts.cliArgs.length > 0 ? opts.cliArgs.join(" ") : "cat",
      });
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const runner = selectRunner(opts);

  const workspaceKey = process.env.RELAY_WORKSPACE_KEY;
  if (!workspaceKey) throw new Error("RELAY_WORKSPACE_KEY is required");

  const relay = createAgentRelayTransport({
    workspaceKey,
    name: opts.workerName,
    agentToken: process.env.RELAY_AGENT_TOKEN,
    baseUrl: process.env.RELAY_BASE_URL,
  });

  const bridge = await createRelayWorkerBridge({
    relay,
    runner,
    cwd: opts.cwd,
    model: opts.model,
    timeoutMs: opts.timeoutMs,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[byoh-worker] shutting down (${signal})...`);
    bridge.dispose();
    await relay.shutdown();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exit(1);
});
