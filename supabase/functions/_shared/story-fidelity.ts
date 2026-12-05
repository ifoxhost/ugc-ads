export const STORY_FIDELITY = "Follow the owner's brief exactly. The story synopsis is the plot: keep its events, order, setting, tone and ending; do not add subplots, twists, new main characters, products or themes it does not contain. The main subject/cast description is binding: keep every stated name, age, gender, appearance, clothing, relationship and personality detail, and never contradict or replace it. When a saved character or reference photos are supplied, the cast must be that same person with the same look in every scene. Invent only connective detail the brief leaves open, and keep it consistent with the brief.";

type StoryInput = { title?: string; synopsis?: string; subject?: string; genre?: string; location?: string; camera?: string; lighting?: string; screenplay?: string };

/** Puts the binding owner inputs first and labelled, so the planner cannot treat them as loose inspiration. */
export function storyBrief(cinema: StoryInput, references: { characterName?: string; referenceCount: number }) {
  return JSON.stringify({
    mustFollow: {
      storySynopsis: cinema.synopsis || "",
      mainSubjectAndCast: cinema.subject || "",
      savedCharacter: references.characterName || undefined,
      referencePhotos: references.referenceCount ? `${references.referenceCount} reference photo(s) define the exact look of the main subject` : undefined,
    },
    title: cinema.title || "",
    genre: cinema.genre || "",
    location: cinema.location || "",
    camera: cinema.camera || "",
    lighting: cinema.lighting || "",
    screenplay: cinema.screenplay || undefined,
  });
}
