import {
  DEFAULT_MAX_TOKENS,
  type ModelDescriptor,
  type ProviderPreset,
  type ProviderProfile,
  type WireFormat,
} from '../schemas/provider.js';

export const DEFAULT_PROVIDER_PRESET_ID = 'custom' as const;

export const WIRE_FORMAT_META: Readonly<
  Record<WireFormat, { label: string; endpointHint: string; description: string }>
> = Object.freeze({
  'openai-chat': {
    label: 'OpenAI Chat Completions',
    endpointHint: 'POST {baseUrl}/chat/completions',
    description: '最通用协议，兼容 OpenAI、DeepSeek、OpenRouter、Qwen、Kimi、GLM、Ollama 及各类兼容中转',
  },
  'openai-responses': {
    label: 'OpenAI Responses API',
    endpointHint: 'POST {baseUrl}/responses',
    description: 'OpenAI 新一代流式事件与推理摘要协议，适配 GPT-5 / o3 及兼容 Responses 通道',
  },
  'anthropic-messages': {
    label: 'Anthropic Messages API',
    endpointHint: 'POST {baseUrl}/v1/messages',
    description: '原生 Claude 协议，支持 Extended Thinking 思考块与原生 tool_use',
  },
  'google-gemini': {
    label: 'Google Gemini API',
    endpointHint: 'POST {baseUrl}/v1beta/models/{model}:streamGenerateContent?alt=sse',
    description: '原生 Gemini 协议，支持思考块、functionCall 与 x-goog-api-key 头鉴权',
  },
  'prompt-fallback': {
    label: '兼容降级（无原生 Tools）',
    endpointHint: 'POST {baseUrl}/chat/completions',
    description: '通过结构化工具信封驱动闭环，适配不支持原生 Function Calling 的中转或小模型',
  },
});

const md = (id: string, label: string, supportsReasoning: boolean, contextWindow?: number): ModelDescriptor => ({
  id,
  label,
  ...(contextWindow ? { contextWindow } : {}),
  supportsTools: true,
  supportsReasoning,
  supportsStreaming: true,
});

