export const SEEDREAM_MODEL = "seedream-5-5-uncensored";
export function seedreamDimensions(ratio:string) { return ratio==="16:9"?{width:2048,height:1152}:ratio==="9:16"?{width:1152,height:2048}:ratio==="4:5"?{width:1280,height:1600}:{width:1536,height:1536}; }
export function seedreamValidation(consent:boolean, references:string[]) {
  if(!consent) return "Confirm you are 18 or older and have permission to use the supplied likenesses before using Seedream.";
  if(references.length>10) return "Seedream accepts at most 10 reference images.";
  if(references.some(url=>!url.startsWith("https://"))) return "Seedream references must use HTTPS image URLs.";
  return null;
}
export function seedreamWorkflow(prompt:string,references:string[],ratio:string,confirmCost=true) {
  const indices=references.map((_,index)=>-(index+1));
  return {input:{title:"Seedream image",steps:[{id:"image",toolName:references.length?"edit_image":"generate_image",arguments:{model:SEEDREAM_MODEL,prompt,...seedreamDimensions(ratio),numberOfVariations:1,...(references.length?{sourceImageIndex:-1,sourceImageIndices:indices}:{})}}]},media_references:references.map(url=>({kind:"image",url})),safe_content_filter:false,token_type:"spark",billing_mode:"tokens",app_source:"ugc-ads-studio",confirm_cost:confirmCost};
}