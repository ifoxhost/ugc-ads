import { expect, test } from "bun:test";
import { pipelineScenes, pipelineDuration, pipelineCredits, isPipelineVideo } from "./pipeline-data";
const ad = { id:"film", status:"failed", deleted_at:null, ad_copy:{film:{durationSec:60,creditCost:4}}, video_duration:null };
const row = { id:"scene", ad_id:"film", index:0, prompt:{status:"done",duration:15,text:"Desk",videoUrl:"https://example.com/clip.mp4"}, start_sec:0,end_sec:15 };
test("pipeline lists completed and pending scenes of an unfinished one-minute film",()=>{
 const scenes=pipelineScenes(ad,[row,{...row,id:"next",index:1,prompt:{status:"pending",duration:15,text:"Outside"}}]);
 expect(scenes.map(s=>s.status)).toEqual(["done","pending"]);
 expect(pipelineDuration(ad,scenes)).toBe(60);
});
test("admin bypass reports zero used credits, not the four-credit film estimate",()=>{expect(pipelineCredits(ad,true)).toBe(0);});
test("missing historical billing records are not inferred from accepted scenes or estimates",()=>{expect(pipelineCredits(ad,false)).toBeNull();expect(pipelineCredits({...ad,ad_copy:{creditsUsed:2}},false)).toBe(2);});
test("video tracking excludes image jobs and trash but retains failed films",()=>{expect(isPipelineVideo(ad)).toBe(true);expect(isPipelineVideo({...ad,deleted_at:"2026-12-05"})).toBe(false);expect(isPipelineVideo({...ad,ad_copy:{draft:{mediaType:"image"}}})).toBe(false);});