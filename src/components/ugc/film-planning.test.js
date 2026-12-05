import { test, expect } from "bun:test";
import { completeFilmScenes, generateFilmScenePlan } from "../../../supabase/functions/_shared/film-planning.ts";
const numbered = count => ({ scenes: Object.fromEntries(Array.from({ length: count }, (_, i) => [`scene_${i + 1}`, { prompt: `Traveler action ${i + 1}` }])) });
test("three-minute planning fills exactly twelve ordered 15-second slots", async () => {
  const scenes = await generateFilmScenePlan(async (_instructions, brief, schema) => {
    expect(schema.properties.scenes.required).toHaveLength(12);
    expect(schema.properties.scenes.required[11]).toBe("scene_12");
    expect(brief).toContain("180 seconds total");
    expect(brief).toContain("Original traveler synopsis");
    return numbered(12);
  }, "Keep the cast unchanged", "Original traveler synopsis", 12);
  expect(scenes).toHaveLength(12);
  expect(scenes[11]).toEqual({ prompt: "Traveler action 12", duration: 15 });
  expect(scenes.reduce((sum, scene) => sum + scene.duration, 0)).toBe(180);
});
test("a completed short plan gets one full correction instead of duplicated padding", async () => {
  let calls = 0;
  const scenes = await generateFilmScenePlan(async () => ++calls === 1 ? numbered(4) : numbered(12), "Follow the story", "Train journey", 12);
  expect(calls).toBe(2);
  expect(new Set(scenes.map(s => s.prompt)).size).toBe(12);
});
test("arrays of twelve valid prompts remain compatible but missing or blank slots are rejected", () => {
  expect(completeFilmScenes({ scenes: Array.from({ length: 12 }, (_, i) => ({ prompt: `Scene ${i + 1}` })) }, 12)).toHaveLength(12);
  expect(completeFilmScenes(numbered(11), 12)).toBeNull();
  const invalid = numbered(12); invalid.scenes.scene_7.prompt = " ";
  expect(completeFilmScenes(invalid, 12)).toBeNull();
});
test("provider refusals and incomplete replies are never retried by the scene planner", async () => {
  for (const code of ["AI_PROVIDER_REFUSAL", "AI_OUTPUT_INCOMPLETE"]) {
    let calls = 0; const failure = Object.assign(new Error(code), { code });
    await expect(generateFilmScenePlan(async () => { calls++; throw failure; }, "Story", "Brief", 12)).rejects.toBe(failure);
    expect(calls).toBe(1);
  }
});
test("a second invalid completed plan fails safely without accepting fewer than twelve scenes", async () => {
  let calls = 0;
  await expect(generateFilmScenePlan(async () => { calls++; return numbered(4); }, "Story", "Brief", 12)).rejects.toThrow("previous plan and images are preserved");
  expect(calls).toBe(2);
});
test("ten-minute planning requires all forty ordered scenes", () => {
  const result = numbered(40); result.scenes = Object.fromEntries(Object.entries(result.scenes).reverse());
  const scenes = completeFilmScenes(result, 40);
  expect(scenes).toHaveLength(40);
  expect(scenes[0].prompt).toBe("Traveler action 1");
  expect(scenes[39].prompt).toBe("Traveler action 40");
});