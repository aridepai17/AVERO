CREATE TABLE IF NOT EXISTS public.ask_threads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    organization_id text NOT NULL,
    analysis_id uuid NOT NULL REFERENCES public.analyses (id) ON DELETE CASCADE,
    messages jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ask_threads_lookup_idx ON public.ask_threads (id, user_id, organization_id, analysis_id);

ALTER TABLE public.ask_threads ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ask_threads
FROM
    public,
    anon,
    authenticated;

GRANT ALL ON TABLE public.ask_threads TO service_role;
