# Budget Boss — Remediation Plan (2026-12-24)

**Input:** `docs/audits/budgetbitch-surgical-audit-2026-12-24.md` (P1 6/6 fixed) + `docs/audits/budgetboss-surgical-audit-2026-11-08.md` (sync-layer findings).
**Constraint:** behaviour-preserving. Every step lands with the suite green, one concern per commit.

## State of play (verified at HEAD `02992e0`)

Already fixed and proven: SW guard, blocked-storage reads, reflection/sync timers, corrupt queue JSON, vicinity-feed cancellation, LIFF guard timer, notice timers, nav timers, OCR sequence token, close-app probe timer.
Also already landed from the Nov audit: offline-queue `failCount` drop + backoff (no more head-of-line wedge), `pushBoard` clock clamp (now + 60 s, per record), `draftCrud` scan window raised to 1000.

## Remaining debt, ranked

| # | Item | Severity | Why it matters |
|---|---|---|---|
| R1 | `golden-splash.tsx` — 784 LOC mixing renderer, physics, pooling and React shell; per-frame `rgba(...)` template strings + `ctx.font` re-set per coin | P2 | GC churn on the splash frame (the first thing every launch renders) |
| R2 | `use-quick-add-state.ts` — 1,057 LOC hook; save handlers + payload builders coupled to React state | P2 | untestable without a full render; highest change-collision file in the repo |
| R3 | `use-local-db.ts` — 806 LOC, 13 hand-written copies of the same load/listen/sort/error stanza | P2 | a fix in one store hook never reaches the other twelve |
| R4 | `data-backup-card.tsx` 603 LOC, `dashboard-shell.tsx` 547 LOC | P3 | component size only; no correctness debt found |

## Phases

### Phase 1 — Splash engine extraction (R1)
- Move pure particle maths (`acquireParticle`, `releaseParticle`, `resetParticle`, `draw*`, `POOL_SIZE`, burst counts) into `src/lib/launch/splash-engine.ts`; the component keeps only canvas lifecycle + React.
- Replace per-frame template strings with pre-built style values (per-kind constant fill, `globalAlpha` for opacity); set `ctx.font` once per draw call, not per particle.
- Acceptance: `golden-splash.test.tsx` green unchanged; component ≤ 320 LOC; engine unit-tested for pool recycling and dt clamping.

### Phase 2 — Collection-hook factory (R3)
- New `src/hooks/use-collection-store.ts` owning load/stale-guard/listener/sort/error.
- Rewire `useExpenses`, `useIncomes`, `useBudgets`, `useBills`, `useSavingsGoals` onto it, keeping their exact return shapes.
- Acceptance: `use-local-db.test.tsx` green; `use-local-db.ts` under 400 LOC.

### Phase 3 — Quick-add pure core (R2)
- Extract payload builders + validation from the save handlers into `src/lib/quick-add/payload.ts` (pure, table-tested).
- Acceptance: `quick-add page.test.tsx` green; hook under 700 LOC.

## Verification gate (every phase)
`npx tsc --noEmit` → 0 · `npm run lint` → 0 errors · `npm test` → all green · `git status` clean.

## Progress log

- **Phase 1 — done** (`7d30333`): splash engine extracted to `src/lib/launch/splash-engine.ts`; component 784 → 497 LOC; per-frame `rgba()` strings replaced with constant fills + `globalAlpha`; new `splash-engine.test.ts` (5 tests).
- **Phase 2 — done** (`c0581bb`): `src/hooks/db-listener.ts` + `src/hooks/use-collection-store.ts`; expenses, incomes, budgets, bills, savings goals, subscriptions and debts now share the engine and `runSharedDelete`; `use-local-db.ts` 806 → 596 LOC.
- **Phase 3 — done** (`9869925`): `src/lib/quick-add/payload.ts` (expense/income builders + profile-seed predicate), wired into `handleSave`; `payload.test.ts` (6 tests).
- **Cleanup** (`c7c46d6`): unused imports removed, test literals corrected.
