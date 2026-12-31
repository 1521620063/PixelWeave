import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Protocol, ProviderConfig } from "./providers/types.js";
import { SUPPORTED_PROTOCOLS } from "./providers/registry.js";

export interface AppConfig {
  modelPriority?: string[];
  defaultProvider?: string;
  outputDir: string;
  providers: ProviderConfig[];
  configPath?: string;
}

interface RawProvider {
  name?: string;
  protocol?: string;
  baseUrl?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  defaultModel?: string;
  models?: string[];
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
}

interface RawConfig {
  modelPriority?: string[];
  defaultProvider?: string;
  outputDir?: string;
  providers?: RawProvider[];
}

function expandEnv(value: string): string {
  return value.replace(/\$\{([A-Z0-9_]+)\}/g, (_all, name: string) => process.env[name] ?? "");
}

function normalizeProvider(raw: RawProvider, index: number): ProviderConfig {
  const protocol = (raw.protocol ?? "").trim() as Protocol;
  if (!SUPPORTED_PROTOCOLS.includes(protocol)) {
    throw new Error(
      `provider[${index}] 的 protocol 非法：${String(raw.protocol)}，可选：${SUPPORTED_PROTOCOLS.join(", ")}`,
    );
  }
  if (!raw.baseUrl) throw new Error(`provider[${index}] 缺少 baseUrl`);
  if (!raw.apiKey) throw new Error(`provider[${index}] 缺少 apiKey`);
  return {
    name: raw.name?.trim() || `${protocol}-${index}`,
    protocol,
    baseUrl: expandEnv(raw.baseUrl),
    apiKey: expandEnv(raw.apiKey),
    headers: raw.headers,
    defaultModel: raw.defaultModel,
    models: raw.models,
    pollIntervalMs: raw.pollIntervalMs,
    pollTimeoutMs: raw.pollTimeoutMs,
  };
}

/** 从环境变量构造 provider，适配常见部署方式的“零配置”启动。 */
function providersFromEnv(): ProviderConfig[] {
  const out: ProviderConfig[] = [];
  const add = (
    envPrefix: string,
    protocol: Protocol,
    fallbackBase: string,
    defaultModel?: string,
  ): void => {
    const key = process.env[`${envPrefix}_API_KEY`];
    if (!key) return;
    const base = process.env[`${envPrefix}_BASE_URL`] ?? fallbackBase;
    out.push({
      name: envPrefix.toLowerCase(),
      protocol,
      baseUrl: base,
      apiKey: key,
      defaultModel: process.env[`${envPrefix}_MODEL`] ?? defaultModel,
    });
  };

  add("PIXELWEAVE", "openai-images", "https://api.openai.com/v1");
  add("OPENAI", "openai-images", "https://api.openai.com/v1", "gpt-image-1");
  add("XAI", "openai-images", "https://api.x.ai/v1", "grok-2-image");
  add("GEMINI", "gemini-native", "https://generativelanguage.googleapis.com/v1beta", "gemini-2.5-flash-image");
  add("ARK", "ark", "https://ark.cn-beijing.volces.com/api/v3", "doubao-seedream-4-0-250828");
  add("DASHSCOPE", "dashscope", "https://dashscope.aliyuncs.com/api/v1", "wanx2.1-t2i-turbo");
  add("MINIMAX", "minimax", "https://api.minimaxi.com/v1", "image-01");
  return out;
}

export async function loadConfig(): Promise<AppConfig> {
  const explicit = process.env["PIXELWEAVE_CONFIG"];
  const candidates = [
    explicit ? resolve(explicit) : undefined,
    resolve(process.cwd(), "pixelweave.config.json"),
    resolve(dirname(process.argv[1] ?? ""), "../pixelweave.config.json"),
  ].filter((p): p is string => Boolean(p));

  const configPath = candidates.find((p) => existsSync(p));
  let raw: RawConfig = {};
  if (configPath) {
    const text = await readFile(configPath, "utf8");
    raw = JSON.parse(text) as RawConfig;
  }

  const fromFile = (raw.providers ?? []).map(normalizeProvider);
  const envProviders = providersFromEnv();
  const providers = [...fromFile, ...envProviders];

  if (providers.length === 0) {
    throw new Error(
      "没有可用的 provider。请在 pixelweave.config.json 中配置，或设置 OPENAI_API_KEY / GEMINI_API_KEY / ARK_API_KEY / DASHSCOPE_API_KEY / MINIMAX_API_KEY 等环境变量。",
    );
  }

  const order = raw.modelPriority ?? [];
  if (!Array.isArray(order) || new Set(order).size !== order.length ||
      order.some(m => typeof m !== "string" || !m || providers.filter(p => p.models?.includes(m)).length !== 1)) {
    throw new Error("modelPriority 要求模型名唯一且各自仅登记在一个渠道");
  }
  const outputDir = resolve(
    expandEnv(process.env["PIXELWEAVE_OUTPUT_DIR"] ?? raw.outputDir ?? "./output"),
  );

  return {
    defaultProvider: process.env["PIXELWEAVE_PROVIDER"] ?? raw.defaultProvider ?? providers[0]?.name,
    modelPriority: order,
    outputDir,
    providers,
    configPath,
  };
}

/** 选中 provider：显式名字 > 模型推断 > 默认。 */
export function pickProvider(
  cfg: AppConfig,
  opts: { provider?: string; model?: string },
  infer: (model: string) => Protocol | undefined,
): ProviderConfig {
  if (opts.provider) {
    const found = cfg.providers.find((p) => p.name === opts.provider);
    if (!found) {
      throw new Error(`找不到 provider "${opts.provider}"，可用：${cfg.providers.map((p) => p.name).join(", ")}`);
    }
    return found;
  }
  if (opts.model) {
    const registered = cfg.providers.find(p => p.models?.includes(opts.model!));
    if (registered) return registered;
    const protocol = infer(opts.model);
    if (protocol) {
      const match = cfg.providers.find((p) => p.protocol === protocol);
      if (match) return match;
    }

  }
  const def = cfg.providers.find((p) => p.name === cfg.defaultProvider) ?? cfg.providers[0];
  if (!def) throw new Error("没有可用的 provider");
  return def;
}