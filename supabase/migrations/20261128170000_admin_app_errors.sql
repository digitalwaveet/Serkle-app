CREATE TABLE public.app_error_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL CHECK (source IN ('console','runtime','promise','render','resource','fetch','upload')),
  code text NOT NULL CHECK (code IN ('app_error','chunk_load','type_error','reference_error','resource_load','http_error','network_error','timeout')),
  screen text NOT NULL CHECK (screen IN ('home','auth','circle','publish','wallet','messages','stories','video','profile','admin','other')),
  browser text NOT NULL CHECK (browser IN ('Chrome','Edge','Firefox','Safari','Other')),
  endpoint text CHECK (endpoint IN ('auth','database','storage','functions','checkout','app','external')),
  method text CHECK (method IN ('GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS')),
  http_status integer CHECK (http_status BETWEEN 400 AND 599),
  duration_ms integer CHECK (duration_ms BETWEEN 0 AND 600000),
  frame text CHECK (length(frame) <= 120 AND frame ~ '^[A-Za-z0-9_.-]+\.(js|mjs|ts|tsx):[0-9]+:[0-9]+$'),
  app_version text CHECK (length(app_version) <= 64 AND app_version ~ '^[A-Za-z0-9_.-]+$')
);

ALTER TABLE public.app_error_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_error_events FROM PUBLIC, anon, authenticated;
CREATE INDEX app_error_events_received_idx ON public.app_error_events (received_at DESC, id DESC);
CREATE INDEX app_error_events_account_idx ON public.app_error_events (account_id, received_at DESC);

CREATE FUNCTION public.report_app_errors(_session uuid, _events jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  actor uuid := auth.uid();
  allowance integer;
BEGIN
  IF actor IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF _session IS NULL OR coalesce(jsonb_typeof(_events), '') <> 'array' OR octet_length(_events::text) > 8192 THEN
    RAISE EXCEPTION 'Invalid error batch' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(_events) > 15 THEN
    RAISE EXCEPTION 'Too many error events' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('app_errors:' || actor::text, 0));
  SELECT greatest(0, 30 - count(*)::integer) INTO allowance
    FROM public.app_error_events
    WHERE account_id = actor AND received_at >= now() - interval '1 minute';

  INSERT INTO public.app_error_events
    (account_id, session_id, source, code, screen, browser, endpoint, method, http_status, duration_ms, frame, app_version)
  SELECT actor, _session, e.source, e.code, e.screen, e.browser, e.endpoint, e.method, e.http_status, e.duration_ms, e.frame, e.app_version
  FROM jsonb_to_recordset(_events) AS e(
    source text, code text, screen text, browser text, endpoint text, method text,
    http_status integer, duration_ms integer, frame text, app_version text
  )
  LIMIT allowance;
END;
$$;

CREATE FUNCTION public.get_admin_app_errors(_source text DEFAULT NULL, _account uuid DEFAULT NULL, _session uuid DEFAULT NULL)
RETURNS SETOF public.app_error_events
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT COALESCE(public.is_any_admin(auth.uid()), false) THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT e.* FROM public.app_error_events AS e
    WHERE e.received_at >= now() - interval '14 days'
      AND (_source IS NULL OR (_source = 'network' AND e.source IN ('fetch','upload')) OR e.source = _source)
      AND (_account IS NULL OR e.account_id = _account)
      AND (_session IS NULL OR e.session_id = _session)
    ORDER BY e.received_at DESC, e.id DESC
    LIMIT 100;
END;
$$;

REVOKE ALL ON FUNCTION public.report_app_errors(uuid,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_admin_app_errors(text,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.report_app_errors(uuid,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_app_errors(text,uuid,uuid) TO authenticated;

CREATE EXTENSION IF NOT EXISTS pg_cron;
SELECT cron.schedule('app-error-retention', '17 3 * * *',
  $$DELETE FROM public.app_error_events WHERE received_at < now() - interval '14 days'$$);
