export type H3SceneMode = "first-frame" | "references";
export interface H3Lora { id: string; name: string; min: number; max: number; step: number; default: number }
export interface H3SceneSettings { videoEngine?: "h3" | "wan3"; videoMode?: H3SceneMode; wan3Resolution?: number; loras?: { id: string; strength: number }[]; referenceVideoUrl?: string | null; referenceVideoPath?: string | null; referenceVideoDuration?: number | null }
export function h3SceneModel(mode: H3SceneMode = "first-frame") { return mode === "references" ? "minimax-h3-ref2va-fp8_r2v" : "minimax-h3-fl2va-fp8_i2v"; }
export function compatibleH3Loras(payload: any, model: string): H3Lora[] {
  const rows = payload?.data?.loras;
  if (!Array.isArray(rows)) throw new Error("Sogni did not return its fine-tune catalog.");
  return rows.filter(l => l.ui?.category === "popular-community-fine-tunes" && l.ui?.nsfw === false && l.ui?.sexual === false && l.modelIds?.includes(model) && !l.restrictedModelIds?.includes(model)).flatMap(l => {
    const { min, max, step, default: strength } = l.ui;
    return typeof l.loraId === "string" && typeof l.name === "string" && [min,max,step,strength].every(Number.isFinite) && step > 0 && min <= strength && strength <= max ? [{ id: l.loraId, name: l.name, min, max, step, default: strength }] : [];
  });
}
export function validateH3Loras(selected: { id: string; strength: number }[], catalog: H3Lora[]) {
  if (selected.length > 8 || new Set(selected.map(l => l.id)).size !== selected.length) throw new Error("Choose up to eight different fine-tunes.");
  for (const l of selected) {
    const entry = catalog.find(c => c.id === l.id);
    if (!entry || !Number.isFinite(l.strength) || l.strength < entry.min || l.strength > entry.max) throw new Error("A selected fine-tune is unavailable for this H3 mode or its strength is invalid. Refresh the catalog.");
  }
}
export function referenceVideoDurationValid(seconds: number) { return Number.isFinite(seconds) && seconds > 0 && seconds < 15; }
// Read the actual MP4 movie header, not a client-supplied duration.
export function mp4MovieDuration(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  function scan(start: number, end: number): number | null {
    for (let offset = start; offset + 8 <= end;) {
      let size = view.getUint32(offset); let header = 8;
      const type = String.fromCharCode(...bytes.slice(offset + 4, offset + 8));
      if (size === 1) { if (offset + 16 > end) break; size = Number(view.getBigUint64(offset + 8)); header = 16; }
      if (size === 0) size = end - offset;
      if (!Number.isSafeInteger(size) || size < header || offset + size > end) break;
      const data = offset + header;
      if (type === "moov") { const found = scan(data, offset + size); if (found !== null) return found; }
      if (type === "mvhd") {
        const version = bytes[data]; const shift = version === 1 ? 20 : version === 0 ? 12 : -1;
        if (shift < 0 || data + shift + (version === 1 ? 12 : 8) > offset + size) break;
        const scale = view.getUint32(data + shift);
        const duration = version === 1 ? Number(view.getBigUint64(data + shift + 4)) : view.getUint32(data + shift + 4);
        if (scale > 0) return duration / scale;
      }
      offset += size;
    }
    return null;
  }
  const duration = scan(0, bytes.length);
  if (duration === null || !referenceVideoDurationValid(duration)) throw new Error("Use a valid MP4 reference shorter than 15 seconds.");
  return duration;
}