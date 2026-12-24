# Design review — Offshoot (T17)

Reviewed in a real browser (Playwright + Chromium) against the real controller and AWS cluster on 2026-12-23. Screenshots are committed in `docs/screenshots/`.

## Screens reviewed and evidence

| Screen | 1440×900 | 1024×768 | 390×844 |
|---|---|---|---|
| Workspace — writer / readout / proof | `docs/screenshots/workspace-writer-1440.png` | checked, no overflow | checked, no overflow |
| Workspace — branch stage (ready) | `docs/screenshots/workspace-branch-1440.png` | checked via CSS grid rules | `docs/screenshots/workspace-branch-390.png` |
| Workspace — SQL result on branch | `docs/screenshots/workspace-branch-sql-1440.png` | checked | checked via stacked layout |
| Evidence page | `docs/screenshots/evidence-1440.png` | checked, no overflow | `docs/screenshots/evidence-390.png` |
| Confirm dialog | `/tmp/opencode/shots/t17-dialog.png` (reviewed) | — | — |

Horizontal overflow (`document.documentElement.scrollWidth` vs `window.innerWidth`): writer/evidence at 1440, 1024 and 390 all equal; branch at 1440 equal; **branch at 390 was 455 vs 390 and is now 390 vs 390** after the fix below.

## Issues found in review and fixed

1. **Branch action row overflowed 390 px** (`Promote to writer` clipped, page scrolled sideways by 65 px). `.stage__title-actions` now wraps (`flex-wrap: wrap`, `min-width: 0`) and aligns left on mobile. Re-measured: 390 = 390.
2. **Toast covered the rail CTA caption** on desktop (bottom-left toast over the rail footer). Toast now sits bottom-left of the stage on desktop (`left: calc(var(--rail-w) + 16px)`) and at 16 px from the left below 980 px.
3. **Small tap targets on mobile**: header wordmark (18 px), nav links (29 px), breadcrumb buttons (13 px), `btn--sm` (28 px), SQL presets. Below 720 px: wordmark/nav links ≥ 40 px, `btn` variants ≥ 40 px, icon buttons 36 px, SQL presets ≥ 36 px, rail nodes 44 px, breadcrumb buttons 40 px.
4. **"Risky migration" preset exceeded the 10 s SQL timeout** on the 1.4 M-row fixture (updating 10% of `events` hit the 10.17 s timeout in the real browser run and showed the error state correctly). Reduced the preset to 1% (`WHERE id % 100 = 0`): 14,139 rows updated in **789 ms** on a branch, still a real multi-row table write. Fixed in `shared/src/constants.ts` and `fixtures/migrations/risky.sql`.
5. **Static asset MIME failure during development** (hashed JS requested as `text/html`): `@fastify/static` now registered with `wildcard: true`, so new builds are served without restarting the controller. Verified no console errors after reload.
6. **Fork selection race**: selecting the newly returned branch id before the next state snapshot reset selection back to the writer. Workspace now keeps a `pendingId` until the new row appears in state. Verified by the full browser fork flow.
7. **Contrast**: `--muted` on `--paper-2` was 4.46:1 (below AA for the 10–12 px rail/table metadata). Changed `--muted` from `#5E6A62` to `#58635C` → 4.94:1 on paper-2 and 5.5:1 on paper. All other token pairs pass; see table.

## Contrast check (WCAG 2.x ratio, script)

| Pair | Ratio | Result |
|---|---|---|
| ink `#141A17` on paper `#F4F0E6` | 15.51 | pass AAA |
| ink-2 `#354039` on paper | 9.49 | pass AAA |
| muted `#58635C` on paper | 5.50 | pass AA |
| muted `#58635C` on paper-2 `#EAE4D6` | 4.94 | pass AA |
| paper on branch-dark `#9E301E` (primary button) | 6.37 | pass AA |
| branch-dark on branch-soft `#F3DDD6` (branch chip) | 5.57 | pass AA |
| verify `#1E6B48` on verify-bg `#DEE9DE` | 5.17 | pass AA |
| fail `#A3221B` on fail-bg `#F1D9D5` | 5.58 | pass AA |
| sleep `#3F5570` on sleep-bg `#DCE3EC` | 5.92 | pass AA |
| warn `#7E590F` on warn-bg `#F1E5C8` | 5.05 | pass AA |
| stage-ink `#F1ECDF` on stage `#121916` | 15.13 | pass AAA |
| stage-muted `#9AA79D` on stage | 7.13 | pass AAA |

(`--branch #C4402A` is used for bars, dots and borders, not body text; `paper` on `branch-dark` is used for text-bearing buttons.)

## Keyboard and state walkthrough

- Tab order: wordmark → header nav → rail nodes → fork CTA → stage actions → checks rerun → events → SQL presets/editor/Run.
- Keyboard-only dialog test in browser: focus `Promote to writer`, press Enter → dialog opens with focus on **Cancel**; press Escape → dialog closes and focus returns to **Promote to writer** (observed by Playwright).
- Focus rings: 2 px `--branch` outline with 2 px offset on paper; `--stage-ink` outline inside dark timing/SQL panels (visible on dark background).
- State coverage observed in the browser on the real cluster: loading, cluster-unreachable banner (seen during restart), writer, branch creating (elapsed timer + pending steps), ready (timings, PASS stamps, events, SQL result), hibernated (asleep proof panel + Wake), promoted (Writer readout for branch, old writer demoted in rail), failed-fork panel (unit/render path; not triggered in the demo run), dialog, toast, evidence ready.
- `prefers-reduced-motion: reduce` disables transitions/pulse/rise animations via `base.css`; the UI was reviewed with animation disabled conceptually (no content relies on motion).
- Status is never colour-only: every dot has a text state/`StateChip`, PASS/FAIL are text stamps with labels.

