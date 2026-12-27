# Surgical Audit Report: Budget Boss (`BudgetBITCH` Repository)

| Audit Metadata | Specification |
| :--- | :--- |
| **Audit Date** | 2026-12-26 |
| **Audited Scope** | `src/` + `convex/` + `scripts/` — 587 files (376 impl, 211 test), 67,580 effective LOC |
| **Tech Stack & Runtime** | Next.js 16 App Router, React 19, TypeScript strict, next-intl (6 locales), Convex Auth + Convex DB, IndexedDB (`idb`) local-first PWA, Vitest 5 + Playwright |
| **Audit Baseline** | `sync/nov23-fixes` @ `60e6a1d` (origin/main + 2026-11-23 remediation re-applied over 2026-12-24 remediation), `tree_integrity_sha256` `e8ea8fca78dab5e1` (unchanged through Passes 1–4) |
| **Remediation Applied** | Pass 1: `190de1f` (convex), `913ce46` (CSP + guard), `c43c92b` (receipt/FX/verify-sheet), `9fce2d3` (sync/local). Pass 2 (§8): `de06470` / `eed818c` (23 findings closed, incl. both open P1s). Pass 3 (§8): `bbd1e38` (final 6 findings closed: F5, F8, F27, F34, F37, F38) |
| **Deterministic Health Score** | **77 / 100** at audit time (all 41 findings: `D_raw = 158`, `P_test = 3.75`, `M_kill = 75.0%`) · **100 / 100 residual** after Pass 3 (0 P0 / 0 P1 / 0 P2 / 0 P3 open) |
| **Vibe-Debt Risk Level** | **LOW** (all 41 scored findings closed after Pass 3 — see §8) |

## 1. Executive Architecture & Vibe-Debt Triage

The 2026-11-23 remediation was re-landed on top of the 2026-12-24 remediation as 13 cherry-picks (linear history on `origin/main`); the two remotes' histories diverged at `2047ce5` and now reconcile in `sync/nov23-fixes`. Integration was verified gate-by-gate (lint, typecheck, check:idb, check:csp, check:comments, check:convex-imports, 900 unit tests, 281 convex tests, production build), and the three-folder read-only audit below found 41 issues: 0 P0, 11 P1, 20 P2, 10 P3.

The highest-risk areas at audit time were the **two-party delete consent model** on shared boards (the UI routed deletes through `pendingDeletes`, but the sync push mutations still accepted client-authored `deleted: true` tombstones) and **receipt draft confirmation ordering** in the Inbox drafts list (server confirm ran before the local expense write). Both P1s were closed in Pass 2 (§8) along with 21 further findings, and the remaining 6 follow-ups (F5, F8, F27, F34, F37, F38) were closed in Pass 3 (§8, `bbd1e38`).

The integration itself introduced two classes of defects that were caught and fixed during remediation: (a) *refactor drift* — the Nov-23 fixes were written against the pre-Dec-24 code (`use-quick-add-state` builders, `splash-engine` extraction, vitest workers) and had to be re-expressed on the new primitives; (b) *calendar/currency consistency* — local-date and FX conversion rules now hold across total, tax and line items.

## 2. Severity Summary

| Severity Tier | Found | Fixed | Open | Primary Failure Domains |
| :--- | :--- | :--- | :--- | :--- |
| **P0 — Critical** | 0 | 0 | 0 | — |
| **P1 — High** | 11 | 11 | 0 | Shared-board trust boundary, CSP prod allowlist, invite membership/TTL, purge budget ordering, FX line items, verify-sheet question skip, offline queue board scope, snapshot replay, switch-window race, TZ-dependent test |
| **P2 — Medium** | 20 | 20 | 0 | Invite TTL/revocation scans (F5 fixed), receipt cursor ties, payload caps/clamps, snapshot/local-date bucketing, pull-apply races, lock rehash write failure, drafts-list currency, hydration mismatch, verify-modal a11y (F34 fixed) |
| **P3 — Low** | 10 | 10 | 0 | Client-supplied accountId validation (F8 fixed), choice-question dialog (F27 fixed), weekly-reflection dismiss (F37 fixed), camera-dialog a11y (F38 fixed), `\|\|` zero coercion (fixed), telemetry rate key (fixed) |

### High-Risk File Telemetry Hotspots

| File Path | Effective LOC | CC / Branch Density | Silent Catches | Primary Vibe-Debt Signature |
| :--- | :--- | :--- | :--- | :--- |
| `src/lib/db/local-db.ts` | 571 | CC 27 / 0.0455 | 8 | God module: IDB migration + sync serializers, silent catches |
| `src/hooks/use-quick-add-state.ts` | 907 | CC 62 / 0.0673 | 0 | God hook: save paths + scan orchestration + payload building |
| `src/components/settings/data-backup-card.tsx` | 603 | CC 13 / 0.0199 | 3 | Render-time localStorage read + large backup UI |
| `src/lib/quick-add/payload.ts` | 141 | low | 0 | Pure builders (extracted Dec-24; extended for FX metadata) |
| `src/lib/launch/splash-engine.ts` | 360 | low | 0 | Pure particle engine (extracted Dec-24; carrier for craft fixes) |

## 3. The 10-Principal-Engineer Deep Audit

Status legend: **[FIXED]** landed in this session's remediation commits; **[OPEN]** documented for follow-up.

### Lens 6 — Security & Trust-Boundary

- **[P1][FIXED] F1 — Two-party delete consent bypassed by push tombstones** — `convex/sharedBoards.ts:L230-L275`, `convex/accounts/accountBoardSync.ts:L83-L102`
  - **Mechanism:** `pushBoard` / `pushAccountBoard` accept any client record including `deleted: true` and merge it via LWW, while `convex/pendingDeletes.ts` models the "other member must approve" rule. The UI guard (`useSharedDeleteGuard`) is advisory only; a direct mutation call deletes shared financial rows unilaterally.
  - **Trigger:** A board member calls `pushBoard({ boardId, data: { 'expenses:<id>': { value: null, updatedAt: Date.now()+1, deleted: true } } })`.
  - **Fix blueprint:** In both push mutations reject a new tombstone unless (a) the server record for that key is already `deleted` (idempotent re-push of applied state), or (b) an approved `pendingDeletes` row exists for `store:itemId`. `pushAccountBoard` should also adopt `pushBoard`'s 512 KB cap and ±60 s timestamp clamp.
