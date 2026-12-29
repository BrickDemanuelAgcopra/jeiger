- [ ] TASK-325 · PAGE-2 · **Phase 3: Branded profile completed.** The highlights panel edits (it is read-only today), "Meet the owner" is drawn on the page, and the slideshow takes one video through the media pipeline. After TASK-324.
- **Acceptance:**
  - Highlights chosen in the dashboard show on the listing.
  - A video is transcoded and moderated before it shows.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the video's id travels in the slideshow list (no new column or field); a sensitive video is not drawn at all; highlight keys are shown as words made from the key, since the vocabulary has no labels. **Not built:** the phone's rendering (TASK-328) and a Playwright spec.

Part: Part K
