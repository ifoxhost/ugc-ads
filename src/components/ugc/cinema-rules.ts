import type { StudioDraft } from "./studio-types";
export const createCinemaBrief = () => ({ title: "", synopsis: "", genre: "Drama", screenplay: "", location: "", camera: "Natural handheld", lighting: "Soft daylight", subject: "" });
export function cinemaReady(draft: StudioDraft) { return Boolean(draft.cinema?.title.trim() && draft.cinema?.synopsis.trim()); }
export function cinemaScript(draft: StudioDraft) { return { angle: draft.cinema?.genre || "Film", hook: "", body: draft.cinema?.screenplay || "", cta: "", caption: draft.cinema?.synopsis || "" }; }
export function creationReady(draft: StudioDraft) { return draft.creationMode && draft.creationMode !== "ad" ? cinemaReady(draft) : Boolean(draft.productName.trim() && draft.benefit.trim() && draft.productImages.length); }