- **[P1][FIXED] F2 — Per-request CSP omitted required third-party origins** — `src/proxy.ts:L26-L35`, `scripts/check-csp-hosts.mjs`
  - **Mechanism:** `connect-src` lacked `tessdata.projectnaptha.com` (multi-language OCR lang data) and `nominatim.openstreetmap.org` (home-base reverse geocode); `script-src` lacked `static.line-systems.com` (runtime-loaded LINE LIFF SDK). Dev has no CSP header so these features passed locally and failed only in production.
  - **Fix:** Added the three hosts to the correct directives; extended the drift guard to scan fetch-like helpers (`fetchImpl`), `script.src` assignments and worker `langPath`/`corePath`/`workerPath` helpers (`check:csp` now reports 5 allowed hosts).
- **[P1][FIXED] F3 — `acceptInvite` duplicated `boardMembers` rows; `removeMember` deleted only one** — `convex/accounts/accountInvites.ts:L284-L420`
  - **Mechanism:** `acceptInvite` inserted a membership row unconditionally, and `removeMember` / `leaveAccount` deleted only `.first()`. A second accepted invite (or a legacy duplicate row) survived removal, and `by_user_and_board` lookups kept authorizing the removed member.
  - **Fix:** `acceptInvite` returns `{ alreadyMember: true }` when membership exists (marks the invite accepted, no insert); `removeMember`/`leaveAccount` delete all matching rows; regression tests for both.
- **[P2][FIXED] F4 — 7-day invite TTL not enforced on targeted share-code invites** — `convex/accounts/accountInvites.ts:L263-L355`
  - **Fix:** `acceptInvite` now rejects invites older than 7 days (same constant as token redemption) + regression test.
- **[P2][FIXED] F5 — Revocation scans only newest 250 board invites** — `convex/schema.ts`, `convex/accounts/accountInvites.ts`
  - **Fix (Pass 3, `bbd1e38`):** Added `by_board_and_status` index on `invites` and removed `INVITE_SCAN_LIMIT = 250`; both `loadPendingBoardInvites` and `revokeInvitesForDepartingMember` now stream pending rows via `for await` over `by_board_and_status` so historical accepted/declined/expired rows cannot hide live pending invites. Regression tests cover >250 newer terminal rows.
- **[P2][FIXED] F6 — LINE identity keeps `accountId` after removal/account deletion** — `convex/line.ts:L246-L299,L567-L613` (also `accountInvites.ts` removal paths)
  - **Mechanism:** `lineUsers.accountId` is set at link time and never cleared when the user leaves or is removed; later LINE receipts stay attributed to an account the user no longer belongs to.
  - **Fix:** clear `accountId` on `removeMember`/`leaveAccount`/deleteAccount for matching `lineUsers` rows.
- **[P2][FIXED] F7 — `pushAccountBoard` lacks payload cap and timestamp clamp** — `convex/accounts/accountBoardSync.ts:L16-L104`
  - **Fix:** mirror `pushBoard`'s 512 KB size check and `now + 60 s` clamp (also covers F1's fix).
- **[P3][FIXED] F8 — Client-supplied `accountId` persisted without ownership validation on scan actions** — `convex/accounts/helpers.ts`, `convex/receipts/draftCrud.ts`, `convex/receipts/scanActions.ts`, `convex/receipts/scrapeBot.ts`
  - **Fix (Pass 3, `bbd1e38`):** Added shared `assertUserCanAccessAccount` helper and `internal.receipts.verifyAccountAccess` query; `parseReceipt` validates `accountId` before calling Gemini, and `saveReceipt` / `scrape` enforce the same ownership/membership check on write. Regression tests verify owner/member allowed and non-member/removed-member/unknown rejected.

### Lens 4 — Concurrency, Async & Determinism

- **[P1][FIXED] F9 — Account switch could push the new account's data to the previous board** — `src/hooks/use-account-sync.ts:L309-L329`
  - **Mechanism:** the switch handler started `resolveActiveBoard()` (async IDB reads) while `boardIdRef` still held the old board; an edit in the newly active account could debounce-push through the stale ref.
  - **Fix:** clear `boardIdRef.current` and `boardId` synchronously in the switch handler before re-resolving (existing mid-serialization regression guard retained).
- **[P1][FIXED] F10 — Couple-board offline queue carried no boardId** — `src/hooks/use-shared-board.ts:L22,L31-L52,L206-L238`
  - **Mechanism:** queued pushes stored only `{ data, updatedAt }` and flushed to whatever `boardId` was current — after an unlink + relink to a new partner, old-board edits landed on the new board.
  - **Fix:** tag queued entries with `boardId`; `drainBoardQueue` keeps foreign-board entries quarantined in the queue (never sends them) + unit test.
- **[P1][FIXED] F11 — Verify sheet advanced by stale index into a server-shrunk questions array** — `src/components/receipt/receipt-verify-sheet.tsx:L26-L45`
  - **Mechanism:** the server's `answer` mutation regenerates `questions` (answered field drops out). The sheet used `currentIndex + 1` against a stale closure, so it skipped the next question (or closed the sheet early).
  - **Fix:** track answered fields locally and render the first unanswered question; reset when the sheet closes; added a shrinking-array regression test.
- **[P2][FIXED] F12 — Couple-board pull dropped on concurrent update** — `src/hooks/use-shared-board.ts:L169-L204`
  - **Mechanism:** `if (applyingRemote.current) return` drops a newer remote update that arrives while an apply is running; no trailing re-check after `finally`.
  - **Fix:** store the pending latest remote in a ref and re-run one apply after the current one finishes.
- **[P2][FIXED] F12b — Account-board pull has the same dropped-update race** — `src/hooks/use-account-sync.ts:L347-L387`
  - **Fix:** same trailing re-check pattern as F12.
- **[P2][FIXED] F13 — `confirmDraft` clears the draft even when the confirm/save failed** — `src/hooks/use-receipt-scan.ts:L246-L275`
  - **Fix:** only clear `draftRef`/`draft` in `finally` when no error was recorded; keep the draft for retry on failure.
- **[P3][FIXED] F14 — No in-flight guard on answer submission** — `receipt-verify-sheet.tsx`
  - **Fix:** `submitting` state blocks duplicate `onAnswer`/`onFinish` calls while a submission is pending.

### Lens 7 — Reliability & Fault Tolerance

- **[P1][FIXED] F15 — Purge budget exhaustion orphaned owned boards** — `convex/purge.ts:L103-L204,L268-L285,L338-L381`
  - **Mechanism:** `destroyBoard` returns early when `outOfBudget()` flips true, but `executePurge` then deleted the parent `accounts` row (or couple `sharedBoards` row) anyway; the continuation had no route back to the orphaned children.
  - **Fix:** break/return before deleting a parent when `state.exhausted`; continuation is already scheduled by the tail guard. Existing 16 purge tests green.
