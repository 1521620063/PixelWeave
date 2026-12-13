import { requestJson } from "../util/http.js";
import { joinUrl } from "../util/url.js";
import type { GenerateParams, ImageResult, ProviderConfig, ProviderResult } from "./types.js";

/**
 * MiniMax 图像生成（image-01）
 * POST {base}/image_generation   base = https://api.minimaxi.com/v1
 * 返回 data.image_base64[] 或 data.image_urls[]；base_resp.status_code 非 0 即失败。
 * 若账号需要 GroupId，可写在 baseUrl 上（...?GroupId=xxx）或 cfg.extraQuery。
 */

interface MiniMaxResp {
  data?: { image_base64?: string[]; image_urls?: string[] };
  base_resp?: { status_code?: number; status_msg?: string };
  id?: string;
}

function withGroupId(cfg: ProviderConfig, url: string): string {
  const gid = (cfg.headers?.["x-group-id"] ?? cfg.headers?.["X-Group-Id"]) as string | undefined;
  if (!gid) return url;
  const u = new URL(url);
  if (!u.searchParams.has("GroupId")) u.searchParams.set("GroupId", gid);
  return u.toString();
}

export async function generate(cfg: ProviderConfig, params: GenerateParams): Promise<ProviderResult> {
  const url = withGroupId(cfg, joinUrl(cfg.baseUrl, "/image_generation"));
  const headers = { authorization: `Bearer ${cfg.apiKey}`, ...cfg.headers };

  const body: Record<string, unknown> = {
    model: params.model ?? cfg.defaultModel ?? "image-01",
    prompt: params.prompt,
    response_format: "base64",
    n: params.n ?? 1,
  };
  if (params.aspectRatio) body["aspect_ratio"] = params.aspectRatio;
  if (params.seed !== undefined) body["seed"] = params.seed;
  if (params.promptExtend !== undefined) body["prompt_optimizer"] = params.promptExtend;
  if (params.watermark !== undefined) body["aigc_watermark"] = params.watermark;
  if (params.extra) Object.assign(body, params.extra);

  const payload = await requestJson<MiniMaxResp>({ url, headers, body, timeoutMs: 180_000 });
  const code = payload.base_resp?.status_code;
  if (code !== undefined && code !== 0) {
    throw new Error(`MiniMax 返回错误 ${code}: ${payload.base_resp?.status_msg ?? "unknown"}`);
  }

  const images: ImageResult[] = [];
  for (const b64 of payload.data?.image_base64 ?? []) {
    images.push({ kind: "buffer", buffer: Buffer.from(b64, "base64") });
  }
  for (const u of payload.data?.image_urls ?? []) images.push({ kind: "url", url: u });
  if (images.length === 0) throw new Error(`MiniMax 未返回图片：${JSON.stringify(payload).slice(0, 400)}`);
  return { images, raw: payload };
}