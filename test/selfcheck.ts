/**
 * 接入自检：完全按客户端的方式启动 MCP 服务（stdio），调用 list_providers，
 * 并做一次真实出图，确认命令、参数、环境变量、输出目录全部就绪。
 *
 * 用法：npm run selfcheck
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const NODE = process.env["SELFCHECK_NODE"] ?? process.execPath;
const ENTRY = process.env["SELFCHECK_ENTRY"] ?? "dist/index.js";
const WORKDIR = process.env["SELFCHECK_CWD"] ?? "D:/dev/PixelWeave";

async function main(): Promise<void> {
  console.log(`启动命令: ${NODE}`);
  console.log(`参数: ${ENTRY}`);
  console.log(`工作目录: ${WORKDIR}\n`);

  const transport = new StdioClientTransport({
    command: NODE,
    args: [ENTRY],
    cwd: WORKDIR,
    env: {
      ...process.env,
      PIXELWEAVE_CONFIG: process.env["PIXELWEAVE_CONFIG"] ?? "D:/dev/PixelWeave/pixelweave.config.json",
    } as Record<string, string>,
  });

  const client = new Client({ name: "selfcheck", version: "0.0.0" }, { capabilities: {} });
  await client.connect(transport);
  console.log("✓ 服务已拉起\n");

  const tools = await client.listTools();
  console.log(`✓ 工具: ${tools.tools.map((t) => t.name).join(", ")}\n`);

  const res = await client.callTool({ name: "list_providers", arguments: {} });
  const text = String((res.content as Array<{ text?: string }>)[0]?.text ?? "");
  console.log("--- list_providers ---");
  console.log(text, "\n");

  console.log("--- 试生成一张 ---");
  const gen = await client.callTool({
    name: "generate_image",
    arguments: { prompt: "一张测试用的渐变几何图形", model: "gpt-image-2.5", aspect_ratio: "1:1" },
  });
  const body = gen.content as Array<{ type: string; text?: string; data?: string }>;
  const gt = body.find((x) => x.type === "text")?.text ?? "";
  const hasImage = body.some((x) => x.type === "image" && x.data);
  console.log(gen.isError ? `✗ ${gt}` : `✓ 出图成功，image 块=${hasImage}\n${gt}`);

  await client.close();
  if (gen.isError) process.exit(1);
}

main().catch((e) => {
  console.error("✗ 自检失败:", e.message);
  process.exit(1);
});