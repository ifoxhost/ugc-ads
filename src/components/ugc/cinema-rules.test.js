import { test, expect } from "bun:test";
import { createStudioDraft } from "./studio-types";
import { cinemaScript, creationReady, createCinemaBrief } from "./cinema-rules";
import { enforceVisualQuality, NATURAL_REALISM, NATURAL_MOTION } from "../../../supabase/functions/_shared/visual-quality";
test("a film brief requires title and synopsis, not a product, offer or CTA",()=>{const draft={...createStudioDraft(),creationMode:"film",cinema:{...createCinemaBrief(),title:"The journey",synopsis:"A woman returns home."}};expect(creationReady(draft)).toBe(true);expect(creationReady({...draft,cinema:{...draft.cinema,title:""}})).toBe(false);});
test("dialogue is preserved without injecting a sales CTA",()=>{const script=cinemaScript({...createStudioDraft(),cinema:{...createCinemaBrief(),screenplay:"I remember this place."}});expect(script.body).toBe("I remember this place.");expect(script.cta).toBe("");});
test("image prompts receive natural anatomy and texture guidance",()=>{expect(enforceVisualQuality("Portrait")).toBe(`Portrait\n${NATURAL_REALISM}`);expect(enforceVisualQuality("Portrait")).toContain("five correctly articulated fingers");});
test("film prompts also enforce temporal anatomy continuity",()=>{expect(enforceVisualQuality("Walk",true)).toBe(`Walk\n${NATURAL_REALISM}\n${NATURAL_MOTION}`);});