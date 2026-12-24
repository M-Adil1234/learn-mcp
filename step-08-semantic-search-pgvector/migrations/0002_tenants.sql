-- 002: Tenant registry (control plane).
-- One row per company for the generation-2 server. The business data itself
-- lives in Neon; this row says which isolation tier the company bought and
-- which Hyperdrive binding the tenant router must use for its queries.
--   shared     -> HYPERDRIVE            (shared Neon database, row-level security)
--   enterprise -> HYPERDRIVE_ENTERPRISE (dedicated Neon database)
-- Every organization gets a shared-tier row automatically; promoting a company
-- to the enterprise tier is an explicit, audited UPDATE.
create table if not exists "tenants" (
	"org_id" text not null primary key references "organization" ("id") on delete cascade,
	"tier" text not null default 'shared' check ("tier" in ('shared', 'enterprise')),
	"database_binding" text not null default 'HYPERDRIVE' check ("database_binding" in ('HYPERDRIVE', 'HYPERDRIVE_ENTERPRISE')),
	"created_at" date not null default current_timestamp,
	check (
		("tier" = 'shared' and "database_binding" = 'HYPERDRIVE')
		or ("tier" = 'enterprise' and "database_binding" = 'HYPERDRIVE_ENTERPRISE')
	)
);

create index if not exists "tenants_tier_idx" on "tenants" ("tier");

-- Backfill companies that already existed before this migration ran.
insert or ignore into "tenants" ("org_id", "tier", "database_binding")
select "id", 'shared', 'HYPERDRIVE' from "organization";

-- New companies (personal companies on first sign-in, or any organization
-- created through Better Auth) start on the shared tier.
create trigger if not exists "organization_tenants_after_insert"
after insert on "organization"
begin
	insert or ignore into "tenants" ("org_id", "tier", "database_binding")
	values (new."id", 'shared', 'HYPERDRIVE');
end;