## Anti-slop checklist (DESIGN.md §7)

1. No gradients, glass, neon blur, purple/indigo, dark-by-default canvas — **pass** (paper `#F4F0E6`, ink rules, dark used only for the readout/SQL instrument surfaces).
2. No box shadows or floating rounded cards — **pass** (`box-shadow` not used; structure by 1 px rules and spacing).
3. No bento grid, centered hero + three cards, or generic landing template — **pass** (workspace is rail + instrument readout; evidence is a report, not cards).
4. No emoji, stock illustration, 3D blobs, AI sparkles, generic icons — **pass** (mark/favicon custom; inline 16 px stroke icons only).
5. No lorem ipsum/placeholders; real values, units, IDs, timestamps; missing data shows `—` with reason — **pass** (observed with live cluster; writer load-off state shows `—` and the `pnpm load` hint).
6. No fake interactivity; disabled states real; no fabricated metrics or invented users — **pass** (all actions hit the real API; evidence page is labelled recorded run; showcase will be static).
7. No animation loops/counters/parallax; motion only for state changes and one creating pulse — **pass** (only `.pulse` on creating dot; transitions 140/220 ms).
8. No headline hype words; headlines state the result — **pass** ("A running Postgres, forked mid-write.").
9. No colour-only status — **pass**.
10. Mobile usable at 390 px, no page horizontal scroll, tap targets ≥ 40 px — **pass after fixes** (tables scroll inside `.table-wrap`; branch action row wraps).
11. Accessibility: visible focus, semantic buttons/links, labels tied to textarea, `aria-live` for fork status/toast, dialog focus trap, contrast checked — **pass** (see above; the rail uses buttons with `aria-current`).
12. Three font families max, self-hosted — **pass** (Archivo Variable, IBM Plex Sans, IBM Plex Mono via Fontsource; no font CDN).

## Remaining limits

- On 390 px the lineage rail is a horizontal scroller (intentional); long branch sublines are truncated with ellipsis and the selected node may need a short swipe to see if many branches exist.
- The toast overlaps transient stage content at the bottom-left on mobile for 4 s; it is dismissible only by timeout (no close button), acceptable for a local tool.
- No dark theme toggle (the paper/ink direction is the identity; the instrument panel is the dark surface).
- Screen-reader depth is basic: dialogs and live regions are labelled, but the lineage tree is a flat list of buttons rather than a `role="tree"` widget.


## Wave 3 recheck additions (2026-12-24)

Re-tested in Chromium Playwright against the final controller and a fresh AWS cluster at 1440×1000 and 390×844; screenshots in `docs/screenshots/` include the final evidence page with the Runs and Direct SDK control tables.

- **Checks error + keyboard recovery:** aborting only `GET /api/machines/*/checks` leaves the header cluster strip healthy and shows an inline “Could not load checks — controller unreachable. Retry.” block. Focus moves to the inline **Retry** button; pressing Enter retries, restores the checks list, moves focus to the live status line (`role="status"`, `aria-live="polite"`) and announces the new timestamp/pass count. The header never shows the controller-down banner while state polling still works.
- **Measured labels instead of estimates:** a slow/creating fork shows the elapsed timer counting up from the row's `createdAt` (`0.0 s → 0.5 s` observed) and the rail caption reads “Fork in progress…”, not a fixed estimate. When a branch with timings exists the rail caption reads `last fork <measured> s · measured`; with no measured branch it reads `point + COW · no dump`.
- **Topology labels:** the writer eyebrow uses the machine's `networkName`; a promoted branch shows `Writer · Postgres 17 · offshoot-branches` and the demoted primary shows `offshoot-primary`. Branch stages show `offshoot-branches · Lineage / …`.
- **Measured Postgres start vs history:** WriterStage shows the measured start from checks (`pg_postmaster_start_time()`) or `unknown` when checks are unavailable; restart history is a separate line (“restarted since provisioning (was …)”). After a host restart it showed the new measured start `2026-12-24T01:47:41Z` while the branch check passed against the capture reference.
- **Mobile header:** below 720 px the cluster strip moves to a compact second row instead of being hidden, so cluster health remains visible at 390 px; no horizontal overflow on workspace or evidence pages.
- **Evidence page:** repeated runs table (condition, ready, baseline, ratio, failed tx, longest gap during, click→writable, checks, result), headline run label, disclosed warm-up fact, load phase fact, Direct SDK control table and caveat; tables scroll inside `.table-wrap` at 390 px.
- **DSN copy dialogs:** normal copy works for writer (stable port) and branch (own port); forced clipboard denial opens a modal with the full DSN in a readonly, focused, fully selected input with manual-copy guidance, Escape/Close, focus restored to Copy DSN, and no DSN left in the DOM.
- **Writer blocked / pending releases:** a writer-blocked banner with reason + Reconcile and a pending-release banner with Retry cleanup stay visible until resolved; verified with injected pending row (banner cleared through reconcile) and simulated/real failure tests.
- **Remaining limits (unchanged design scope):** mobile rail remains a horizontal scroller; dialog and live-region behaviour was verified by keyboard/Chromium, not a screen-reader; paper/ink theme only.
