#!/usr/bin/env node
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { loadConfig, pickProvider, type AppConfig } from "./config.js";
import { adapterFor, DEFAULT_MODEL_PER_PROTOCOL, inferProtocolFromModel, SUPPORTED_PROTOCOLS } from "./providers/registry.js";
import type { GenerateParams, ImageResult, ProviderConfig } from "./providers/types.js";
import { downloadImage, sanitizeName, sniffImageExt } from "./util/image.js";

const VERSION = "0.1.0";

let cached: AppConfig | undefined;

async function getConfig(): Promise<AppConfig> {
  cached ??= await loadConfig();
  return cached;
}

function stamp(): string {
  const d = new Date();
  const p = (n: number, l = 2) => String(n).padStart(l, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 把结果落盘，返回带扩展名的绝对路径。 */
async function persist(
  cfg: AppConfig,
  result: ImageResult,
  provider: ProviderConfig,
  index: number,
  filename?: string,
): Promise<{ path: string; mimeType: string; base64?: string }> {
  await mkdir(cfg.outputDir, { recursive: true });

  let buffer: Buffer;
  let mimeType = result.mimeType ?? "image/png";
  if (result.kind === "buffer" && result.buffer) {
    buffer = result.buffer;
  } else if (result.kind === "url" && result.url) {
    const dl = await downloadImage(result.url);
    buffer = dl.buffer;
    mimeType = dl.mimeType;
  } else {
    throw new Error("空的图片结果");
  }

  const sniffed = sniffImageExt(buffer);
  const ext = sniffed.ext;
  if (!/^image\//.test(mimeType)) mimeType = sniffed.mime;

  const raw = filename ? sanitizeName(filename).replace(/\.[a-z0-9]+$/i, "") : `${stamp()}-${provider.name}-${index + 1}`;
  const base = raw.replace(/\.+$/, "") || "image";

  // 避免同一秒多次生成时互相覆盖
  let path = join(cfg.outputDir, `${base}.${ext}`);
  let seq = 2;
  while (existsSync(path)) {
    path = join(cfg.outputDir, `${base}-${seq++}.${ext}`);
  }
  await writeFile(path, buffer);
  return { path, mimeType: sniffed.mime, base64: buffer.toString("base64") };
}

interface RunOutcome {
  provider: string;
  protocol: string;
  model: string;
  files: string[];
  images: ImageResult[];
  text?: string;
  fallback?: string[];
  taskId?: string;
}

function canSwitch(message: string): boolean {
  if (/余额|额度不足|扣费|审核|违规|安全|敏感|超时|insufficient|billing|balance|credit|quota|policy|moderation|safety|content.filter|timeout|timed out|abort/i.test(message)) return false;
  return /^HTTP (429|503):/.test(message) ||
    /无可用渠道|模型.{0,60}(不可用|不存在|已下线)|no available channel|model.{0,80}(not.found|unavailable|not available|does not exist)|unsupported model|rate.limit/i.test(message);
}

async function run(
  cfg: AppConfig,
  params: GenerateParams,
  opts: { provider?: string; filename?: string; editMode?: boolean },
): Promise<RunOutcome> {
  if (params.extra && "model" in params.extra) throw new Error("请使用顶层 model 指定模型");
  const order = cfg.modelPriority ?? [];
  if (params.model || opts.provider || process.env.PIXELWEAVE_PROVIDER || !order.length) {
    return runOnce(cfg, params, opts);
  }
  const fallback: string[] = [];
  for (const model of order) {
    try {
      const outcome = await runOnce(cfg, { ...params, model }, opts);
      return { ...outcome, fallback };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      fallback.push(model + " → " + message.slice(0, 300));
      if (!canSwitch(message)) {
        if (/超时|timeout|timed out|abort|^HTTP (408|504):/i.test(message)) {
          fallback.push("任务状态未知，已停止自动重试，请核实上游任务及扣费记录。");
        }
        break;
      }
    }
  }
  throw new Error(fallback.join("\n"));
}

async function runOnce(
  cfg: AppConfig,
  params: GenerateParams,
  opts: { provider?: string; filename?: string; editMode?: boolean },
): Promise<RunOutcome> {
  const provider = pickProvider(cfg, { provider: opts.provider, model: params.model }, inferProtocolFromModel);
  const adapter = adapterFor(provider.protocol);
  const model = params.model ?? provider.defaultModel ?? DEFAULT_MODEL_PER_PROTOCOL[provider.protocol];
  const workdir = process.env["PIXELWEAVE_WORKDIR"] ?? process.cwd();
  const fullParams: GenerateParams = { ...params, model };

  const result = opts.editMode && adapter.edit
    ? await adapter.edit!(provider, fullParams, workdir)
    : await adapter.generate(provider, fullParams, workdir);

  if (!result.images.length && !result.taskId) throw new Error("未返回图片：" + (result.text ?? "").slice(0, 300));

  // 部分中转站返回相对路径（如 /img/1.png），按 provider 的 baseUrl 补全为绝对地址
  const images: ImageResult[] = result.images.map((img) => {
    if (img.kind === "url" && img.url && !/^(https?:|data:)/i.test(img.url)) {
      try {
        img = { ...img, url: new URL(img.url, provider.baseUrl).toString() };
      } catch {
        /* 保持原样，交给下载环节报错 */
      }
    }
    return img;
  });

  const files: string[] = [];
  for (const [i, img] of images.entries()) {
    const saved = await persist(cfg, img, provider, i, opts.filename);
    files.push(saved.path);
  }

  return {
    provider: provider.name,
    protocol: provider.protocol,
    model,
    files,
    images,
    text: result.text,
    taskId: result.taskId,
  };
}

function summarize(o: RunOutcome): string {
  const lines = [
    `provider: ${o.provider} (${o.protocol})`,
    `model: ${o.model}`,
    ...(o.fallback ?? []).map(reason => "降级原因: " + reason),
    o.taskId ? `task_id: ${o.taskId}` : "",
    `files:\n${o.files.map((f) => `  - ${f}`).join("\n")}`,
    o.text ? `text: ${o.text.slice(0, 500)}` : "",
  ].filter(Boolean);
  return lines.join("\n");
}

const server = new McpServer({ name: "pixelweave", version: VERSION });

const quality = z.enum(["auto", "low", "medium", "high"]).optional()
  .describe("GPT Image defaults to high. Chat forwards explicit values only. Overrides extra.quality.");

const generateSchema = {
  quality,
  prompt: z.string().describe("正向提示词，描述想要生成的画面"),
  provider: z.string().optional().describe("指定 provider 名称，省略则按模型或默认 provider 自动选择"),
  model: z.string().optional().describe("省略 model 和 provider 时按配置顺序自动降级。模型名，如 gpt-image-2.5 / gemini-nano-banana-3 / doubao-seedream-4-0 / wanx2.1-t2i-turbo / image-01 / grok-2-image"),
  size: z.string().optional().describe("像素尺寸，如 1024x1024；与 aspect_ratio 二选一"),
  aspect_ratio: z.string().optional().describe("宽高比，如 1:1、16:9、3:4、9:16"),
  n: z.number().int().min(1).max(4).optional().describe("生成张数，默认 1"),
  reference_images: z.array(z.string()).optional().describe("参考图：本地路径、http(s) URL 或 data URI，用于图生图/风格参考"),
  negative_prompt: z.string().optional().describe("负向提示词，仅部分厂商支持"),
  seed: z.number().int().optional().describe("随机种子，便于复现"),
  prompt_extend: z.boolean().optional().describe("是否让平台改写提示词"),
  watermark: z.boolean().optional().describe("是否加水印，默认跟随厂商"),
  filename: z.string().optional().describe("输出文件名（不含扩展名）"),
  extra: z.record(z.unknown()).optional().describe("透传给厂商的额外参数"),
};

server.registerTool(
  "generate_image",
  {
    title: "文生图 / 参考图生图",
    description:
      "调用配置好的任意生图 provider 生成图片，支持 OpenAI Images、OpenAI Chat 多模态、Gemini 原生、火山方舟 Seedream、阿里通义万相、MiniMax、xAI Grok 等协议；图片会保存到本地并直接返回。",
    inputSchema: generateSchema,
  },
  async (args) => {
    try {
      const cfg = await getConfig();
      const outcome = await run(
        cfg,
        {
          prompt: args.prompt,
          model: args.model,
          size: args.size,
          aspectRatio: args.aspect_ratio,
          n: args.n,
          images: args.reference_images,
          negativePrompt: args.negative_prompt,
          seed: args.seed,
          promptExtend: args.prompt_extend,
          watermark: args.watermark,
          extra: args.quality ? { ...args.extra, quality: args.quality } : args.extra,
        },
        { provider: args.provider, filename: args.filename },
      );

      const content: CallToolResult["content"] = [{ type: "text", text: summarize(outcome) }];
      for (const [i, f] of outcome.files.entries()) {
        const img = outcome.images[i];
        if (!img) continue;
        let base64: string | undefined;
        if (img.kind === "buffer" && img.buffer) base64 = img.buffer.toString("base64");
        else if (img.kind === "url" && img.url) base64 = (await downloadImage(img.url)).buffer.toString("base64");
        if (base64) content.push({ type: "image", data: base64, mimeType: img.mimeType ?? "image/png" });
      }
      return { content };
    } catch (err) {
      return { isError: true, content: [{ type: "text", text: `生成失败：${(err as Error).message}` }] };
    }
  },
);

server.registerTool(
  "edit_image",
  {
    title: "图像编辑（图生图）",
    description:
      "基于一张或多张参考图做编辑/变换，走 OpenAI images/edits 等编辑接口；不支持编辑接口的协议会自动退回参考图生图。",
    inputSchema: {
      quality,
      prompt: z.string().describe("编辑指令，描述要把原图改成什么"),
      images: z.array(z.string()).min(1).describe("输入图片：本地路径、http(s) URL 或 data URI"),
      provider: z.string().optional().describe("指定 provider 名称"),
      model: z.string().optional().describe("模型名"),
      size: z.string().optional().describe("输出尺寸，如 1024x1024"),
      n: z.number().int().min(1).max(4).optional().describe("生成张数"),
      filename: z.string().optional().describe("输出文件名（不含扩展名）"),
      extra: z.record(z.unknown()).optional().describe("透传的额外参数"),
    },
  },
  async (args) => {
    try {
      const cfg = await getConfig();
      const outcome = await run(
        cfg,
        {
          prompt: args.prompt,
          model: args.model,
          size: args.size,
          n: args.n,
          images: args.images,
          extra: args.quality ? { ...args.extra, quality: args.quality } : args.extra,
        },
        { provider: args.provider, filename: args.filename, editMode: true },
      );

      const content: CallToolResult["content"] = [
        { type: "text", text: `${summarize(outcome)}${adapterFor(pickProvider(cfg, { provider: outcome.provider }, inferProtocolFromModel).protocol).edit ? "" : "\n(该协议无独立编辑接口，已按参考图生图处理)"}` },
      ];
      for (const [i] of outcome.files.entries()) {
        const img = outcome.images[i];
        if (!img) continue;
        let base64: string | undefined;
        if (img.kind === "buffer" && img.buffer) base64 = img.buffer.toString("base64");
        else if (img.kind === "url" && img.url) base64 = (await downloadImage(img.url)).buffer.toString("base64");
        if (base64) content.push({ type: "image", data: base64, mimeType: img.mimeType ?? "image/png" });
      }
      return { content };
    } catch (err) {
      return { isError: true, content: [{ type: "text", text: `编辑失败：${(err as Error).message}` }] };
    }
  },
);

server.registerTool(
  "list_providers",
  {
    title: "列出已配置的生图服务",
    description: "列出当前可用的 provider、协议、默认模型与已登记模型，用于确认环境配置是否正确。",
    inputSchema: {},
  },
  async () => {
    try {
      const cfg = await getConfig();
      const lines = cfg.providers.map(
        (p) =>
          `- ${p.name} | protocol=${p.protocol} | baseUrl=${p.baseUrl} | model=${p.defaultModel ?? "(协议默认)"}${
            p.models?.length ? ` | 已登记模型: ${p.models.join(", ")}` : ""
          }`,
      );
      return {
        content: [
          {
            type: "text",
            text: `配置文件: ${cfg.configPath ?? "(未使用文件，来自环境变量)"}\n输出目录: ${cfg.outputDir}\n默认 provider: ${cfg.defaultProvider}\n模型优先级: ${cfg.modelPriority?.join(" → ") || "未设置"}\n支持协议: ${SUPPORTED_PROTOCOLS.join(", ")}\n${lines.join("\n")}`,
          },
        ],
      };
    } catch (err) {
      return { isError: true, content: [{ type: "text", text: (err as Error).message }] };
    }
  },
);

server.registerTool(
  "get_task",
  {
    title: "查询异步生图任务",
    description: "查询阿里通义万相等异步任务的结果；同步协议会直接返回不支持的说明。",
    inputSchema: {
      task_id: z.string().describe("任务 ID"),
      provider: z.string().optional().describe("provider 名称，省略则用默认"),
    },
  },
  async (args) => {
    try {
      const cfg = await getConfig();
      const provider = pickProvider(cfg, { provider: args.provider }, inferProtocolFromModel);
      const adapter = adapterFor(provider.protocol);
      if (!adapter.getTask) {
        return { content: [{ type: "text", text: `provider ${provider.name}(${provider.protocol}) 不支持任务查询` }] };
      }
      const r = await adapter.getTask(provider, args.task_id);
      return { content: [{ type: "text", text: JSON.stringify({ status: r.text, images: r.images.map((x) => x.url) }) }] };
    } catch (err) {
      return { isError: true, content: [{ type: "text", text: (err as Error).message }] };
    }
  },
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[pixelweave] MCP server v${VERSION} 已启动 (stdio)`);
}

main().catch((err) => {
  console.error("[pixelweave] 启动失败:", err);
  process.exit(1);
});