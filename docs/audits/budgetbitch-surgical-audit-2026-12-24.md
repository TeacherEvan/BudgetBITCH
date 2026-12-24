# Surgical Audit Report: Budget Boss (`BudgetBITCH` Repository)

| Audit Metadata | Specification |
| :--- | :--- |
| **Audit Date** | 2026-12-24 |
| **Audited Scope** | `src/` + `convex/` — 538 files, 61,362 effective LOC (preflight telemetry `BudgetBITCH.json`). Hotspots reviewed in full: `src/hooks/use-quick-add-state.ts`, `src/components/launch/golden-splash.tsx`, `src/hooks/use-local-db.ts`, `src/components/settings/data-backup-card.tsx`, `src/hooks/use-account-sync.ts`, `src/hooks/use-shared-board.ts`, `src/hooks/use-vicinity-feeds.ts`, `src/components/pwa/pwa-register.tsx`, `convex/sharedBoards.ts`, `convex/accounts/*`, `convex/snapshots.ts`. |
| **Tech Stack & Runtime** | Next.js 16 App Router, React 19, TypeScript strict, next-intl (6 locales), Convex Auth + Convex DB, IndexedDB (`idb` v6) local-first PWA, Vitest 5 + Playwright. |
| **Baseline at HEAD `8f67465`** | `npm run typecheck` exit 0; `npm run lint` exit 0 (0 errors, 4 warnings); `npm test` 137 files / 784 tests passed. |
| **Post-fix Verification** | `npm run typecheck` exit 0; `npm run lint` exit 0; `npm test` 138 files / 789 tests passed (full suite re-run after fixes). |
| **Vibe-Debt Risk Level** | **MODERATE** — no P0 verified; P1 reliability findings fixed in place. |

## 1. Severity Summary

| Severity | Count (found / fixed) | Domains |
| :--- | :--- | :--- |
| **P0 — Critical (crash / data loss / security)** | 0 / 0 | No client-authoritative writes or leaked secrets found. Convex mutations derive identity via `getAuthUserId` / `getAuthIdentity`; no `userId` args; admin gates server-side (`convex/feedback.ts`). |
| **P1 — High (reliability / lifecycle / crash vector)** | 6 / 6 | Unguarded `navigator.serviceWorker` (root-tree crash), unguarded `localStorage` reads in render/effects (blocked-storage crash), uncancelled timers (setState/network after unmount), non-array queue JSON crashing `.filter`/`.length`, unguarded storage in fetch cache path, fetch racing unmount. |
| **P2 — Medium** | 5 / 0 | Remaining dangling timers, scan cancellation, God files, per-frame canvas allocations. |
| **P3 — Low** | 3 / 0 | Navigation timers, locale data size, prior-audit structural items not in this pass. |

## 2. Findings & Fixes Applied

### Fixed (P1)

1. **Unguarded `navigator.serviceWorker` crashes root tree** — `src/components/pwa/pwa-register.tsx:24-33`; `src/lib/convex/sync-snapshots.ts:272-280`
   - **Mechanism:** `navigator.serviceWorker.addEventListener(...)` ran unconditionally in the root-mounted `PWARegister` effect. `'serviceWorker' in navigator` can be true while the value is `undefined` (insecure context / some webviews / jsdom), so both the listener attach and `registerSyncWorker`'s `navigator.serviceWorker.register` throw `TypeError`.
   - **Fix:** Capture `const serviceWorker = navigator.serviceWorker; if (!serviceWorker) return;` and use the local; changed `registerSyncWorker` guard to `Boolean(navigator.serviceWorker)`.
   - **Regression tests:** new `src/components/pwa/pwa-register.test.tsx` (pre-fix failed with the exact `TypeError`).

2. **`localStorage` read without try/catch in render/effect crashes when storage is blocked** — `src/components/legal/cookie-consent-banner.tsx:25-35`, `src/app/settings/page.tsx:89-98`, `src/app/page.tsx:36-44`
   - **Mechanism:** `localStorage.getItem` throws `SecurityError` in sandboxed iframes / Safari private mode. Cookie banner reads it in a `useSyncExternalStore` client snapshot (during render), settings page in a `useState` initializer (during render) → render crash; `page.tsx` effect threw an unhandled rejection.
   - **Fix:** moved the banner read inside the existing `try`, wrapped settings initializer and home effect in `try/catch` with safe defaults.

3. **Timer not cleared on unmount → `setState` after unmount** — `src/components/dashboard/weekly-reflection-card.tsx:17-21, 35-38`
   - **Mechanism:** submit scheduled `setTimeout(..., 2500)` with no cleanup; unmounting (e.g., dismiss or route change) left the timer to call `setDismissed(true)` on a dead component.
   - **Fix:** stored timer in `dismissTimerRef`, cleared previous timer before rescheduling and on unmount.
   - **Regression test:** `weekly-reflection-card.test.tsx` asserts `clearTimeout` runs on unmount.

4. **Debounced sync push timer leaks past unmount** — `src/hooks/use-account-sync.ts:178-186`
   - **Mechanism:** `pushTimer` was cleared only when `boardId` changed, not on unmount; a pending 800 ms debounce fired `doPush()` (network mutation + setState) after unmount.
   - **Fix:** dedicated unmount effect that clears `pushTimer.current`.

