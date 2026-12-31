/**
 * The messaging seam the Agent Relay execution adapter and the worker bridge
 * run on. Harness has no relay dependency; `@agent-assistant/harness-relay`
 * implements this interface on `@agent-relay/sdk`.
 */

/** A message received by the transport's participant. */
export interface AgentRelayExecutionEvent {
  id: string;
  /** Name of the participant that sent the message. */
  from: string;
  /** This participant's own name for a direct message, `#channel` for a channel message. */
  to: string;
  text: string;
}

export interface AgentRelayExecutionSendInput {
  /** A participant name for a direct message, or `#channel`. */
  to: string;
  text: string;
  /** Stored with the message. Receivers get only `text`. */
  metadata?: Record<string, unknown>;
}

/** One named participant's connection: it sends as `name` and receives what is sent to `name`. */
export interface AgentRelayExecutionTransport {
  readonly name: string;
  /** Join as `name`. Must be safe to call when already started. */
  start(): Promise<void>;
  sendMessage(input: AgentRelayExecutionSendInput): Promise<{ id: string }>;
  /** Must accept listeners before `start()`, and must not report the participant's own messages. */
  onEvent(listener: (event: AgentRelayExecutionEvent) => void): () => void;
  shutdown?(): Promise<void>;
}
