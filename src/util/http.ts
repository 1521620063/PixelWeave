/** 从各种厂商错误体里尽量抽出一条人类可读的信息。 */
export function extractErrorMessage(status: number, bodyText: string): string {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const err = parsed["error"] as Record<string, unknown> | string | undefined;
    if (typeof err === "string") return `HTTP ${status}: ${err}`;
    if (err && typeof err === "object") {
      const msg = err["message"] ?? err["msg"] ?? err["code"];
      if (msg) return `HTTP ${status}: ${String(msg)}`;
    }
    const direct = parsed["message"] ?? parsed["msg"] ?? parsed["base_resp"];
    if (direct) return `HTTP ${status}: ${JSON.stringify(direct)}`;
  } catch {
    /* 非 JSON，直接截断原文 */
  }
  return `HTTP ${status}: ${bodyText.slice(0, 500)}`;
}

export interface JsonRequestOptions {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

/** 发 JSON 请求并解析 JSON，错误时抛带厂商原文的异常。 */
export async function requestJson<T = unknown>(opts: JsonRequestOptions): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(opts.url, {
      method: opts.method ?? "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        ...opts.headers,
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(extractErrorMessage(res.status, text));
    if (!text) return {} as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`响应不是合法 JSON: ${text.slice(0, 300)}`);
    }
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`请求超时（${timeoutMs}ms）：${opts.url}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** 发 multipart 请求（OpenAI images/edits 等）。 */
export async function requestMultipart<T = unknown>(opts: {
  url: string;
  headers?: Record<string, string>;
  form: FormData;
  timeoutMs?: number;
}): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(opts.url, {
      method: "POST",
      headers: { accept: "application/json", ...opts.headers },
      body: opts.form,
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(extractErrorMessage(res.status, text));
    if (!text) return {} as T;
    return JSON.parse(text) as T;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`请求超时（${timeoutMs}ms）：${opts.url}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** 轮询等待异步任务完成。 */
export async function poll<T>(
  fn: () => Promise<{ done: boolean; value?: T; error?: string }>,
  intervalMs = 2000,
  timeoutMs = 180_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = await fn();
    if (r.done) {
      if (r.error) throw new Error(r.error);
      return r.value as T;
    }
    if (Date.now() > deadline) throw new Error(`异步任务超时（${timeoutMs}ms）`);
    await new Promise((res) => setTimeout(res, intervalMs));
  }
}