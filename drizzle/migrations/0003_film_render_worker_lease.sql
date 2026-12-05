ALTER TABLE public.generated_ads ADD COLUMN IF NOT EXISTS film_worker_token uuid, ADD COLUMN IF NOT EXISTS film_worker_until timestamptz;
CREATE OR REPLACE FUNCTION public.claim_film_worker(_ad_id uuid, _user_id uuid, _token uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
 UPDATE public.generated_ads SET film_worker_token = _token, film_worker_until = now() + interval '4 minutes' WHERE id = _ad_id AND user_id = _user_id AND deleted_at IS NULL AND (film_worker_until IS NULL OR film_worker_until < now());
 RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_film_worker(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_film_worker(uuid,uuid,uuid) TO service_role;