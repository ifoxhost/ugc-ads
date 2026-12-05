import { test, expect } from "bun:test";
import { storyBrief, STORY_FIDELITY } from "../../../supabase/functions/_shared/story-fidelity";

test("story drafting passes the synopsis, cast description and references as binding inputs", () => {
  const brief = JSON.parse(storyBrief({ synopsis: "A nurse rides the last train home.", subject: "Mara, 40, red scarf" }, { characterName: "Mara", referenceCount: 2 }));
  expect(brief.mustFollow.storySynopsis).toBe("A nurse rides the last train home.");
  expect(brief.mustFollow.mainSubjectAndCast).toBe("Mara, 40, red scarf");
  expect(brief.mustFollow.savedCharacter).toBe("Mara");
  expect(brief.mustFollow.referencePhotos).toContain("2 reference photo");
  expect(STORY_FIDELITY).toContain("never contradict");
});
