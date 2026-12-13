import * as ark from "./ark.js";
import * as dashscope from "./dashscope.js";
import * as geminiNative from "./gemini-native.js";
import * as minimax from "./minimax.js";
import * as openaiChat from "./openai-chat.js";
import * as openaiImages from "./openai-images.js";
import type { GenerateParams, Protocol, ProviderConfig, ProviderResult } from "./types.js";

/**
 * 协议 -> 适配器 的路由表。
 * xAI Grok 走 OpenAI Images 兼容协议，因此不单独实现。
 */
export interface Adapter {
  generate(cfg: ProviderConfig, params: GenerateParams, workdir: string): Promise<ProviderResult>;
  edit?(cfg: ProviderConfig, params: GenerateParams, workdir: string): Promise<ProviderResult>;
  getTask?(cfg: ProviderConfig, taskId: string): Promise<ProviderResult>;
}

const ADAPTERS: Record<Protocol, Adapter> = {
  "openai-images": { generate: openaiImages.generate, edit: openaiImages.edit },
  "openai-chat": { generate: openaiChat.generate },
  "gemini-native": { generate: geminiNative.generate },
  ark: { generate: (c, p) => ark.generate(c, p) },
  dashscope: { generate: (c, p) => dashscope.generate(c, p), getTask: dashscope.getTask },
  minimax: { generate: (c, p) => minimax.generate(c, p) },
};

export function adapterFor(protocol: Protocol): Adapter {
  const a = ADAPTERS[protocol];
  if (!a) throw new Error(`未知协议：${protocol}`);
  return a;
}

export const SUPPORTED_PROTOCOLS: Protocol[] = Object.keys(ADAPTERS) as Protocol[];

/**
 * 按模型名推断最合适的协议，用于用户只给模型名、未显式指定 provider 的场景。
 */
export function inferProtocolFromModel(model: string): Protocol | undefined {
  const m = model.toLowerCase();
  if (/grok/.test(m)) return "openai-images";
  if (/^(gemini|imagen|nano-banana)/.test(m)) return "openai-chat";
  if (/seedream|seededit|doubao-.*image/.test(m)) return "ark";
  if (/^wanx|wan2|qwen-image/.test(m)) return "dashscope";
  if (/^image-0\d|minimax/.test(m)) return "minimax";
  if (/^(gpt-image|dall-e|flux|sd|stable|kolors|hunyuan|ideogram|recraft)/.test(m)) return "openai-images";
  return undefined;
}

export const DEFAULT_MODEL_PER_PROTOCOL: Record<Protocol, string> = {
  "openai-images": "gpt-image-1",
  "openai-chat": "gemini-2.5-flash-image",
  "gemini-native": "gemini-2.5-flash-image",
  ark: "doubao-seedream-4-0-250828",
  dashscope: "wanx2.1-t2i-turbo",
  minimax: "image-01",
};