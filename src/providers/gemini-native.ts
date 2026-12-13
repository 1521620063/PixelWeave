import { requestJson } from "../util/http.js";
import { loadImageInput } from "../util/image.js";
import { joinUrl } from "../util/url.js";
import type { GenerateParams, ImageResult, ProviderConfig, ProviderResult } from "./types.js";

/**
 * Google Gemini 原生协议
 * POST {base}/models/{model}:generateContent
 * base 形如 https://generativelanguage.googleapis.com/v1beta
 */

interface GeminiPart {
  text?: string;
  inlineData?: { mimeType?: string; data?: string };
  inline_data?: { mimeType?: string; data?: string };
}

interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: GeminiPart[]; role?: string };
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
  error?: { message?: string; status?: string; code?: number };
}

function modelPath(cfg: ProviderConfig, model: string): string {
  const m = model.startsWith("models/") ? model.slice("models/".length) : model;
  return `/models/${m}:generateContent`;
}

export async function generate(cfg: ProviderConfig, params: GenerateParams, workdir: string): Promise<ProviderResult> {
  const model = params.model ?? cfg.defaultModel ?? "gemini-2.5-flash-image";
  const url = joinUrl(cfg.baseUrl, modelPath(cfg, model));
  const headers = { "x-goog-api-key": cfg.apiKey, ...cfg.headers };

  const parts: Array<Record<string, unknown>> = [{ text: params.prompt }];
  for (const img of params.images ?? []) {
    const { mimeType, base64 } = await loadImageInput(img, workdir);
    parts.push({ inlineData: { mimeType, data: base64 } });
  }

  const imageConfig: Record<string, unknown> = {};
  if (params.aspectRatio) imageConfig["aspectRatio"] = params.aspectRatio;
  if (params.size) imageConfig["imageSize"] = /^\d+x\d+$/i.test(params.size) ? params.size : params.size;

  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts }],
    generationConfig: {
      responseModalities: ["TEXT", "IMAGE"],
      ...(Object.keys(imageConfig).length ? { imageConfig } : {}),
    },
  };
  if (params.extra) Object.assign(body, params.extra);

  const payload = await requestJson<GeminiResponse>({ url, headers, body, timeoutMs: 300_000 });

  const cand = payload.candidates?.[0];
  const images: ImageResult[] = [];
  const texts: string[] = [];
  for (const part of cand?.content?.parts ?? []) {
    const inline = part.inlineData ?? part.inline_data;
    if (inline?.data) {
      images.push({
        kind: "buffer",
        buffer: Buffer.from(inline.data, "base64"),
        mimeType: inline.mimeType ?? "image/png",
      });
    }
    if (part.text) texts.push(part.text);
  }

  if (images.length === 0) {
    const reason = payload.promptFeedback?.blockReason ?? cand?.finishReason;
    return {
      images: [],
      text: `${texts.join("\n")}${reason ? `\n[finishReason=${reason}]` : ""}`.trim(),
      raw: payload,
    };
  }
  return { images, text: texts.join("\n") || undefined, raw: payload };
}