CREATE OR REPLACE FUNCTION public.queue_storyboard_scene(_ad_id uuid, _user_id uuid, _scene_id uuid, _copy jsonb, _prompt jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
 UPDATE public.generated_ads SET status = 'processing', ad_copy = _copy WHERE id = _ad_id AND user_id = _user_id AND deleted_at IS NULL AND status <> 'completed' AND ad_copy->'film'->>'storyboard' = 'true' AND ad_copy->'film'->>'selectedScene' IS NULL;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE public.video_scenes SET prompt = _prompt, error_message = NULL WHERE id = _scene_id AND ad_id = _ad_id AND user_id = _user_id AND index = (_copy->'film'->>'selectedScene')::integer;
 IF NOT FOUND THEN RAISE EXCEPTION 'The queued storyboard scene was not found'; END IF;
 RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_storyboard_scene(uuid,uuid,uuid,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.queue_storyboard_scene(uuid,uuid,uuid,jsonb,jsonb) TO service_role;