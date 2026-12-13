/**
 * 真实接口验证：对 pixelweave.config.json 里登记的模型逐个打真实生图请求。
 * 用法：
 *   npm run test:live                 # 测每个 provider 的默认模型
 *   npm run test:live -- --all        # 测登记的全部模型
 *   npm run test:live -- gpt-image-2.5        # 只测指定模型
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig, pickProvider } from "../src/config.js";
import { adapterFor, inferProtocolFromModel } from "../src/providers/registry.js";
import type { ImageResult } from "../src/providers/types.js";
import { downloadImage, sniffImageExt } from "../src/util/image.js";

const argv = process.argv.slice(2);
const all = argv.includes("--all");
const only = argv.filter((a) => !a.startsWith("--"));

async function save(img: ImageResult, provider: string, model: string, index: number): Promise<string> {
  await mkdir("output/live", { recursive: true });
  let buf: Buffer;
  if (img.kind === "buffer" && img.buffer) buf = img.buffer;
  else if (img.kind === "url" && img.url) buf = (await downloadImage(img.url)).buffer;
  else throw new Error("空结果");
  const { ext, mime } = sniffImageExt(buf);
  const path = join("output/live", `${provider}-${model.replace(/[^\w.-]/g, "_")}-${index + 1}.${ext}`);
  await writeFile(path, buf);
  return `${path} (${mime}, ${(buf.length / 1024).toFixed(0)} KB)`;
}

async function main(): Promise<void> {
  const cfg = await loadConfig();
  console.log(`配置文件: ${cfg.configPath}\n`);

  const tasks: Array<{ provider: string; model: string }> = [];
  for (const p of cfg.providers) {
    const models = only.length ? only : all ? (p.models ?? [p.defaultModel!]) : [p.defaultModel!];
    if (only.length && !models.some((mm) => p.models?.includes(mm) || p.defaultModel === mm)) continue;
    for (const model of models) {
      if (only.length && !(p.models ?? []).includes(model) && p.defaultModel !== model) continue;
      tasks.push({ provider: p.name, model });
    }
  }

  if (tasks.length === 0) {
    console.error("没有匹配的模型，检查参数或配置里的 models 列表");
    process.exit(1);
  }

  let ok = 0;
  let bad = 0;
  for (const t of tasks) {
    const provider = pickProvider(cfg, { provider: t.provider, model: t.model }, inferProtocolFromModel);
    const adapter = adapterFor(provider.protocol);
    process.stdout.write(`\n▶ ${t.provider} | ${t.model} (${provider.protocol})\n`);
    const t0 = Date.now();
    try {
      const r = await adapter.generate(
        provider,
        { prompt: "一只橘猫坐在洒满晨光的窗台上，写实摄影", model: t.model, aspectRatio: "1:1", n: 1 },
        process.cwd(),
      );
      const cost = ((Date.now() - t0) / 1000).toFixed(1);
      if (r.images.length === 0) {
        bad++;
        console.log(`  ✗ 无图片，返回文本: ${(r.text ?? "").slice(0, 200)}`);
        continue;
      }
      const saved: string[] = [];
      for (const [i, img] of r.images.entries()) saved.push(await save(img, t.provider, t.model, i));
      ok++;
      console.log(`  ✓ ${cost}s，${r.images.length} 张`);
      for (const s of saved) console.log(`    ${s}`);
      if (r.text) console.log(`    text: ${r.text.slice(0, 120)}`);
    } catch (err) {
      bad++;
      console.log(`  ✗ ${((Date.now() - t0) / 1000).toFixed(1)}s ${(err as Error).message.slice(0, 300)}`);
    }
  }

  console.log(`\n汇总：成功 ${ok} / 失败 ${bad}`);
  if (bad > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});