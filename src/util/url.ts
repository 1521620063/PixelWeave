/** 拼接 baseUrl 与路径，容忍 base 末尾是否带 / 以及是否已含版本段。 */
export function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  const p = path.startsWith("/") ? path : `/${path}`;
  // base 已含 /v1 或 /api/v3 等版本段时，避免重复追加
  if (/\/v\d+(beta\d*)?$/i.test(base) || /\/api\/v\d+$/i.test(base)) {
    return `${base}${p}`;
  }
  return `${base}${p}`;
}

/** 从 "1024x1024" / "1024*1024" 解析宽高。 */
export function parseSize(size?: string): { width: number; height: number } | undefined {
  if (!size) return undefined;
  const m = /^(\d+)\s*[x*×]\s*(\d+)$/i.exec(size.trim());
  if (!m) return undefined;
  return { width: Number(m[1]), height: Number(m[2]) };
}

/** 常见宽高比 -> 各厂商可用的宽高。 */
export function aspectToSize(aspectRatio: string, base = 1024): { width: number; height: number } {
  const [wStr, hStr] = aspectRatio.split(":").map((s) => Number(s.trim()));
  const w = wStr && wStr > 0 ? wStr : 1;
  const h = hStr && hStr > 0 ? hStr : 1;
  if (w === h) return { width: base, height: base };
  if (w > h) return { width: Math.round((base * w) / h), height: base };
  return { width: base, height: Math.round((base * h) / w) };
}