import { poll, requestJson } from "../util/http.js";
import { aspectToSize, joinUrl } from "../util/url.js";
import type { GenerateParams, ImageResult, ProviderConfig, ProviderResult } from "./types.js";

/**
 * 阿里云百炼 / 通义万相（DashScope）
 * 1) POST {base}/services/aigc/text2image/image-synthesis  (Header: X-DashScope-Async: enable) -> task_id
 * 2) GET  {base}/tasks/{task_id} 轮询到 SUCCEEDED
 * base = https://dashscope.aliyuncs.com/api/v1
 */

interface CreateResp {
  output?: { task_id?: string; task_status?: string };
  request_id?: string;
  code?: string;
  message?: string;
}

interface TaskResp {
  output?: {
    task_id?: string;
    task_status?: string;
    results?: Array<{ url?: string; code?: string; message?: string }>;
  };
  code?: string;
  message?: string;
}

export async function generate(cfg: ProviderConfig, params: GenerateParams): Promise<ProviderResult> {
  const headers = {
    authorization: `Bearer ${cfg.apiKey}`,
    "x-dashscope-async": "enable",
    ...cfg.headers,
  };

  let size: string | undefined;
  if (params.size) size = params.size.replace(/x/i, "*");
  else if (params.aspectRatio) {
    const { width, height } = aspectToSize(params.aspectRatio, 1024);
    size = `${width}*${height}`;
  }

  const input: Record<string, unknown> = { prompt: params.prompt };
  if (params.negativePrompt) input["negative_prompt"] = params.negativePrompt;

  const parameters: Record<string, unknown> = { n: params.n ?? 1 };
  if (size) parameters["size"] = size;
  if (params.seed !== undefined) parameters["seed"] = params.seed;
  if (params.promptExtend !== undefined) parameters["prompt_extend"] = params.promptExtend;
  if (params.watermark !== undefined) parameters["watermark"] = params.watermark;

  const createUrl = joinUrl(cfg.baseUrl, "/services/aigc/text2image/image-synthesis");
  const created = await requestJson<CreateResp>({
    url: createUrl,
    headers,
    body: { model: params.model ?? cfg.defaultModel, input, parameters },
    timeoutMs: 600_000,
  });
  const taskId = created.output?.task_id;
  if (!taskId) throw new Error(`万相未返回 task_id：${JSON.stringify(created).slice(0, 400)}`);

  const taskUrl = joinUrl(cfg.baseUrl, `/tasks/${taskId}`);
  const result = await poll<TaskResp>(
    async () => {
      const r = await requestJson<TaskResp>({
        url: taskUrl,
        method: "GET",
        headers: { authorization: `Bearer ${cfg.apiKey}`, ...cfg.headers },
        timeoutMs: 600_000,
      });
      const status = r.output?.task_status;
      if (status === "SUCCEEDED") return { done: true, value: r };
      if (status === "FAILED" || status === "CANCELED" || status === "UNKNOWN") {
        return { done: true, error: `万相任务失败：${JSON.stringify(r).slice(0, 400)}` };
      }
      return { done: false };
    },
    cfg.pollIntervalMs ?? 2000,
    cfg.pollTimeoutMs ?? 600_000,
  );

  const images: ImageResult[] = (result.output?.results ?? [])
    .filter((x) => x.url)
    .map((x) => ({ kind: "url" as const, url: x.url! }));
  if (images.length === 0) throw new Error(`万相任务完成但无图片：${JSON.stringify(result).slice(0, 400)}`);
  return { images, taskId, raw: result };
}

/** 查询万相任务（供 get_task 工具使用）。 */
export async function getTask(cfg: ProviderConfig, taskId: string): Promise<ProviderResult> {
  const r = await requestJson<TaskResp>({
    url: joinUrl(cfg.baseUrl, `/tasks/${taskId}`),
    method: "GET",
    headers: { authorization: `Bearer ${cfg.apiKey}`, ...cfg.headers },
    timeoutMs: 600_000,
  });
  const images: ImageResult[] = (r.output?.results ?? [])
    .filter((x) => x.url)
    .map((x) => ({ kind: "url" as const, url: x.url! }));
  return { images, taskId, text: r.output?.task_status, raw: r };
}