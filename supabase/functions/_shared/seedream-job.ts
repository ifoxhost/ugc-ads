import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { checkSeedreamImage } from "./sogni-image.ts";
import { renewSogniResultUrl } from "./sogni-prism.ts";
export async function finishSeedreamJob(sb:SupabaseClient,userId:string,adId:string,admin:boolean) {
 const {data:ad,error}=await sb.from("generated_ads").select("id,status,ad_copy,generated_image_url").eq("id",adId).eq("user_id",userId).maybeSingle();
 if(error||!ad) throw new Error("Image job not found.");
 const copy=ad.ad_copy as Record<string,any>;const workflowId=copy?.seedream?.workflowId;
 if(!workflowId)throw new Error("This job has no Seedream workflow.");
 if(ad.status!=="processing")return {adId,status:ad.status,generatedImageUrl:ad.generated_image_url,error:copy.error};
 const label=String(copy.imageModelLabel||"Seedream");const result=await checkSeedreamImage(String(workflowId),label);
 if(result.state==="running")return {adId,status:"processing",stage:`${label} · ${result.status}`};
 if(result.state==="failed") {await sb.from("generated_ads").update({status:"failed",ad_copy:{...copy,error:result.error,pipelineStage:"failed"}}).eq("id",adId);return {adId,status:"failed",error:result.error};}
 let image=await fetch(result.imageUrl);if(!image.ok){const renewed=await renewSogniResultUrl(result.imageUrl);image=await fetch(renewed);}if(!image.ok)throw new Error(`${label} image could not be downloaded (HTTP ${image.status}). Refresh to retry saving the existing image; do not regenerate.`);
 const mime=(image.headers.get("content-type")||"").split(";")[0];if(!["image/png","image/jpeg","image/webp"].includes(mime))throw new Error("Seedream returned an unsupported image file.");
 const bytes=new Uint8Array(await image.arrayBuffer());if(bytes.length<1024)throw new Error("Seedream returned an empty or incomplete image.");
 const path=`${userId}/seedream-${adId}.${mime==="image/png"?"png":mime==="image/webp"?"webp":"jpg"}`;
 const {error:uploadError}=await sb.storage.from("ugc-generated").upload(path,bytes,{contentType:mime,upsert:true});if(uploadError)throw new Error("Could not save the Seedream image. Refresh to retry saving.");
 const url=sb.storage.from("ugc-generated").getPublicUrl(path).data.publicUrl;
 const {data:claimed,error:claimError}=await sb.from("generated_ads").update({status:"finalizing",generated_image_url:url}).eq("id",adId).eq("status","processing").select("id").maybeSingle();
 if(claimError)throw new Error("Could not finalize this image. Refresh to retry.");
 if(!claimed)return {adId,status:"finalizing"};
 if(!admin){const {data:charged,error:chargeError}=await sb.rpc("consume_credit",{_user_id:userId,_amount:1});if(chargeError||charged!==true){await sb.storage.from("ugc-generated").remove([path]);await sb.from("generated_ads").update({status:"failed",generated_image_url:null,ad_copy:{...copy,error:"No plan credits remain. No image credit was charged.",pipelineStage:"failed"}}).eq("id",adId);return {adId,status:"failed",error:"No plan credits remain."};}}
 const {error:saveError}=await sb.from("generated_ads").update({status:"completed",completed_at:new Date().toISOString(),ad_copy:{...copy,creditsUsed:admin?0:1,pipelineStage:"done",seedream:{...copy.seedream,state:"done"},error:null}}).eq("id",adId);
 if(saveError)throw new Error("Image saved but completion could not be recorded. Do not regenerate; the saved image remains available.");
 await sb.from("notifications").insert({user_id:userId,type:"ad_completed",title:`Your ${label} image is ready`,body:String(copy.productName||"Image"),url:`/library?ad=${adId}`});
 return {adId,status:"completed",generatedImageUrl:url};
}