-- Allow Ask-mode repository Q&A entries in the existing org-scoped ai_cache table.
-- Existing RLS policies on ai_cache already restrict SELECT to org members and
-- forbid agent tool tokens (analysis_id claim must be null).
ALTER TABLE public.ai_cache
DROP CONSTRAINT IF EXISTS ai_cache_task_check;

ALTER TABLE public.ai_cache
ADD CONSTRAINT ai_cache_task_check CHECK (
    task IN (
        'explain-file',
        'explain-folder',
        'classify-file',
        'ask-repo'
    )
);

-- Per-user sliding window counters for uncached Ask queries.
CREATE TABLE public.ask_rate_limits (
    user_id text PRIMARY KEY,
    organization_id text NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
    minute_window timestamptz NOT NULL,
    minute_count integer NOT NULL DEFAULT 0,
    day_window date NOT NULL,
    day_count integer NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ask_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.ask_rate_limits
FROM
    anon,
    authenticated;

CREATE OR REPLACE FUNCTION public.consume_ask_quota (
    p_user_id text,
    p_org_id text,
    p_minute_limit integer DEFAULT 6,
    p_day_limit integer DEFAULT 30
) RETURNS TABLE (
    allowed boolean,
    retry_after_seconds integer,
    reason text
) LANGUAGE plpgsql
SET
    search_path = '' AS $$
DECLARE
    v_now timestamptz := now();
    v_min timestamptz := date_trunc('minute', v_now);
    v_day date := (v_now AT TIME ZONE 'UTC')::date;
    v_row public.ask_rate_limits%ROWTYPE;
    v_next_min integer;
    v_next_day integer;
BEGIN
    INSERT INTO public.ask_rate_limits (
        user_id,
        organization_id,
        minute_window,
        minute_count,
        day_window,
        day_count,
        updated_at
    )
    VALUES (p_user_id, p_org_id, v_min, 0, v_day, 0, v_now)
    ON CONFLICT (user_id) DO NOTHING;

    SELECT *
    INTO v_row
    FROM public.ask_rate_limits
    WHERE user_id = p_user_id
    FOR UPDATE;

    v_next_min := CASE WHEN v_row.minute_window = v_min THEN v_row.minute_count + 1 ELSE 1 END;
    v_next_day := CASE WHEN v_row.day_window = v_day THEN v_row.day_count + 1 ELSE 1 END;

    IF v_next_min > p_minute_limit THEN
        allowed := false;
        retry_after_seconds := GREATEST(1, EXTRACT(EPOCH FROM (v_min + interval '1 minute' - v_now))::integer + 1);
        reason := 'minute_limit';
        RETURN NEXT;
        RETURN;
    END IF;

    IF v_next_day > p_day_limit THEN
        allowed := false;
        retry_after_seconds := GREATEST(
            1,
            EXTRACT(EPOCH FROM (((v_day + 1)::timestamp AT TIME ZONE 'UTC') - v_now))::integer + 1
        );
        reason := 'day_limit';
        RETURN NEXT;
        RETURN;
    END IF;

    UPDATE public.ask_rate_limits
    SET
        organization_id = p_org_id,
        minute_window = v_min,
        minute_count = v_next_min,
        day_window = v_day,
        day_count = v_next_day,
        updated_at = v_now
    WHERE user_id = p_user_id;

    allowed := true;
    retry_after_seconds := 0;
    reason := 'ok';
    RETURN NEXT;
END;
$$;

REVOKE
EXECUTE ON FUNCTION public.consume_ask_quota (text, text, integer, integer)
FROM
    public,
    anon,
    authenticated;

GRANT
EXECUTE ON FUNCTION public.consume_ask_quota (text, text, integer, integer) TO service_role;