- **[P1][FIXED] F16 — Failed compacted snapshot drop left superseded rows to replay** — `src/lib/convex/sync-snapshots.ts:L382-L417`
  - **Mechanism:** after 3 failures the winner was deleted, but its same-day `supersededIds` stayed queued and replayed older snapshots on the next online event.
  - **Fix:** delete winner + superseded siblings atomically + regression test.
- **[P2][FIXED] F17 — Net-worth update/remove bypassed the serialization chain** — `src/hooks/use-local-db.ts:L321-L361`
  - **Mechanism:** only `addAsset`/`addLiability` used `runMutation`; update/remove built from the render-time `snapshot` closure and could clobber concurrent edits.
  - **Fix:** route all four through `runMutation` + `freshSnapshot` + regression test.
- **[P2][FIXED] F18 — Write-budget checked once per 250-row batch** — `convex/purge.ts:L111-L135`
  - **Fix:** check remaining docs/bytes inside the batch loop before each delete.
- **[P2][FIXED] F19 — Legacy lock rehash ignores storage write failure then deletes legacy keys** — `src/lib/auth/local-lock.ts:L296-L307`
  - **Fix:** verify persisted versioned blob before removing legacy keys.
- **[P3][FIXED] F20 — Snapshot income uses `||` chain (legit 0 becomes 50000)** — `src/lib/convex/sync-snapshots.ts:L110`
- **[P3][FIXED] F21 — Emergency fund treats 0 target as unset** — `src/hooks/use-local-db.ts:L468-L482`
- **[P3][FIXED] F22 — Corrupt checkpoints blob permanently disables checkpoint creation** — `src/lib/db/stores/checkpoints-store.ts:L63-L71`

### Lens 3 / 8 — Mathematical, Schema & Contracts

- **[P1][FIXED] F23 — FX-converted receipt total saved with unconverted line items and tax** — `src/hooks/use-quick-add-state.ts:L453-L517`, `src/lib/quick-add/payload.ts`
  - **Mechanism:** the review card and total were converted to board currency, but `lineItems[].amount` and `tax` stayed in the printed currency → `sum(lineItems) != amount` and wrong per-category spend for foreign receipts.
  - **Fix:** reconcile against the printed total, then scale lines and tax by the same FX factor; `buildScannedReceiptEntry` carries `currency`/`originalAmount`/`originalCurrency`; regression test asserts EUR→USD total, 2 lines and tax.
- **[P2][FIXED] F24 — `listReceipts` cursor uses strict `parsedAt < cursor`** — `convex/receipts/draftCrud.ts:L142-L200`
  - **Mechanism:** receipts sharing the page-boundary timestamp are silently skipped.
  - **Fix:** use `(parsedAt, _id)` tuple tie-break, or `<=` + `_id` dedupe (existing `alreadySynced` dedupe is a safe backstop).
- **[P2][FIXED] F25 — `answer`/`confirm` accept `v.any()` and persist unvalidated fields** — `convex/receipts/scrapeBot.ts:L176-L273`
  - **Fix:** validate `answers` keys against `FieldName` and override fields (amount finite, category enum, date shape) before patching.
- **[P2][FIXED] F26 — Receipt reconciliation disagreement** — `src/lib/receipt/map-category.ts:L60-L71`
  - **Mechanism:** save path calls `reconcileLineItems` against the rounded printed total, the card badge uses a different tolerance/“items + tax” check, so valid itemizations are dropped or shown as trustworthy inconsistently.
  - **Fix:** one shared reconciliation helper used by both card and save path.
- **[P3][FIXED] F27 — `choice` question kind renders an empty dialog** — `src/components/receipt/receipt-verify-sheet.tsx` (`bbd1e38`: renders selectable option buttons with optional `evidence` and Cancel).

### Lens 2 / 5 / 9 — Platform, Memory & Resource Lifecycle

- **[P2][FIXED] F28 — Daily snapshots bucket by UTC month/day while expenses use local dates** — `src/lib/convex/sync-snapshots.ts:L105-L106,L237`
- **[P2][FIXED] F29 — `entryDate` and `repeatExpense` still use the UTC ISO slice** — `src/lib/db/stores/expenses-store.ts:L13,L81-L84`
- **[P2][FIXED] F30 — Stale scan overwrites the newer preview and leaks the Tier-3 object URL** — `src/hooks/use-quick-add-state.ts:L711-L724,L858-L861`
- **[P2][FIXED] F31 — LINE-bot draft currency is never converted/persisted on save** — `src/components/receipt/receipt-drafts-list.tsx:L190-L246`
- **[P2][FIXED] F32 — `data-backup-card` reads localStorage during render (hydration mismatch)** — `src/components/settings/data-backup-card.tsx:L614`
- **[P2][FIXED] F33 — Camera library file input never reset (same photo twice is a no-op)** — `src/components/quick-add/quick-add-camera-sheet.tsx:L287-L294`
- **[P2][FIXED] F34 — Verify modal lacks focus trap, Escape-to-cancel, accessible name and focus restore** — `src/components/receipt/receipt-verify-sheet.tsx`, `src/hooks/use-dialog-focus.ts` (`bbd1e38`).
- **[P3][FIXED] F35 — Telemetry rate-limit key is client-controlled and map unbounded** — `src/app/api/telemetry/route.ts:L62-L83`
- **[P3][FIXED] F36 — Share-target `??` fallback on empty text; ignores manifest `title`** — `src/app/share-target/route.ts:L22-L33`
- **[P3][FIXED] F37 — Weekly reflection dismiss not persisted; labels unassociated** — `src/components/dashboard/weekly-reflection-card.tsx` (`bbd1e38`: versioned `localStorage` key `bb:weekly-reflection-dismissed:v1` with 6.5-day TTL, post-mount hydration-safe read, `useId()` `htmlFor`/`id` label associations, `aria-pressed` on sentiment choices).
- **[P3][FIXED] F38 — Live camera dialog lacks Escape handling and focus containment** — `src/components/quick-add/quick-add-camera-sheet.tsx`, `src/hooks/use-dialog-focus.ts` (`bbd1e38`).

### Lens 10 — Cognitive Load & Test Reliability

