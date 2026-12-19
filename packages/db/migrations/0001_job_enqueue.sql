-- The app role's one door into graphile-worker's queue: it has no privileges in graphile_worker, and
-- add_job() needs its owner's, so this is SECURITY DEFINER. Messages never include values.
CREATE FUNCTION public.hon_enqueue_job(task pg_catalog.text, payload pg_catalog.jsonb) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF task IS NULL OR pg_catalog.length(task) > 128 OR task !~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$' THEN
    RAISE EXCEPTION 'hon_enqueue_job: the task name is malformed';
  END IF;
  IF payload IS NULL OR pg_catalog.jsonb_typeof(payload) <> 'object' THEN
    RAISE EXCEPTION 'hon_enqueue_job: the payload must be a JSON object';
  END IF;
  PERFORM graphile_worker.add_job(task, payload::pg_catalog.json);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.hon_enqueue_job(pg_catalog.text, pg_catalog.jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.hon_enqueue_job(pg_catalog.text, pg_catalog.jsonb) TO hon_app;
