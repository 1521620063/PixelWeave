/**
 * 图生图 / 图像编辑 真实用例矩阵
 * phase: prepare(准备参考图) | openai-images(走 /images/edits 的编辑) | chat(chat 多模态参考图) | all
 * 用法：npx tsx test/live-edit-matrix.ts openai-images
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const PHASE = process.argv[2] ?? "all";
const CWD = "D:/dev/PixelWeave";
const OUT = join(CWD, "output/edit-matrix");

interface CaseResult {
  name: string;
  ok: boolean;
  seconds: number;
  detail: string;
}

const results: CaseResult[] = [];

function firstText(content: unknown): string {
  const arr = content as Array<{ type: string; text?: string }>;
  return arr.find((x) => x.type === "text")?.text ?? "";
}

/** 从返回文本里解析出本地文件路径 */
function parseFile(text: string): string | undefined {
  const m = /^ {2}- (.+\.(?:png|jpg|jpeg|webp))$/im.exec(text);
  return m?.[1]?.trim();
}

function hasImage(content: unknown): boolean {
  return (content as Array<{ type: string; data?: string }>).some((x) => x.type === "image" && Boolean(x.data));
}

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true });

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    cwd: CWD,
    env: {
      ...process.env,
      PIXELWEAVE_CONFIG: join(CWD, "pixelweave.config.json"),
      PIXELWEAVE_OUTPUT_DIR: OUT,
      PIXELWEAVE_WORKDIR: CWD,
    } as Record<string, string>,
  });
  const client = new Client({ name: "edit-matrix", version: "0.0.0" }, { capabilities: {} });
  await client.connect(transport);

  // ---------- 准备参考图 ----------
  let catPath: string | undefined;
  let housePath: string | undefined;

  if (PHASE === "prepare" || PHASE === "all" || PHASE === "openai-images") {
    console.log("== 准备参考图 ==");
    for (const [label, prompt] of [
      ["猫", "一只橘猫坐在木桌上，侧身看向镜头，室内自然光，写实摄影"],
      ["小屋", "低多边形风格的小房子，简单几何造型，纯白背景"],
    ] as const) {
      const t0 = Date.now();
      const r = await client.callTool({
        name: "generate_image",
        arguments: { prompt, model: "gpt-image-2.5", aspect_ratio: "1:1", filename: `ref-${label}` },
      });
      const txt = firstText(r.content);
      const p = parseFile(txt);
      console.log(`  ${label}: ${p ?? txt.slice(0, 120)}  (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      if (label === "猫") catPath = p;
      else housePath = p;
    }
  }

  // ---------- A 组：openai-images /images/edits ----------
  if (PHASE === "openai-images" || PHASE === "all") {
    // 复用上次准备的图
    if (!catPath) catPath = join(OUT, "ref-猫.png");
    if (!housePath) housePath = join(OUT, "ref-小屋.png");

    console.log("\n== A 组：openai-images /images/edits ==");
    const casesA: Array<{ name: string; prompt: string; images: string[]; model?: string }> = [
      { name: "A1 风格迁移→水彩", prompt: "把这张照片整体改成水彩插画风格，保留猫的姿态和构图", images: [catPath] },
      { name: "A2 主体替换→柴犬", prompt: "把画面中的橘猫替换成一只柴犬，姿势和布光保持一致", images: [catPath] },
      { name: "A3 局部增改", prompt: "在窗外的背景里加上飘雪，在桌面上猫的前方放一个白色马克杯，其余保持不变", images: [catPath] },
      { name: "A4 多图融合", prompt: "把两只主体合成到同一张画面里：橘猫在左侧坐着，低多边形小房子在右后方作为背景元素", images: [catPath, housePath] },
    ];

    for (const c of casesA) {
      const t0 = Date.now();
      try {
        const r = await client.callTool({
          name: "edit_image",
          arguments: { prompt: c.prompt, images: c.images, model: c.model ?? "gpt-image-2.5" },
        });
        const txt = firstText(r.content);
        const ok = !r.isError && hasImage(r.content);
        results.push({
          name: c.name,
          ok,
          seconds: (Date.now() - t0) / 1000,
          detail: ok ? (parseFile(txt) ?? "") : txt.slice(0, 220),
        });
        console.log(`  ${ok ? "✓" : "✗"} ${c.name}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
        if (!ok) console.log(`     ${txt.slice(0, 220)}`);
        else console.log(`     ${parseFile(txt) ?? ""}`);
      } catch (e) {
        results.push({ name: c.name, ok: false, seconds: (Date.now() - t0) / 1000, detail: (e as Error).message });
        console.log(`  ✗ ${c.name}  ${(e as Error).message.slice(0, 200)}`);
      }
    }
  }

  // ---------- B 组：openai-chat 参考图 ----------
  if (PHASE === "chat" || PHASE === "all") {
    if (!catPath) catPath = join(OUT, "ref-猫.png");

    console.log("\n== B 组：openai-chat 多模态参考图 ==");
    const casesB: Array<{ name: string; prompt: string; images: string[] }> = [
      {
        name: "B1 风格迁移→赛博朋克",
        prompt: "以这张图为参考，把这只猫改成赛博朋克风格，霓虹灯光，保留姿态",
        images: [catPath],
      },
      { name: "B2 主体替换→黑猫", prompt: "把图中的猫换成一只黑猫，其他元素保持不变", images: [catPath] },
    ];

    for (const c of casesB) {
      const t0 = Date.now();
      try {
        const r = await client.callTool({
          name: "edit_image",
          arguments: { prompt: c.prompt, images: c.images, model: "gemini-3-pro-image-preview" },
        });
        const txt = firstText(r.content);
        const ok = !r.isError && hasImage(r.content);
        results.push({
          name: c.name,
          ok,
          seconds: (Date.now() - t0) / 1000,
          detail: ok ? (parseFile(txt) ?? "") : txt.slice(0, 220),
        });
        console.log(`  ${ok ? "✓" : "✗"} ${c.name}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
        console.log(`     ${(ok ? parseFile(txt) : txt.slice(0, 220)) ?? ""}`);
      } catch (e) {
        results.push({ name: c.name, ok: false, seconds: (Date.now() - t0) / 1000, detail: (e as Error).message });
        console.log(`  ✗ ${c.name}  ${(e as Error).message.slice(0, 200)}`);
      }
    }
  }

  await client.close();

  if (results.length) {
    const ok = results.filter((r) => r.ok).length;
    console.log(`\n== 汇总 ${ok}/${results.length} 成功 ==`);
    const avg = results.reduce((s, r) => s + r.seconds, 0) / results.length;
    console.log(`平均耗时 ${avg.toFixed(1)}s`);
  }
  if (results.some((r) => !r.ok)) process.exit(1);
}

main().catch((e) => {
  console.error("✗", e.message);
  process.exit(1);
});