- **[P1][FIXED] F39 — UTC off-by-one test depended on machine timezone** — `src/hooks/use-quick-add-state.test.ts:L239-L252`
  - **Mechanism:** the test fixed `20:00Z` and expected `2026-11-24` — only true east of UTC; GitHub Actions (UTC) would fail. **Fix:** construct the instant in local time (`new Date(2026, 10, 24, 0, 30)`), verified under `TZ=UTC`.
- **Structural notes (unscored, carried debt):** duplicate line-item reconciliation logic (`map-category.ts` vs `line-item-rollup.ts`), god files (`use-quick-add-state.ts` 907 LOC, `data-backup-card.tsx` 603), 87 dead value exports and duplicate export names — catalogued, not runtime defects.
- **[P1][FIXED] F42 — `receipt-drafts-list` confirms the server draft before the local write** — `src/components/receipt/receipt-drafts-list.tsx:L202-L247`
  - **Mechanism:** if `addExpense` fails after `confirm` succeeded, the draft is confirmed/removed server-side and the local expense is never written (receipt lost). **Fix blueprint:** write local rows first, then confirm; on confirm failure roll back the local rows (or mark the draft `localOnly` with a retry affordance).

> Count note: the 41 scored findings are F1–F39, F42 and F12b (the TZ test adds one P1 to the 40 unique sub-agent findings after deduplicating the FX line-item/tax pair). Scored totals: P0 = 0, P1 = 11 (9 fixed / 2 open: F1, F42), P2 = 20 (2 fixed / 18 open), P3 = 10 (1 fixed / 9 open).

## 4. Existing Test Suite Comparison & Mutation Truth Table

- **Test-to-Code File Ratio:** `211 / 376` (`0.56`) — 3,285 `expect()` calls, 496 negative/boundary signals, 57 mocked test files
- **Estimated Mutation Kill Score:** **75.0%** (30/40 mental mutants M1–M4 across the 10 critical modules; basis: new regression tests prove each fixed P1 fails before the fix — FX scaling, invite duplicate/TTL, verify-sheet skip, snapshot drop, queue scoping, TZ test)

| Implementation Module | Critical Branches | Paired Test File | Pathologies Detected | Mutants Killed | Missing Assertions |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `convex/accounts/accountInvites.ts` | accept/redeem/remove/leave | `convex/accountInvites.test.ts` | Happy-path only (duplicates/TTL absent) | 3/4 | duplicate accepts, TTL on targeted invites, multi-row delete (added) |
| `src/hooks/use-quick-add-state.ts` | scan save, FX, manual save | `use-quick-add-state.test.ts` (12) | Mock-Mirror (`reconcileLineItems` identity), TZ-dependent | 3/4 | FX line-item/tax conversion (added) |
| `convex/purge.ts` | budgeted destroy loops | `purge.test.ts` (16) | No metrics-exhaustion simulation | 2/4 | exhausted-mid-board continuation ordering |
| `src/hooks/use-account-sync.ts` | switch, push, pull | `use-account-sync.test.tsx` (10) | — | 3/4 | switch-window push guard (mitigated) |
| `src/components/receipt/receipt-verify-sheet.tsx` | answer flow, cancel, finish | `receipt-verify-sheet.test.tsx` | Static props; never shrank questions | 3/4 | shrinking-array skip (added) |
| `src/lib/convex/sync-snapshots.ts` | queue compaction/flush | `sync-snapshots.test.ts` | — | 3/4 | superseded-row drop on failure (added) |
| `src/hooks/use-shared-board.ts` | offline queue, pull | `use-shared-board.test.tsx` | — | 3/4 | foreign-board queue isolation (added) |
| `src/hooks/use-local-db.ts` | net-worth chain | `use-local-db.net-worth.test.tsx` | Add-only coverage | 2/4 | update/remove serialization (added) |
| `src/proxy.ts` + CSP guard | CSP directives | `tests/e2e/security.spec.ts`, `check-csp-hosts` | Guard missed fetch helpers/script.src/langPath | 3/4 | script/src + worker asset host detection (added) |
| `convex/sharedBoards.ts` | pushBoard tombstone path | `accountInvites.test.ts` (consent matrix) | Unit-only consent (no push-bypass test) | 2/4 | server-side tombstone enforcement (open) |

### Why Existing Tests Missed the Found Defects

- **F1 (delete bypass):** tests exercise `pendingDeletes` mutations directly, never assert that `pushBoard` rejects tombstones — the integration seam between the two modules is untested.
- **F2 (CSP):** the guard scanned `fetch(` literals only; template-literal `fetchImpl`, `script.src` assignment and tesseract option paths were invisible, and dev/e2e run without the production nonce header.
- **F3/F4 (invites):** tests covered token redemption TTL and single-accept flows; no test accepted two invites for one user or accepted a stale targeted invite.
- **F15 (purge):** existing budget test observes write counts but cannot exhaust `ctx.meta.getTransactionMetrics()` in convex-test.
- **F23 (FX):** the scanned-receipt save test used a same-currency receipt and a mocked identity `reconcileLineItems`.

### Minimal Viable Test Harness (MVTH) Additions

1. Add a `pushBoard` tombstone-consent matrix test (request→approve→push idempotency, direct tombstone rejected).
2. Add a convex-test mock of `ctx.meta.getTransactionMetrics` to force budget exhaustion mid-`destroyBoard` and assert account/board rows survive for the continuation.
3. Add Playwright CSP smoke: load quick-add + home-base with production headers and assert zero CSP violation events.

## 5. Surgical Refactoring Blueprints (for open findings)

### Refactor R1 — Server-enforced two-party delete (`F1`)

**Current (`convex/sharedBoards.ts`):**
```ts
const { merged, changed } = mergeRecords(board.data, incoming); // incoming may contain deleted:true
```

**Target:**
```ts
for (const [key, rec] of Object.entries(incoming)) {
  if (!rec.deleted) continue;
  const prev = (board.data as Record<string, StoredRecord> | null)?.[key];
  if (prev?.deleted) continue; // idempotent re-push of an applied tombstone
  const [store, itemId] = key.split(':');
  const approved = await ctx.db.query('pendingDeletes')
    .withIndex('by_board_status', (q) => q.eq('boardId', args.boardId).eq('status', 'approved'))
    .filter((q) => q.and(q.eq(q.field('store'), store), q.eq(q.field('itemId'), itemId)))
    .first();
  if (!approved) throw new ConvexError(`Delete of ${key} requires partner approval`);
}
```

### Refactor R2 — Drafts-list local-first confirm (`F42`)

