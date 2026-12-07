- [x] TASK-274 · 2026-12-06 · MED-1, BIZ-2 · photos over 1 MiB upload from the dashboards

**Owner report:** uploading a product photo on
`/b/f38c27d7-…/products/109a3939-…` answered "Something went wrong".

**Cause:** the business, consumer and admin Ingresses carried no `clientMaxBodySize`, so the NGINX controller's
1 MiB default applied, while every upload goes through the app's own `POST /api/media` BFF. A phone photo was
refused with an HTML `413 Request Entity Too Large` before the API's `upload.max_image_bytes` (10 MiB) was asked,
and `MediaUploader`'s `response.json()` threw into the generic message. Reproduced on prod in Chrome: a 3 MB
body → nginx 413 `text/html`.

**Change**

- `infra/helm/jeiger/values.yaml`: `clientMaxBodySize: 16m` on `web-consumer`, `web-business`, `web-admin` (the
  10 MiB image cap plus the multipart envelope; the API still decides); `snapshots/{prod,staging}.yaml` via
  `verify.sh --update`.
- `apps/business/src/components/media/media-uploader.tsx`: `uploadPayloadOf` reads a non-JSON answer as no
  envelope; a bare 413 is worded `errors.fileTooLarge` (en/es); the API's own message still wins.
- `apps/business/test/unit/media-uploader.test.tsx`: HTML 413 → the size sentence, an API 422 keeps its reason.

**Open:** consumer video uploads over 16 MiB still go through the web BFF and are refused at the ingress; a
512 MiB video cannot be buffered in a 768 Mi Next pod, so large video needs a direct-to-API upload path.

**Evidence:** commit `TASK-274` fix on main, `v0.7.108`, deploy run 47720177343 success. Prod after deploy, on the
owner's product page: a 3 MB junk body with the real CSRF header → `415` JSON from the API ("not a recognised
image…", requestId 6b27c5b6-4ef7-489f-9a5e-045e0d87db8d — nothing stored); a 20 MB body → nginx 413 as intended.
Local: business typecheck, lint, prettier clean; unit tests run on CI (run 47720173213).
