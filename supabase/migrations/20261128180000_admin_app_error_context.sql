ALTER TABLE public.app_error_events ADD COLUMN context jsonb;

CREATE INDEX app_error_events_device_idx
  ON public.app_error_events (account_id, (context->>'device_id'), received_at DESC)
  WHERE context ? 'device_id';

CREATE FUNCTION public.clean_app_error_context(_context jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_object_agg(item.key, item.value)
  FROM jsonb_each(CASE WHEN jsonb_typeof(_context) = 'object' THEN _context ELSE '{}'::jsonb END) AS item
  CROSS JOIN LATERAL (SELECT item.value #>> '{}' AS text_value) AS v
  WHERE CASE
    WHEN item.key = 'online' THEN jsonb_typeof(item.value) = 'boolean'
    WHEN item.key = 'pixel_ratio' THEN jsonb_typeof(item.value) = 'number' AND v.text_value ~ '^(0|[1-9]|10)(\.[0-9]{1,2})?$'
    WHEN item.key = 'occurred_ms' THEN jsonb_typeof(item.value) = 'number' AND v.text_value ~ '^[1-9][0-9]{12}$'
    WHEN item.key = 'app_uptime_ms' THEN
      CASE WHEN jsonb_typeof(item.value) = 'number' AND v.text_value ~ '^[0-9]{1,10}$'
        THEN v.text_value::bigint <= 2592000000 ELSE false END
    WHEN jsonb_typeof(item.value) <> 'string' THEN false
    WHEN item.key = 'device_id' THEN v.text_value ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    WHEN item.key = 'device_type' THEN v.text_value IN ('Phone','Tablet','Desktop','Other')
    WHEN item.key = 'model' THEN v.text_value ~ '^[A-Za-z0-9][A-Za-z0-9 .+_-]{0,47}$'
    WHEN item.key = 'os' THEN v.text_value IN ('Android','iOS','Windows','macOS','ChromeOS','Linux','Other')
    WHEN item.key IN ('os_version','browser_version','native_version','native_build') THEN v.text_value ~ '^[0-9]{1,6}(\.[0-9]{1,6}){0,3}$'
    WHEN item.key = 'web_build' THEN v.text_value ~ '^index-[A-Za-z0-9_-]{6,32}\.(js|mjs)$'
    WHEN item.key = 'runtime' THEN v.text_value IN ('Native app','Installed web app','Browser')
    WHEN item.key IN ('viewport','display') THEN v.text_value ~ '^[1-9][0-9]{0,4}x[1-9][0-9]{0,4}$'
    WHEN item.key = 'connection' THEN v.text_value IN ('wifi','cellular','ethernet','bluetooth','wimax','other','none')
    WHEN item.key = 'effective_connection' THEN v.text_value IN ('slow-2g','2g','3g','4g')
    WHEN item.key = 'area' THEN v.text_value IN ('Feed','Relax','Sign-in','Publishing','Circle post','Circle dashboard','Circles','Posts','Video','Profile','Circle invitation','Messages','Notifications','Ask','Shop','Safety','Wallet','Admin','Live video','Settings','Other')
    WHEN item.key = 'route' THEN v.text_value IN ('/','/auth','/create/:type','/circle/:id/post/:id','/circle/:id/dashboard','/circle/:id','/post/:id','/video/:id','/profile/:id','/join/:code','/messages','/notifications','/ask','/shop','/sos','/wallet','/admin')
    WHEN item.key = 'operation' THEN v.text_value IN ('Initialize checkout','Verify checkout','Wallet transfer','Reconcile wallet','Posts API','Videos API','Messages API','Circles API','Resumable media upload','Signed media upload','Authentication token request')
    ELSE false
  END;
$$;

REVOKE ALL ON FUNCTION public.clean_app_error_context(jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.report_app_errors(_session uuid, _events jsonb)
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
  IF _session IS NULL OR coalesce(jsonb_typeof(_events), '') <> 'array' OR octet_length(_events::text) > 20000 THEN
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
    (account_id, session_id, source, code, screen, browser, endpoint, method, http_status, duration_ms, frame, app_version, context)
  SELECT actor, _session, e.source, e.code, e.screen, e.browser, e.endpoint, e.method, e.http_status, e.duration_ms, e.frame,
         e.app_version, public.clean_app_error_context(e.context)
  FROM jsonb_to_recordset(_events) AS e(
    source text, code text, screen text, browser text, endpoint text, method text,
    http_status integer, duration_ms integer, frame text, app_version text, context jsonb
  )
  LIMIT allowance;
END;
$$;

CREATE FUNCTION public.get_admin_app_errors_with_context(
  _source text DEFAULT NULL, _account uuid DEFAULT NULL, _session uuid DEFAULT NULL, _device uuid DEFAULT NULL
)
RETURNS SETOF jsonb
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
    SELECT to_jsonb(e) || jsonb_build_object('account_name', p.name, 'account_username', p.username)
    FROM (
      SELECT event.* FROM public.app_error_events AS event
      WHERE event.received_at >= now() - interval '14 days'
        AND (_source IS NULL OR (_source = 'network' AND event.source IN ('fetch','upload')) OR event.source = _source)
        AND (_account IS NULL OR event.account_id = _account)
        AND (_session IS NULL OR event.session_id = _session)
        AND (_device IS NULL OR (_account IS NOT NULL AND event.context ? 'device_id' AND event.context->>'device_id' = _device::text))
      ORDER BY event.received_at DESC, event.id DESC
      LIMIT 100
    ) AS e
    LEFT JOIN public.profiles AS p ON p.id = e.account_id
    ORDER BY e.received_at DESC, e.id DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_app_errors_with_context(text,uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_app_errors_with_context(text,uuid,uuid,uuid) TO authenticated;
