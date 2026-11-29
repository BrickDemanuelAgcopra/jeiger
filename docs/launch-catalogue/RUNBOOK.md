# Launch catalogue — runbook (TASK-117a)

What jeiger.com shows before its first real merchants: fourteen fictional New York merchants and 47
products (`apps/api/src/infra/launch-catalogue/launch-catalogue.data.ts`, photos from
`photo-prompts.md`). At launch they are **closed, never deleted**: each gets an approved permanent
closure and its products go `discontinued`, as for any business that stopped trading. The listing
pages then say "Permanently closed", and search and the home masonry drop them.

## Before the prod run

1. **Public media is served** (TASK-117e). Until `https://img.<media-domain>/…` answers, every
   photo on the site is broken, these included.
2. **The photos pass the check**, on the machine that has them:
   ```sh
   pnpm --filter api build
   pnpm --filter api launch:catalogue:check --photos C:\dev\jeiger-launch-photos
   ```
   48 of 48, exit 0. A `note:` line (a photo not quite its prompt's shape) is not a refusal.
3. **No real New York business uses a merchant's name.** If one does, rename it in both
   `launch-catalogue.data.ts` and `photo-prompts.md` (the unit test holds them equal), and rename
   the photo files.
4. **The operator account exists**: the Super Admin whose address is passed as `--actor`.
5. **The storage diet has run** (TASK-117f), on the release that ships it, while nobody is
   moderating. With `media.publish_moves_variants` off (as shipped) it drops the raw uploads and
   keeps both copies of a published photo, which is safe to roll back from. Dry run first, then
   the real one, then once more to see it report nothing:
   ```sh
   kubectl -n prod exec <api-core-pod> -- node dist/modules/content/media/scripts/media-storage-diet.js
   kubectl -n prod exec <api-core-pod> -- node dist/modules/content/media/scripts/media-storage-diet.js --confirm
   kubectl -n prod exec <api-core-pod> -- node dist/modules/content/media/scripts/media-storage-diet.js
   ```
   Any `MISSING` line is a variant in neither bucket: the row is left as it was; report it. The
   buckets keep a deleted object's bytes for one more day (`provision.sh`'s non-current expiry),
   so the disk shrinks the day after.

## The move, and the rollback floor it sets (TASK-117f, prod review of PR #93)

A published photo costs ~0.65 MB once its private copies are dropped, ~1.3 MB while both are kept.
Dropping them is a separate, later step, because **a release from before TASK-117f cannot roll back
over it**: such a pod unpublishes a photo by deleting its public copy and reads only the private
bucket, so for a photo with no private copy it would delete the only one.

Only after the release carrying TASK-117f has run in prod, and with the owner's **written
acceptance** that no release older than it will be rolled back to:

1. Admin config write: `media.publish_moves_variants` = `true` (global).
2. The storage diet again — dry run, `--confirm`, dry run — which now removes the private copies of
   published photos.

From then on a rollback may only go to the TASK-117f release or later. Turning the key back off
stops new moves; it does not put dropped copies back.

## The prod run (owner writes, through the prod operator)

The command runs in an `api-core` pod: it needs that pod's environment, the PII key and a role that
writes. Copy the photos in, run it, then remove them.

```sh
kubectl -n prod cp ./jeiger-launch-photos <api-core-pod>:/tmp/launch-photos
kubectl -n prod exec <api-core-pod> -- node dist/infra/launch-catalogue/scripts/launch-catalogue.js \
  seed --photos /tmp/launch-photos --actor <super-admin email>              # prints, writes nothing
kubectl -n prod exec <api-core-pod> -- node dist/infra/launch-catalogue/scripts/launch-catalogue.js \
  seed --photos /tmp/launch-photos --actor <super-admin email> --confirm
kubectl -n prod exec <api-core-pod> -- rm -rf /tmp/launch-photos
```

- It is **re-runnable**: a second run finds every row and writes nothing new. If it stops part-way,
  fix the cause and run it again.
- It **refuses** before writing anything when a photo is missing, and refuses a listing whose slug
  belongs to an account it did not create.
- A photo the moderation pipeline holds is printed `NOT PUBLISHED`; its product stays inactive.
- Then turn `masonry_home_v2` on (an admin flag write) and check `/` in a browser.

## A later batch on its own: `--only` (TASK-249)

The six venues and courts (Brasswick Hall, Calloway Banquet House, Skyhollow Rooftop, Ironpost
Hoops, Netherby Tennis Club, Dinkwell Pickleball) were added after the first run. Their 27 photos
are Pexels stock photos (credits in the photos folder's `CREDITS.txt`). Seed them with only their
photos at hand — the other merchants are not touched, and the category trees are completed first:

```sh
ONLY=brasswick-hall,calloway-banquet-house,skyhollow-rooftop,ironpost-hoops,netherby-tennis-club,dinkwell-pickleball
node dist/infra/launch-catalogue/scripts/check-launch-photos.js --photos <dir> --only $ONLY
node dist/infra/launch-catalogue/scripts/launch-catalogue.js seed --photos <dir> --actor <email> --only $ONLY [--confirm]
```

## Launch day: close them

```sh
kubectl -n prod exec <api-core-pod> -- node dist/infra/launch-catalogue/scripts/launch-catalogue.js \
  close --on <YYYY-MM-DD> --actor <super-admin email> --confirm
```

`--on` is the first closed day, New York time. Re-runnable; a listing already closed is left alone.

## What the catalogue never contains

- **No reviews or ratings.** A review by somebody who does not exist is a fake consumer review
  (US FTC, 16 CFR Part 465).
- **No dating profiles, no account photos.** The eight owner accounts own the listings and nothing
  else, have **no password** (nobody can sign in as them), and their addresses
  (`<slug>@launch-catalogue.jeiger.com`) are on the suppression list, so nothing is ever mailed.
- **No street addresses or phone numbers.** Each listing names its neighbourhood and a point at its
  centre.
- **No payout accounts.** Gift checkout refuses with `business_not_payable`; a venue settlement is
  held `venue_not_payable`. No money moves and no ledger row is written.

## Verified locally (2026-10-18)

Against the local stack with 48 generated stand-in photos: 8 listings `published` in
`America/New_York`, 2 approved and published photos each, 32 products `active` in USD with an
approved, published photo (four WebP sizes in `media-public`), owners with no credential row. A
second `seed` changed no table count. `close` wrote 8 approved permanent closures with no end date
and discontinued all 32 products; a second `close` wrote nothing.
