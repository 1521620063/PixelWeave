# PixelWeave

一个 **多协议图像生成 MCP Server**。把市面上主流的生图接口收敛到两个工具（`generate_image` / `edit_image`），换模型不用改代码。

## 支持的协议



| protocol        | 覆盖对象                                         | 接口形态                                                     |
| --------------- | -------------------------------------------- | -------------------------------------------------------- |
| `openai-images` | OpenAI gpt-image / DALL・E、xAI Grok、绝大多数聚合中转站 | `POST /images/generations`、`/images/edits`（multipart）    |
| `openai-chat`   | Gemini 兼容层、以 chat 形态出图的中转站                   | `POST /chat/completions` + `modalities:["image","text"]` |
| `gemini-native` | Google 原生 Gemini / Imagen                    | `POST /v1beta/models/{model}:generateContent`            |
| `ark`           | 火山方舟 / 豆包 Seedream                           | `POST /api/v3/images/generations`                        |
| `dashscope`     | 阿里云百炼 / 通义万相                                 | 异步：创建 task → 轮询 `/tasks/{id}`                            |
| `minimax`       | MiniMax image-01                             | `POST /v1/image_generation`                              |

同一份代码可同时挂多个 provider；只传模型名时，会按模型名自动推断该走哪个协议（例如 `grok-*` → `openai-images`，`seedream-*` → `ark`，`wanx*` → `dashscope`）。

## 安装



```
npm install
npm run build
```

## 配置

复制 `pixelweave.config.example.json` 为 `pixelweave.config.json` 并填入密钥（该文件已在 `.gitignore` 中，不会入库）：



```
{
  "defaultProvider": "codex-images",
  "outputDir": "./output",
  "providers": [
    {
      "name": "codex-images",
      "protocol": "openai-images",
      "baseUrl": "https://fuck.codexapis.com/v1",
      "apiKey": "sk-xxx",
      "defaultModel": "gpt-image-2.5",
      "models": ["gpt-image-2.5", "gpt-image-2.6-flare"]
    },
    {
      "name": "codex-chat",
      "protocol": "openai-chat",
      "baseUrl": "https://fuck.codexapis.com/v1",
      "apiKey": "sk-xxx",
      "defaultModel": "gemini-3-pro-image-preview",
      "models": ["gemini-3-pro-image-preview", "gemini-nano-banana-3"]
    }
  ]
}
```

字段说明：



* `baseUrl`：`openai-*` 指向含 `/v1` 的根；`gemini-native` 指向 `/v1beta`；`ark` 指向 `/api/v3`；`dashscope` 指向 `/api/v1`。

* `apiKey` 支持 `${ENV_NAME}` 占位符，从环境变量注入，避免明文落盘。

* `pollIntervalMs` / `pollTimeoutMs`：仅异步协议（`dashscope`）使用，默认 2000 / 180000。

* `headers`：需要额外请求头时使用（MiniMax 的 `X-Group-Id` 也放这里）。

也支持零配置文件启动，用环境变量：



```
OPENAI_API_KEY / OPENAI_BASE_URL / OPENAI_MODEL
XAI_API_KEY / GEMINI_API_KEY / ARK_API_KEY / DASHSCOPE_API_KEY / MINIMAX_API_KEY
PIXELWEAVE_CONFIG      # 指定配置文件绝对路径（推荐）
PIXELWEAVE_OUTPUT_DIR  # 输出目录
PIXELWEAVE_PROVIDER    # 默认 provider
```

## 接入 MCP 客户端

Claude Desktop / Cherry Studio 等按如下方式注册（stdio）：



```
{
  "mcpServers": {
    "pixelweave": {
      "command": "node",
      "args": ["D:/dev/PixelWeave/dist/index.js"],
      "env": {
        "PIXELWEAVE_CONFIG": "D:/dev/PixelWeave/pixelweave.config.json"
      }
    }
  }
}
```

## 工具



* `generate_image`：文生图 / 参考图生图。

  `prompt`、`provider?`、`model?`、`size?`、`aspect_ratio?`、`n?`、`reference_images?`、`negative_prompt?`、`seed?`、`prompt_extend?`、`watermark?`、`filename?`、`extra?`

* `edit_image`：图生图编辑。有 `images/edits` 的协议走编辑接口，没有的自动降级为参考图生图并在结果里注明。

* `list_providers`：确认当前配置、协议、默认模型。

* `get_task`：查询异步任务（万相等）。

生成的图片会保存到 `outputDir` 并作为 image content 直接返回给客户端；返回文本里带本地绝对路径。

## 兼容性处理

实际对接中踩到并已处理的差异：



* **图片藏在文本里**：部分中转站的 Gemini 通道不在 `message.images` 返回图，而是把 `![](data:image/jpeg;base64,...)` 塞进 `content` 字符串。解析器会依次尝试 `images[]` → `content[]` → 文本中的 data URI / Markdown 图片 / 裸图片链接。

* **相对图片 URL**：返回 `/img/1.png` 这类相对路径时，按 provider 的 `baseUrl` 补全为绝对地址。

* **参数支持度不一**：`openai-images` 未强制 `response_format`；遇到 “不支持的参数” 报错时自动剔除该参数重试。

* **格式嗅探**：按文件头判断 png/jpg/webp，避免厂商回 webp 却按 png 落盘。

* **文件名冲突**：同一秒多次生成自动追加序号，不覆盖已有文件。

## 测试



```
npm run test:e2e    # 端到端：本地 mock 模拟 6 种协议，走完整 MCP stdio 链路
npm run test:live   # 真实接口：按配置对登记的模型逐个出图
npx tsx test/live-edit.ts   # 真实图生图
```

`test:e2e` 覆盖 54 个断言：工具暴露、请求路径、请求体格式、结果解析、图生图、协议降级、落盘、错误处理。

## 目录结构



```
src/
  index.ts              # MCP server 入口与工具注册
  config.ts             # 配置加载（文件 / 环境变量）
  providers/
    types.ts            # 统一类型
    registry.ts         # 协议路由 + 模型名推断
    openai-images.ts    # OpenAI Images / Grok / 中转站
    openai-chat.ts      # chat 形态出图（多路兜底解析）
    gemini-native.ts    # Gemini 原生
    ark.ts              # 火山方舟 Seedream
    dashscope.ts        # 通义万相（异步）
    minimax.ts          # MiniMax
  util/
    http.ts             # 请求、错误抽取、轮询
    image.ts            # 输入归一化、下载、格式嗅探
    url.ts              # URL 拼接、尺寸换算
test/
  mock-server.ts        # 六协议 mock
  e2e.ts                # 端到端测试
  live.ts / live-edit.ts # 真实接口测试
```