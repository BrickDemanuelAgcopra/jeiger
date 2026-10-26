- [ ] TASK-179 · EVT-13 · PRD §12 q1267 · **Preview image cost (the #146 review), before `event_link_previews` is on anywhere.** The `@Public()` `GET /events/:eventId/preview-image` decodes up to 15 MB twice with sharp on every request: cache the rendered PNG (Redis or storage) keyed on eventId + cover mediaId and invalidated when the cover changes, or put the route under a stricter throttle · a unit test that a second request does not decode, one that a new cover re-renders, and the throttle (if chosen) asserted.

Part: Part H
