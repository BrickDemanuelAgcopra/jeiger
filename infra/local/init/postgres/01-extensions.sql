-- ---------------------------------------------------------------------------
-- Extensions required by the JEIGER relational schema (PDD §5.1, §5.2).
--
--   postgis   businesses.geom, venues.geom and every GEO-* radius query
--   pgcrypto  gen_random_uuid() for primary keys, digest() for token hashes
--             (invitation invite_token_hash, CLAUDE.md Invitation links)
--   citext    case-insensitive users.email / businesses.slug uniqueness
--   pg_trgm   trigram indexes behind the BIZ-1 listing search, the BIZ-2
--             duplicate-detection candidate query and the BIZ-3 Theme search
--
-- Installed by the superuser at container init; migrations (P05) never issue
-- CREATE EXTENSION, because the application roles are not superusers.
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
-- Added by P20. The business and product migrations both issue
-- `CREATE EXTENSION IF NOT EXISTS pg_trgm`, which is a no-op notice once the
-- extension exists and a `permission denied` for the non-superuser application
-- role when it does not — so `pnpm db:migrate` could not complete against a
-- fresh local stack. Installing it here is what the comment above prescribes.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

SELECT extname, extversion FROM pg_extension ORDER BY extname;
