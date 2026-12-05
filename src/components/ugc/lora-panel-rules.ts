import type { H3Lora, H3SceneSettings } from "../../../supabase/functions/_shared/h3-scene-rules";
type Selection = NonNullable<H3SceneSettings["loras"]>;

export function loraStrength(value: number, entry: H3Lora): number {
  if (!Number.isFinite(value)) return entry.default;
  const bounded = Math.min(entry.max, Math.max(entry.min, value));
  const steps = Math.round((bounded - entry.min) / entry.step);
  return Number(Math.min(entry.max, Math.max(entry.min, entry.min + steps * entry.step)).toFixed(6));
}
export function moveLora(selected: Selection, index: number, direction: -1 | 1): Selection {
  const target = index + direction;
  if (index < 0 || index >= selected.length || target < 0 || target >= selected.length) return selected;
  const next = [...selected];
  const item = next[index]; const neighbor = next[target];
  if (!item || !neighbor) return selected;
  next[index] = neighbor; next[target] = item;
  return next;
}
// Advisory ranges from the owner's reference; actual limits come from the live catalog.
export const loraRecommendations: Record<string, [number, number]> = {
  "Realism People": [0.6, 1],
  "Better Motion": [0.4, 0.8],
  "Action Speed Slider": [-4, 4],
};