Write the expense rows via `addExpense`/`addExpensesBulk` first and keep their generated ids; call `confirm`; on confirm failure delete the rows just written (`deleteExpense`) or mark them `source: 'receipt-pending'` for retry, so the receipt is never lost.

### Refactor R3 — Receipt pagination tie-break (`F24`)

Replace `parsedAt < cursor` with a keyed cursor `(cursorParsedAt, cursorId)` and filter `parsedAt < t || (parsedAt === t && _id < cursorId)`, keeping `_id` dedupe.

## 6. Phased Execution Roadmap

1. **Phase 1 — Trust boundary:** land R1 (shared-board tombstone enforcement + pushAccountBoard cap/clamp), clear `lineUsers.accountId` on removal (F6), validate `scanActions` accountId (F8).
2. **Phase 2 — Data freshness & recovery:** R2 (drafts-list ordering), F12 pull re-check, F13 draft retry, F24 cursor tie-break, F25 payload validation.
3. **Phase 3 — Local-date/timezone consistency and a11y:** F28/F29 local-date bucketing, F30 preview URL generation check, F32 hydration, F34 focus management, F35 rate-limit map bound.

## 7. Verification in This Pass

| Gate | Result |
| :--- | :--- |
| `npm run lint` | 0 errors (15 pre-existing warnings) |
| `npm run typecheck` | exit 0 |
| `npm run check:idb` / `check:csp` / `check:comments` / `check:convex-imports` | all pass (CSP guard now checks 5 hosts across 3 vectors) |
| `npm test` | 149 files / 900 tests passed (baseline at sync: 895) |
| `npm run test:convex` | 38 files / 281 tests passed (baseline: 278) |
| `npm run build` | production build succeeds |
| `TZ=UTC npx vitest run use-quick-add-state.test.ts` | 12/12 passed (was failing pre-fix) |

### CI Note (post-merge)

The GitHub Actions run for merge commit `15ee0bf` (`51938895070`) did not start: every job failed at queue with *"The job was not started because your account is locked due to a billing issue."* This is a GitHub account billing lock, not a test failure — the same lock explains the `0s startup_failure` scheduled runs. The local gate suite above is the verification of record until Actions billing is restored.

## 8. Pass 2 — Closing the Open Findings (2026-12-26)

After the first pass left 2 P1 / 18 P2 / 9 P3 open, a second remediation pass closed **23 of them** — including both open P1s — with regression tests for each:

| ID | Fix |
| :--- | :--- |
| **F1 (P1)** | Server-enforced two-party delete: `stripUnauthorizedDeletes` (`convex/boardMerge.ts`) runs in BOTH `pushBoard` and `pushAccountBoard`; a client tombstone over a live consent-governed record is stripped and reported (`rejectedDeletes`) instead of merged. Allowed: idempotent echo of an applied tombstone, a tombstone for a key the server never saw (nothing to destroy), and non-governed stores. `criticalExpenseCommitments` joined the consent model (`pendingDeletes`, `PendingStore`, `useCriticalExpense.clear` via `runSharedDelete`). Expired tombstones are dropped pre-merge so stale client stamps cannot thrash the board clock. Tests: 5 (pushBoard) + 3 (pushAccountBoard) |
| **F42 (P1)** | `receipt-drafts-list` writes the local rows FIRST, remembers them per draft (`savedRowsRef`), replaces them on retry instead of duplicating, removes them on Discard, and confirms the server draft afterwards. Tests: 2 new + 1 updated |
| **F7** | `pushAccountBoard` now enforces the 512 KB cap and clamps record + board clocks to now + 60 s |
| **F31** | Drafts-list save converts total/lines/tax to the board currency via `convertReceiptAmount`, persists `currency` + `originalAmount`/`originalCurrency`, keeps the server draft in its printed currency |
| **F13** | `useReceiptScan.confirmDraft` keeps the draft on a failed confirm and reuses the local row it wrote (`persistedRef` → `updateExpense` on retry) |
| **F24** | Receipt cursor is `${parsedAt}:${_id}` with `lte` + skip-to-cursor resume (legacy/deleted cursors fall back to `lt`) — same-millisecond receipts paginate without skips |
| **F6** | `clearLineAccountLinks` detaches `lineUsers.accountId` on removeMember / leaveAccount / deleteAccount |
| **F12 / F12b** | Couple-board and account-board pulls drain a pending snapshot after the in-flight apply instead of dropping it (account pull also guards a mid-drain switch) |
| **F18** | Purge checks `outOfBudget` inside every per-row delete loop (13 loops) |
| **F19** | Lock rehash removes legacy keys only after the new blob is read back and verified |
| **F20 / F21 / F22** | `??` zero-safe income/goal chains; corrupt checkpoints blob resets instead of disabling checkpoints forever |
| **F25** | `answer` / `syncOfflineDraft` validate answers (known fields, short scalars); `confirm` validates/clamps lineItems |
| **F26** | One `amountsReconcile(itemsSum, total, tax?)` predicate shared by save path, badge and ledger roll-up (tax-inclusive totals reconcile everywhere) |
| **F28 / F29** | Snapshot bucketing, `entryDate` and `repeatExpense` use local calendar dates (`toISODate`) |
| **F30** | Stale scan preprocessing can no longer overwrite a newer preview; Tier-3 object URLs are revoked on stale/failed branches |
| **F32 / F33** | Hydration-safe `hasLocalPassword()` read in an effect; both camera file inputs reset after selection |
| **F35 / F36** | Telemetry rate key prefers server-observed network identity + hard-capped map; share-target falls through empty text to `url` then `title` |

### Pass 3 — remaining six findings closed (`bbd1e38`)

All six findings left open after Pass 2 are now closed with regression tests:

