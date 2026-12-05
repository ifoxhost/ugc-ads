import { test, expect } from "bun:test";
import { loraStrength, moveLora, loraRecommendations } from "./lora-panel-rules.ts";
const entry = { id: "realism", name: "Realism People", min: 0, max: 2, step: 0.1, default: 0.8 };
test("numeric and stepper edits keep the same concrete fine-tune strength", () => {
  expect(loraStrength(0.8 + 0.1, entry)).toBe(0.9);
  expect(loraStrength(0.86, entry)).toBe(0.9);
  expect(loraStrength(3, entry)).toBe(2);
  expect(loraStrength(-1, entry)).toBe(0);
});
test("moving a fine-tune keeps its strength and the other selections unchanged", () => {
  const selected = [{ id: "realism", strength: 0.8 }, { id: "motion", strength: 0.6 }];
  const expected = [{ id: "motion", strength: 0.6 }, { id: "realism", strength: 0.8 }];
  expect(moveLora(selected, 1, -1)).toEqual(expected);
  expect(moveLora(selected, 0, 1)).toEqual(expected);
  expect(selected[0]).toEqual({ id: "realism", strength: 0.8 });
  expect(moveLora(selected, 0, -1)).toEqual(selected);
});
test("Realism People advisory range matches 0.6 to 1", () => {
  expect(loraRecommendations["Realism People"]).toEqual([0.6, 1]);
});
test("Better Motion advisory range matches 0.4 to 0.8", () => {
  expect(loraRecommendations["Better Motion"]).toEqual([0.4, 0.8]);
});
test("Action Speed Slider advisory range matches -4 to 4", () => {
  expect(loraRecommendations["Action Speed Slider"]).toEqual([-4, 4]);
});
