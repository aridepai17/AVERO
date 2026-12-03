-- The names each parsed file exports, ESM and CommonJS alike. A skipped file's
-- syntax is unknown, so it has none, not an empty list. Parsed rows stored by
-- an older parser stay null: their analysis is marked outdated by its schema
-- version and asks to be re-run, and the parser contract refuses a null list
-- on anything newer.
ALTER TABLE public.files
ADD COLUMN exports text[],
ADD CONSTRAINT files_skipped_have_no_exports_check CHECK (
    skip_reason IS NULL
    OR exports IS NULL
);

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
    exports,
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
    case
      when r ? 'exports' and jsonb_typeof(r->'exports') = 'array'
        then array(select jsonb_array_elements_text(r->'exports'))
      else null
    end,
    r->>'skip_reason',
    r->>'skip_detail'
  from jsonb_array_elements(p_rows) as r;
end;
$$;
