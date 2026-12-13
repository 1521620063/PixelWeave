import { requestJson } from "../util/http.js";
import { aspectToSize, joinUrl, parseSize } from "../util/url.js";
import type { GenerateParams, ImageResult, ProviderConfig, ProviderResult } from "./types.js";

/**
 * 火山方舟 / 豆包 Seedream
 * POST {base}/images/generations   base = https://ark.cn-beijing.volces.com/api/v3
 * size 支持 "1K"/"2K"/"4K" 或 "宽x高"；图生图通过 image 字段（URL 或 data URI）。
 */

interface ArkResponse {
  data?: Array<{ url?: string; b64_json?: string; size?: string }>;
  error?: { message?: string; code?: string };
}

export async function generate(cfg: ProviderConfig, params: GenerateParams): Promise<ProviderResult> {
  const url = joinUrl(cfg.baseUrl, "/images/generations");
  const headers = { authorization: `Bearer ${cfg.apiKey}`, ...cfg.headers };

  let size: string | undefined = params.size;
  if (!size && params.aspectRatio) {
    const { width, height } = aspectToSize(params.aspectRatio, 2048);
    size = `${width}x${height}`;
  }

  const body: Record<string, unknown> = {
    model: params.model ?? cfg.defaultModel,
    prompt: params.prompt,
    response_format: "b64_json",
    sequential_image_generation: "disabled",
  };
  if (size) body["size"] = size;
  if (params.watermark !== undefined) body["watermark"] = params.watermark;
  if (params.seed !== undefined) body["seed"] = params.seed;
  if (params.images?.length) body["image"] = params.images.length === 1 ? params.images[0] : params.images;
  if (params.extra) Object.assign(body, params.extra);

  const payload = await requestJson<ArkResponse>({ url, headers, body, timeoutMs: 300_000 });
  const images: ImageResult[] = [];
  for (const item of payload.data ?? []) {
    if (item.b64_json) images.push({ kind: "buffer", buffer: Buffer.from(item.b64_json, "base64") });
    else if (item.url) images.push({ kind: "url", url: item.url });
  }
  if (images.length === 0) throw new Error(`方舟未返回图片：${JSON.stringify(payload).slice(0, 400)}`);
  return { images, raw: payload };
}

/** 方舟尺寸校验：仅允许 1K/2K/4K 或合法像素组合，避免参数报错。 */
export function normalizeArkSize(size?: string): string | undefined {
  if (!size) return undefined;
  if (/^(1|2|4)K$/i.test(size)) return size.toUpperCase();
  const px = parseSize(size);
  return px ? `${px.width}x${px.height}` : undefined;
}