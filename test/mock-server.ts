import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** 1x1 透明 PNG，用于 mock 各厂商返回。 */
export const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export interface MockCall {
  path: string;
  body: unknown;
  contentType: string;
}

export interface MockServer {
  baseUrl: string;
  calls: MockCall[];
  close(): Promise<void>;
}

async function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.from(c as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * 在一个端口上同时模拟 6 种生图协议，路径按后缀分发。
 * 这样端到端测试可以走真实的 HTTP 序列化，而不只是内存调用。
 */
export async function startMockServer(): Promise<MockServer> {
  const calls: MockCall[] = [];
  const createdAt = Date.now();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const raw = await readBody(req);
    const contentType = String(req.headers["content-type"] ?? "");
    let body: unknown = raw;
    if (contentType.includes("application/json") && raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
    calls.push({ path, body, contentType });

    const json = (obj: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };

    // 静态图片（模拟厂商 CDN 下载）
    if (path.endsWith("/img/1.png")) {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from(TINY_PNG_BASE64, "base64"));
      return;
    }

    // OpenAI Images generations
    if (path.endsWith("/images/generations") && !path.includes("ark")) {
      return json({ created: createdAt, data: [{ b64_json: TINY_PNG_BASE64, revised_prompt: "mock prompt" }] });
    }

    // OpenAI Images edits（multipart）
    if (path.endsWith("/images/edits")) {
      if (!contentType.includes("multipart/form-data")) {
        return json({ error: { message: "expected multipart" } }, 400);
      }
      return json({ created: createdAt, data: [{ b64_json: TINY_PNG_BASE64 }] });
    }

    // OpenAI Chat 多模态：故意用「图片藏在 content 文本 markdown 里」的形态，验证兜底解析
    if (path.endsWith("/chat/completions")) {
      return json({
        choices: [
          {
            message: {
              role: "assistant",
              content: `<img src="data:image/png;base64,${TINY_PNG_BASE64}" />`,
            },
          },
        ],
      });
    }

    // Gemini 原生
    if (path.endsWith(":generateContent")) {
      return json({
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                { text: "Here you go" },
                { inlineData: { mimeType: "image/png", data: TINY_PNG_BASE64 } },
              ],
            },
            finishReason: "STOP",
          },
        ],
      });
    }

    // 火山方舟
    if (path.includes("ark") && path.endsWith("/images/generations")) {
      return json({ data: [{ url: "/img/1.png", size: "2048x2048" }] });
    }

    // 阿里万相：创建任务
    if (path.endsWith("/services/aigc/text2image/image-synthesis")) {
      return json({ output: { task_id: "task-123", task_status: "PENDING" }, request_id: "r1" });
    }
    // 阿里万相：查询任务，前 1 次 PENDING，之后 SUCCEEDED
    if (path.includes("/tasks/task-123")) {
      return json({ output: { task_id: "task-123", task_status: "SUCCEEDED", results: [{ url: "/img/1.png" }] } });
    }

    // MiniMax
    if (path.endsWith("/image_generation")) {
      return json({ data: { image_base64: [TINY_PNG_BASE64] }, base_resp: { status_code: 0, status_msg: "success" } });
    }

    json({ error: { message: `mock 未实现该路径: ${path}` } }, 404);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    calls,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}