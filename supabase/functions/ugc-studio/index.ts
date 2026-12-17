import { IMAGE_STUDIO_DEFAULTS, qualityScale, styledPrompt } from "../_shared/image-studio-rules.ts";
import { enforceVisualQuality, NATURAL_REALISM, NATURAL_MOTION } from "../_shared/visual-quality.ts";
import { parseStructuredOutput, StructuredOutputError } from "../_shared/ugc-structured-output.ts";
import { generateSogniPlan } from "../_shared/sogni-planning.ts";
import { generateFilmScenePlan } from "../_shared/film-planning.ts";
import { screenplayText } from "../_shared/screenplay-text.ts";
import { STORY_FIDELITY, storyBrief } from "../_shared/story-fidelity.ts";
import { submitSeedreamImage } from "../_shared/sogni-image.ts";
import { finishSeedreamJob } from "../_shared/seedream-job.ts";
import { SEEDREAM_MODEL, IMAGE_STUDIO_MODELS, imageModelValidation } from "../_shared/seedream-rules.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@4";
import { Output } from "npm:ai@6";
import { createResponsesCall } from "../_shared/ugc-responses.ts";
import { generateFluxImage, synthesizeVoice, submitTalkingVideo, checkTalkingVideo, falKey } from "../_shared/fal-ugc.ts";
import { validateCharacterPaths, characterDirection } from "../_shared/ugc-characters.ts";
import { buildMotionEdit, checkMotionRender, MOTION_CREDIT_COST, motionCaptions, motionShotDirections, submitMotionRender, validateMotionScript } from "../_shared/motion-ad.ts";
import { createFilmPlanShell, filmCreditCost, PRISM_MODEL_ID, RUNPOD_FILM_MODEL, isFilmModel } from "../_shared/long-film.ts";
import { NOT_READY_MESSAGE } from "../_shared/render-runpod.ts";
import { MAX_REFERENCES, PART_SECONDS, RENDER_ASPECTS, aspectError } from "../_shared/render-rules.ts";
import { RenderError, renderGate } from "../_shared/runpod-jobs.ts";
import { advanceRunpodAd, runpodAdKind, startRunpodImage, startRunpodMotion, startRunpodTalk } from "../_shared/runpod-flows.ts";
import { CLOUD_MISSING, cloudEnv } from "../_shared/cloudinary-video.ts";
import { sogniConfigured, loadH3Loras, sogniSparkBalances } from "../_shared/sogni-prism.ts";
import { WAN3_RESOLUTIONS, WAN3_SCENE_MODEL, WAN3_SPARK_PER_SECOND } from "../_shared/wan3-scene-rules.ts";
import { advanceFilm, filmStartValidation, initializeFilm, resumeFilm } from "../_shared/film-runner.ts";
import { prepareBrowserFilm, beginBrowserFilmUpload, completeBrowserFilm } from "../_shared/browser-film.ts";
import { handleStoryboard } from "../_shared/storyboard.ts";
import { processBackgroundFilm } from "../_shared/film-background.ts";
import type {} from "../_shared/ai-gateway/models.d.ts";
declare const EdgeRuntime: { waitUntil: (task: Promise<unknown>) => void };
const Script = z.object({ angle: z.string(), hook: z.string(), body: z.string(), cta: z.string(), caption: z.string() });
const Cinema=z.object({title:z.string().trim().max(200),synopsis:z.string().trim().max(2000),genre:z.string().max(100),screenplay:z.string().max(20000),location:z.string().max(200),camera:z.string().max(200),lighting:z.string().max(200),subject:z.string().max(2000)});
const Draft = z.object({creationMode:z.enum(["ad","film","video"]).default("ad"),cinema:Cinema.optional(),seedreamConsent:z.boolean().default(false), productName:z.string().trim().max(200), productUrl:z.string().max(1000).default(""), audience:z.string().max(1000), benefit:z.string().max(2000), offer:z.string().max(500), cta:z.string().max(300), productImages:z.array(z.string().url().refine(v=>v.startsWith("https://"))).max(6), scripts:z.array(Script).max(3), hooks:z.array(z.string()).max(5), selectedScript:z.number().int().min(0).max(2), demographics:z.object({gender:z.string(),bodyBuild:z.string(),ageRange:z.string(),ethnicity:z.array(z.string()).max(8)}), setting:z.string().max(200), tone:z.string().max(100), framework:z.string().max(100), aspectRatio:z.enum(["9:16","1:1","16:9","4:5"]), mediaType:z.enum(["image","video","motion","film"]), imageStyle:z.string().max(100), imageEngine:z.enum(["gemini","flux","seedream"]).default("gemini"), customDirection:z.string().max(2000), motionDuration:z.union([z.literal(15),z.literal(30)]).default(30), motionVoiceover:z.boolean().default(true), filmDuration:z.union([z.literal(60),z.literal(180),z.literal(300),z.literal(600)]).default(60), filmScenes:z.array(z.object({prompt:z.string().min(1).max(7000),duration:z.number().int().min(5).max(15),videoMode:z.enum(["first-frame","references"]).optional(),loras:z.array(z.object({id:z.string().min(1).max(100),strength:z.number().finite()})).max(8).optional()})).max(40).default([]), activeFilmId:z.string().uuid().nullable().optional(), characterId:z.string().uuid().nullable().optional() });
const CharacterInput = z.discriminatedUnion("action", [
 z.object({action:z.literal("characters-list")}),
 z.object({action:z.literal("character-save"),id:z.string().uuid().optional(),name:z.string().trim().min(1).max(100),imagePaths:z.array(z.string().min(1).max(300)).min(1).max(3)}),
 z.object({action:z.literal("character-delete"),id:z.string().uuid()})
]);
const Input=z.object({ action:z.enum(["scripts","image","reference-image","video","motion","film-plan","film","storyboard-create"]), draft:Draft.extend({storyboardId:z.string().uuid().nullable().optional(),storyboardScene:z.number().int().min(0).max(39).optional()}) });
function json(body:unknown,status=200){return new Response(JSON.stringify(body),{status,headers:{...corsHeaders,"Content-Type":"application/json"}});}
Deno.serve(async req=>{
 if(req.method==="OPTIONS") return new Response("ok",{headers:corsHeaders});
 let adId:string|undefined;
 const sb=createClient(Deno.env.get("SUPABASE_URL")||"",Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"");
 try {
  const token=req.headers.get("Authorization")?.replace(/^Bearer /i,""); if(!token) return json({error:"Sign in to continue."},401);
  const {data:{user}}=await sb.auth.getUser(token); if(!user) return json({error:"Sign in to continue."},401);
  const ownerEmail=(Deno.env.get("OWNER_LOGIN_EMAIL")||"").trim().toLowerCase();
  if(!ownerEmail||user.email?.trim().toLowerCase()!==ownerEmail) return json({error:"This studio is private to the account owner."},403);
  const body=await req.json();
  // New image and video jobs go to the private render worker only when its switch is on; otherwise nothing changes.
  const gate=renderGate(); const runpod=gate.provider==="runpod"; const notReady=gate.provider==="runpod"&&!gate.ready;
  if (body?.action === "provider-info") return json({provider:gate.provider,ready:!notReady,setup:gate.provider==="runpod"&&!gate.ready?gate.reason:null,storageHost:new URL(Deno.env.get("SUPABASE_URL")||"https://invalid").host,maxReferences:MAX_REFERENCES,aspects:RENDER_ASPECTS,partSeconds:PART_SECONDS,joining:Boolean(cloudEnv())});
  if (body?.action === "h3-loras") {
   const mode=z.enum(["first-frame","references"]).safeParse(body.mode);
   if(!mode.success) return json({error:"Choose a valid H3 scene mode."},400);
   return json({loras:await loadH3Loras(mode.data)});
  }
  if (body?.action === "wan3-access") {
   const balances = await sogniSparkBalances();
   return json({ model: WAN3_SCENE_MODEL, premium: balances.premium, spark: balances.spark, perSecond: WAN3_SPARK_PER_SECOND, resolutions: WAN3_RESOLUTIONS });
  }
  if (["storyboard-status","storyboard-save","storyboard-render","storyboard-frame","storyboard-batch","storyboard-stop"].includes(body?.action)) {
   const result=await handleStoryboard(sb,user.id,body);
   if(body.action==="storyboard-batch") EdgeRuntime.waitUntil(processBackgroundFilm(sb,user.id,body.adId).catch(()=>console.error("Background scene queue will be reconciled by the scheduled worker.")));
   return json(result);
  }
  if (["film-assembly-info", "film-assembly-upload", "film-assembly-complete"].includes(body?.action)) {
   const input=z.object({action:z.enum(["film-assembly-info","film-assembly-upload","film-assembly-complete"]),adId:z.string().uuid(),path:z.string().max(300).optional()}).safeParse(body);
   if(!input.success)return json({error:"Choose a saved film project."},400);
   const {action,adId:id,path}=input.data;
   if(action==="film-assembly-info")return json(await prepareBrowserFilm(sb,user.id,id));
   if(action==="film-assembly-upload")return json(await beginBrowserFilmUpload(sb,user.id,id));
   if(!path)return json({error:"Missing uploaded MP4."},400);
   return json(await completeBrowserFilm(sb,user.id,id,path));
  }
  if (["characters-list","character-save","character-delete"].includes(body?.action)) {
   const input=CharacterInput.safeParse(body);
   if(!input.success) return json({error:"Use a character name and one to three reference photos (maximum 3).",details:input.error.flatten()},400);
   const value=input.data;
   if(value.action==="characters-list") {
    const {data:rows,error}=await sb.from("ugc_characters").select("id,name,image_paths").eq("user_id",user.id).order("created_at",{ascending:false});
    if(error) throw new Error("Could not load your characters.");
    const characters=await Promise.all((rows||[]).map(async row=>{
     const {data:images,error:signedError}=await sb.storage.from("character-references").createSignedUrls(row.image_paths,3600);
     if(signedError||images?.some(image=>image.error)) throw new Error("Could not load character photos. Edit the character to replace missing photos.");
     return {id:row.id,name:row.name,imagePaths:row.image_paths,imageUrls:images?.map(image=>image.signedUrl)||[]};
    }));
    return json({characters});
   }
   if(value.action==="character-save") {
    const invalid=validateCharacterPaths(value.imagePaths,user.id); if(invalid) return json({error:invalid},400);
    for(const path of value.imagePaths) {
     const [folder,file]=path.split("/");
     if(!folder||!file) return json({error:"Invalid character photo path."},400);
     const {data:files,error}=await sb.storage.from("character-references").list(folder,{search:file});
     const object=files?.find(item=>item.name===file);
     if(error||!object||!["image/png","image/jpeg","image/webp"].includes(object.metadata?.mimetype||"")) return json({error:"A reference photo is missing or invalid. Upload PNG, JPG, or WEBP images."},400);
    }
    const record={name:value.name,image_paths:value.imagePaths,updated_at:new Date().toISOString()};
    const result=value.id?await sb.from("ugc_characters").update(record).eq("id",value.id).eq("user_id",user.id).select("id").maybeSingle():await sb.from("ugc_characters").insert({...record,user_id:user.id}).select("id").single();
    if(result.error) throw new Error("Could not save your character.");
    if(!result.data) return json({error:"Character not found."},404);
    return json({id:result.data.id});
   }
   const {data:removed,error}=await sb.from("ugc_characters").delete().eq("id",value.id).eq("user_id",user.id).select("image_paths").maybeSingle();
   if(error) throw new Error("Could not delete your character.");
   if(!removed) return json({error:"Character not found."},404);
   for(const path of removed.image_paths){
    const {data:shared,error:lookupError}=await sb.from("ugc_characters").select("id").eq("user_id",user.id).contains("image_paths",[path]).limit(1);
    if(!lookupError&&!shared?.length) await sb.storage.from("character-references").remove([path]);
   }
   return json({deleted:true});
  }
  if(body?.action==="ref-image"){
   const RefInput=z.object({prompt:z.string().trim().min(1).max(4000),references:z.array(z.string().url().refine(v=>v.startsWith("https://"))).min(1).max(6),count:z.number().int().min(1).max(4),aspectRatio:z.enum(["1:1","4:5","9:16","16:9"]),style:z.enum(["cinematic","lifestyle","studio","editorial"]).default(IMAGE_STUDIO_DEFAULTS.style),quality:z.enum(["full","draft"]).default(IMAGE_STUDIO_DEFAULTS.quality),model:z.enum(["seedream","flux-3-klein","krea-identity-edit","qwen-image-edit"]).default("seedream"),consent:z.literal(true)});
   const p=RefInput.safeParse(body);if(!p.success)return json({error:"Add at least one reference, a prompt, up to 4 results and confirm likeness permission.",details:p.error.flatten()},400);
   const modelError=runpod?(aspectError(p.data.aspectRatio)||(p.data.references.length>MAX_REFERENCES?`Use up to ${MAX_REFERENCES} reference images. Remove some, then generate; nothing was started or charged.`:null)):imageModelValidation(p.data.model,p.data.references);if(modelError)return json({error:modelError},400);const studioModel=runpod?{id:RUNPOD_FILM_MODEL,label:"Image"}:IMAGE_STUDIO_MODELS[p.data.model];
   if(notReady)return json({error:NOT_READY_MESSAGE,code:"RENDER_NOT_READY"},503);
   if(!runpod&&!sogniConfigured())return json({error:"The image model needs the connected Sogni account. No credit was charged."},503);
   const {data:admin}=await sb.rpc("has_role",{_user_id:user.id,_role:"admin"});
   const {data:sub}=await sb.from("subscriptions").select("credits,credits_used,renew_date").eq("user_id",user.id).eq("status","active").maybeSingle();
   if(!admin&&(!sub||new Date(sub.renew_date)<=new Date()||sub.credits-sub.credits_used<p.data.count))return json({error:`An active plan with ${p.data.count} available credit${p.data.count>1?"s":""} is required.`,code:"NO_SUBSCRIPTION"},402);
   const prompt=enforceVisualQuality(styledPrompt(p.data.prompt,p.data.style));const jobs:string[]=[];
   for(let i=0;i<p.data.count;i++){
    const {data:ad,error}=await sb.from("generated_ads").insert({user_id:user.id,email:user.email||"",product_image_url:p.data.references[0],style_template:"ugc-image",aspect_ratio:p.data.aspectRatio,status:"processing",ad_copy:{productName:"Reference image",referenceImageStudio:true,prompt:p.data.prompt,imageStyle:p.data.style,imageQuality:p.data.quality,references:p.data.references,variation:i+1,imageEngine:runpod?"runpod":"seedream",imageModel:studioModel.id,imageModelLabel:studioModel.label,pipelineStage:"generating image"},prompt_used:p.data.prompt}).select("id,ad_copy").single();
    if(error||!ad)return json({error:"Could not start the image job.",adIds:jobs},500);
    try{if(runpod){await startRunpodImage(sb,gate,{userId:user.id,adId:ad.id,direction:`${styledPrompt(p.data.prompt,p.data.style)}${p.data.count>1?` Variation ${i+1} of ${p.data.count}: keep the same subjects, vary pose, framing or moment naturally.`:""}`,aspect:p.data.aspectRatio,product:p.data.references,characterPaths:[],consent:p.data.consent});jobs.push(ad.id);continue;}
     const job=await submitSeedreamImage(ad.id,`${prompt}\nVariation ${i+1} of ${p.data.count}: keep the same subjects, vary pose, framing or moment naturally.`,p.data.references,p.data.aspectRatio,true,qualityScale(p.data.quality),studioModel.id);
     await sb.from("generated_ads").update({ad_copy:{...ad.ad_copy,seedream:{workflowId:job.workflowId,state:"queued"},pipelineStage:`${studioModel.label} image queued`}}).eq("id",ad.id);jobs.push(ad.id);}
    catch(e){const message=e instanceof Error?e.message:"Image could not start.";await sb.from("generated_ads").update({status:"failed",ad_copy:{...ad.ad_copy,error:message,pipelineStage:"failed"}}).eq("id",ad.id);return json({error:message,adIds:jobs},jobs.length?200:502);}
   }
   return json({adIds:jobs});
  }
  if(body?.action==="image-status"){
   const id=z.string().uuid().safeParse(body.adId);if(!id.success)return json({error:"Missing image job."},400);
   const {data:admin}=await sb.rpc("has_role",{_user_id:user.id,_role:"admin"});
   const {data:saved}=await sb.from("generated_ads").select("ad_copy").eq("id",id.data).eq("user_id",user.id).maybeSingle();
   if(saved?.ad_copy?.render?.provider==="runpod")return json(await advanceRunpodAd(sb,gate,user.id,id.data,Boolean(admin)));
   return json(await finishSeedreamJob(sb,user.id,id.data,Boolean(admin)));
  }
  if(body?.action==="film-resume"){
   const id=z.string().uuid().safeParse(body.adId); if(!id.success) return json({error:"Missing film."},400);
   try { return json(await resumeFilm(sb,user.id,id.data)); } catch(error){ return json({error:error instanceof Error?error.message:"Could not resume the film."},500); }
  }
  if(body?.action==="video-status"){
   const id=z.string().uuid().safeParse(body.adId); if(!id.success) return json({error:"Missing ad."},400);
   const {data:row}=await sb.from("generated_ads").select("id,user_id,status,ad_copy,generated_video_url").eq("id",id.data).maybeSingle();
   if(!row||row.user_id!==user.id) return json({error:"Ad not found."},404);
   const copy=(row.ad_copy||{}) as Record<string,any>;
   if(runpodAdKind(copy)){const {data:admin}=await sb.rpc("has_role",{_user_id:user.id,_role:"admin"});return json(await advanceRunpodAd(sb,gate,user.id,row.id,Boolean(admin)));}
   if(isFilmModel(copy.film?.model)){
    if(row.status!=="processing" && !(row.status==="failed" && /Sogni paused this scene/.test(String(copy.error||copy.film.error||"")))) return json({adId:row.id,status:row.status,videoUrl:row.generated_video_url,error:copy.error||null});
    try { return json(await advanceFilm(sb,user.id,row.id)); } catch(error){ if((error as {statusCode?:number}).statusCode===409)return json({adId:row.id,status:"processing",stage:"Updating saved film progress"}); const message=error instanceof Error?error.message:"Film progress could not be updated."; return json({adId:row.id,status:"processing",error:message,stage:"Saved film progress will be checked again"}); }
   }
   const isMotion=Boolean(copy.motion?.renderId);
   if(row.status!=="processing"||(!isMotion&&!copy.fal?.statusUrl)) return json({adId:row.id,status:row.status,videoUrl:row.generated_video_url});
   let r;
   if(isMotion){
    const motionKey=Deno.env.get("SHOTSTACK_API_KEY"); if(!motionKey) return json({error:"Motion rendering is not configured yet."},503);
    r=await checkMotionRender(motionKey,copy.motion.renderId,Number(copy.motion.durationSec||30));
   }else r=await checkTalkingVideo(copy.fal.statusUrl,copy.fal.responseUrl);
   if(r.state==="running") return json({adId:row.id,status:"processing",stage:r.status});
   if(r.state==="failed"){await sb.from("generated_ads").update({status:"failed",ad_copy:{...copy,error:r.error,pipelineStage:"failed"}}).eq("id",row.id); return json({adId:row.id,status:"failed",error:r.error});}
   const vid=await fetch(r.videoUrl); if(!vid.ok) throw new Error("Could not download the rendered video.");
   const bytes=new Uint8Array(await vid.arrayBuffer()); if(bytes.length<1024) throw new Error("The rendered video was empty or incomplete."); const path=`${user.id}/ugc-${row.id}.mp4`;
   const {error:upErr}=await sb.storage.from("ugc-generated").upload(path,bytes,{contentType:"video/mp4",upsert:true}); if(upErr) throw new Error("Could not save the rendered video.");
   const {data:pub}=sb.storage.from("ugc-generated").getPublicUrl(path);
   await sb.from("generated_ads").update({status:"completed",generated_video_url:pub.publicUrl,video_duration:r.duration?Math.round(r.duration):null,completed_at:new Date().toISOString(),ad_copy:{...copy,pipelineStage:"done",completedVideoUrl:pub.publicUrl}}).eq("id",row.id);
   await sb.from("notifications").insert({user_id:user.id,type:"ad_completed",title:isMotion?"Your Product Motion ad is ready":"Your UGC video ad is ready",body:copy.productName||"Video ad",url:`/library?ad=${row.id}`});
   return json({adId:row.id,status:"completed",videoUrl:pub.publicUrl});
  }
  const parsed=Input.safeParse(body); if(!parsed.success) return json({error:"Check your product details and images.",details:parsed.error.flatten()},400);
  const {action}=parsed.data;
  const draft={...parsed.data.draft,characterSnapshot:undefined as {id:string;name:string;imagePaths:string[]}|undefined};
  const cinema=draft.creationMode!=="ad";
  if(cinema){if(!draft.cinema?.title||!draft.cinema.synopsis)return json({error:"Add a project title and story synopsis."},400);draft.productName=draft.cinema.title;draft.benefit=draft.cinema.synopsis;if(draft.cinema.location)draft.setting=draft.cinema.location;draft.framework=draft.cinema.genre;draft.scripts=[{angle:draft.cinema.genre,hook:"",body:draft.cinema.screenplay,cta:"",caption:draft.cinema.synopsis}];draft.selectedScript=0;}
  else if(!draft.productName||!draft.benefit||!draft.productImages.length)return json({error:"Add a product name, benefit and reference photo."},400);
  if(cinema&&["film-plan","film","video"].includes(action)&&!draft.cinema?.screenplay.trim())return json({error:"Write or draft the screenplay or dialogue before generating."},400);
  if(action==="film"&&!draft.productImages.length&&!draft.characterId)return json({error:"Add or generate a reference image, or choose a saved character before rendering Prism scenes."},400);
  const media=["image","reference-image","video","motion","film"].includes(action);
  if(media&&notReady)return json({error:NOT_READY_MESSAGE,code:"RENDER_NOT_READY"},503);
  if(runpod&&(media||action==="storyboard-create")){const unsupported=aspectError(draft.aspectRatio);if(unsupported)return json({error:unsupported},400);}
  if(runpod&&action==="film"&&!cloudEnv())return json({error:CLOUD_MISSING,code:"JOIN_UNAVAILABLE"},503);
  if((action==="image"||action==="reference-image")&&(runpod?(draft.productImages.length>0||Boolean(draft.characterId)):draft.imageEngine==="seedream")&&!draft.seedreamConsent)return json({error:runpod?"Confirm you are 18 or older and have permission to use the people shown in these references.":"Confirm the 18+ and likeness-permission option before using Seedream."},400);
  const {data:admin}=await sb.rpc("has_role",{_user_id:user.id,_role:"admin"});
  const {data:subscription}=await sb.from("subscriptions").select("credits,credits_used,renew_date,status").eq("user_id",user.id).eq("status","active").maybeSingle();
  if(!admin && (!subscription || new Date(subscription.renew_date)<=new Date() || subscription.credits<=subscription.credits_used)) return json({error:"An active plan with available credits is required.",code:"NO_SUBSCRIPTION"},402);
  if((action==="video"||action==="motion"&&(!runpod||draft.motionVoiceover))&&!falKey()) return json({error:runpod?"The voiceover service is not configured yet. Your draft is preserved; no credit was charged.":action==="motion"?"Product Motion needs FLUX and is not configured yet. Your draft is preserved; no credit was charged.":"Video generation is not configured yet. Your draft is preserved; no credit was charged.",code:"UGC_VIDEO_UNAVAILABLE"},503);
  if(action==="film"&&!runpod&&!sogniConfigured()) return json({error:"MiniMax H3 Prism needs the connected Sogni account. No plan credit was charged.",code:"PRISM_UNAVAILABLE"},503);
  const motionKey=Deno.env.get("SHOTSTACK_API_KEY"); if(action==="motion"&&!motionKey) return json({error:"Product Motion rendering is not configured yet. Your draft is preserved; no credit was charged.",code:"MOTION_RENDER_UNAVAILABLE"},503);
  const key=Deno.env.get("LOVABLE_API_KEY"); if(!(runpod?media:["motion","film"].includes(action))&&!key) return json({error:"AI generation is not configured."},503);
  let storyRefs={characterName:undefined as string|undefined,referenceCount:draft.productImages.length};
  if(cinema&&draft.characterId&&["scripts","film-plan"].includes(action)){const {data:c}=await sb.from("ugc_characters").select("name,image_paths").eq("id",draft.characterId).eq("user_id",user.id).maybeSingle(); if(c){storyRefs={characterName:c.name,referenceCount:draft.productImages.length+(c.image_paths?.length||0)};}}
  if(action==="scripts"&&cinema){
   const result=await generateSogniPlan(`Write a brand-new ${draft.mediaType==="film"?"screenplay with scene headings, actions and dialogue":"on-camera spoken script with only words the speaker will say"} from the supplied story. Do not turn it into an advertisement, hook/CTA structure or product pitch. ${STORY_FIDELITY} ${NATURAL_REALISM} ${NATURAL_MOTION}`,storyBrief({...draft.cinema!,screenplay:""},storyRefs),{type:"object",properties:{screenplay:{type:"string"}},required:["screenplay"],additionalProperties:false});
   const screenplay=screenplayText(result);
   if(!screenplay){console.error("screenplay unusable",{keys:result&&typeof result==="object"?Object.keys(result):typeof result});return json({error:"AI did not return a usable screenplay. Your draft is preserved; try a new request when ready.",code:"AI_OUTPUT_INVALID"},502);}
   return json({screenplay});
  }
  if(action==="scripts") {
   if(!key) return json({error:"AI generation is not configured."},503);
   const {result}=createResponsesCall(req,{baseURL:"https://ai.gateway.lovable.dev/v1",apiKey:key,model:"openai/gpt-6-astra"},[{role:"user",content:JSON.stringify({product:draft.productName,audience:draft.audience,benefit:draft.benefit,offer:draft.offer,cta:draft.cta,framework:draft.framework})}],"Write exactly three distinct concise UGC ad scripts and exactly five alternative short hooks. Use only supplied facts. Never invent discounts, customer testimonials, certifications or performance claims. Scripts use hook, body, cta, caption, angle. Hooks should be short enough to speak in about three seconds.");
   const text=await result.text;
   const output=z.object({scripts:z.array(Script).length(3),hooks:z.array(z.string()).length(5)}).safeParse(parseStructuredOutput(text));
   if(!output.success) return json({error:"AI did not return three scripts and five hooks. Please start a new script request."},502);
   return json(output.data);
  }
  const script=draft.scripts[draft.selectedScript]||(action==="reference-image"?{angle:"Reference",hook:"",body:draft.benefit,cta:"",caption:""}:undefined); if(!script) return json({error:"Choose a script before generating."},400);
  if(action==="film-plan"){
   const shell=createFilmPlanShell(draft.filmDuration);
   const brief=cinema?JSON.stringify({story:JSON.parse(storyBrief(draft.cinema!,storyRefs)),aspectRatio:draft.aspectRatio,sceneCount:shell.length}):JSON.stringify({product:draft.productName,audience:draft.audience,benefit:draft.benefit,offer:draft.offer,script,setting:draft.setting,tone:draft.tone,customDirection:draft.customDirection,aspectRatio:draft.aspectRatio,sceneCount:shell.length});
   const scenes=await generateFilmScenePlan(generateSogniPlan,
    `${cinema?`Create a continuous narrative film scene plan from the synopsis and screenplay, not an advertisement. No sales hooks, offers or CTAs. ${STORY_FIDELITY} Restate the main subject's binding appearance in every scene prompt.`:"Create a continuous cinematic product film scene plan."} ${NATURAL_REALISM} ${NATURAL_MOTION} Each prompt is a standalone 15-second ${runpod?"scene direction of at most 900 characters":"MiniMax H3 Reference-to-Video direction"} with subject, setting, camera, action, lighting, and natural sound or dialogue. Preserve the exact product and supplied character identity across scenes, vary shots, build a coherent beginning-middle-end arc, and never invent claims, testimonials, discounts, certifications, or transformations. Do not request text overlays or subtitles.`,
    brief, shell.length
   );
   return json({scenes,durationSec:draft.filmDuration,creditCost:filmCreditCost(draft.filmDuration)});
  }
  if(action==="film"||action==="storyboard-create"){
   const invalid=filmStartValidation(draft); if(invalid) return json({error:invalid},400);
   if(action==="film"&&!admin&&subscription&&subscription.credits-subscription.credits_used<filmCreditCost(draft.filmDuration)) return json({error:`This ${draft.filmDuration/60}-minute film needs ${filmCreditCost(draft.filmDuration)} available plan credits. No credits were charged.`,code:"NO_SUBSCRIPTION"},402);
  }
  if(action==="motion"){const invalid=validateMotionScript(script); if(invalid) return json({error:invalid},400);}
  if(action==="storyboard-create") {
   const {data:project,error}=await sb.from("generated_ads").insert({user_id:user.id,email:user.email||"",product_image_url:draft.productImages[0]||"",style_template:"prism-long-film",aspect_ratio:draft.aspectRatio,status:"processing",ad_copy:{draft,productName:draft.productName,pipelineStage:"Storyboard · Review scene images",film:{provider:runpod?"runpod":"sogni",model:runpod?RUNPOD_FILM_MODEL:PRISM_MODEL_ID,storyboard:true,state:"storyboard_review",selectedScene:null,durationSec:draft.filmDuration,sceneCount:draft.filmScenes.length,creditCost:filmCreditCost(draft.filmDuration),nativeAudio:!runpod}}}).select("id").single();
   if(error||!project)throw new Error("Could not save the storyboard.");
   await initializeFilm(sb,user.id,project.id,draft);
   const {data:saved}=await sb.from("generated_ads").select("ad_copy").eq("id",project.id).eq("user_id",user.id).single();
   await sb.from("generated_ads").update({ad_copy:{...saved?.ad_copy,draft:{...draft,storyboardId:project.id}}}).eq("id",project.id).eq("user_id",user.id);
   return json(await handleStoryboard(sb,user.id,{action:"storyboard-status",adId:project.id}));
  }
  let characterUrls:string[]=[];
  if(draft.characterId){
   const {data:character,error}=await sb.from("ugc_characters").select("id,name,image_paths").eq("id",draft.characterId).eq("user_id",user.id).maybeSingle();
   if(error||!character) return json({error:"The selected character is unavailable. Choose another character or use a new creator."},400);
   const invalid=validateCharacterPaths(character.image_paths,user.id); if(invalid) return json({error:invalid},400);
   const {data:images,error:signedError}=await sb.storage.from("character-references").createSignedUrls(character.image_paths,3600);
   if(signedError||!images||images.some(image=>image.error||!image.signedUrl)) return json({error:"Character photos could not be loaded. Replace missing photos before generating."},400);
   characterUrls=images.flatMap(image=>image.signedUrl?[image.signedUrl]:[]);
   draft.characterSnapshot={id:character.id,name:character.name,imagePaths:character.image_paths};
  }
  const {data:ad,error:insertError}=await sb.from("generated_ads").insert({user_id:user.id,email:user.email||"",product_image_url:draft.productImages[0]||"",style_template:action==="video"?"ugc-video":action==="motion"?"ugc-motion":action==="film"?"prism-long-film":"ugc-image",aspect_ratio:draft.aspectRatio,status:"processing",ad_copy:{draft:action==="reference-image"?{...draft,mediaType:"image"}:draft,referenceImage:action==="reference-image",productName:draft.productName,framework:draft.framework,headline:script.hook,cta:script.cta,caption:script.caption,pipelineStage:action==="video"?"creating creator shot":action==="motion"?(runpod?"preparing three shots":"preparing three FLUX shots"):action==="film"?(runpod?"queuing the first scene":"queuing the first Prism scene"):"generating image",...(action==="film"?{film:{provider:runpod?"runpod":"sogni",model:runpod?RUNPOD_FILM_MODEL:PRISM_MODEL_ID,state:"queued",durationSec:draft.filmDuration,sceneCount:draft.filmScenes.length,creditCost:filmCreditCost(draft.filmDuration),nativeAudio:!runpod}}:{})},prompt_used:action==="film"?`${runpod?"Long film":"MiniMax H3 Prism long film"}: ${draft.productName}`:`UGC creative: ${draft.productName}`}).select("id").single();
  if(insertError||!ad) throw new Error("Could not save your ad job."); adId=ad.id;
  if(action==="film"){
   await initializeFilm(sb,user.id,ad.id,draft);
   return json(await advanceFilm(sb,user.id,ad.id));
  }
  const basePrompt=cinema?`Create a natural detailed cinematic reference photograph for ${draft.productName}. Story: ${draft.benefit}. Subject: ${draft.cinema?.subject}. Setting: ${draft.cinema?.location||draft.setting}. Camera: ${draft.cinema?.camera}. Lighting: ${draft.cinema?.lighting}. Direction: ${draft.customDirection}. ${action==="video"?"One adult speaker facing the camera, face centered and clearly visible, mouth closed, chest-up composition.":"One coherent frame, not a collage or storyboard."} Preserve the supplied reference identities and appearance. Aspect ratio ${draft.aspectRatio}. No text overlays.`:action==="video"?`Photorealistic vertical selfie-style UGC frame of one creator facing the camera, mouth closed, face clearly visible and centered, holding the exact product from the reference images near their chest. Product: ${draft.productName}. Creator appearance: ${JSON.stringify(draft.demographics)}. Setting: ${draft.setting}. Tone: ${draft.tone}. Natural lighting, no text overlays, aspect ratio ${draft.aspectRatio}.`:`Create a realistic product-focused UGC advertising photo. Preserve the exact product, packaging, color and brand from these reference images. Product: ${draft.productName}. Known benefit: ${draft.benefit}. Style: ${draft.imageStyle}. Framework: ${draft.framework}. Setting: ${draft.setting}. Creator appearance: ${JSON.stringify(draft.demographics)}. Tone: ${draft.tone}. Direction: ${draft.customDirection}. Aspect ratio ${draft.aspectRatio}. No invented testimonials, text overlays or medical transformations.`;
  const sceneDirection=draft.storyboardScene!==undefined?draft.filmScenes[draft.storyboardScene]?.prompt:undefined;
  const direction=sceneDirection?`Create a single cinematic opening-frame photograph for this scene: ${sceneDirection}. Cast: ${draft.cinema?.subject||"Use supplied references"}. Match the supplied character references exactly: face, hair, clothing and proportions. Preserve pose, lighting and background from the previous scene reference unless the scene direction requires a change. ${draft.customDirection}. Aspect ratio ${draft.aspectRatio}. No collage, text or overlays.`:basePrompt;
  const prompt=enforceVisualQuality(direction);
  const identity=draft.characterSnapshot?characterDirection(draft.characterSnapshot.name,draft.productImages.length,characterUrls.length):"";
  if(gate.provider==="runpod"&&gate.ready){
   // Every new image, Product Motion still and talking video goes to the render worker; nothing here falls back to another provider.
   const target={userId:user.id,adId:ad.id,aspect:draft.aspectRatio,product:draft.productImages,characterPaths:draft.characterSnapshot?.imagePaths||[]};
   const baseCopy={draft,productName:draft.productName,framework:draft.framework,headline:script.hook,cta:script.cta,caption:script.caption};
   const fullDirection=[direction,identity].filter(Boolean).join(" ");
   if(action==="motion"){await startRunpodMotion(sb,gate,{...target,baseCopy,direction:fullDirection,shots:motionShotDirections(script),durationSec:draft.motionDuration,captions:motionCaptions(script,draft.offer)});return json({adId,status:"processing"});}
   if(action==="video"){await startRunpodTalk(sb,gate,{...target,baseCopy,direction:fullDirection});return json({adId,status:"processing"});}
   const started=await startRunpodImage(sb,gate,{...target,direction:fullDirection,consent:draft.seedreamConsent});
   return json({adId,status:"processing",imageJob:true,referencesDropped:started.referencesDropped,promptTrimmed:started.promptTrimmed});
  }
  if(action==="motion"){
   if(!motionKey) throw new Error("Product Motion rendering is not configured.");
   const sourceImages:string[]=[]; const captions=motionCaptions(script,draft.offer); const directions=motionShotDirections(script);
   const baseCopy={draft,productName:draft.productName,framework:draft.framework,headline:script.hook,cta:script.cta,caption:script.caption,imageEngine:"flux",imageModel:"fal-ai/flux-pro/kontext/max/multi"};
   for(let index=0;index<directions.length;index++){
    await sb.from("generated_ads").update({ad_copy:{...baseCopy,pipelineStage:`creating FLUX shot ${index+1} of ${directions.length}`,motion:{provider:"shotstack",state:"preparing",durationSec:draft.motionDuration,sourceImages:[...sourceImages],captions}}}).eq("id",adId);
    const imgUrl=await generateFluxImage([prompt,directions[index],identity,"Generate one standalone advertising frame, not a collage, storyboard, split screen, or text overlay."].filter(Boolean).join("\n"),[...draft.productImages,...characterUrls],draft.aspectRatio);
    const response=await fetch(imgUrl); if(!response.ok) throw new Error(`Could not download FLUX shot ${index+1}.`);
    const mime=(response.headers.get("content-type")||"image/jpeg").split(";")[0]; if(!/^image\/(png|jpeg|webp)$/.test(mime)) throw new Error(`FLUX shot ${index+1} returned an unsupported file.`);
    const bytes=new Uint8Array(await response.arrayBuffer()); if(bytes.length<1024) throw new Error(`FLUX shot ${index+1} was empty or incomplete.`);
    const extension=mime==="image/png"?"png":mime==="image/webp"?"webp":"jpg"; const path=`${user.id}/ugc-${adId}-motion-${index+1}.${extension}`;
    const {error:uploadError}=await sb.storage.from("ugc-generated").upload(path,bytes,{contentType:mime,upsert:false}); if(uploadError) throw new Error(`Could not save FLUX shot ${index+1}.`);
    sourceImages.push(sb.storage.from("ugc-generated").getPublicUrl(path).data.publicUrl);
   }
   await sb.from("generated_ads").update({generated_image_url:sourceImages[0],ad_copy:{...baseCopy,pipelineStage:draft.motionVoiceover?"recording voiceover":"preparing motion timeline",motion:{provider:"shotstack",state:"preparing",durationSec:draft.motionDuration,sourceImages,captions}}}).eq("id",adId);
   const audioUrl=draft.motionVoiceover?await synthesizeVoice([script.hook,script.body,script.cta].filter(Boolean).join(" "),draft.demographics.gender?.toLowerCase().startsWith("m")?"am_michael":"af_heart"):null;
   const edit=buildMotionEdit(sourceImages,captions,audioUrl,draft.aspectRatio,draft.motionDuration);
   const job=await submitMotionRender(motionKey,edit);
   const motion={provider:"shotstack",state:"rendering",renderId:job.renderId,durationSec:draft.motionDuration,sourceImages,captions,voiceoverUrl:audioUrl};
   if(!admin){const {data:charged,error:credErr}=await sb.rpc("consume_credit",{_user_id:user.id,_amount:MOTION_CREDIT_COST}); if(credErr||charged!==true){await sb.from("generated_ads").update({status:"failed",ad_copy:{...baseCopy,error:"No credits left.",pipelineStage:"failed",motion}}).eq("id",adId); return json({error:"An active plan with available credits is required.",code:"NO_SUBSCRIPTION",adId},402);}}
   await sb.from("generated_ads").update({generated_image_url:sourceImages[0],ad_copy:{...baseCopy,pipelineStage:"animating three FLUX shots",motion}}).eq("id",adId);
   return json({adId,status:"processing"});
  }
  let mime:string; let bytes:Uint8Array; const engine=(action==="image"||action==="reference-image")?draft.imageEngine:"gemini";
  if(engine==="seedream"){
   const job=await submitSeedreamImage(ad.id,[prompt,identity].filter(Boolean).join("\n"),[...draft.productImages,...characterUrls],draft.aspectRatio,draft.seedreamConsent);
   const {data:latest}=await sb.from("generated_ads").select("ad_copy").eq("id",adId).single();
   await sb.from("generated_ads").update({ad_copy:{...latest?.ad_copy,imageEngine:engine,imageModel:SEEDREAM_MODEL,seedream:{workflowId:job.workflowId,state:"queued"},pipelineStage:"Seedream image queued"}}).eq("id",adId);
   return json({adId,status:"processing",imageJob:true});
  }
  if(engine==="flux"){
   if(!falKey()){await sb.from("generated_ads").update({status:"failed",ad_copy:{draft,productName:draft.productName,error:"FLUX is not configured.",pipelineStage:"failed"}}).eq("id",adId); return json({error:"FLUX image generation is not configured. No credit was charged.",adId},503);}
   const imgUrl=await generateFluxImage([prompt,identity].filter(Boolean).join("\n"),[...draft.productImages,...characterUrls],draft.aspectRatio);
   const r=await fetch(imgUrl); if(!r.ok) throw new Error("Could not download the FLUX image.");
   mime=(r.headers.get("content-type")||"image/jpeg").split(";")[0]; if(!/^image\/(png|jpeg|webp)$/.test(mime)) mime="image/jpeg";
   bytes=new Uint8Array(await r.arrayBuffer()); if(bytes.length<1024) throw new Error("The image payload was incomplete.");
  } else {
  const response=await fetch("https://ai.gateway.lovable.dev/v1/chat/completions",{method:"POST",headers:{Authorization:`Bearer ${key}`,"Content-Type":"application/json"},body:JSON.stringify({model:"google/gemini-3.1-flash-image",messages:[{role:"user",content:[{type:"text",text:[prompt,identity].filter(Boolean).join("\n")},...[...draft.productImages,...characterUrls].map(url=>({type:"image_url",image_url:{url}}))]}],modalities:["image","text"]})});
  if(!response.ok){const status=response.status;const failure=status===402?"AI credits are unavailable. Review workspace billing before generating again.":status===403?"Image generation is blocked by the provider or workspace policy.":`Image generation could not complete (${status}).`; await sb.from("generated_ads").update({status:"failed",ad_copy:{draft,productName:draft.productName,error:failure,pipelineStage:"failed"}}).eq("id",adId); return json({error:failure,adId},status);}
  const payload=await response.json(); const raw=payload.choices?.[0]?.message?.images?.[0]?.image_url?.url;
  if(typeof raw!=="string" || !/^data:image\/(png|jpeg|webp);base64,/.test(raw)) throw new Error("The image model returned an empty or invalid image.");
  mime=raw.split(";")[0].slice(5); bytes=Uint8Array.from(atob(raw.split(",")[1]),c=>c.charCodeAt(0)); if(bytes.length<1024) throw new Error("The image payload was incomplete.");
  }
  const path=`${user.id}/ugc-${adId}.${mime==="image/png"?"png":mime==="image/webp"?"webp":"jpg"}`;
  const {error:uploadError}=await sb.storage.from("ugc-generated").upload(path,bytes,{contentType:mime,upsert:false}); if(uploadError) throw new Error("Could not save the generated image.");
  const {data:url}=sb.storage.from("ugc-generated").getPublicUrl(path);
  if(action!=="video"&&!admin){const {data:charged,error:credErr}=await sb.rpc("consume_credit",{_user_id:user.id,_amount:1}); if(credErr||charged!==true){await sb.storage.from("ugc-generated").remove([path]); await sb.from("generated_ads").update({status:"failed",ad_copy:{draft,productName:draft.productName,error:"No credits left.",pipelineStage:"failed"}}).eq("id",adId); return json({error:"An active plan with available credits is required.",code:"NO_SUBSCRIPTION",adId},402);}}
  if(action==="video"){
   const baseCopy={draft,productName:draft.productName,framework:draft.framework,headline:script.hook,cta:script.cta,caption:script.caption};
   await sb.from("generated_ads").update({generated_image_url:url.publicUrl,ad_copy:{...baseCopy,pipelineStage:"recording voiceover"}}).eq("id",adId);
   const audioUrl=await synthesizeVoice([script.hook,script.body,script.cta].filter(Boolean).join(" "),draft.demographics.gender?.toLowerCase().startsWith("m")?"am_michael":"af_heart");
   const job=await submitTalkingVideo(url.publicUrl,audioUrl);
   if(!admin){const {error:credErr}=await sb.rpc("consume_credit",{_user_id:user.id,_amount:1}); if(credErr) console.error("consume_credit failed",credErr.message);}
   await sb.from("generated_ads").update({ad_copy:{...baseCopy,voiceoverUrl:audioUrl,fal:{requestId:job.requestId,statusUrl:job.statusUrl,responseUrl:job.responseUrl},pipelineStage:"rendering talking video"}}).eq("id",adId);
   return json({adId,status:"processing"});
  }
  const {error:saveError}=await sb.from("generated_ads").update({generated_image_url:url.publicUrl,status:"completed",completed_at:new Date().toISOString(),ad_copy:{draft:action==="reference-image"?{...draft,mediaType:"image"}:draft,referenceImage:action==="reference-image",productName:draft.productName,framework:draft.framework,headline:script.hook,cta:script.cta,caption:script.caption,imageEngine:engine,imageModel:engine==="flux"?"fal-ai/flux-pro/kontext/max/multi":"google/gemini-3.1-flash-image",pipelineStage:"done"}}).eq("id",adId); if(saveError) throw new Error("Could not save the completed ad.");
  await sb.from("notifications").insert({user_id:user.id,type:"ad_completed",title:"Your UGC image ad is ready",body:draft.productName,url:`/library?ad=${adId}`});
  return json({adId,generatedImageUrl:url.publicUrl});
 }catch(e){const message=e instanceof Error?e.message:"Generation could not complete."; console.error("ugc-studio failure",{adId,errorType:e instanceof Error?e.name:"unknown",...(e instanceof StructuredOutputError?{code:e.code}:{})}); if(adId){const {data:latest}=await sb.from("generated_ads").select("ad_copy").eq("id",adId).maybeSingle(); await sb.from("generated_ads").update({status:"failed",ad_copy:{...((latest?.ad_copy||{}) as Record<string,unknown>),error:message,pipelineStage:"failed"}}).eq("id",adId);} const status=typeof e==="object"&&e&&"statusCode"in e?Number(e.statusCode):500; return json({error:message,adId,...(e instanceof StructuredOutputError||e instanceof RenderError?{code:e.code}:{})},[400,401,402,403,404,409,422,429,502,503].includes(status)?status:500);}
});
