/**
 * 真实接口图生图验证：用 output/live 下的样例图做参考，走 openai-images 的 /images/edits。
 */
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig, pickProvider } from "../src/config.js";
import { adapterFor, inferProtocolFromModel } from "../src/providers/registry.js";
import { downloadImage, sniffImageExt } from "../src/util/image.js";

async function main(): Promise<void> {
  const cfg = await loadConfig();
  const dir = "output/live";
  const files = (await readdir(dir)).filter((f) => /\.(png|jpe?g|webp)$/i.test(f));
  if (!files.length) throw new Error("没有可用的参考图，请先跑 test/live.ts");
  const ref = join(dir, files[0]!);

  const provider = pickProvider(cfg, { provider: "codex-images", model: "gpt-image-2.5" }, inferProtocolFromModel);
  const adapter = adapterFor(provider.protocol);
  if (!adapter.edit) throw new Error("该 provider 无编辑接口");

  console.log(`参考图: ${ref}`);
  const t0 = Date.now();
  const r = await adapter.edit(
    provider,
    { prompt: "把画面整体改成水彩插画风格，保留构图", model: "gpt-image-2.5", images: [ref], size: "1024x1024" },
    process.cwd(),
  );
  await mkdir(dir, { recursive: true });
  const out: string[] = [];
  for (const [i, img] of r.images.entries()) {
    const buf = img.kind === "buffer" ? img.buffer! : (await downloadImage(img.url!)).buffer;
    const { ext, mime } = sniffImageExt(buf);
    const p = join(dir, `edit-watercolor-${i + 1}.${ext}`);
    await writeFile(p, buf);
    out.push(`${p} (${mime}, ${(buf.length / 1024).toFixed(0)} KB)`);
  }
  console.log(`✓ ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  for (const o of out) console.log(`  ${o}`);
}

main().catch((e) => {
  console.error("✗", e.message);
  process.exit(1);
});