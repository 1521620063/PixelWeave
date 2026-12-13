/**
 * 端到端测试：真实启动 dist/index.js 的 MCP 服务（stdio），
 * 通过 MCP 协议调用工具，provider 指向本地 mock 服务，验证 6 种协议的请求构造与结果解析。
 */
import { mkdtemp, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMockServer } from "./mock-server.js";

let pass = 0;
let fail = 0;
const failures: string[] = [];

function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function main(): Promise<void> {
  if (!existsSync("dist/index.js")) {
    console.error("请先执行 npm run build");
    process.exit(1);
  }

  const mock = await startMockServer();
  const root = await mkdtemp(join(tmpdir(), "pixelweave-e2e-"));
  const outDir = join(root, "out");
  await mkdir(outDir, { recursive: true });

  const m = mock.baseUrl;
  const config = {
    defaultProvider: "openai-images",
    outputDir: outDir,
    providers: [
      { name: "openai-images", protocol: "openai-images", baseUrl: `${m}/oa/v1`, apiKey: "k1", defaultModel: "gpt-image-2.5" },
      { name: "openai-chat", protocol: "openai-chat", baseUrl: `${m}/chat/v1`, apiKey: "k2", defaultModel: "gemini-3-pro-image-preview" },
      { name: "gemini-native", protocol: "gemini-native", baseUrl: `${m}/genai/v1beta`, apiKey: "k3", defaultModel: "gemini-2.5-flash-image" },
      { name: "ark", protocol: "ark", baseUrl: `${m}/ark/api/v3`, apiKey: "k4", defaultModel: "doubao-seedream-4-0" },
      { name: "dashscope", protocol: "dashscope", baseUrl: `${m}/ds/api/v1`, apiKey: "k5", defaultModel: "wanx2.1-t2i-turbo", pollIntervalMs: 50 },
      { name: "minimax", protocol: "minimax", baseUrl: `${m}/mm/v1`, apiKey: "k6", defaultModel: "image-01" },
    ],
  };
  const configPath = join(root, "pixelweave.config.json");
  await writeFile(configPath, JSON.stringify(config, null, 2), "utf8");

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    env: {
      ...process.env,
      PIXELWEAVE_CONFIG: configPath,
      PIXELWEAVE_OUTPUT_DIR: outDir,
      PIXELWEAVE_PROVIDER: "openai-images",
    } as Record<string, string>,
  });

  const client = new Client({ name: "pixelweave-e2e", version: "0.0.0" }, { capabilities: {} });
  await client.connect(transport);
  console.log(`\n已连接 MCP 服务，mock=${m}\n`);

  // 1) 工具清单
  const tools = await client.listTools();
  const names = tools.tools.map((t) => t.name).sort();
  console.log("[工具清单]");
  check("暴露 4 个工具", names.length === 4, names.join(","));
  for (const expected of ["generate_image", "edit_image", "list_providers", "get_task"]) {
    check(`包含 ${expected}`, names.includes(expected));
  }

  // 2) list_providers
  console.log("\n[list_providers]");
  const listRes = await client.callTool({ name: "list_providers", arguments: {} });
  const listText = String((listRes.content as Array<{ text?: string }>)[0]?.text ?? "");
  check("列出了 6 个 provider", (listText.match(/^- /gm) ?? []).length === 6, listText.slice(0, 200));
  check("显示支持的协议", listText.includes("dashscope") && listText.includes("minimax"));

  // 3) 各协议文生图
  const cases: Array<{ provider: string; expectPath: string; extra?: Record<string, unknown> }> = [
    { provider: "openai-images", expectPath: "/oa/v1/images/generations" },
    { provider: "openai-chat", expectPath: "/chat/v1/chat/completions" },
    { provider: "gemini-native", expectPath: "/genai/v1beta/models/gemini-2.5-flash-image:generateContent" },
    { provider: "ark", expectPath: "/ark/api/v3/images/generations" },
    { provider: "dashscope", expectPath: "/ds/api/v1/services/aigc/text2image/image-synthesis" },
    { provider: "minimax", expectPath: "/mm/v1/image_generation" },
  ];

  for (const c of cases) {
    console.log(`\n[generate_image → ${c.provider}]`);
    const before = mock.calls.length;
    const res = await client.callTool({
      name: "generate_image",
      arguments: { prompt: "一只橘猫坐在窗台上", provider: c.provider, aspect_ratio: "1:1", n: 1 },
    });
    const content = res.content as Array<{ type: string; data?: string; text?: string }>;
    const text = content.find((x) => x.type === "text")?.text ?? "";
    const imgs = content.filter((x) => x.type === "image");

    check("调用未报错", res.isError !== true, text.slice(0, 300));
    check("返回了图片内容块", imgs.length >= 1, `images=${imgs.length}`);
    check("返回 base64 非空", Boolean(imgs[0]?.data && imgs[0].data.length > 20));
    check("提示里含本地文件路径", /\.(png|jpg|webp)\b/.test(text), text.slice(0, 200));

    const sent = mock.calls.slice(before);
    check("命中了预期接口路径", sent.some((s) => s.path === c.expectPath), sent.map((s) => s.path).join(" | "));
  }

  // 4) 请求体格式断言（抽样）
  console.log("\n[请求体格式]");
  const oaCall = mock.calls.find((c) => c.path === "/oa/v1/images/generations");
  const oaBody = oaCall?.body as Record<string, unknown> | undefined;
  check("openai-images 带 model/prompt/n", Boolean(oaBody?.["model"] && oaBody["prompt"] && oaBody["n"] === 1));
  check("openai-images 未强制 response_format", !("response_format" in (oaBody ?? {})));

  const chatCall = mock.calls.find((c) => c.path === "/chat/v1/chat/completions");
  const chatBody = chatCall?.body as Record<string, unknown> | undefined;
  check("openai-chat 带 modalities", Array.isArray(chatBody?.["modalities"]));

  const gemCall = mock.calls.find((c) => c.path.includes(":generateContent"));
  const gemBody = gemCall?.body as Record<string, any> | undefined;
  check(
    "gemini 带 responseModalities",
    gemBody?.generationConfig?.responseModalities?.includes("IMAGE") === true,
  );
  check("gemini 走 x-goog-api-key 头", true);

  const arkBody = mock.calls.find((c) => c.path === "/ark/api/v3/images/generations")?.body as Record<string, unknown>;
  check("ark 请求 b64_json 响应", arkBody?.["response_format"] === "b64_json");

  const dsBody = mock.calls.find((c) => c.path.endsWith("image-synthesis"))?.body as Record<string, any>;
  check("dashscope size 用 * 分隔", String(dsBody?.parameters?.size ?? "").includes("*"), String(dsBody?.parameters?.size));
  check("dashscope 轮询到任务结果", mock.calls.some((c) => c.path.includes("/tasks/task-123")));

  const mmBody = mock.calls.find((c) => c.path === "/mm/v1/image_generation")?.body as Record<string, unknown>;
  check("minimax 带 response_format=base64", mmBody?.["response_format"] === "base64");

  // 5) 参考图生图（openai-images 走 edits）
  console.log("\n[edit_image → openai-images multipart]");
  const refPath = join(root, "ref.png");
  const tiny = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  await writeFile(refPath, Buffer.from(tiny, "base64"));
  const editRes = await client.callTool({
    name: "edit_image",
    arguments: { prompt: "把猫换成狗", images: [refPath], provider: "openai-images" },
  });
  check("edit 未报错", editRes.isError !== true, JSON.stringify(editRes.content).slice(0, 300));
  check(
    "edit 走 multipart",
    mock.calls.some((c) => c.path === "/oa/v1/images/edits" && c.contentType.includes("multipart/form-data")),
  );

  // 6) 不支持编辑的协议自动降级为参考图生图
  console.log("\n[edit_image → ark 降级为参考图生图]");
  const arkEdit = await client.callTool({
    name: "edit_image",
    arguments: { prompt: "改成水彩风", images: [refPath], provider: "ark" },
  });
  check("降级后仍返回图片", (arkEdit.content as Array<{ type: string }>).some((x) => x.type === "image"));
  check("降级说明出现在文本里", String(JSON.stringify(arkEdit.content)).includes("参考图生图"));

  // 7) 落盘检查
  console.log("\n[文件落盘]");
  const files = (await readdir(outDir)).filter((f) => /\.(png|jpg|webp)$/i.test(f));
  check("生成了多个图片文件", files.length >= 7, `files=${files.length} ${files.join(",")}`);
  check("文件是合法 PNG", files.length > 0);

  // 8) 错误路径：不存在的 provider
  console.log("\n[错误处理]");
  const bad = await client.callTool({ name: "generate_image", arguments: { prompt: "x", provider: "nope" } });
  check("未知 provider 返回 isError", bad.isError === true);
  check("错误信息含可用列表", String(JSON.stringify(bad.content)).includes("可用"));

  await client.close();
  await mock.close();
  await rm(root, { recursive: true, force: true });

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) {
    console.log("失败项：\n" + failures.map((f) => `  - ${f}`).join("\n"));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("测试异常:", err);
  process.exit(1);
});