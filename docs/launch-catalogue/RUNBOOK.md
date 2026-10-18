# Launch catalogue — runbook (TASK-117a)

What jeiger.com shows before its first real merchants: eight fictional New York merchants and 32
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
   moderating. It drops the raw uploads and second copies stored before it; the catalogue then
   costs ~0.65 MB a photo instead of ~4.4 MB. Dry run first, then the real one, then once more to
   see it report nothing:
   ```sh
   kubectl -n prod exec <api-core-pod> -- node dist/modules/content/media/scripts/media-storage-diet.js
   kubectl -n prod exec <api-core-pod> -- node dist/modules/content/media/scripts/media-storage-diet.js --confirm
   kubectl -n prod exec <api-core-pod> -- node dist/modules/content/media/scripts/media-storage-diet.js
   ```
   Any `MISSING` line is a variant in neither bucket: the row is left as it was; report it. The
   buckets keep a deleted object's bytes for one more day (`provision.sh`'s non-current expiry),
   so the disk shrinks the day after.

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
