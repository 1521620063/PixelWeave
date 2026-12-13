/**
 * 统一内部类型：所有 provider 适配器都收敛到这几个结构。
 */

/** 支持的接口协议。 */
export type Protocol =
  | "openai-images" // POST {base}/images/generations + /images/edits（OpenAI / Grok / 大多数中转站）
  | "openai-chat" // POST {base}/chat/completions，modalities:["image","text"]（Gemini 兼容层 / 部分中转）
  | "gemini-native" // POST {base}/models/{model}:generateContent（Google 原生，inlineData 返回）
  | "ark" // POST {base}/images/generations（火山方舟 / 豆包 Seedream）
  | "dashscope" // 阿里百炼 / 通义万相（同步 text2image + 异步 task）
  | "minimax"; // MiniMax 图像生成（异步 task）

/** 一次生图请求的原始输入（协议无关）。 */
export interface GenerateParams {
  prompt: string;
  /** 负面提示词，仅部分协议支持。 */
  negativePrompt?: string;
  model?: string;
  /** 像素尺寸，如 1024x1024；不给则由 aspectRatio 推导。 */
  size?: string;
  /** 宽高比，如 16:9、3:4；不同厂商表达方式不同，适配器负责翻译。 */
  aspectRatio?: string;
  /** 出图数量。 */
  n?: number;
  /** 参考图（图生图 / 参考图编辑），URL、data URI 或本地路径均可。 */
  images?: string[];
  seed?: number;
  /** 是否启用平台侧“图片理解/改写提示词”，仅部分协议支持。 */
  promptExtend?: boolean;
  watermark?: boolean;
  /** 传递厂商特有参数，原样并入请求体。 */
  extra?: Record<string, unknown>;
}

/** 适配器返回的图片：二进制或远程 URL 二选一。 */
export interface ImageResult {
  kind: "buffer" | "url";
  /** kind=buffer 时的图片字节。 */
  buffer?: Buffer;
  /** kind=url 时的图片地址。 */
  url?: string;
  mimeType?: string;
  /** 厂商返回的修订后提示词（部分模型会改写）。 */
  revisedPrompt?: string;
}

/** 适配器返回结果。 */
export interface ProviderResult {
  images: ImageResult[];
  /** 若为异步任务，返回任务 ID，供 get_task 轮询。 */
  taskId?: string;
  /** 厂商原始响应（脱敏后用于调试）。 */
  raw?: unknown;
  /** 文本附带输出。 */
  text?: string;
}

/** provider 运行时配置。 */
export interface ProviderConfig {
  /** 逻辑名，工具调用时用于指定 provider。 */
  name: string;
  protocol: Protocol;
  /** 接口根地址。openai-* 协议应指向含 /v1 的根，例如 https://x.com/v1 */
  baseUrl: string;
  apiKey: string;
  /** 额外请求头。 */
  headers?: Record<string, string>;
  /** 默认模型。 */
  defaultModel?: string;
  /** 该 provider 支持的模型清单（用于 list_models 与校验）。 */
  models?: string[];
  /** 异步任务轮询间隔（毫秒），默认 2000。 */
  pollIntervalMs?: number;
  /** 异步任务最长等待（毫秒），默认 180000。 */
  pollTimeoutMs?: number;
}