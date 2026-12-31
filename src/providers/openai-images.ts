import { requestJson, requestMultipart } from "../util/http.js";
import { loadImageInput } from "../util/image.js";
import { joinUrl, parseSize } from "../util/url.js";
import type { GenerateParams, ImageResult, ProviderConfig, ProviderResult } from "./types.js";

/**
 * OpenAI Images 协议（DALL·E / gpt-image / xAI Grok / 绝大多数聚合中转站）
 * POST {base}/images/generations
 * POST {base}/images/edits (multipart)
 */

interface ImagesResponse {
  data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
  error?: unknown;
}

function toResults(payload: ImagesResponse): ImageResult[] {
  const out: ImageResult[] = [];
  for (const item of payload.data ?? []) {
    if (item.b64_json) {
      out.push({ kind: "buffer", buffer: Buffer.from(item.b64_json, "base64"), revisedPrompt: item.revised_prompt });
    } else if (item.url) {
      out.push({ kind: "url", url: item.url, revisedPrompt: item.revised_prompt });
    }
  }
  if (out.length === 0) throw new Error(`响应中没有图片：${JSON.stringify(payload).slice(0, 500)}`);
  return out;
}

/** 剔除厂商不认识的参数后重试（聚合站各家参数支持度差异很大）。 */
async function postWithParamFallback<T>(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ payload: T; dropped: string[] }> {
  const dropped: string[] = [];
  let current = { ...body };
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const payload = await requestJson<T>({ url, headers, body: current, timeoutMs });
      return { payload, dropped };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const m =
        /(unknown|unsupported|unrecognized|invalid|not support|不支持|未知)[^"'。\n]{0,40}?["'`]?([a-z_][a-z0-9_]{2,30})["'`]?/i.exec(
          msg,
        );
      const culprit = m?.[2];
      if (/^HTTP (400|422):/.test(msg) && culprit && !["model", "prompt", "quality", "image", "size", "aspect_ratio", "n"].includes(culprit) && culprit in current && !dropped.includes(culprit)) {
        delete current[culprit];
        dropped.push(culprit);
        continue;
      }
      throw err;
    }
  }
  throw new Error("参数降级重试次数用尽");
}

function imageQuality(cfg: ProviderConfig, params: GenerateParams): string | undefined {
  const value = params.extra?.quality;
  if (typeof value === "string") return value;
  return (params.model ?? cfg.defaultModel)?.startsWith("gpt-image-") ? "high" : undefined;
}

export async function generate(cfg: ProviderConfig, params: GenerateParams): Promise<ProviderResult> {
  const url = joinUrl(cfg.baseUrl, "/images/generations");
  const headers = { authorization: `Bearer ${cfg.apiKey}`, ...cfg.headers };

  const size = params.size ?? (params.aspectRatio ? undefined : undefined);
  const body: Record<string, unknown> = {
    model: params.model ?? cfg.defaultModel,
    prompt: params.prompt,
  };
  // This gateway accepts minimal single-image GPT requests.
  const minimal = cfg.name === 'codex-images' && String(body.model).startsWith('gpt-image-');
  if (!minimal || (params.n ?? 1) !== 1) {
    body.n = params.n ?? 1;
  }
  if (size) body["size"] = size.replace("*", "x");
  if (params.aspectRatio && !params.size) body["aspect_ratio"] = params.aspectRatio;
  if (params.seed !== undefined) body["seed"] = params.seed;
  if (params.images?.length) body["image"] = params.images.length === 1 ? params.images[0] : params.images;
  if (params.extra) Object.assign(body, params.extra);
  const quality = imageQuality(cfg, params);
  if (quality) body.quality = quality;

  const { payload } = await postWithParamFallback<ImagesResponse>(url, headers, body, 300_000);
  return { images: toResults(payload), raw: payload };
}

export async function edit(cfg: ProviderConfig, params: GenerateParams, workdir: string): Promise<ProviderResult> {
  if (!params.images?.length) throw new Error("openai-images 的编辑需要至少一张参考图");
  const url = joinUrl(cfg.baseUrl, "/images/edits");
  const headers = { authorization: `Bearer ${cfg.apiKey}`, ...cfg.headers };

  const form = new FormData();
  form.append("model", params.model ?? cfg.defaultModel ?? "gpt-image-1");
  form.append("prompt", params.prompt);
  const quality = imageQuality(cfg, params);
  if (quality) form.append("quality", quality);
  form.append("n", String(params.n ?? 1));
  const size = parseSize(params.size);
  if (size) form.append("size", `${size.width}x${size.height}`);

  for (const [idx, img] of params.images.entries()) {
    const { mimeType, base64 } = await loadImageInput(img, workdir);
    const ext = mimeType.split("/")[1] ?? "png";
    const blob = new Blob([Buffer.from(base64, "base64")], { type: mimeType });
    form.append(params.images.length > 1 ? "image[]" : "image", blob, `input-${idx}.${ext}`);
  }

  const payload = await requestMultipart<ImagesResponse>({ url, headers, form, timeoutMs: 600_000 });
  return { images: toResults(payload), raw: payload };
}
