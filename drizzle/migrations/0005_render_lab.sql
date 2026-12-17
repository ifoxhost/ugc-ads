CREATE OR REPLACE FUNCTION public.is_render_lab_owner()
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT auth.uid()) = '7500fd3f-ba45-49ea-872e-98886092de8a'::uuid
    AND public.has_role((SELECT auth.uid()), 'admin'::public.app_role),
    false)
$$;
REVOKE EXECUTE ON FUNCTION public.is_render_lab_owner() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.is_render_lab_owner() TO authenticated, service_role;

CREATE TABLE public.render_lab_jobs (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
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
CREATE UNIQUE INDEX render_lab_jobs_one_in_flight ON public.render_lab_jobs (user_id) WHERE status IN ('submitting','queued','running','unknown');
CREATE UNIQUE INDEX render_lab_jobs_provider_job ON public.render_lab_jobs (provider_job_id) WHERE provider_job_id IS NOT NULL;
CREATE INDEX render_lab_jobs_user_created ON public.render_lab_jobs (user_id, created_at DESC);

GRANT SELECT ON public.render_lab_jobs TO authenticated;
GRANT ALL ON public.render_lab_jobs TO service_role;
ALTER TABLE public.render_lab_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Render lab owner reads own jobs" ON public.render_lab_jobs FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) AND (SELECT public.is_render_lab_owner()));

CREATE TRIGGER trg_render_lab_jobs_updated_at BEFORE UPDATE ON public.render_lab_jobs
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE POLICY "Render lab owner reads own renders" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'ugc-renders' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text AND (SELECT public.is_render_lab_owner()));