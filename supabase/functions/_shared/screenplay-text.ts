/** Accepts the screenplay shapes Sogni models actually return (string, scene arrays or nested objects) and flattens them to editable text. */
export function screenplayText(result: unknown): string {
  const flatten = (v: unknown): string => {
    if (typeof v === "string") return v.trim();
    if (Array.isArray(v)) return v.map(flatten).filter(Boolean).join("\n\n");
    if (v && typeof v === "object") return Object.entries(v as Record<string, unknown>).map(([k, x]) => {
      const t = flatten(x); if (!t) return "";
      return typeof x === "string" && /^(heading|slugline|scene_heading|title)$/i.test(k) ? t.toUpperCase() : t;
    }).filter(Boolean).join("\n");
    return "";
  };
  const obj = result && typeof result === "object" ? result as Record<string, unknown> : {};
  const source = obj.screenplay ?? obj.script ?? obj.scenes ?? result;
  return flatten(source).slice(0, 20000);
}
