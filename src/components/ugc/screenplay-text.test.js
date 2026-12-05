import { test, expect } from "bun:test";
import { screenplayText } from "../../../supabase/functions/_shared/screenplay-text";
test("screenplays returned as scene lists still become editable text", () => {
  expect(screenplayText({screenplay:"INT. TRAIN - NIGHT"})).toBe("INT. TRAIN - NIGHT");
  expect(screenplayText({screenplay:[{heading:"int. train - night",action:"Mara sleeps."}]})).toBe("INT. TRAIN - NIGHT\nMara sleeps.");
  expect(screenplayText({screenplay:""})).toBe("");
});
