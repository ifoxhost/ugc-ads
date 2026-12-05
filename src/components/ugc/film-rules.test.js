import { describe, expect, test } from "bun:test";
import { buildFilmEdit, createFilmPlanShell, filmCreditCost, filmSceneCount, PRISM_CLIP_SECONDS, PRISM_MODEL_ID, prismDimensions, validateFilmPlan } from "../../../supabase/functions/_shared/long-film.ts";

const filledPlan = seconds => createFilmPlanShell(seconds).map((scene, index) => ({ ...scene, prompt: `Scene ${index + 1}` }));

describe("MiniMax H3 Prism long films", () => {
  test("long films use the Prism reference-to-video worker", () => expect(PRISM_MODEL_ID).toBe("minimax-h3-prism-int8_r2v"));
  test("one minute is four 15-second clips and four credits", () => {
    expect(filmSceneCount(60)).toBe(4);
    expect(filmCreditCost(60)).toBe(4);
    expect(filledPlan(60).every(scene => scene.duration === 15)).toBe(true);
  });
  test("ten minutes is forty clips and forty credits", () => {
    expect(filmSceneCount(600)).toBe(40);
    expect(filmCreditCost(600)).toBe(40);
    expect(validateFilmPlan(filledPlan(600), 600)).toBeNull();
  });
  test("durations over ten minutes are rejected", () => expect(() => createFilmPlanShell(660)).toThrow("1, 3, 5, or 10 minute"));
  test("missing scene directions are rejected before paid generation", () => expect(validateFilmPlan(createFilmPlanShell(60), 60)).toMatch("every scene"));
  test("assembly preserves all clips, native audio, and exact duration", () => {
    const clips = filledPlan(60).map((scene, index) => ({ ...scene, videoUrl: `https://cdn.example.com/${index}.mp4` }));
    const edit = buildFilmEdit(clips, "16:9");
    expect(edit.timeline.tracks[0].clips.map(clip => clip.start)).toEqual([0, 15, 30, 45]);
    expect(edit.timeline.tracks[0].clips.every(clip => clip.asset.volume === 1)).toBe(true);
    expect(edit.timeline.soundtrack).toBeUndefined();
    expect(edit.timeline.tracks[0].clips.reduce((sum, clip) => sum + clip.length, 0)).toBe(60);
    expect(edit.output.fps).toBe(24);
    expect(PRISM_CLIP_SECONDS).toBe(15);
  });
  test("portrait Prism frames fit the live worker pixel limit", () => {
    const size = prismDimensions("9:16");
    expect(size).toEqual({ width: 768, height: 1344 });
    expect(size.width * size.height).toBeLessThanOrEqual(1032192);
  });
});