5. **Corrupt but valid-JSON queue crashes sync hooks** — `src/hooks/use-shared-board.ts:24-31`, `src/hooks/use-account-sync.ts:61-68`
   - **Mechanism:** `JSON.parse(localStorage.getItem(KEY) || '[]')` returns whatever JSON was stored; a stored `null`/object passes the try/catch but then breaks `queue.filter(...).push`, `queue.length`, and spread usage (e.g. `sync-status-indicator` already checked `Array.isArray`, these two did not).
   - **Fix:** validate `Array.isArray(parsed)` and fall back to `[]`.

6. **News cache path throws on blocked storage + response races unmount** — `src/hooks/use-vicinity-feeds.ts:26-103`
   - **Mechanism:** `localStorage.setItem` inside the success path and `localStorage.getItem` inside the `catch` were unguarded (the getter sat outside the nested try), so blocked storage turned a handled fetch error into an unhandled rejection. In-flight fetches also had no cancellation, calling `setItems/setLoading` after unmount or after a newer location.
   - **Fix:** monotonic `requestSeqRef` token checked after each await and in `finally`; unmount effect bumps the token; both storage accesses wrapped in `try/catch`.
   - **Regression tests:** `use-vicinity-feeds.test.tsx` — pending response after unmount writes no cache; throwing `Storage.prototype` reads/writes still resolve to `error` + `loading:false`.

### Verified clean (no change needed)

- **XSS:** only `dangerouslySetInnerHTML` is `src/app/layout.tsx:88`, serializing a static speculation-rules object via `JSON.stringify`; no user input. No `innerHTML` in `src/`.
- **Missing keys:** scanned every `.map(` in `src/**/*.tsx`; all JSX-producing maps carry `key` (spot-checked `budget-variance-grid.tsx:253`, `preference-settings-card.tsx:199`, `net-worth-section.tsx:69` renders keyed rows internally).
- **Secrets:** no API keys/private keys in tracked files; `CONVEX_SYNC_SECRET` only read server-side in `/api/legal/*`; only `NEXT_PUBLIC_*` vars reach the client.
- **IndexedDB:** `getDB()` guards SSR/jsdom, opens with versioned `upgrade()`, and `restoreCheckpoint` awaits `tx.done`; store hooks surface `error` state rather than swallowing failures.

## 3. Left Unfixed (P2/P3)

- `src/hooks/use-line-link.ts:32-43` — LIFF poll `setInterval` resolves but the companion 10 s `setTimeout` is not cleared on success (dangling timer, no state write).
- `src/components/ui/notice-host.tsx:27` — auto-dismiss `setTimeout` not cleared when host unmounts.
- `src/app/settings/page.tsx:68`, `src/app/join/page.tsx:54`, `src/app/sms-confirm/page.tsx:66` — one-shot navigation timers not cancelled on unmount.
- `src/hooks/use-receipt-scan.ts:95-150` — `scanImage` can call `setProgress/setDraft` after unmount (no sequence token).
- `src/components/launch/golden-splash.tsx` — per-frame gradient/string allocations in the 120-particle loop (prior audit P1 perf item; visual-only).
- God files (`use-quick-add-state.ts` 868 LOC, `use-local-db.ts` 672, `data-backup-card.tsx`, `golden-splash.tsx` 701, six 665-LOC locale catalogs) — structural P2, out of scope for a minimal safe fix.
- Prior-audit deeper sync items (head-of-line queue blocking, client LWW timestamps, `draftCrud` 200-row window) are recorded in `docs/audits/budgetboss-surgical-audit-2026-11-08.md` and were not re-litigated here.

## 4. Tests Run

- `npx vitest run` on changed/related files: 5 files / 24 tests passed (new tests failed before the fixes: `pwa-register` reproduced the `TypeError`).
- `npm run typecheck` → exit 0.
- `npm run lint` → exit 0 (0 errors, 4 pre-existing warnings in untouched test files).
- `npm test` → 138 files / 789 tests passed (baseline before fixes: 137 files / 784 passed).

## 6. Remediation Status (2026-12-24, post-audit)

Plan: `docs/audits/budgetbitch-remediation-plan-2026-12-24.md`.

| Finding | Status | Commit |
|---|---|---|
| Dangling timers (LIFF, notice-host, join, sms-confirm, settings, OCR) | fixed | `a334f5d`, `02992e0` |
| Splash per-frame allocations + 784-LOC component | fixed — engine extracted (`src/lib/launch/splash-engine.ts`), constant fills | `7d30333` |
| `use-local-db.ts` 13 copy-paste list hooks | fixed — `useCollectionStore` + `runSharedDelete`; 806 → 596 LOC | `c0581bb` |
| Quick-add save payloads inside a 1,057-LOC hook | partially — builder extracted (`src/lib/quick-add/payload.ts`) | `9869925` |
| `vitest.config.ts` hardcoded `maxWorkers: 4` | fixed — scales to CPU/RAM (4 forks on 3.8 GB caused 38 phantom 5 s timeouts) | (this change) |
| God files: `data-backup-card.tsx` (603), `dashboard-shell.tsx` (547), 6 locale catalogs | open — size only, no correctness debt | — |
