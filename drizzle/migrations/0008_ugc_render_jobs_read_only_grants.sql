REVOKE ALL ON public.ugc_render_jobs FROM anon, authenticated;
GRANT SELECT ON public.ugc_render_jobs TO authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_ugc_render(uuid, uuid, integer) FROM public, anon, authenticated;