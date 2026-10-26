- [ ] TASK-142 · PDD §16 · **web-consumer writes its prerender cache to a read-only filesystem** (prod operator, 2026-10-22: "Failed to update prerender cache for /events … ENOENT mkdir .next/server/route-cache"). An `emptyDir` mount at that path in the web chart, or that cache disabled; say which and why. · No ENOENT in the web-consumer log after a deploy, and `/events` still served.

Part: ★ FIRST PRIORITY
