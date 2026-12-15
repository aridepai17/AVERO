-- Scope tool tokens (which carry an analysis_id claim) to a single analysis
-- inside their organization. Clerk session tokens omit analysis_id and keep
-- their existing organization-wide read access.
DROP POLICY "members read their organization" ON public.organizations;

CREATE POLICY "members read their organization" ON public.organizations FOR
SELECT
    TO authenticated USING (
        auth.jwt () ->> 'analysis_id' IS NULL
        AND id = (
            SELECT
                coalesce(
                    auth.jwt () -> 'o' ->> 'id',
                    auth.jwt () ->> 'org_id'
                )
        )
    );

DROP POLICY "members read their organization's rows" ON public.projects;

CREATE POLICY "members read their organization's rows" ON public.projects FOR
SELECT
    TO authenticated USING (
        organization_id = (
            SELECT
                coalesce(
                    auth.jwt () -> 'o' ->> 'id',
                    auth.jwt () ->> 'org_id'
                )
        )
        AND (
            auth.jwt () ->> 'analysis_id' IS NULL
            OR EXISTS (
                SELECT
                    1
                FROM
                    public.analyses a
                WHERE
                    a.project_id = projects.id
                    AND a.id = (auth.jwt () ->> 'analysis_id')::uuid
            )
        )
    );

DROP POLICY "members read their organization's rows" ON public.analyses;

CREATE POLICY "members read their organization's rows" ON public.analyses FOR
SELECT
    TO authenticated USING (
        organization_id = (
            SELECT
                coalesce(
                    auth.jwt () -> 'o' ->> 'id',
                    auth.jwt () ->> 'org_id'
                )
        )
        AND (
            auth.jwt () ->> 'analysis_id' IS NULL
            OR id = (auth.jwt () ->> 'analysis_id')::uuid
        )
    );

DROP POLICY "members read their organization's rows" ON public.files;

CREATE POLICY "members read their organization's rows" ON public.files FOR
SELECT
    TO authenticated USING (
        organization_id = (
            SELECT
                coalesce(
                    auth.jwt () -> 'o' ->> 'id',
                    auth.jwt () ->> 'org_id'
                )
        )
        AND (
            auth.jwt () ->> 'analysis_id' IS NULL
            OR analysis_id = (auth.jwt () ->> 'analysis_id')::uuid
        )
    );

DROP POLICY "members read their organization's rows" ON public.edges;

CREATE POLICY "members read their organization's rows" ON public.edges FOR
SELECT
    TO authenticated USING (
        organization_id = (
            SELECT
                coalesce(
                    auth.jwt () -> 'o' ->> 'id',
                    auth.jwt () ->> 'org_id'
                )
        )
        AND (
            auth.jwt () ->> 'analysis_id' IS NULL
            OR analysis_id = (auth.jwt () ->> 'analysis_id')::uuid
        )
    );

DROP POLICY "members read their organization's rows" ON public.routes;

CREATE POLICY "members read their organization's rows" ON public.routes FOR
SELECT
    TO authenticated USING (
        organization_id = (
            SELECT
                coalesce(
                    auth.jwt () -> 'o' ->> 'id',
                    auth.jwt () ->> 'org_id'
                )
        )
        AND (
            auth.jwt () ->> 'analysis_id' IS NULL
            OR analysis_id = (auth.jwt () ->> 'analysis_id')::uuid
        )
    );

DROP POLICY "members read their organization's rows" ON public.file_roles;

CREATE POLICY "members read their organization's rows" ON public.file_roles FOR
SELECT
    TO authenticated USING (
        organization_id = (
            SELECT
                coalesce(
                    auth.jwt () -> 'o' ->> 'id',
                    auth.jwt () ->> 'org_id'
                )
        )
        AND (
            auth.jwt () ->> 'analysis_id' IS NULL
            OR EXISTS (
                SELECT
                    1
                FROM
                    public.files f
                WHERE
                    f.id = file_roles.file_id
                    AND f.analysis_id = (auth.jwt () ->> 'analysis_id')::uuid
            )
        )
    );

CREATE POLICY "tool tokens cannot read ai_cache" ON public.ai_cache AS RESTRICTIVE FOR
SELECT
    TO authenticated USING (auth.jwt () ->> 'analysis_id' IS NULL);

CREATE POLICY "tool tokens cannot read insights" ON public.insights AS RESTRICTIVE FOR
SELECT
    TO authenticated USING (auth.jwt () ->> 'analysis_id' IS NULL);
