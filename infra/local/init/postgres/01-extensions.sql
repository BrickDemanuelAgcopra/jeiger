-- ---------------------------------------------------------------------------
-- Extensions required by the JEIGER relational schema (PDD §5.1, §5.2).
--
--   postgis   businesses.geom, venues.geom and every GEO-* radius query
--   pgcrypto  gen_random_uuid() for primary keys, digest() for token hashes
--             (invitation invite_token_hash, CLAUDE.md Invitation links)
--   citext    case-insensitive users.email / businesses.slug uniqueness
--
-- Installed by the superuser at container init; migrations (P05) never issue
-- CREATE EXTENSION, because the application roles are not superusers.
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

SELECT extname, extversion FROM pg_extension ORDER BY extname;
