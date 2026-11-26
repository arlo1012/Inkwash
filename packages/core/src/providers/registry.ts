import type { ProviderPreset, ProviderProfile, WireFormat } from '../schemas/provider.js';

export const WIRE_FORMAT_META: Readonly<
  Record<WireFormat, { label: string; endpointHint: string; description: string }>
> = Object.freeze({
  'openai-chat': {
    label: 'OpenAI Chat Completions',
    endpointHint: 'POST {baseUrl}/chat/completions',
    description: '最通用协议，兼容 自定义代理、OpenAI、DeepSeek、OpenRouter、Qwen、Kimi、GLM、Ollama 等',
  },
  'openai-responses': {
    label: 'OpenAI Responses API',
    endpointHint: 'POST {baseUrl}/responses',
    description: 'OpenAI 新一代流式事件与推理摘要协议，适配 GPT-5 / o3 / 自定义代理 Responses 通道',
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

export const PROVIDER_PRESETS: readonly ProviderPreset[] = Object.freeze([
  {
    id: 'custom-proxy',
    name: '自定义代理 代理 (OpenAI-Compatible Proxy)',
    category: 'proxy',
    description: '自建 自定义代理 统一代理，可切换 OpenAI Chat / Responses / Claude / Gemini 四种协议通道',
    defaultWireFormat: 'openai-chat',
    supportedWireFormats: [
      'openai-chat',
      'openai-responses',
      'anthropic-messages',
      'google-gemini',
      'prompt-fallback',
    ],
    defaultBaseUrl: 'http://127.0.0.1:8317/v1',
    modelsPath: '/models',
    defaultModels: [
      { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5 (自定义代理)', supportsTools: true, supportsReasoning: true, supportsStreaming: true },
      { id: 'gpt-5', label: 'GPT-5 (自定义代理)', supportsTools: true, supportsReasoning: true, supportsStreaming: true },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro (自定义代理)', supportsTools: true, supportsReasoning: true, supportsStreaming: true },
      { id: 'deepseek-chat', label: 'DeepSeek Chat (自定义代理)', supportsTools: true, supportsReasoning: false, supportsStreaming: true },
    ],
    corsHint: '请确认你的 自定义代理 代理或反代已放行当前前端域名的 CORS 请求头。',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    category: 'global',
    description: 'OpenAI 官方接口，支持 Responses API 与 Chat Completions 双协议',
    defaultWireFormat: 'openai-responses',
    supportedWireFormats: ['openai-responses', 'openai-chat'],
    defaultBaseUrl: 'https://api.openai.com/v1',
    modelsPath: '/models',
    defaultModels: [
      { id: 'gpt-5', label: 'GPT-5', contextWindow: 400000, supportsTools: true, supportsReasoning: true, supportsStreaming: true },
      { id: 'gpt-4.1', label: 'GPT-4.1', contextWindow: 1000000, supportsTools: true, supportsReasoning: false, supportsStreaming: true },
      { id: 'o4-mini', label: 'o4-mini', contextWindow: 200000, supportsTools: true, supportsReasoning: true, supportsStreaming: true },
    ],
  },
  {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    category: 'global',
    description: 'Claude 原生 Messages API（浏览器直连自动附带 anthropic-dangerous-direct-browser-access）',
    defaultWireFormat: 'anthropic-messages',
    supportedWireFormats: ['anthropic-messages'],
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModels: [
      { id: 'claude-sonnet-4-5-20250929', label: 'Claude Sonnet 4.5', contextWindow: 200000, supportsTools: true, supportsReasoning: true, supportsStreaming: true },
      { id: 'claude-opus-4-1-20250805', label: 'Claude Opus 4.1', contextWindow: 200000, supportsTools: true, supportsReasoning: true, supportsStreaming: true },
      { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5', contextWindow: 200000, supportsTools: true, supportsReasoning: true, supportsStreaming: true },
    ],
  },
  {
    id: 'google-gemini',
    name: 'Google Gemini',
    category: 'global',
    description: 'Google AI Studio / Gemini 原生流式协议（Header 传 Key，不拼入 URL）',
    defaultWireFormat: 'google-gemini',
    supportedWireFormats: ['google-gemini', 'openai-chat'],
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    defaultModels: [
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', contextWindow: 1048576, supportsTools: true, supportsReasoning: true, supportsStreaming: true },
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', contextWindow: 1048576, supportsTools: true, supportsReasoning: true, supportsStreaming: true },
    ],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    category: 'china',
    description: 'DeepSeek 官方 API，原生支持推理流 reasoning_content 与中文长文创作',
    defaultWireFormat: 'openai-chat',
    supportedWireFormats: ['openai-chat', 'anthropic-messages'],
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    modelsPath: '/models',
    defaultModels: [
      { id: 'deepseek-chat', label: 'DeepSeek V3 Chat', contextWindow: 128000, supportsTools: true, supportsReasoning: false, supportsStreaming: true },
      { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner', contextWindow: 128000, supportsTools: true, supportsReasoning: true, supportsStreaming: true },
    ],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    category: 'proxy',
    description: '一站式多模型聚合，原生支持浏览器 CORS 直连',
    defaultWireFormat: 'openai-chat',
    supportedWireFormats: ['openai-chat', 'openai-responses'],
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    modelsPath: '/models',
    defaultModels: [
      { id: 'anthropic/claude-sonnet-4.5', label: 'Claude Sonnet 4.5 (OR)', supportsTools: true, supportsReasoning: true, supportsStreaming: true },
      { id: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro (OR)', supportsTools: true, supportsReasoning: true, supportsStreaming: true },
      { id: 'deepseek/deepseek-chat-v3-0324', label: 'DeepSeek V3 (OR)', supportsTools: true, supportsReasoning: false, supportsStreaming: true },
    ],
  },
  {
    id: 'xai',
    name: 'xAI (Grok)',
    category: 'global',
    description: 'xAI 官方接口，支持 Chat Completions 与 Responses 协议',
    defaultWireFormat: 'openai-chat',
    supportedWireFormats: ['openai-chat', 'openai-responses'],
    defaultBaseUrl: 'https://api.x.ai/v1',
    modelsPath: '/models',
    defaultModels: [
      { id: 'grok-4', label: 'Grok 4', supportsTools: true, supportsReasoning: true, supportsStreaming: true },
      { id: 'grok-3-mini', label: 'Grok 3 Mini', supportsTools: true, supportsReasoning: true, supportsStreaming: true },
    ],
  },
  {
    id: 'dashscope',
    name: '阿里云百炼 (Qwen)',
    category: 'china',
    description: '通义千问 OpenAI 兼容模式',
    defaultWireFormat: 'openai-chat',
    supportedWireFormats: ['openai-chat'],
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    modelsPath: '/models',
    defaultModels: [
      { id: 'qwen-max', label: 'Qwen Max', supportsTools: true, supportsReasoning: false, supportsStreaming: true },
      { id: 'qwen-plus', label: 'Qwen Plus', supportsTools: true, supportsReasoning: true, supportsStreaming: true },
    ],
  },
  {
    id: 'moonshot',
    name: '月之暗面 (Kimi)',
    category: 'china',
    description: 'Kimi 长上下文中文写作接口',
    defaultWireFormat: 'openai-chat',
    supportedWireFormats: ['openai-chat'],
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    modelsPath: '/models',
    defaultModels: [
      { id: 'kimi-k2-0905-preview', label: 'Kimi K2', supportsTools: true, supportsReasoning: false, supportsStreaming: true },
      { id: 'moonshot-v1-128k', label: 'Moonshot 128K', supportsTools: true, supportsReasoning: false, supportsStreaming: true },
    ],
  },
  {
    id: 'zhipu',
    name: '智谱 AI (GLM)',
    category: 'china',
    description: '智谱开放平台 OpenAI 兼容端点',
    defaultWireFormat: 'openai-chat',
    supportedWireFormats: ['openai-chat'],
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModels: [
      { id: 'glm-4.6', label: 'GLM-4.6', supportsTools: true, supportsReasoning: true, supportsStreaming: true },
      { id: 'glm-4.5-air', label: 'GLM-4.5 Air', supportsTools: true, supportsReasoning: false, supportsStreaming: true },
    ],
  },
  {
    id: 'siliconflow',
    name: '硅基流动 (SiliconFlow)',
    category: 'china',
    description: '国内高速开源模型 API 聚合',
    defaultWireFormat: 'openai-chat',
    supportedWireFormats: ['openai-chat'],
    defaultBaseUrl: 'https://api.siliconflow.cn/v1',
    modelsPath: '/models',
    defaultModels: [
      { id: 'deepseek-ai/DeepSeek-V3', label: 'DeepSeek V3', supportsTools: true, supportsReasoning: false, supportsStreaming: true },
      { id: 'Qwen/Qwen3-32B', label: 'Qwen3-32B', supportsTools: true, supportsReasoning: true, supportsStreaming: true },
    ],
  },
  {
    id: 'ollama',
    name: 'Ollama (本机模型)',
    category: 'local',
    description: '本机 Ollama OpenAI 兼容端点（需配置 OLLAMA_ORIGINS 放行当前站点）',
    defaultWireFormat: 'openai-chat',
    supportedWireFormats: ['openai-chat', 'prompt-fallback'],
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    modelsPath: '/models',
    defaultModels: [
      { id: 'qwen3:14b', label: 'Qwen3 14B', supportsTools: true, supportsReasoning: true, supportsStreaming: true },
    ],
  },
  {
    id: 'custom',
    name: '自定义供应商',
    category: 'custom',
    description: '自定义任意协议、Base URL、Header 与模型名称（支持所有 5 种格式）',
    defaultWireFormat: 'openai-chat',
    supportedWireFormats: [
      'openai-chat',
      'openai-responses',
      'anthropic-messages',
      'google-gemini',
      'prompt-fallback',
    ],
    defaultBaseUrl: 'https://api.example.com/v1',
    modelsPath: '/models',
    defaultModels: [],
  },
]);

export function findProviderPreset(presetId: string): ProviderPreset {
  return (
    PROVIDER_PRESETS.find((p) => p.id === presetId) ??
    PROVIDER_PRESETS[PROVIDER_PRESETS.length - 1]!
  );
}

export function createProfileFromPreset(presetId: string, id: string): ProviderProfile {
  const preset = findProviderPreset(presetId);
  const now = new Date().toISOString();
  const firstModel = preset.defaultModels[0]?.id ?? 'gpt-4.1';
  return {
    id,
    presetId: preset.id,
    name: preset.name,
    wireFormat: preset.defaultWireFormat,
    baseUrl: preset.defaultBaseUrl,
    apiKey: '',
    keyStorage: 'local',
    model: firstModel,
    availableModels: [...preset.defaultModels],
    customHeaders: [],
    anthropicDirectBrowserAccess: true,
    supportsTools: preset.defaultWireFormat !== 'prompt-fallback',
    parameters: {
      temperature: 0.65,
      maxTokens: 4096,
    },
    createdAt: now,
    updatedAt: now,
  };
}
