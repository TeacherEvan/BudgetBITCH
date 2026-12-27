// convex/boardMerge.ts
// Shared per-key Last-Write-Wins merge used by BOTH the legacy couple
// sharedBoards and the new multi-member accountBoards. Extracted so the two
// engines can't drift apart.

export interface StoredRecord {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  value: any;
  updatedAt: number;
  deleted?: boolean;
}

/** Stores whose keys `store:itemId` are allowed on the wire. */
export const VALID_BOARD_STORES = [
  "expenses",
  "incomes",
  "budgets",
  "bills",
  "savingsGoals",
  "netWorthSnapshots",
  "debts",
  "criticalExpenseCommitments",
] as const;

/**
 * Validate an incoming board-map payload. Rejects unknown key prefixes,
 * malformed `store:itemId` shapes, and non-finite/negative timestamps
 * (Infinity/NaN poison comparisons and never evict). Returns the list of
 * invalid entries; an empty list means the payload is clean.
 */
export const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

/** Stable serialization so object values can be compared by content. */
function canonicalValue(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonicalValue(obj[k])}`).join(",")}}`;
}

/** True when a record acts as a deletion/tombstone on the wire. */
function isDeletionRecord(rec: StoredRecord | undefined | null): boolean {
  return rec?.deleted === true || rec?.value === null || rec?.value === undefined;
}

export function validateBoardPayload(
  incoming: Record<string, StoredRecord>,
): string[] {
  const invalid: string[] = [];
  for (const [key, rec] of Object.entries(incoming)) {
    const colon = key.indexOf(":");
    if (colon <= 0 || colon === key.length - 1) {
      invalid.push(key);
      continue;
    }
    const store = key.slice(0, colon);
    if (!(VALID_BOARD_STORES as readonly string[]).includes(store)) {
      invalid.push(key);
      continue;
    }
    if (!rec || typeof rec !== "object" || rec.value === undefined) {
      invalid.push(key);
      continue;
    }
    const ts = rec.updatedAt;
    // Future timestamps are clamped by `mergeRecords` (and by the push
    // mutations) rather than rejected here: callers legitimately submit a
    // slightly-ahead clock and clamping preserves the record.
    if (typeof ts !== "number" || !Number.isFinite(ts) || ts < 0) {
      invalid.push(key);
    }
  }
  return invalid;
}

/**
 * Tombstones (`deleted: true`) are retained for 30 days so offline devices can
 * observe deletions before the tombstone is garbage-collected from the board map.
 */
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Stores whose item deletes are governed by two-party consent (see
 * `convex/pendingDeletes.ts`). A client push may never flip one of these keys
 * from live to deleted on its own — only `approveItemDelete` (the OTHER board
 * member) applies that tombstone server-side. The UI delete guard is advisory;
 * this list is what the push mutations enforce.
 */
export const CONSENT_GOVERNED_STORES = [
  "expenses",
  "incomes",
  "bills",
  "savingsGoals",
  "debts",
  "criticalExpenseCommitments",
] as const;

/**
 * Remove client-authored tombstones that the consent model forbids.
 *
 * A `deleted: true` record is allowed through when:
 *  - its store is not consent-governed (budgets, netWorthSnapshots), OR
 *  - the server already holds a tombstone for that key (idempotent echo of an
 *    approved delete, or a re-push of the state the client pulled), OR
 *  - the server has never seen that key (a record created and deleted while
 *    offline before its first sync — there is nothing on the server to
 *    destroy, and rejecting it would brick every subsequent push).
 *
 * Everything else is a unilateral delete of live shared data: it is stripped
 * and reported, so the rest of the payload still syncs instead of the whole
 * push failing (or the client queue retrying forever).
 */
export function stripUnauthorizedDeletes(
  existing: Record<string, StoredRecord> | null,
  incoming: Record<string, StoredRecord>,
): { allowed: Record<string, StoredRecord>; rejected: string[] } {
  const allowed: Record<string, StoredRecord> = {};
  const rejected: string[] = [];
  for (const [key, rec] of Object.entries(incoming)) {
    if (!isDeletionRecord(rec)) {
      allowed[key] = rec;
      continue;
    }
    const colon = key.indexOf(":");
    const store = colon > 0 ? key.slice(0, colon) : "";
    if (!(CONSENT_GOVERNED_STORES as readonly string[]).includes(store)) {
      allowed[key] = rec;
      continue;
    }
    const prev = existing?.[key];
    if (!prev || isDeletionRecord(prev)) {
      allowed[key] = rec;
      continue;
    }
    rejected.push(key);
  }
  return { allowed, rejected };
}

/**
 * Merge an incoming set of keyed records into the existing board map.
 * Per key, the incoming record wins only when its updatedAt is strictly newer
 * than the stored one; otherwise the stored record is kept. This gives true
 * 2-way sync — every member's edits survive rather than last-push-wins.
 * Expired tombstones (> 30 days old) are evicted during merge to prevent
 * unbounded document growth toward Convex's 1MB document limit.
 */
export function mergeRecords(
  existing: Record<string, StoredRecord> | null,
  incoming: Record<string, StoredRecord>,
  now: number = Date.now(),
): { merged: Record<string, StoredRecord>; changed: boolean } {
  // Reject non-finite/negative timestamps here: Infinity/NaN poison LWW
  // comparisons and tombstone eviction and must never enter the board map.
  // Key-shape/unknown-prefix strictness is enforced at the push mutations
  // (pushBoard/pushAccountBoard) — internal callers use meta keys like
  // `__purchaseNotes__` that are deliberately not `store:itemId`.
  const cleanIncoming: Record<string, StoredRecord> = {};
  for (const [k, v] of Object.entries(incoming)) {
    const ts = v?.updatedAt;
    if (
      typeof ts === "number" &&
      Number.isFinite(ts) &&
      ts >= 0
    ) {
      // Expired tombstones are dropped before merge: a client whose localWrites
      // map still carries an old delete stamp would otherwise re-add the
      // tombstone on every push and thrash the board clock.
      if ((v.deleted === true || v.value === null) && ts > 0 && now - ts > TOMBSTONE_TTL_MS) continue;
      // P2-C2: clamp beyond now + 5 minutes so a hostile future key cannot
      // lock LWW comparisons forever.
      cleanIncoming[k] = ts > now + MAX_FUTURE_SKEW_MS
        ? { ...v, updatedAt: now + MAX_FUTURE_SKEW_MS }
        : v;
    }
  }

  const base: Record<string, StoredRecord> = { ...(existing ?? {}) };
  let changed = false;
  for (const [key, rec] of Object.entries(cleanIncoming)) {
    const prev = base[key];
    // Incoming wins when newer; ties keep the incoming value (deterministic).
    if (!prev || rec.updatedAt >= prev.updatedAt) {
      if (
        prev &&
        prev.updatedAt === rec.updatedAt &&
        canonicalValue(prev.value) === canonicalValue(rec.value) &&
        Boolean(prev.deleted) === Boolean(rec.deleted)
      ) {
        continue; // identical — no change
      }
      base[key] = rec;
      changed = true;
    }
  }

  // Evict tombstones older than TOMBSTONE_TTL_MS (30 days)
  for (const [key, rec] of Object.entries(base)) {
    if (
      (rec.deleted === true || rec.value === null) &&
      rec.updatedAt > 0 &&
      now - rec.updatedAt > TOMBSTONE_TTL_MS
    ) {
      delete base[key];
      changed = true;
    }
  }

  return { merged: base, changed };
}
