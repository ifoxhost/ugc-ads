import { StructuredOutputError } from "./ugc-structured-output.ts";

type PlanCall = (instructions: string, brief: string, schema: unknown) => Promise<unknown>;
type Scene = { prompt: string; duration: number };
function scenePrompt(value: unknown): string | null {
  const text = typeof value === "string" ? value : value && typeof value === "object" && "prompt" in value ? value.prompt : null;
  return typeof text === "string" && text.trim().length > 0 && text.trim().length <= 7000 ? text.trim() : null;
}
export function completeFilmScenes(result: unknown, count: number): Scene[] | null {
  if (!result || typeof result !== "object" || !("scenes" in result)) return null;
  const raw = result.scenes;
  let values: unknown[];
  if (Array.isArray(raw)) {
    if (raw.length !== count) return null;
    values = raw;
  } else if (raw && typeof raw === "object") {
    const keys = Array.from({ length: count }, (_, index) => `scene_${index + 1}`);
    if (Object.keys(raw).length !== count || keys.some(key => !(key in raw))) return null;
    values = keys.map(key => (raw as Record<string, unknown>)[key]);
  } else return null;
  const prompts = values.map(scenePrompt);
  if (prompts.some(prompt => prompt === null)) return null;
  return prompts.flatMap(prompt => prompt === null ? [] : [{ prompt, duration: 15 }]);
}

/** Numbered required slots avoid relying on the model to count a long JSON array. */
export async function generateFilmScenePlan(call: PlanCall, instructions: string, brief: string, count: number): Promise<Scene[]> {
  if (!Number.isInteger(count) || count < 1 || count > 40) throw new Error("Choose a valid film scene count.");
  const keys = Array.from({ length: count }, (_, index) => `scene_${index + 1}`);
  const sceneSchema = { type: "object", properties: { prompt: { type: "string", minLength: 1, maxLength: 7000 } }, required: ["prompt"], additionalProperties: false };
  const schema = { type: "object", properties: { scenes: { type: "object", properties: Object.fromEntries(keys.map(key => [key, sceneSchema])), required: keys, additionalProperties: false } }, required: ["scenes"], additionalProperties: false };
  const request = `Create exactly ${count} chronological 15-second scenes (${count * 15} seconds total). Fill EVERY required scene slot, scene_1 through scene_${count}, with a distinct concise direction. Divide the supplied story across the entire requested duration; screenplay headings are not the clip count. Do not omit slots, repeat scenes to pad the count, or add unrelated story events.\nBinding original brief: ${brief}`;
  // Only correct a completed, parsed response with a wrong shape/count. Provider
  // refusals, incomplete streams and outages propagate immediately, never replay.
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await call(instructions, `${request}${attempt ? "\nYour previous completed response did not fill all required slots with valid prompts. Rewrite the full plan from the binding brief, using the numbered schema exactly." : ""}`, schema);
    const scenes = completeFilmScenes(result, count);
    if (scenes) return scenes;
    const raw = result && typeof result === "object" && "scenes" in result ? result.scenes : undefined;
    console.warn("Film plan schema mismatch", { expected: count, returned: Array.isArray(raw) ? raw.length : raw && typeof raw === "object" ? Object.keys(raw).length : 0, attempt });
  }
  throw new StructuredOutputError(`The planner could not complete all ${count} scenes. Your previous plan and images are preserved; no film render was started.`, 502, "AI_FILM_PLAN_INVALID");
}