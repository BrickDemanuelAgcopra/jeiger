- [x] TASK-277 · 2026-12-07 · BIZ-3 · browser autocomplete is opt-in on every text field

**Owner (PRD §12 q1492):** a product was saved as "Trump Picklebal Corts" — "This happened already before and I
want a permanent fix. Research on what is a permanent fix".

**Investigation:** the Activity log shows create, photo save, publish — the name was set once; the dashboard and
API store the name as sent; the kit's `Input` is uncontrolled; typing "Trump Pickleball Courts" on the live
create page kept every character; no hydration error in the console, scripts loaded by ~350 ms. No field set
`autocomplete`, and 53 fields are named `name`, so Chrome's form history offers any value ever typed there and
replaces the text when the suggestion is taken.

**Change:** `packages/ui/src/components/input.tsx` defaults `autoComplete` to `"off"`; callers that want the
browser's help already pass WHATWG tokens (email, username, current-/new-password, one-time-code, tel, address,
postal-code). Stories snapshot: `autocomplete="off"` on the seven Input stories. Pattern recorded in
`.claude/rules/web-consoles.md`.

**Evidence:** CI run 47740457590 success; `v0.7.112`, deploy run 47740462053 success. Prod: business `/login`
still renders `autoComplete="username"` and `"current-password"` on its sign-in fields.
