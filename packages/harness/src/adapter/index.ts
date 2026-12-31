export { ClaudeCodeExecutionAdapter, createClaudeCodeAdapter } from './claude-code-adapter.js';
export { BuiltInHarnessAdapter, createBuiltInHarnessAdapter } from './built-in-harness-adapter.js';
export type { BuiltInHarnessAdapterConfig } from './built-in-harness-adapter.js';
// AgentRelayExecutionAdapter is exported from its own subpath:
//     import { createAgentRelayExecutionAdapter } from '@agent-assistant/harness/agent-relay';
// The worker bridge spawns child processes, so it stays off this barrel too:
// Cloudflare Workers consumers bundle it.
export { LocalCommandExecutionAdapter, createLocalCommandAdapter } from './local-command-adapter.js';
export { OpenRouterExecutionAdapter, createOpenRouterAdapter } from './openrouter-adapter.js';
export { AnthropicModelAdapter, createAnthropicModelAdapter } from './anthropic-model-adapter.js';
export { OpenAIModelAdapter, createOpenAIModelAdapter } from './openai-model-adapter.js';
export { GeminiModelAdapter, createGeminiModelAdapter } from './gemini-model-adapter.js';

export type {
  AgentRelayExecutionAdapterConfig,
  AgentRelayExecutionEvent,
  AgentRelayExecutionRequestMessage,
  AgentRelayExecutionResultMessage,
  AgentRelayExecutionSendInput,
  AgentRelayExecutionTransport,
} from './agent-relay-adapter.js';
export type {
  ClaudeCodeAdapterConfig,
} from './claude-code-adapter.js';
export type {
  LocalCommandAdapterConfig,
  LocalCommandChildProcess,
  LocalCommandSpawnFn,
  ParsedLocalCommandOutput,
} from './local-command-adapter.js';
export type { AnthropicModelAdapterConfig } from './anthropic-model-adapter.js';
export type { OpenAIModelAdapterConfig } from './openai-model-adapter.js';
export type { GeminiModelAdapterConfig } from './gemini-model-adapter.js';
export type {
  OpenRouterResponseCacheConfig,
  OpenRouterResponseCacheOption,
} from './openrouter-cache.js';
export type {
  ExecutionAdapter,
  ExecutionCapabilities,
  ExecutionNegotiation,
  ExecutionNegotiationReason,
  ExecutionRequest,
  ExecutionRequirements,
  ExecutionResult,
  ExecutionStreamError,
  ExecutionStreamEvent,
  ExecutionToolDescriptor,
  ExecutionToolResult,
  ExecutionTrace,
  ExecutionTraceEvent,
  ExecutionUsage,
} from './types.js';