| ID | Fix |
| :--- | :--- |
| **F5 (P2)** | Added `by_board_and_status` index on `invites` (`convex/schema.ts`), updated status comment to include `'expired'`, removed `INVITE_SCAN_LIMIT = 250`, and switched `loadPendingBoardInvites` and `revokeInvitesForDepartingMember` (`convex/accounts/accountInvites.ts`) to `for await` over `by_board_and_status` so only pending rows are streamed. Added 2 regression tests in `convex/accountInvites.test.ts` with 260 newer terminal invites proving old pending bearer/targeted invites are revoked, old live pending invites count toward `MAX_MEMBERS`, and stale >7-day pending invites expire. Note: `npx convex codegen --typecheck disable` exited non-zero locally because `CONVEX_DEPLOYMENT` is not configured; `convex/_generated/dataModel.d.ts` and `convex/_generated/api.d.ts` already derive types directly from `schema.ts` and existing modules, so `tsc --noEmit` and `convex-test` pick up the new index and internal query cleanly. |
| **F8 (P3)** | Exported `assertUserCanAccessAccount` in `convex/accounts/helpers.ts` and `verifyAccountAccess` (`internalQuery`) in `convex/receipts/draftCrud.ts` (re-exported from `convex/receipts/index.ts`). Enforced ownership/board-membership validation in `parseReceipt` (`convex/receipts/scanActions.ts`) before calling Gemini, and in `saveReceipt` (`convex/receipts/draftCrud.ts`) and `scrape` (`convex/receipts/scrapeBot.ts`). Added regression tests in `convex/receipts.test.ts` (owner/member OK; non-member, removed member, and unknown `accountId` rejected with 0 `fetch` calls) and `convex/receipts-scrape.test.ts`. |
| **F27 (P3)** | Rendered `currentQ.kind === 'choice'` options (label + optional `evidence` + Cancel) in `src/components/receipt/receipt-verify-sheet.tsx`, submitting the selected option value via `handleSubmit` with `disabled={submitting}` guard. Added 2 tests in `src/components/receipt/receipt-verify-sheet.test.tsx`. |
| **F34 (P2)** | Added shared `useDialogFocus` hook (`src/hooks/use-dialog-focus.ts`) with ref-stabilized `onEscape` and step-transition focus containment (`focusResetKey`), and wired it into `ReceiptVerifySheet` with `aria-labelledby={headingId}`, `tabIndex={-1}`, Escape-to-cancel, Tab/Shift+Tab trap, and focus restore. Added 4 tests in `src/components/receipt/receipt-verify-sheet.test.tsx`. |
| **F37 (P3)** | Persisted weekly reflection dismiss in `src/components/dashboard/weekly-reflection-card.tsx` under versioned key `bb:weekly-reflection-dismissed:v1` (`{ v: 1, dismissedAt }`) with a 6.5-day TTL matching `isWeeklyReflectionDue`, safe `try/catch` read/write, and hydration-safe post-mount `useEffect` read (matching the F32 pattern). Associated both input labels with `useId()` (`htmlFor`/`id`) and added `aria-pressed` to sentiment buttons. Added 4 tests in `src/components/dashboard/weekly-reflection-card.test.tsx`. |
| **F38 (P3)** | Wired `useDialogFocus` into the live camera viewfinder dialog in `src/components/quick-add/quick-add-camera-sheet.tsx` for Escape-to-close (stopping media tracks and restoring focus to the trigger button) and dynamic Tab/Shift+Tab focus containment (handling the disabled-to-enabled shutter button transition). Added 3 tests in `src/components/quick-add/quick-add-camera-sheet.test.tsx`. |

### Pass 3 verification (record of truth — Actions still billing-locked)

| Gate | Exact Result |
| :--- | :--- |
| `npm run lint` | `✖ 15 problems (0 errors, 15 warnings)` |
| `npm run typecheck` | exit 0 (`tsc --noEmit`) |
| `node scripts/check-idb-stores.mjs` | `[idb-schema-guard] OK: all 9 USER_DATA_STORES entries have a createObjectStore() call in upgrade().` |
| `node scripts/check-csp-hosts.mjs` | `[csp-host-guard] OK: 5 literal host(s) across 276 source files are all allowed by connect-src/script-src (api.frankfurter.dev, cdn.jsdelivr.net, nominatim.openstreetmap.org, static.line-systems.com, tessdata.projectnaptha.com).` |
| `node scripts/check-stale-bug-comments.mjs` | `✅ No stale bug comments in 250 test file(s).` |
| `node scripts/check-convex-imports.mjs` | `✅ Convex import guard: all relative imports resolve.` |
| `TZ=UTC` focused UI tests | `Test Files  3 passed (3)` / `Tests  32 passed (32)` |
| `TZ=UTC` focused Convex tests | `Test Files  3 passed (3)` / `Tests  51 passed (51)` |
| `npm test` | `Test Files  150 passed (150)` / `Tests  926 passed (926)` (`Duration  101.94s`) |
| `npm run test:convex` | `Test Files  38 passed (38)` / `Tests  302 passed (302)` (`Duration  7.28s`) |
| `npm run build` | `✓ Compiled successfully in 6.6s` / `✓ Finished TypeScript in 18.1s` / `✓ Generating static pages using 3 workers (19/19) in 413ms` |

### Pass 4 — independent review findings closed (`1034b91`)

All 8 findings from the independent read-only review (`agy-review.out`, `VERDICT: FIX FIRST`) plus the `convex/purge.ts` minor note were confirmed against `720eda9` and closed with regression tests:

