import { inspectSogniArtifact, sogniRequest } from "./sogni-prism.ts";
import { seedreamValidation, seedreamWorkflow } from "./seedream-rules.ts";
import { sogniWorkflowError } from "./sogni-workflow-error.ts";
const record=(value:unknown):Record<string,unknown>=>value&&typeof value==="object"?value as Record<string,unknown>:{};
export async function submitSeedreamImage(adId:string,prompt:string,references:string[],ratio:string,consent:boolean,scale=1,model?:string) {
  const invalid=seedreamValidation(consent,references);if(invalid)throw new Error(invalid);
  const payload=await sogniRequest("/v1/creative-agent/workflows",{method:"POST",headers:{"Idempotency-Key":`ugc-seedream-${adId}`},body:JSON.stringify(seedreamWorkflow(prompt,references,ratio,true,scale,model))},"Seedream");
  if(payload?.data?.warnings?.length) throw new Error(`Seedream rejected image settings: ${payload.data.warnings.join("; ")}`);
  const workflowId=payload?.data?.workflow?.workflowId;if(typeof workflowId!=="string"||!workflowId)throw new Error("Sogni did not return an image job. No plan credit was charged.");
  return {workflowId};
}
export async function checkSeedreamImage(workflowId:string,label="Seedream"):Promise<{state:"running";status:string}|{state:"done";imageUrl:string}|{state:"failed";error:string}> {
 const payload=await sogniRequest(`/v1/creative-agent/workflows/${encodeURIComponent(workflowId)}`,{},"Seedream");
 const workflow=record(payload?.data?.workflow||payload?.workflow);const status=String(workflow.status||"queued");
 if(status==="completed") {
  const steps=Array.isArray(workflow.steps)?workflow.steps:[];const artifacts=[...steps.flatMap(step=>Array.isArray(record(step).artifacts)?record(step).artifacts as unknown[]:[]),...(Array.isArray(workflow.artifacts)?workflow.artifacts:[])].map(record);
  const image=artifacts.find(item=>typeof item.url==="string"&&item.url.startsWith("https://")&&(/image|png|jpeg|webp/.test(String(item.type||item.kind||""))||/\.(png|jpe?g|webp)(\?|$)/i.test(item.url)));
  if(image){const withheld=await inspectSogniArtifact(image,`${label} image`);return withheld?{state:"failed",error:withheld}:{state:"done",imageUrl:String(image.url)};}
  return {state:"failed",error:`${label} completed without a usable image. No plan credit was charged.`};
 }
 if(["failed","partial_failure","cancelled","canceled","waiting_for_user"].includes(status)) {
  const steps=Array.isArray(workflow.steps)?workflow.steps:[];const step=steps.map(record).find(item=>item.error);const detail=record(step?.error);
  const providerError=sogniWorkflowError(workflow);
  if(providerError)return {state:"failed",error:providerError};
  const reason=String(detail.message||workflow.waitingReason||"generation failed");
  return {state:"failed",error:`${label} could not finish: ${reason}. Check your Sogni Spark balance and complete Sogni’s likeness consent in Sogni if required. No plan credit was charged.`};
 }
 return {state:"running",status};
}