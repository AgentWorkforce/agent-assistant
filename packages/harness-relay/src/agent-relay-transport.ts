import type {
  AgentRelayExecutionEvent,
  AgentRelayExecutionSendInput,
  AgentRelayExecutionTransport,
} from '@agent-assistant/harness/agent-relay';
import { AgentRelay, type RelayMessageEvent } from '@agent-relay/sdk';

export interface AgentRelayTransportOptions {
  workspaceKey: string;
  /** Name to join the workspace as. Messages are sent from, and received at, this name. */
  name: string;
  /**
   * Token of an agent already registered as `name`. The transport reconnects
   * as that agent and leaves it registered on shutdown. Without a token,
   * `start()` registers `name` and `shutdown()` deletes the registration.
   */
  agentToken?: string;
  /** Relay server URL. Defaults to the SDK's hosted server. */
  baseUrl?: string;
  /** Channels to join, created when missing. Not needed for direct messages. */
  channels?: string[];
  /** Receives connection, listener and cleanup errors. Defaults to a console warning. */
  onError?: (error: unknown) => void;
}

type AgentClient = Awaited<ReturnType<AgentRelay['workspace']['reconnect']>>;

interface Session {
  relay: AgentRelay;
  client: AgentClient;
}

// A direct message arrives as `dm.received`, not `message.created`. A reply to
// either kind of message arrives as `thread.reply`.
const MESSAGE_EVENTS = ['dm.received', 'message.created', 'thread.reply'] as const;

function hasCode(error: unknown, code: string): boolean {
  return (error as { code?: unknown } | null)?.code === code;
}

export class AgentRelayTransport implements AgentRelayExecutionTransport {
  readonly name: string;
  private readonly options: AgentRelayTransportOptions;
  private readonly listeners = new Set<{ notify: (event: AgentRelayExecutionEvent) => void }>();
  private session: Session | undefined;
  /** The registration to delete. Kept until that succeeds, so a failed attempt is retried. */
  private registration: Session | undefined;
  private lifecycle: Promise<void> = Promise.resolve();

  constructor(options: AgentRelayTransportOptions) {
    this.name = options.name.replace(/^@/, '');
    this.options = options;
  }

  start(): Promise<void> {
    return this.enqueue(async () => {
      if (this.session) return;
      await this.releaseName();
      this.session = await this.connect();
    });
  }

  shutdown(): Promise<void> {
    return this.enqueue(async () => {
      const session = this.session;
      this.session = undefined;
      await session?.relay.events.disconnect();
      await this.releaseName();
    });
  }

  async sendMessage(input: AgentRelayExecutionSendInput): Promise<{ id: string }> {
    if (!this.session) {
      throw new Error('AgentRelayTransport is not started. Call start() first.');
    }
    const message = await this.session.client.sendMessage(input);
    return { id: message.messageId };
  }

  onEvent(listener: (event: AgentRelayExecutionEvent) => void): () => void {
    const subscription = { notify: listener };
    this.listeners.add(subscription);
    return () => {
      this.listeners.delete(subscription);
    };
  }

  /** Run start and shutdown one at a time: a name is only free once shutdown has finished. */
  private enqueue(operation: () => Promise<void>): Promise<void> {
    const run = this.lifecycle.then(operation);
    this.lifecycle = run.catch(() => {});
    return run;
  }

  private async connect(): Promise<Session> {
    const { workspaceKey, agentToken, baseUrl, channels = [] } = this.options;
    const relay = new AgentRelay({
      workspaceKey,
      baseUrl,
      onError: (error) => this.reportError(error),
    });
    const client = agentToken
      ? await relay.workspace.reconnect({ apiToken: agentToken })
      : await this.register(relay);
    const session = { relay, client };
    if (!agentToken) this.registration = session;

    try {
      if (client.name !== this.name) {
        throw new Error(`Joined Relay as "${client.name}", not "${this.name}". Check that agentToken belongs to that name.`);
      }
      for (const channel of channels) {
        await joinChannel(client, channel);
      }
      for (const type of MESSAGE_EVENTS) {
        relay.addListener(type, (event) => this.receive(event));
      }
    } catch (error) {
      await relay.events.disconnect();
      await this.releaseName();
      throw error;
    }

    return session;
  }

  /** Reports a failure instead of throwing: callers shut down after they have their result. */
  private async releaseName(): Promise<void> {
    if (!this.registration) return;
    const { relay, client } = this.registration;
    try {
      await relay.workspace.release({ name: client.name, deleteAgent: true });
    } catch (error) {
      if (!hasCode(error, 'not_found')) {
        this.reportError(error);
        return;
      }
    }
    this.registration = undefined;
  }

  private async register(relay: AgentRelay): Promise<AgentClient> {
    try {
      return await relay.workspace.register({ name: this.name, type: 'agent' });
    } catch (error) {
      if (!hasCode(error, 'name_conflict')) throw error;
      throw new Error(
        `The Relay workspace already has an agent named "${this.name}". ` +
          'Pass its agentToken to reconnect as it, or use another name.',
        { cause: error },
      );
    }
  }

  private receive({ message, envelope, type }: RelayMessageEvent): void {
    const from = envelope.from?.name;
    if (!from || from === this.name) return;
    const event: AgentRelayExecutionEvent = {
      id: message.messageId,
      from,
      to: type === 'dm.received' ? this.name : `#${envelope.channel?.name ?? ''}`,
      text: message.text,
    };
    for (const { notify } of [...this.listeners]) {
      try {
        notify(event);
      } catch (error) {
        this.reportError(error);
      }
    }
  }

  private reportError(error: unknown): void {
    if (this.options.onError) {
      this.options.onError(error);
      return;
    }
    console.warn(`[harness-relay] ${this.name}:`, error);
  }
}

async function joinChannel(client: AgentClient, channel: string): Promise<void> {
  const name = channel.replace(/^#/, '');
  try {
    await client.channels.create({ name });
  } catch (error) {
    if (!hasCode(error, 'name_conflict')) throw error;
  }
  await client.channels.join(name);
}

export function createAgentRelayTransport(options: AgentRelayTransportOptions): AgentRelayTransport {
  return new AgentRelayTransport(options);
}
