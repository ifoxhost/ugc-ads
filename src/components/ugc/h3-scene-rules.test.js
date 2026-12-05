import { test, expect } from "bun:test";
import { compatibleH3Loras, h3SceneModel, validateH3Loras, referenceVideoDurationValid, mp4MovieDuration } from "../../../supabase/functions/_shared/h3-scene-rules.ts";
import { storyboardWorkflowBody } from "../../../supabase/functions/_shared/sogni-prism.ts";
const model = h3SceneModel("references");
const entry = { loraId: "h3-realism-people", name: "Realism People", modelIds: [model], ui: { category: "popular-community-fine-tunes", nsfw: false, sexual: false, min: 0, max: 2, default: 0.8, step: 0.1 } };
test("reference mode uses H3 reference-to-video, not image-to-video", () => { expect(model).toBe("minimax-h3-ref2va-fp8_r2v"); });
test("catalog excludes adult, incompatible and restricted fine-tunes", () => {
  expect(compatibleH3Loras({data:{loras:[entry,{...entry,loraId:"adult",ui:{...entry.ui,sexual:true}},{...entry,loraId:"wrong",modelIds:[]},{...entry,loraId:"restricted",restrictedModelIds:[model]}]}},model).map(l=>l.id)).toEqual(["h3-realism-people"]);
});
test("fine-tune strength must use the live compatible catalog", () => {
  const catalog=compatibleH3Loras({data:{loras:[entry]}},model);
  expect(()=>validateH3Loras([{id:entry.loraId,strength:0.8}],catalog)).not.toThrow();
  expect(()=>validateH3Loras([{id:entry.loraId,strength:2.1}],catalog)).toThrow("strength");
  expect(()=>validateH3Loras([{id:"unknown",strength:0.8}],catalog)).toThrow("unavailable");
});
test("video references must be strictly shorter than 15 seconds",()=>{expect(referenceVideoDurationValid(14.99)).toBe(true);expect(referenceVideoDurationValid(15)).toBe(false);expect(referenceVideoDurationValid(0)).toBe(false);});
function movie(seconds) { const bytes=new Uint8Array(36);const v=new DataView(bytes.buffer);v.setUint32(0,36);bytes.set([109,111,111,118],4);v.setUint32(8,28);bytes.set([109,118,104,100],12);v.setUint32(28,1000);v.setUint32(32,seconds*1000);return bytes; }
test("uploaded video duration is read from the MP4, not the request",()=>{expect(mp4MovieDuration(movie(14))).toBe(14);expect(()=>mp4MovieDuration(movie(15))).toThrow("shorter than 15");expect(()=>mp4MovieDuration(new Uint8Array(8))).toThrow("valid MP4");});
test("reference scene passes separate image and video indices with the optional filter off",()=>{
 const body=storyboardWorkflowBody({videoMode:"references",prompt:"Traveler waves",startImageUrl:"https://example.com/start.png",imageUrls:["https://example.com/cast.png"],referenceVideoUrl:"https://example.com/ref.mp4",loras:[{id:"h3-realism-people",strength:0.8}],duration:15,aspectRatio:"16:9"});
 const args=body.input.steps[0].arguments;
 expect(body.input.steps[0].toolName).toBe("generate_video");expect(args.videoModel).toBe("minimax-h3-r2v");expect(args.referenceImageIndices).toEqual([-1,-2]);expect(args.referenceVideoIndices).toEqual([-1]);expect(args.loras).toEqual(["h3-realism-people"]);expect(args.loraStrengths).toEqual([0.8]);expect(args.prompt.startsWith("r34l1sm")).toBe(true);expect(body.safe_content_filter).toBe(false);
});