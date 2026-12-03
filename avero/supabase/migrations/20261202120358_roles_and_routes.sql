-- Framework adapters: each file's convention reachability and role, plus the
-- routes whose method and full pattern the syntax states.
ALTER TABLE public.files
ADD COLUMN reached_by text;

ALTER TABLE public.routes
ADD COLUMN line integer NOT NULL,
ADD CONSTRAINT routes_unique_key UNIQUE (analysis_id, file_id, method, path);

-- Include reached_by when storing parsed files for a claimed run.
CREATE OR REPLACE FUNCTION public.insert_analysis_files_for_run (
    p_analysis_id uuid,
    p_claimed_started_at timestamptz,
    p_rows jsonb
) RETURNS void LANGUAGE plpgsql
SET
    search_path = '' AS $$
declare
  v_owned boolean;
begin
  select exists (
    select 1
    from public.analyses
    where id = p_analysis_id
      and started_at = p_claimed_started_at
    for update
  ) into v_owned;

  if not v_owned then
    raise exception 'SUPERSEDED: Analysis % was taken over by a newer run', p_analysis_id
      using errcode = 'P0002';
  end if;

  insert into public.files (
    organization_id,
    analysis_id,
    path,
    module,
    lines,
    bytes,
    hash,
    fan_in,
    fan_out,
    reached_by,
    skip_reason,
    skip_detail
  )
  select
    r->>'organization_id',
    p_analysis_id,
    r->>'path',
    nullif(r->>'module', '')::text,
    (r->>'lines')::integer,
    (r->>'bytes')::integer,
    r->>'hash',
    (r->>'fan_in')::integer,
    (r->>'fan_out')::integer,
    r->>'reached_by',
    r->>'skip_reason',
    r->>'skip_detail'
  from jsonb_array_elements(p_rows) as r;
end;
$$;

-- Both arrive keyed by path, like edges, and resolve against the parsed files
-- already stored for the claimed run. A superseded run or unmatched path aborts.
CREATE OR REPLACE FUNCTION public.insert_routes (
    p_analysis_id uuid,
    p_claimed_started_at timestamptz,
    p_routes jsonb
) RETURNS integer LANGUAGE plpgsql
SET
    search_path = '' AS $$
DECLARE
    expected integer := coalesce(jsonb_array_length(p_routes), 0);
    inserted integer;
BEGIN
    PERFORM 1
    FROM public.analyses
    WHERE id = p_analysis_id
      AND started_at = p_claimed_started_at
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'SUPERSEDED: Analysis % was taken over by a newer run', p_analysis_id
            USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO public.routes (organization_id, analysis_id, file_id, method, path, line)
    SELECT f.organization_id, p_analysis_id, f.id, r.method, r.pattern, r.line
    FROM jsonb_to_recordset(p_routes) AS r (file text, method text, pattern text, line integer)
    JOIN public.files f
      ON f.analysis_id = p_analysis_id
     AND f.path = r.file
     AND f.skip_reason IS NULL;

    GET DIAGNOSTICS inserted = ROW_COUNT;
    IF inserted <> expected THEN
        RAISE EXCEPTION 'insert_routes: % of % routes matched stored files for analysis %', inserted, expected, p_analysis_id;
    END IF;

    RETURN inserted;
END;
$$;

CREATE OR REPLACE FUNCTION public.insert_file_roles (
    p_analysis_id uuid,
    p_claimed_started_at timestamptz,
    p_roles jsonb
) RETURNS integer LANGUAGE plpgsql
SET
    search_path = '' AS $$
DECLARE
    expected integer := coalesce(jsonb_array_length(p_roles), 0);
    inserted integer;
BEGIN
    PERFORM 1
    FROM public.analyses
    WHERE id = p_analysis_id
      AND started_at = p_claimed_started_at
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'SUPERSEDED: Analysis % was taken over by a newer run', p_analysis_id
            USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO public.file_roles (organization_id, file_id, role, source)
    SELECT f.organization_id, f.id, r.role, 'convention'
    FROM jsonb_to_recordset(p_roles) AS r (path text, role text)
    JOIN public.files f
      ON f.analysis_id = p_analysis_id
     AND f.path = r.path
     AND f.skip_reason IS NULL;

    GET DIAGNOSTICS inserted = ROW_COUNT;
    IF inserted <> expected THEN
        RAISE EXCEPTION 'insert_file_roles: % of % roles matched stored files for analysis %', inserted, expected, p_analysis_id;
    END IF;

    RETURN inserted;
END;
$$;

REVOKE
EXECUTE ON FUNCTION public.insert_analysis_files_for_run (uuid, timestamptz, jsonb)
FROM
    public,
    anon,
    authenticated;

GRANT
EXECUTE ON FUNCTION public.insert_analysis_files_for_run (uuid, timestamptz, jsonb) TO service_role;

REVOKE
EXECUTE ON FUNCTION public.insert_routes (uuid, timestamptz, jsonb)
FROM
    public,
    anon,
    authenticated;

GRANT
EXECUTE ON FUNCTION public.insert_routes (uuid, timestamptz, jsonb) TO service_role;

REVOKE
EXECUTE ON FUNCTION public.insert_file_roles (uuid, timestamptz, jsonb)
FROM
    public,
    anon,
    authenticated;

GRANT
EXECUTE ON FUNCTION public.insert_file_roles (uuid, timestamptz, jsonb) TO service_role;