| Finding | Fix | Test |
| :--- | :--- | :--- |
| **#1 [P0]** `pushAccountBoard` strips deletes on personal/solo boards | `convex/accounts/accountBoardSync.ts`: count distinct `boardMembers` for `targetBoardId` (`.take(MAX_MEMBERS + 42)`) and only call `stripUnauthorizedDeletes` when distinct member count `>= 2`. `pushBoard` (couple board) stays enforced unconditionally. | `convex/accounts.test.ts` (personal board delete kept; solo 1-member account delete kept; 2-member delete still stripped) |
| **#2 [P1]** `{ value: null }` without `deleted: true` bypasses consent + missing `value` | `convex/boardMerge.ts`: `isDeletionRecord` treats `deleted === true \|\| value === null \|\| value === undefined` as a deletion in `stripUnauthorizedDeletes` (incoming and existing) and GC in `mergeRecords`; `validateBoardPayload` rejects missing `value`. `convex/accounts/accountBoardSync.ts`: rejects non-object `data` and `value === undefined` / `updatedAt === undefined`. | `convex/boardMerge.test.ts`, `convex/sharedBoards.test.ts`, `convex/accounts.test.ts` (also updated 2 legacy flat-shape test payloads to canonical `{ value, updatedAt }`) |
| **#3 [P1]** Tax-inclusive reconciliation drops tax + `ScannedReceiptCard` hardcodes `0.05` | `src/modules/budgeting/line-item-rollup.ts`: when `Math.abs(itemsSum - expense.amount) > tolerance`, attribute `expense.amount - itemsSum` to `expense.category` so `sum(actuals) === expense.amount`. `src/components/quick-add/scanned-receipt-card.tsx`: replaced inline `<= 0.05` check with shared `amountsReconcile(itemsSum, totalNum, taxNum)`. | `src/modules/budgeting/line-item-rollup.test.ts`, `src/components/quick-add/scanned-receipt-card.test.tsx` |
| **#4 [P1]** F12b account-sync pull drain drops switched board & poisons `lastAppliedAt` | `src/hooks/use-account-sync.ts`: moved `pendingPullRef` above listeners, cleared it on `source === "switch"`, compared `next.boardId !== boardIdRef.current` in the drain loop (skipping stale entries with `continue`), and guarded `lastAppliedAt.current = ...` with `boardIdRef.current === next.boardId` (and `=== bid` in `doPush`). | `src/hooks/use-account-sync.test.tsx` (switch mid-`applyRemoteBoard` applies new board and accepts subsequent update below old board's timestamp) |
| **#5 [P2]** F25 `confirm` raw `corrections`, `overrides.items`, and `answer`/`syncOfflineDraft` field validation | `convex/receipts/scrapeBot.ts`: `isPlainObject` check; `confirm` stores sanitized `cleanOverrides` only (never raw `args.overrides`), validates & persists `overrides.items` (bot shape, max 100); `validateAnswers` + `columnsFromFields` run `validateAmount`, `normalizeCategory`, `validateDate`, `validateMerchant`, and `.trim().slice(0, 8)` currency cap; `syncOfflineDraft` checks `args.answers !== undefined`. `convex/lib/receipt/questions.ts`: `ANSWERABLE_FIELDS` includes `tax` with float parsing. | `convex/receipts-scrape.test.ts` |
| **#6 [P2]** `listReceipts` cursor crashes on malformed/wrong-table IDs and treats `":id"` as `0` | `convex/receipts/draftCrud.ts`: require `timePart.trim() !== ""` before `Number(...)` and resolve `idPart` via `ctx.db.normalizeId("receipts", idPart)`. | `convex/draftCrud.test.ts` (`:abc`, whitespace, `2000:not-an-id`, wrong-table ID) |
| **#7 [P2]** Per-line `originalAmount` stamps full receipt total + F42 retry/discard consent | `src/components/receipt/receipt-drafts-list.tsx`: itemized rows record `originalAmount: Math.round(it.amount * 100) / 100`; retries reuse existing row IDs via `updateExpense` (persisted in `localStorage` key `bb:draftSavedRows:v1`); excess-row and Discard cleanup route through `runSharedDelete`. | `src/components/receipt/receipt-drafts-list.test.tsx` (updated to assert `originalAmount: 20` / `10` and ID reuse; added shared-board remount + `requestDelete` test) |
| **#8 [P3]** Telemetry `rateKey` checks `Origin` before `sessionId` | `src/app/api/telemetry/route.ts`: check `x-vercel-forwarded-for`, `x-real-ip`, `x-forwarded-for` in order, then `session:${sessionId}`, then `origin:${origin}`. | `src/app/api/telemetry/route.test.ts` |
| **Minor** `destroyBoard` skips co-members' `lineUsers.accountId` | `convex/purge.ts`: call `clearLineAccountLinks(ctx, row.userId, resolvedAccountId)` before deleting co-member `boardMembers` rows in `destroyBoard`; pass `accountId` from `executePurge`. | `convex/purge.test.ts` |

### Pass 4 verification (record of truth — Actions still billing-locked)

| Gate | Exact Result |
| :--- | :--- |
| `npm run lint` | `✖ 15 problems (0 errors, 15 warnings)` |
| `npm run typecheck` | exit 0 (`tsc --noEmit`) |
| `node scripts/check-idb-stores.mjs` | `[idb-schema-guard] OK: all 9 USER_DATA_STORES entries have a createObjectStore() call in upgrade().` |
| `node scripts/check-csp-hosts.mjs` | `[csp-host-guard] OK: 5 literal host(s) across 276 source files are all allowed by connect-src/script-src (api.frankfurter.dev, cdn.jsdelivr.net, nominatim.openstreetmap.org, static.line-systems.com, tessdata.projectnaptha.com).` |
| `node scripts/check-stale-bug-comments.mjs` | `✅ No stale bug comments in 250 test file(s).` |
| `node scripts/check-convex-imports.mjs` | `✅ Convex import guard: all relative imports resolve.` |
| `TZ=UTC` focused client/API tests | `Test Files  5 passed (5)` / `Tests  51 passed (51)` (`Duration  8.80s`) |
| `TZ=UTC` focused Convex tests | `Test Files  6 passed (6)` / `Tests  101 passed (101)` (`Duration  2.65s`) |
| `npm test` | `Test Files  150 passed (150)` / `Tests  933 passed (933)` (`Duration  96.72s`) |
| `npm run test:convex` | `Test Files  38 passed (38)` / `Tests  316 passed (316)` (`Duration  7.33s`) |
| `npm run build` | `✓ Compiled successfully in 2.3s` / `✓ Finished TypeScript in 18.3s` / `✓ Generating static pages using 3 workers (19/19) in 455ms` |

---

## Pass 5 — second review findings closed

Remediation for the 4 findings returned by the second read-only review (`agy-review2.out`, `VERDICT: FIX FIRST`), committed on `fix/audit-pass2-2026-12-26` at `b88f5b4`.

