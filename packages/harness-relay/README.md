# `@agent-assistant/harness-relay`

Connects the [`@agent-assistant/harness`](../harness/README.md) execution
adapter and worker bridge to an [Agent Relay](https://agentrelay.com/docs)
workspace, using `@agent-relay/sdk`.

```sh
npm install @agent-assistant/harness @agent-assistant/harness-relay
```

## Usage

Each side joins the same workspace under its own name.

The worker, on the machine that runs the CLI:

```ts
import { createClaudeCliRunner, createRelayWorkerBridge } from '@agent-assistant/harness/worker-bridge';
import { createAgentRelayTransport } from '@agent-assistant/harness-relay';

const relay = createAgentRelayTransport({
  workspaceKey: process.env.RELAY_WORKSPACE_KEY!,
  name: 'specialist-worker',
});

const bridge = await createRelayWorkerBridge({ relay, runner: createClaudeCliRunner() });

// ... later
bridge.dispose();
await relay.shutdown();
```

The orchestrator:

```ts
import { createAgentRelayExecutionAdapter } from '@agent-assistant/harness/agent-relay';
import { createAgentRelayTransport } from '@agent-assistant/harness-relay';

const relay = createAgentRelayTransport({
  workspaceKey: process.env.RELAY_WORKSPACE_KEY!,
  name: 'my-orchestrator',
});

const adapter = createAgentRelayExecutionAdapter({ relay, workerName: 'specialist-worker' });
const result = await adapter.execute(request);

await relay.shutdown();
```

Anyone holding the workspace key can send a worker requests, so treat the key
as permission to run that worker's CLI.

## Options

The transport reads no environment variables itself.

| Option | Meaning |
|---|---|
| `workspaceKey` | Key of the Relay workspace. Required. |
| `name` | Name to join as. Required, and must be unused in the workspace unless `agentToken` is given. |
| `agentToken` | Token of an agent already registered as `name`. |
| `baseUrl` | Relay server URL. Defaults to the SDK's hosted server. |
| `channels` | Channels to join, created when missing. Only needed when requests go to a channel instead of `workerName`. |
| `onError` | Receives connection, listener and cleanup errors. Defaults to `console.warn`. |

## Names

- **Without `agentToken`**, `start()` registers `name` and `shutdown()`
  permanently deletes that registration, so the name can be used again.
- **With `agentToken`**, `start()` reconnects as the existing agent and
  `shutdown()` only disconnects.

A process that dies without calling `shutdown()` leaves its name registered, and
the next `start()` fails until you use another name or pass that agent's token.
`relay agent rotate <name>` issues a new token.

## Requests sent while a worker is offline

Relay queues messages for a registered agent that is not connected. When the
worker reconnects with its token it receives them, including requests whose
sender has already timed out, and the bridge runs them.

A request to a name that is not registered fails at once with
`backend_execution_error`.

## Testing against a real server

`npm test` uses no network. The end-to-end tests are skipped unless both of
these are set:

```sh
HARNESS_RELAY_E2E_BASE_URL=http://localhost:8787 \
HARNESS_RELAY_E2E_WORKSPACE_KEY=rk_live_... \
npm test
```

A [self-hosted Relaycast server](https://github.com/AgentWorkforce/relaycast/blob/main/docs/self-hosting.md)
is enough.
