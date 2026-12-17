DROP POLICY IF EXISTS "Render lab owner reads own renders" ON storage.objects;
DROP POLICY IF EXISTS "Render lab owner reads own jobs" ON public.render_lab_jobs;
DROP FUNCTION IF EXISTS public.is_render_lab_owner();
REVOKE ALL ON public.render_lab_jobs FROM anon, authenticated;
COMMENT ON TABLE public.render_lab_jobs IS 'DEPRECATED: replaced by ugc_render_jobs';

CREATE TABLE public.ugc_render_jobs (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  ad_id uuid,
  scene_id uuid,
  purpose text NOT NULL CHECK (purpose IN ('image','portrait','motion_frame','scene_part','talk_part')),
  part integer NOT NULL DEFAULT 0 CHECK (part BETWEEN 0 AND 400),
  provider text NOT NULL DEFAULT 'runpod' CHECK (provider = 'runpod'),
  operation text NOT NULL CHECK (operation IN ('image','reference_image','text_video','image_video','reference_video','video_video','talk','lip_sync')),
  prompt text NOT NULL CHECK (char_length(prompt) BETWEEN 1 AND 1600),
  aspect text NOT NULL CHECK (aspect IN ('16:9','9:16','1:1')),
  seconds integer NOT NULL CHECK (seconds BETWEEN 1 AND 5),
  seed integer NOT NULL CHECK (seed BETWEEN 0 AND 2147483647),
  audio_start integer NOT NULL DEFAULT 0 CHECK (audio_start BETWEEN 0 AND 1800),
  video_start integer NOT NULL DEFAULT 0 CHECK (video_start BETWEEN 0 AND 1800),
  inputs jsonb NOT NULL DEFAULT '[]'::jsonb,
  consent boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'staging' CHECK (status IN ('staging','submitting','queued','running','unknown','completed','failed')),
  provider_job_id text,
  result_format text CHECK (result_format IN ('png','mp4')),
  result_bytes bigint,
  result_sha256 text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  completed_at timestamptz
);
CREATE UNIQUE INDEX ugc_render_jobs_provider_job ON public.ugc_render_jobs (provider_job_id) WHERE provider_job_id IS NOT NULL;
CREATE INDEX ugc_render_jobs_user_created ON public.ugc_render_jobs (user_id, created_at DESC);
CREATE INDEX ugc_render_jobs_ad ON public.ugc_render_jobs (ad_id) WHERE ad_id IS NOT NULL;
CREATE INDEX ugc_render_jobs_in_flight ON public.ugc_render_jobs (user_id) WHERE status IN ('submitting','queued','running','unknown');

GRANT SELECT ON public.ugc_render_jobs TO authenticated;
GRANT ALL ON public.ugc_render_jobs TO service_role;
ALTER TABLE public.ugc_render_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read own render jobs" ON public.ugc_render_jobs FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE TRIGGER trg_ugc_render_jobs_updated_at BEFORE UPDATE ON public.ugc_render_jobs
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE POLICY "Users read own render files" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'ugc-renders' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);

-- A request leaves staging exactly once, and one account cannot exceed its in-progress limit.
CREATE OR REPLACE FUNCTION public.claim_ugc_render(_id uuid, _user_id uuid, _max integer)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(_user_id::text, 0));
  IF (SELECT count(*) FROM public.ugc_render_jobs WHERE user_id = _user_id AND status IN ('submitting','queued','running','unknown')) >= _max THEN
    RETURN 'busy';
  END IF;
  UPDATE public.ugc_render_jobs SET status = 'submitting', submitted_at = now()
    WHERE id = _id AND user_id = _user_id AND status = 'staging';
  IF FOUND THEN RETURN 'claimed'; END IF;
  RETURN 'taken';
END;
$$;
REVOKE EXECUTE ON FUNCTION public.claim_ugc_render(uuid, uuid, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_ugc_render(uuid, uuid, integer) TO service_role;