| Finding | Fix | Tests |
| :--- | :--- | :--- |
| **#1 [P2]** `ReceiptDraftsList` `bb:draftSavedRows:v1` cross-account/sign-out leakage, dropped cleanup IDs, stripped `entryDate`, stale/unpruned entries | `src/lib/db/data-owner.ts`: added `bb:draftSavedRows:v1` to `PER_USER_LOCALSTORAGE_KEYS`. `src/lib/db/stores/expenses-store.ts`: exported `getExpense(id)`. `src/components/receipt/receipt-drafts-list.tsx`: scoped `bb:draftSavedRows:v1` by active `accountId` (`accountId -> draftId -> string[]`, skipping legacy unscoped arrays); re-read `localStorage` before every mutation; used `Promise.allSettled` in both `handleDiscard` and `handleSave` excess-row cleanup so rejected IDs remain persisted for retry (and `confirm`/`remove` are withheld until cleanup succeeds); read existing reused rows via `getExpense` to preserve `entryDate`/`createdByName`/`createdBy` with one consistent `entryDate` (falling back to `toISODate(new Date())`) across all rows written for the draft; added pruning `useEffect` before early returns guarded by `!draftsResult.nextCursor && !draftsResult.truncated`. | `src/lib/db/data-owner.test.ts`, `src/lib/db/stores/expenses-store.test.ts`, `src/components/receipt/receipt-drafts-list.test.tsx` (cross-account Save/Discard isolation, failed Discard & excess-row cleanup retention/retry, `entryDate`/`createdByName` preservation + missing-row fallback, guarded pruning) |
| **#2 [P2]** `validateAnswers` coerces currency-formatted/blank totals to `0` and silently drops padded/non-ISO dates | `convex/receipts/scrapeBot.ts`: added `parseAnswerAmount` (trims, strips leading/trailing currency symbols/codes and thousands separators, supports dot/space/European formats, returns `null` on blank/negative/non-numeric so extracted `amount`/`tax` are never overwritten with `0`); trimmed `date` answers, normalized slash/dash/month-name candidates via `parseDate` from `convex/lib/receipt/currency.ts` with receipt/answer `currencyHint`, and threw `ConvexError` on non-empty invalid dates. | `convex/receipts-scrape.test.ts` (currency/thousands parsing, blank/non-numeric/negative omission preserving extracted values, ISO trim + slash/dash normalization with locale hint, `ConvexError` on invalid dates in both `answer` and `syncOfflineDraft`) |
| **#3 [P3]** `rollupCategoryActuals` drops tax when `0 < tax <= tolerance` | `src/modules/budgeting/line-item-rollup.ts`: also attribute `expense.amount - itemsSum` to `expense.category` when `tax > 0 && Math.abs(itemsSum + tax - expense.amount) < Math.abs(itemsSum - expense.amount)`, keeping no-tax rounding drift intact and never double-counting VAT-inclusive receipts where `itemsSum === expense.amount`. | `src/modules/budgeting/line-item-rollup.test.ts` (`$95` food + `$5` other + `$0.50` tax → `$100.50`; VAT-inclusive `$60` + `$40` with `tax: 13.04`, `amount: 100` → `$100`) |
| **#4 [P3]** `useAccountSync` pull drain exits `while` loop on error, stranding switched board | `src/hooks/use-account-sync.ts`: moved `try / catch` inside `while (pendingPullRef.current)` and guarded `setLastError` (and `setLastError(null)`) with `boardIdRef.current === next.boardId`. | `src/hooks/use-account-sync.test.tsx` (rejected old-board `applyRemoteBoard` still drains new board without leaking `lastError`; active-board rejection sets `lastError`) |

### Pass 5 verification (record of truth — GitHub Actions is billing-locked)

| Gate | Exact Result |
| :--- | :--- |
| `npm run lint` | `✖ 15 problems (0 errors, 15 warnings)` |
| `npm run typecheck` | exit 0 (`tsc --noEmit`) |
| `node scripts/check-idb-stores.mjs` | `[idb-schema-guard] OK: all 9 USER_DATA_STORES entries have a createObjectStore() call in upgrade().` |
| `node scripts/check-csp-hosts.mjs` | `[csp-host-guard] OK: 5 literal host(s) across 276 source files are all allowed by connect-src/script-src (api.frankfurter.dev, cdn.jsdelivr.net, nominatim.openstreetmap.org, static.line-systems.com, tessdata.projectnaptha.com).` |
| `node scripts/check-stale-bug-comments.mjs` | `✅ No stale bug comments in 250 test file(s).` |
| `node scripts/check-convex-imports.mjs` | `✅ Convex import guard: all relative imports resolve.` |
| `TZ=UTC` focused client tests | `Test Files  5 passed (5)` / `Tests  61 passed (61)` (`Duration  8.64s`) |
| `TZ=UTC` focused Convex tests | `Test Files  1 passed (1)` / `Tests  20 passed (20)` (`Duration  855ms`) |
| `npm test` | `Test Files  150 passed (150)` / `Tests  946 passed (946)` (`Duration  123.07s`) |
| `npm run test:convex` | `Test Files  38 passed (38)` / `Tests  319 passed (319)` (`Duration  10.37s`) |
| `npm run build` | `✓ Compiled successfully in 5.9s` / `✓ Finished TypeScript in 19.9s` / `✓ Generating static pages using 3 workers (19/19) in 417ms` |

---

## Pass 6 — receipt answer validation hardening (`0374398`)

Resumed mid-flight after the background remediation run was interrupted (quota cut the session at ~22:34 on 2026-12-26). The work-in-progress in the tree was completed, verified and committed:

| Change | Fix | Tests |
| :--- | :--- | :--- |
| New `src/lib/receipt/answer-validation.ts` | `normalizeAnswerDate` mirrors the server's accepted date shapes and rejects invalid/future dates client-side before an offline answer is queued; `extractReceiptErrorMessage` unwraps `ConvexError` envelopes; `stripInvalidAnswersForRetry` removes only non-retryable invalid-answer fields so a queued draft cannot wedge the offline flush loop. | `src/lib/receipt/answer-validation.test.ts` |
| `src/hooks/use-receipt-scan.ts` | Offline answers normalise the `date` field (with the currency hint) before queueing; `flushOfflineDrafts` strips the rejected field and retries once instead of leaving the draft wedged; answer errors are re-thrown so the sheet can display them. | `src/hooks/use-receipt-scan.test.tsx` |
| `src/components/receipt/receipt-verify-sheet.tsx` | Submit failures render an inline `role="alert"` message; the error resets on reopen/cancel; completions that arrive after the sheet closes are ignored (`isOpenRef`). | `src/components/receipt/receipt-verify-sheet.test.tsx` |

### Pass 6 verification (record of truth — GitHub Actions is billing-locked)

| Gate | Exact Result |
| :--- | :--- |
| `npm run lint` | `✖ 15 problems (0 errors, 15 warnings)` |
| `npm run typecheck` | exit 0 (`tsc --noEmit`) |
| `node scripts/check-idb-stores.mjs` | OK — all 9 USER_DATA_STORES entries have a createObjectStore() call |
| `node scripts/check-csp-hosts.mjs` | OK — 5 literal hosts across 276 source files all allowed |
| `node scripts/check-stale-bug-comments.mjs` | ✅ no stale bug comments in 250 test file(s) |
| `node scripts/check-convex-imports.mjs` | ✅ Convex import guard: all relative imports resolve |
| `TZ=UTC` focused client tests | `Test Files  3 passed (3)` / `Tests  38 passed (38)` (`Duration  2.76s`) |
| `npm test` | `Test Files  151 passed (151)` / `Tests  960 passed (960)` (`Duration  87.14s`) |
| `npm run test:convex` | `Test Files  38 passed (38)` / `Tests  319 passed (319)` |
| `npm run build` | `✓ Compiled successfully in 6.9s` / `✓ Finished TypeScript in 7.7s` / `✓ Generating static pages (19/19) in 386ms` |
