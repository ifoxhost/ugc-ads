import { supabase } from "@/integrations/supabase/client";
import { referenceImportError } from "./character-import-rules";

import { prepareReferenceImage } from "@/lib/reference-image";

export async function uploadCharacterReference(original: Blob, userId: string): Promise<{ path: string; url: string }> {
  const blob = /^image\/(png|jpeg|webp)$/.test(original.type) ? await prepareReferenceImage(original) : original;
  const invalid = referenceImportError(0, blob.type, blob.size);
  if (invalid) throw new Error(invalid);
  const path = `${userId}/${crypto.randomUUID()}.${blob.type.split("/")[1]}`;
  const { error } = await supabase.storage.from("character-references").upload(path, blob, { contentType: blob.type });
  if (error) throw new Error("Could not save the character photo. Please try again.");
  const { data, error: signedError } = await supabase.storage.from("character-references").createSignedUrl(path, 3600);
  if (signedError || !data?.signedUrl) {
    await supabase.storage.from("character-references").remove([path]);
    throw new Error("Could not preview the saved character photo.");
  }
  return { path, url: data.signedUrl };
}