export const PROVIDER_PRESETS: readonly ProviderPreset[] = Object.freeze([
  {
    id: 'custom', name: '自定义供应商', category: 'custom',
    description: '自定义任意协议、Base URL、Header 与模型名称（支持所有 5 种格式）',
    defaultWireFormat: 'openai-chat',
    supportedWireFormats: ['openai-chat', 'openai-responses', 'anthropic-messages', 'google-gemini', 'prompt-fallback'],
    defaultBaseUrl: 'https://api.example.com/v1', modelsPath: '/models', defaultModels: [],
  },
  {
    id: 'openai', name: 'OpenAI', category: 'global',
    description: 'OpenAI 官方接口，支持 Responses API 与 Chat Completions 双协议',
    defaultWireFormat: 'openai-responses', supportedWireFormats: ['openai-responses', 'openai-chat'],
    defaultBaseUrl: 'https://api.openai.com/v1', modelsPath: '/models',
    defaultModels: [
      md('gpt-5', 'GPT-5', true, 400000),
      md('gpt-5-mini', 'GPT-5 Mini', true, 400000),
      md('gpt-4.1', 'GPT-4.1', false, 1000000),
      md('o4-mini', 'o4-mini', true, 200000),
    ],
  },
  {
    id: 'anthropic', name: 'Anthropic (Claude)', category: 'global',
    description: 'Claude 原生 Messages API（浏览器直连自动附带 anthropic-dangerous-direct-browser-access）',
    defaultWireFormat: 'anthropic-messages', supportedWireFormats: ['anthropic-messages'],
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModels: [
      md('claude-sonnet-4-5-20250929', 'Claude Sonnet 4.5', true, 200000),
      md('claude-opus-4-1-20250805', 'Claude Opus 4.1', true, 200000),
      md('claude-haiku-4-5-20251001', 'Claude Haiku 4.5', true, 200000),
    ],
  },
  {
    id: 'google-gemini', name: 'Google Gemini', category: 'global',
    description: 'Google AI Studio / Gemini 原生流式协议（Header 传 Key，不拼入 URL）',
    defaultWireFormat: 'google-gemini', supportedWireFormats: ['google-gemini', 'openai-chat'],
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    defaultModels: [
      md('gemini-2.5-pro', 'Gemini 2.5 Pro', true, 1048576),
      md('gemini-2.5-flash', 'Gemini 2.5 Flash', true, 1048576),
    ],
  },
  {
    id: 'deepseek', name: 'DeepSeek', category: 'china',
    description: 'DeepSeek 官方 API，原生支持推理流 reasoning_content 与中文长文创作',
    defaultWireFormat: 'openai-chat', supportedWireFormats: ['openai-chat', 'anthropic-messages'],
    defaultBaseUrl: 'https://api.deepseek.com/v1', modelsPath: '/models',
    defaultModels: [
      md('deepseek-chat', 'DeepSeek V3 Chat', false, 128000),
      md('deepseek-reasoner', 'DeepSeek Reasoner', true, 128000),
    ],
  },
  {
    id: 'openrouter', name: 'OpenRouter', category: 'proxy',
    description: '一站式多模型聚合，原生支持浏览器 CORS 直连',
    defaultWireFormat: 'openai-chat', supportedWireFormats: ['openai-chat', 'openai-responses'],
    defaultBaseUrl: 'https://openrouter.ai/api/v1', modelsPath: '/models',
    defaultModels: [
      md('anthropic/claude-sonnet-4.5', 'Claude Sonnet 4.5 (OR)', true),
      md('google/gemini-2.5-pro', 'Gemini 2.5 Pro (OR)', true),
      md('deepseek/deepseek-chat-v3-0324', 'DeepSeek V3 (OR)', false),
    ],
  },
  {
    id: 'xai', name: 'xAI (Grok)', category: 'global',
    description: 'xAI 官方接口，支持 Chat Completions 与 Responses 协议',
    defaultWireFormat: 'openai-chat', supportedWireFormats: ['openai-chat', 'openai-responses'],
    defaultBaseUrl: 'https://api.x.ai/v1', modelsPath: '/models',
    defaultModels: [md('grok-4', 'Grok 4', true), md('grok-3-mini', 'Grok 3 Mini', true)],
  },
  {
    id: 'dashscope', name: '阿里云百炼 (Qwen)', category: 'china',
    description: '通义千问 OpenAI 兼容模式',
    defaultWireFormat: 'openai-chat', supportedWireFormats: ['openai-chat'],
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelsPath: '/models',
    defaultModels: [md('qwen-max', 'Qwen Max', false), md('qwen-plus', 'Qwen Plus', true)],
  },
  {
    id: 'moonshot', name: '月之暗面 (Kimi)', category: 'china',
    description: 'Kimi 长上下文中文写作接口',
    defaultWireFormat: 'openai-chat', supportedWireFormats: ['openai-chat'],
    defaultBaseUrl: 'https://api.moonshot.cn/v1', modelsPath: '/models',
    defaultModels: [md('kimi-k2-0905-preview', 'Kimi K2', false), md('moonshot-v1-128k', 'Moonshot 128K', false)],
  },
  {
    id: 'zhipu', name: '智谱 AI (GLM)', category: 'china',
    description: '智谱开放平台 OpenAI 兼容端点',
    defaultWireFormat: 'openai-chat', supportedWireFormats: ['openai-chat'],
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModels: [md('glm-5', 'GLM-5', true), md('glm-4.6', 'GLM-4.6', true), md('glm-4.5-air', 'GLM-4.5 Air', false)],
  },
  {
    id: 'siliconflow', name: '硅基流动 (SiliconFlow)', category: 'china',
    description: '国内高速开源模型 API 聚合',
    defaultWireFormat: 'openai-chat', supportedWireFormats: ['openai-chat'],
    defaultBaseUrl: 'https://api.siliconflow.cn/v1', modelsPath: '/models',
    defaultModels: [md('deepseek-ai/DeepSeek-V3', 'DeepSeek V3', false), md('Qwen/Qwen3-32B', 'Qwen3-32B', true)],
  },
  {
    id: 'ollama', name: 'Ollama (本机模型)', category: 'local',
    description: '本机 Ollama OpenAI 兼容端点（需配置 OLLAMA_ORIGINS 放行当前站点）',
    defaultWireFormat: 'openai-chat', supportedWireFormats: ['openai-chat', 'prompt-fallback'],
    defaultBaseUrl: 'http://127.0.0.1:11434/v1', modelsPath: '/models',
    defaultModels: [md('qwen3:14b', 'Qwen3 14B', true)],
  },
]);

export function findProviderPreset(presetId: string): ProviderPreset {
  return (
    PROVIDER_PRESETS.find((p) => p.id === presetId) ??
    PROVIDER_PRESETS.find((p) => p.id === DEFAULT_PROVIDER_PRESET_ID) ??
    PROVIDER_PRESETS[0]!
  );
}

export function createProfileFromPreset(
  presetId: string = DEFAULT_PROVIDER_PRESET_ID,
  id: string = 'default',
): ProviderProfile {
  const preset = findProviderPreset(presetId || DEFAULT_PROVIDER_PRESET_ID);
  const now = new Date().toISOString();
  return {
    id,
    presetId: preset.id,
    name: preset.name,
    wireFormat: preset.defaultWireFormat,
    baseUrl: preset.defaultBaseUrl,
    apiKey: '',
    keyStorage: 'session',
    model: preset.defaultModels[0]?.id ?? '',
    availableModels: [...preset.defaultModels],
    customHeaders: [],
    anthropicDirectBrowserAccess: true,
    supportsTools: preset.defaultWireFormat !== 'prompt-fallback',
    parameters: { temperature: 0.65, maxTokens: DEFAULT_MAX_TOKENS },
    createdAt: now,
    updatedAt: now,
  };
}
