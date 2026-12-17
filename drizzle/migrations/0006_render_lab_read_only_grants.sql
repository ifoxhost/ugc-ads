REVOKE ALL ON public.render_lab_jobs FROM anon, authenticated;
GRANT SELECT ON public.render_lab_jobs TO authenticated;