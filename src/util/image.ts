import { readFile } from "node:fs/promises";
import { basename, extname, isAbsolute, resolve } from "node:path";

/** 简易 MIME 判定，覆盖生图常见格式。 */
export function mimeFromPath(path: string): string {
  const ext = extname(path).toLowerCase();
  switch (ext) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".bmp":
      return "image/bmp";
    default:
      return "application/octet-stream";
  }
}

/** 通过文件头嗅探图片真实格式，避免厂商返回 webp 却按 png 落盘。 */
export function sniffImageExt(buf: Buffer): { ext: string; mime: string } {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { ext: "png", mime: "image/png" };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    return { ext: "webp", mime: "image/webp" };
  }
  if (buf.length >= 6 && buf.toString("ascii", 0, 3) === "GIF") {
    return { ext: "gif", mime: "image/gif" };
  }
  return { ext: "png", mime: "image/png" };
}

const DATA_URI_RE = /^data:(image\/[a-z+.-]+);base64,(.+)$/is;

/**
 * 把「本地路径 / http(s) URL / data URI / 裸 base64」统一成 {mime, base64}。
 * 本地路径相对路径按 workdir 解析。
 */
export async function loadImageInput(
  input: string,
  workdir: string,
): Promise<{ mimeType: string; base64: string }> {
  const trimmed = input.trim();

  const dataMatch = DATA_URI_RE.exec(trimmed);
  if (dataMatch?.[1] && dataMatch[2]) {
    return { mimeType: dataMatch[1], base64: dataMatch[2] };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const res = await fetch(trimmed);
    if (!res.ok) throw new Error(`下载参考图失败 ${res.status}: ${trimmed}`);
    const mime = res.headers.get("content-type")?.split(";")[0] ?? "image/png";
    const buf = Buffer.from(await res.arrayBuffer());
    return { mimeType: mime, base64: buf.toString("base64") };
  }

  const path = isAbsolute(trimmed) ? trimmed : resolve(workdir, trimmed);
  const buf = await readFile(path);
  return { mimeType: mimeFromPath(path), base64: buf.toString("base64") };
}

/** 下载远程图片为 Buffer。 */
export async function downloadImage(url: string): Promise<{ buffer: Buffer; mimeType: string }> {
  if (DATA_URI_RE.test(url)) {
    const m = DATA_URI_RE.exec(url)!;
    return { buffer: Buffer.from(m[2]!, "base64"), mimeType: m[1]! };
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载生成结果失败 ${res.status}: ${url}`);
  const mimeType = res.headers.get("content-type")?.split(";")[0] ?? "image/png";
  return { buffer: Buffer.from(await res.arrayBuffer()), mimeType };
}

/** 生成安全的文件名片段。 */
export function sanitizeName(name: string): string {
  return (
    basename(name)
      .replace(/[^\p{L}\p{N}._-]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "image"
  );
}