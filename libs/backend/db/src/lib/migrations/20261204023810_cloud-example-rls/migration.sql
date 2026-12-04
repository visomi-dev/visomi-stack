-- The runtime explicitly switches to this role for Cloud record and receipt queries.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'visomi_cloud_example_records') THEN
    CREATE ROLE visomi_cloud_example_records NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_auth_members AS membership
    JOIN pg_catalog.pg_roles AS granted ON granted.oid = membership.roleid
    JOIN pg_catalog.pg_roles AS member ON member.oid = membership.member
    WHERE granted.rolname = 'visomi_cloud_example_records'
      AND member.rolname = current_user
      AND membership.set_option AND NOT membership.inherit_option
  ) THEN
    EXECUTE format('GRANT visomi_cloud_example_records TO %I WITH INHERIT FALSE, SET TRUE', current_user);
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE EXCEPTION USING
    ERRCODE = 'VR001',
    MESSAGE = 'Cloud RLS requires permission to create the restricted role, or a pre-provisioned role with SET TRUE and INHERIT FALSE membership for the migration login.';
END;
$$;--> statement-breakpoint

GRANT USAGE ON SCHEMA public TO visomi_cloud_example_records;--> statement-breakpoint
GRANT SELECT ON public.persistence_memberships, public.persistence_grants TO visomi_cloud_example_records;--> statement-breakpoint
GRANT SELECT, INSERT ON public.persistence_records, public.persistence_commands TO visomi_cloud_example_records;--> statement-breakpoint
GRANT UPDATE (title, body, audience, revision, updated_at, deleted_at)
  ON public.persistence_records TO visomi_cloud_example_records;--> statement-breakpoint

ALTER TABLE public.persistence_records ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.persistence_records FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.persistence_commands ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.persistence_commands FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- Keep the pre-existing persistence adapter usable under forced RLS.
DROP POLICY IF EXISTS legacy_persistence_records ON public.persistence_records;--> statement-breakpoint
CREATE POLICY legacy_persistence_records ON public.persistence_records USING (domain <> 'cloud-notes');--> statement-breakpoint
DROP POLICY IF EXISTS legacy_persistence_commands ON public.persistence_commands;--> statement-breakpoint
CREATE POLICY legacy_persistence_commands ON public.persistence_commands USING (domain <> 'cloud-notes');--> statement-breakpoint

-- This restrictive policy also constrains the role when other permissive policies exist.
DROP POLICY IF EXISTS cloud_example_record_scope ON public.persistence_records;--> statement-breakpoint
CREATE POLICY cloud_example_record_scope ON public.persistence_records
  AS RESTRICTIVE TO visomi_cloud_example_records
  USING (
    domain = 'cloud-notes'
    AND tenant_id::text = current_setting('visomi.cloud_tenant', true)
    AND scope_id::text = current_setting('visomi.cloud_scope', true)
  );--> statement-breakpoint

DROP POLICY IF EXISTS cloud_example_read ON public.persistence_records;--> statement-breakpoint
CREATE POLICY cloud_example_read ON public.persistence_records FOR SELECT TO visomi_cloud_example_records
  USING (EXISTS (
    SELECT 1 FROM public.persistence_memberships AS member
    WHERE member.tenant_id = persistence_records.tenant_id
      AND member.user_id = nullif(current_setting('visomi.cloud_actor', true), '')::uuid
      AND member.revoked_at IS NULL
      AND (
        (member.owner AND member.user_id = persistence_records.owner_id)
        OR (persistence_records.audience = 'scope' AND persistence_records.deleted_at IS NULL AND EXISTS (
          SELECT 1 FROM public.persistence_grants AS access_grant
          WHERE access_grant.tenant_id = member.tenant_id
            AND access_grant.user_id = member.user_id
            AND access_grant.scope_id = persistence_records.scope_id
            AND access_grant.role = 'viewer'
        ))
      )
  ));--> statement-breakpoint

DROP POLICY IF EXISTS cloud_example_owner_write ON public.persistence_records;--> statement-breakpoint
CREATE POLICY cloud_example_owner_write ON public.persistence_records FOR ALL TO visomi_cloud_example_records
  USING (EXISTS (
    SELECT 1 FROM public.persistence_memberships AS member
    WHERE member.tenant_id = persistence_records.tenant_id
      AND member.user_id = nullif(current_setting('visomi.cloud_actor', true), '')::uuid
      AND member.user_id = persistence_records.owner_id
      AND member.owner AND member.revoked_at IS NULL
  ));--> statement-breakpoint

DROP POLICY IF EXISTS cloud_example_command_scope ON public.persistence_commands;--> statement-breakpoint
CREATE POLICY cloud_example_command_scope ON public.persistence_commands
  AS RESTRICTIVE TO visomi_cloud_example_records
  USING (
    domain = 'cloud-notes'
    AND tenant_id::text = current_setting('visomi.cloud_tenant', true)
    AND scope_id::text = current_setting('visomi.cloud_scope', true)
    AND user_id = nullif(current_setting('visomi.cloud_actor', true), '')::uuid
  );--> statement-breakpoint

DROP POLICY IF EXISTS cloud_example_commands ON public.persistence_commands;--> statement-breakpoint
CREATE POLICY cloud_example_commands ON public.persistence_commands TO visomi_cloud_example_records
  USING (EXISTS (
    SELECT 1 FROM public.persistence_memberships AS member
    WHERE member.tenant_id = persistence_commands.tenant_id
      AND member.user_id = persistence_commands.user_id
      AND member.owner AND member.revoked_at IS NULL
  ));
