import { requestJson } from "../util/http.js";
import { loadImageInput } from "../util/image.js";
import { joinUrl } from "../util/url.js";
import type { GenerateParams, ImageResult, ProviderConfig, ProviderResult } from "./types.js";

/**
 * OpenAI Chat Completions 多模态出图（Gemini 兼容层、部分聚合站的主推形态）
 * POST {base}/chat/completions  body: { modalities: ["image","text"], messages: [...] }
 *
 * 返回结构在不同中转站差异极大，这里做多路兜底解析：
 *  1) message.images[].image_url.url
 *  2) message.content[] 数组中的 image_url / inlineData
 *  3) content 文本里的 data:image/...;base64, 与裸图片链接
 */

const DATA_URI_RE = /data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=\r\n]+)/gi;
const MD_IMAGE_RE = /!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/gi;
const BARE_IMAGE_URL_RE = /(https?:\/\/[^\s"')]+\.(?:png|jpe?g|webp|gif)(?:\?[^\s"')]*)?)/gi;

interface ChatResponse {
  choices?: Array<{
    message?: {
      content?: string | Array<Record<string, unknown>>;
      images?: Array<{ image_url?: { url?: string } | string; url?: string }>;
    };
  }>;
  error?: unknown;
}

function pushDataUri(uri: string, out: ImageResult[]): void {
  const m = /^data:(image\/[a-z+.-]+);base64,(.+)$/is.exec(uri);
  if (m?.[1] && m[2]) {
    out.push({ kind: "buffer", buffer: Buffer.from(m[2].replace(/\s/g, ""), "base64"), mimeType: m[1] });
  } else if (/^https?:\/\//i.test(uri)) {
    out.push({ kind: "url", url: uri });
  }
}

function collectText(text: string, out: ImageResult[]): void {
  for (const m of text.matchAll(DATA_URI_RE)) pushDataUri(`data:${m[1]};base64,${m[2]}`, out);
  for (const m of text.matchAll(MD_IMAGE_RE)) if (m[1]) out.push({ kind: "url", url: m[1] });
  if (out.length === 0) {
    for (const m of text.matchAll(BARE_IMAGE_URL_RE)) if (m[1]) out.push({ kind: "url", url: m[1] });
  }
}

function parseImages(payload: ChatResponse): { images: ImageResult[]; text?: string } {
  const msg = payload.choices?.[0]?.message;
  const images: ImageResult[] = [];
  let text: string | undefined;

  for (const item of msg?.images ?? []) {
    const url = typeof item.image_url === "string" ? item.image_url : (item.image_url?.url ?? item.url);
    if (url) pushDataUri(url, images);
  }

  const content = msg?.content;
  if (typeof content === "string") {
    text = content;
    collectText(content, images);
  } else if (Array.isArray(content)) {
    const texts: string[] = [];
    for (const part of content) {
      const type = String(part["type"] ?? "");
      const imageUrl = part["image_url"];
      if (type === "image_url" || type === "image") {
        const u =
          typeof imageUrl === "string"
            ? imageUrl
            : (imageUrl as { url?: string } | undefined)?.url ?? (part["url"] as string | undefined);
        if (u) pushDataUri(u, images);
      }
      const inline = (part["inlineData"] ?? part["inline_data"]) as
        | { mimeType?: string; data?: string }
        | undefined;
      if (inline?.data) {
        images.push({
          kind: "buffer",
          buffer: Buffer.from(inline.data, "base64"),
          mimeType: inline.mimeType ?? "image/png",
        });
      }
      if (typeof part["text"] === "string") texts.push(part["text"] as string);
    }
    if (texts.length) {
      text = texts.join("\n");
      if (images.length === 0) collectText(text, images);
    }
  }

  return { images, text };
}

export async function generate(cfg: ProviderConfig, params: GenerateParams, workdir: string): Promise<ProviderResult> {
  const url = joinUrl(cfg.baseUrl, "/chat/completions");
  const headers = { authorization: `Bearer ${cfg.apiKey}`, ...cfg.headers };

  type Part =
    | { type: "text"; text: string }
    | { type: "image_url"; image_url: { url: string } };

  const parts: Part[] = [{ type: "text", text: params.prompt }];
  for (const img of params.images ?? []) {
    const { mimeType, base64 } = await loadImageInput(img, workdir);
    parts.push({ type: "image_url", image_url: { url: `data:${mimeType};base64,${base64}` } });
  }

  const body: Record<string, unknown> = {
    model: params.model ?? cfg.defaultModel,
    messages: [{ role: "user", content: parts.length === 1 ? params.prompt : parts }],
    modalities: ["image", "text"],
  };
  if (params.n && params.n > 1) body["n"] = params.n;
  if (params.size) body.size = params.size;
  else if (params.aspectRatio) body.aspect_ratio = params.aspectRatio;
  if (params.seed !== undefined) body.seed = params.seed;
  if (params.extra) Object.assign(body, params.extra);

  const payload = await requestJson<ChatResponse>({ url, headers, body, timeoutMs: 600_000 });
  const { images, text } = parseImages(payload);

  if (images.length === 0) {
    return {
      images: [],
      text: text ?? JSON.stringify(payload).slice(0, 800),
      raw: payload,
    };
  }
  return { images, text, raw: payload };
}