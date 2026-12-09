export const SEEDREAM_MODEL = "seedream-5-5-uncensored";
export const IMAGE_STUDIO_MODELS={"seedream":{id:SEEDREAM_MODEL,label:"Seedream 5.5 Uncensored",maxRefs:10,premium:true},"flux-3-klein":{id:"flux-3-klein",label:"FLUX 3 Klein",maxRefs:10,premium:false},"krea-identity-edit":{id:"krea-identity-edit",label:"Krea Identity Edit",maxRefs:2,premium:false},"qwen-image-edit":{id:"qwen",label:"Qwen Image Edit",maxRefs:3,premium:false}} as const;
export type ImageStudioModel=keyof typeof IMAGE_STUDIO_MODELS;
export function imageModelValidation(model:ImageStudioModel,references:string[]){const m=IMAGE_STUDIO_MODELS[model];return references.length>m.maxRefs?`${m.label} accepts at most ${m.maxRefs} reference images.`:(model==="krea-identity-edit"||model==="qwen-image-edit")&&!references.length?`${m.label} needs at least one reference image.`:null;}
export const REFERENCE_IDENTITY = "Use every supplied image as a visual reference, not just inspiration. Preserve the exact recognizable identity and look of each referenced subject: facial structure, skin tone, eyes, hair, age, body proportions, clothing and distinguishing details; preserve referenced objects, colors and packaging. Create an additional view of the same subjects, never a replacement person, blended face or redesigned object. Change only the pose, framing, setting or lighting requested in the direction. Reference appearance overrides conflicting text descriptions. Produce one coherent photograph, not a collage.";
export function seedreamDimensions(ratio:string) { return ratio==="16:9"?{width:2048,height:1152}:ratio==="9:16"?{width:1152,height:2048}:ratio==="4:5"?{width:1280,height:1600}:{width:1536,height:1536}; }
export function scaledDimensions(ratio:string,scale=1){const d=seedreamDimensions(ratio);return scale===1?d:{width:Math.round(d.width*scale/64)*64,height:Math.round(d.height*scale/64)*64};}
export function seedreamValidation(consent:boolean, references:string[]) {
  if(!consent) return "Confirm you are 18 or older and have permission to use the supplied likenesses before using Seedream.";
  if(references.length>10) return "Seedream accepts at most 10 reference images.";
  if(references.some(url=>!url.startsWith("https://"))) return "Seedream references must use HTTPS image URLs.";
  return null;
}
export function seedreamWorkflow(prompt:string,references:string[],ratio:string,confirmCost=true,scale=1,model:string=SEEDREAM_MODEL) {
  // edit_image uses -1 for the whole uploaded reference set, not -1/-2/etc.
  // Additional context images are supplied through media_references only.
  return {input:{title:"Studio image",steps:[{id:"image",toolName:references.length?"edit_image":"generate_image",arguments:{model,prompt:references.length?`${prompt}\n\n${REFERENCE_IDENTITY}`:prompt,...scaledDimensions(ratio,scale),numberOfVariations:1,...(references.length?{sourceImageIndex:-1}:{})}}]},media_references:references.map(url=>({kind:"image",url})),safe_content_filter:false,token_type:"spark",billing_mode:"tokens",app_source:"ugc-ads-studio",confirm_cost:confirmCost};
}