// convex/purge.ts
//
// HARD DELETE of a user's private profile + financial data on the server.
//
// Settings -> "Reset All Data" used to call only `snapshots.deleteAllUserSnapshots`,
// which wiped three tables (dailySnapshots, receipts, merchantAliases). Everything
// else the user owns survived on Convex:
//
//   - userProfiles       (shareCode, displayName, account/board membership lists)
//   - accounts           (owned account metadata + invite codes)
//   - accountBoards      (the FULL serialized financial board — expenses, incomes,
//                         bills, budgets — for every account the user owned)
//   - sharedBoards       (the couple board, same full serialized financial data)
//   - boardMembers       (membership rows)
//   - invites            (sent + received)
//   - pendingDeletes     (itemSnapshot holds copies of deleted financial rows)
//   - pushSubscriptions  (device endpoints)
//   - lineUsers          (LINE identity mapping)
//   - legalAgreements / cookieConsents  (consent audit trail — retained by design)
//
// So a "reset" left a full copy of the user's finances in the cloud, and any
// re-login or account switch could surface it again. `purgeMyAccountData`
// deletes all of it in one transaction.
//
// Retention exception: legalAgreements and cookieConsents are deliberately NOT
// deleted. They are the consent audit trail (who accepted which ToS/Privacy
// version, when) and exist precisely so the record survives a data reset.
//
// Ownership rules applied when a shared structure is involved:
//   - Account the user OWNS      -> the account, its board, its members and its
//                                   invites are destroyed for everyone (same
//                                   semantics as accounts.deleteAccount).
//   - Account the user JOINED    -> only the user's own membership is removed;
//                                   the other members keep their board.
//   - Couple board               -> deleted when the partner is no longer linked
//                                   to it, otherwise left for the partner (same
//                                   semantics as sharedBoards.unlink).

import { ConvexError, v } from "convex/values";
import { mutation, internalMutation, MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { getAuthUserId } from "@convex-dev/auth/server";
import { Id, Doc } from "./_generated/dataModel";
import { clearLineAccountLinks } from "./accounts/helpers";

export interface PurgeCounts {
  snapshots: number;
  receipts: number;
  merchantAliases: number;
  accounts: number;
  accountBoards: number;
  sharedBoards: number;
  boardMemberships: number;
  invites: number;
  pendingDeletes: number;
  pushSubscriptions: number;
  lineIdentities: number;
  profiles: number;
  boardShards: number;
  ledgerEntries: number;
}

// P1-C8: leave headroom before Convex's per-transaction write limits so a
// purge never dies mid-way. Continuations run in fresh transactions.
const WRITE_RESERVE_DOCS = 32;
const WRITE_RESERVE_BYTES = 256 * 1024;

interface PurgeState {
  exhausted: boolean;
}

async function outOfBudget(ctx: MutationCtx, state: PurgeState): Promise<boolean> {
  if (state.exhausted) return true;
  const metrics = await ctx.meta.getTransactionMetrics();
  if (
    metrics.documentsWritten.remaining <= WRITE_RESERVE_DOCS ||
    metrics.bytesWritten.remaining <= WRITE_RESERVE_BYTES
  ) {
    state.exhausted = true;
  }
  return state.exhausted;
}

function emptyCounts(): PurgeCounts {
  return {
    snapshots: 0,
    receipts: 0,
    merchantAliases: 0,
    accounts: 0,
    accountBoards: 0,
    sharedBoards: 0,
    boardMemberships: 0,
    invites: 0,
    pendingDeletes: 0,
    pushSubscriptions: 0,
    lineIdentities: 0,
    profiles: 0,
    boardShards: 0,
    ledgerEntries: 0,
  };
}

/** Delete every board-scoped row for a board the caller owns, in batches. */
async function destroyBoard(
  ctx: MutationCtx,
  boardId: string,
  ownerId: Id<"users">,
  counts: PurgeCounts,
  state: PurgeState,
  accountId?: string,
): Promise<void> {
  const resolvedAccountId =
    accountId ??
    (
      await ctx.db
        .query("accountBoards")
        .withIndex("by_boardId", (q) => q.eq("boardId", boardId))
        .unique()
    )?.accountId;

  // Batch delete boardMembers
  while (!(await outOfBudget(ctx, state))) {
    const batch = await ctx.db
      .query("boardMembers")
      .withIndex("by_board", (q) => q.eq("boardId", boardId))
      .take(250);
    for (const row of batch) {
      // F18: stop inside the batch, not only between 250-row batches.
      if (await outOfBudget(ctx, state)) break;
      if (row.userId !== ownerId) {
        // Detach the co-member's profile and LINE identity before deleting the
        // membership row so budget exhaustion cannot orphan co-member cleanup.
        const memberProfile = await ctx.db
          .query("userProfiles")
          .withIndex("by_user", (q) => q.eq("userId", row.userId))
          .unique();
        if (memberProfile?.joinedBoardIds?.includes(boardId)) {
          await ctx.db.patch(memberProfile._id, {
            joinedBoardIds: memberProfile.joinedBoardIds.filter(
              (id) => id !== boardId,
            ),
          });
        }
        if (resolvedAccountId && resolvedAccountId !== "personal") {
          await clearLineAccountLinks(ctx, row.userId, resolvedAccountId);
        }
      }
      await ctx.db.delete(row._id);
      counts.boardMemberships += 1;
    }
    if (batch.length < 250) break;
  }
  if (await outOfBudget(ctx, state)) return;

  // Batch delete invites
  while (!(await outOfBudget(ctx, state))) {
    const batch = await ctx.db
      .query("invites")
      .withIndex("by_board", (q) => q.eq("boardId", boardId))
      .take(250);
    for (const row of batch) {
      // F18: stop inside the batch, not only between 250-row batches.
      if (await outOfBudget(ctx, state)) break;
      await ctx.db.delete(row._id);
      counts.invites += 1;
    }
    if (batch.length < 250) break;
  }
  if (await outOfBudget(ctx, state)) return;

  // Batch delete pendingDeletes
  while (!(await outOfBudget(ctx, state))) {
    const batch = await ctx.db
      .query("pendingDeletes")
      .withIndex("by_board_status", (q) => q.eq("boardId", boardId))
      .take(250);
    for (const row of batch) {
      // F18: stop inside the batch, not only between 250-row batches.
      if (await outOfBudget(ctx, state)) break;
      await ctx.db.delete(row._id);
      counts.pendingDeletes += 1;
    }
    if (batch.length < 250) break;
  }
  if (await outOfBudget(ctx, state)) return;

  // Batch delete boardShards
  for (let shard = 0; shard < 16; shard++) {
    if (await outOfBudget(ctx, state)) return;
    const s = await ctx.db
      .query("boardShards")
      .withIndex("by_board_and_shard", (q) =>
        q.eq("boardId", boardId).eq("shardIndex", shard),
      )
      .unique();
    if (s) {
      await ctx.db.delete(s._id);
      counts.boardShards += 1;
    }
  }
  if (await outOfBudget(ctx, state)) return;

  // Batch delete ledgerEntries
  while (!(await outOfBudget(ctx, state))) {
    const batch = await ctx.db
      .query("ledgerEntries")
      .withIndex("by_board", (q) => q.eq("boardId", boardId))
      .take(250);
    for (const row of batch) {
      // F18: stop inside the batch, not only between 250-row batches.
      if (await outOfBudget(ctx, state)) break;
      await ctx.db.delete(row._id);
      counts.ledgerEntries += 1;
    }
    if (batch.length < 250) break;
  }
  if (await outOfBudget(ctx, state)) return;

  const board = await ctx.db
    .query("accountBoards")
    .withIndex("by_boardId", (q) => q.eq("boardId", boardId))
    .unique();
  if (board) {
    await ctx.db.delete(board._id);
    counts.accountBoards += 1;
  }
}

const BATCH_LIMIT = 500;

export async function executePurge(
  ctx: MutationCtx,
  userId: Id<"users">,
): Promise<{ success: boolean; counts: PurgeCounts; continuation?: boolean }> {
  const counts = emptyCounts();
  const state: PurgeState = { exhausted: false };
  let hasMore = false;

  // ---- 1. Per-user financial records (single bounded batch per invocation) -
  const snapBatch = await ctx.db
    .query("dailySnapshots")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(BATCH_LIMIT);
  for (const row of snapBatch) {
    await ctx.db.delete(row._id);
    counts.snapshots += 1;
  }
  if (snapBatch.length === BATCH_LIMIT) {
    hasMore = true;
  }

  const recBatch = await ctx.db
    .query("receipts")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(BATCH_LIMIT);
  for (const row of recBatch) {
    if (row.imageStorageId) {
      try {
        await ctx.storage.delete(row.imageStorageId);
      } catch {
        // Storage blob may already be removed or missing
      }
    }
    await ctx.db.delete(row._id);
    counts.receipts += 1;
  }
  if (recBatch.length === BATCH_LIMIT) {
    hasMore = true;
  }

  const aliasBatch = await ctx.db
    .query("merchantAliases")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(BATCH_LIMIT);
  for (const row of aliasBatch) {
    await ctx.db.delete(row._id);
    counts.merchantAliases += 1;
  }
  if (aliasBatch.length === BATCH_LIMIT) {
    hasMore = true;
  }

  // If any financial table hit BATCH_LIMIT, reschedule continuation and defer profile deletion
  if (hasMore) {
    await ctx.scheduler.runAfter(0, internal.purge.continuePurgeUserData, {
      userId,
    });
    return { success: true, counts, continuation: true };
  }

  // ---- 2. Owned accounts (board data destroyed for all members) ----------
  // Also destroy the user's personal board if one was created
  await destroyBoard(ctx, `personal_${userId}`, userId, counts, state);

  while (!(await outOfBudget(ctx, state))) {
    const ownedAccounts = await ctx.db
      .query("accounts")
      .withIndex("by_owner", (q) => q.eq("ownerId", userId))
      .take(100);
    for (const acc of ownedAccounts) {
      if (acc.boardId) {
        await destroyBoard(ctx, acc.boardId, userId, counts, state, acc.accountId);
        // Budget exhausted mid-board: keep the account row so a continuation
        // can still reach (and finish destroying) its board. Deleting it now
        // would orphan the remaining board rows forever.
        if (state.exhausted) break;
      }
      await ctx.db.delete(acc._id);
      counts.accounts += 1;
    }
    if (ownedAccounts.length < 100) break;
  }

  // ---- 3. Joined boards (leave; other members keep their data) -----------
  while (!(await outOfBudget(ctx, state))) {
    const batch: Doc<"boardMembers">[] = await ctx.db
      .query("boardMembers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(250);
    for (const row of batch) {
      // F18: stop inside the batch, not only between 250-row batches.
      if (await outOfBudget(ctx, state)) break;
      const board: Doc<"accountBoards"> | null = await ctx.db
        .query("accountBoards")
        .withIndex("by_boardId", (q) => q.eq("boardId", row.boardId))
        .unique();
      if (board) {
        if (board.ownerId === userId) {
          await destroyBoard(ctx, row.boardId, userId, counts, state, board.accountId);
          // Stop touching this batch once the transaction budget is spent.
          if (state.exhausted) break;
        } else {
          await ctx.db.patch(board._id, {
            members: board.members.filter((m: Id<"users">) => m !== userId),
          });
          await ctx.db.delete(row._id);
          counts.boardMemberships += 1;
        }
      } else {
        await ctx.db.delete(row._id);
        counts.boardMemberships += 1;
      }
    }
    if (batch.length < 250) break;
  }

  // ---- 4. Couple boards (either side) ------------------------------------
  const coupleBoardsA = await ctx.db
    .query("sharedBoards")
    .withIndex("by_memberA", (q) => q.eq("memberA", userId))
    .take(100);
  const coupleBoardsB = await ctx.db
    .query("sharedBoards")
    .withIndex("by_memberB", (q) => q.eq("memberB", userId))
    .take(100);
  const coupleBoards = [...coupleBoardsA, ...coupleBoardsB];
  for (const board of coupleBoards) {
    const partnerId =
      board.memberA === userId ? board.memberB : board.memberA;
    const partnerProfile = partnerId
      ? await ctx.db
          .query("userProfiles")
          .withIndex("by_user", (q) => q.eq("userId", partnerId))
          .unique()
      : null;
    const partnerStillLinked =
      partnerProfile?.linkedBoardId === board.boardId;

    // Batch delete pendingDeletes for this board
    while (!(await outOfBudget(ctx, state))) {
      const batch = await ctx.db
        .query("pendingDeletes")
        .withIndex("by_board_status", (q) => q.eq("boardId", board.boardId))
        .take(250);
      for (const row of batch) {
        // F18: stop inside the batch, not only between 250-row batches.
        if (await outOfBudget(ctx, state)) break;
        await ctx.db.delete(row._id);
        counts.pendingDeletes += 1;
      }
      if (batch.length < 250) break;
    }
    if (state.exhausted) break;

    if (!partnerStillLinked) {
      // Purge sharded ledger rows for orphaned couple board
      for (let shard = 0; shard < 16; shard++) {
        const s = await ctx.db
          .query("boardShards")
          .withIndex("by_board_and_shard", (q) =>
            q.eq("boardId", board.boardId).eq("shardIndex", shard),
          )
          .unique();
        if (s) {
          await ctx.db.delete(s._id);
          counts.boardShards += 1;
        }
      }

      while (!(await outOfBudget(ctx, state))) {
        const batch = await ctx.db
          .query("ledgerEntries")
          .withIndex("by_board", (q) => q.eq("boardId", board.boardId))
          .take(250);
        for (const row of batch) {
          // F18: stop inside the batch, not only between 250-row batches.
          if (await outOfBudget(ctx, state)) break;
          await ctx.db.delete(row._id);
          counts.ledgerEntries += 1;
        }
        if (batch.length < 250) break;
      }
      if (state.exhausted) break;

      await ctx.db.delete(board._id);
      counts.sharedBoards += 1;
    }
  }

  // ---- 5. Invites the user sent or received ------------------------------
  while (!(await outOfBudget(ctx, state))) {
    const batch = await ctx.db
      .query("invites")
      .withIndex("by_fromUser", (q) => q.eq("fromUserId", userId))
      .take(250);
    for (const row of batch) {
      // F18: stop inside the batch, not only between 250-row batches.
      if (await outOfBudget(ctx, state)) break;
      await ctx.db.delete(row._id);
      counts.invites += 1;
    }
    if (batch.length < 250) break;
  }
  for (const status of ["pending", "accepted", "declined", "expired"]) {
    while (!(await outOfBudget(ctx, state))) {
      const batch = await ctx.db
        .query("invites")
        .withIndex("by_toUser_status", (q) =>
          q.eq("toUserId", userId).eq("status", status),
        )
        .take(250);
      for (const row of batch) {
        // F18: stop inside the batch, not only between 250-row batches.
        if (await outOfBudget(ctx, state)) break;
        await ctx.db.delete(row._id);
        counts.invites += 1;
      }
      if (batch.length < 250) break;
    }
  }

  // ---- 6. Delete requests the user raised --------------------------------
  while (!(await outOfBudget(ctx, state))) {
    const batch = await ctx.db
      .query("pendingDeletes")
      .withIndex("by_requestedBy", (q) => q.eq("requestedBy", userId))
      .take(250);
    for (const row of batch) {
      // F18: stop inside the batch, not only between 250-row batches.
      if (await outOfBudget(ctx, state)) break;
      await ctx.db.delete(row._id);
      counts.pendingDeletes += 1;
    }
    if (batch.length < 250) break;
  }

  // ---- 7. Device + identity bindings -------------------------------------
  while (!(await outOfBudget(ctx, state))) {
    const batch = await ctx.db
      .query("pushSubscriptions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(250);
    for (const row of batch) {
      // F18: stop inside the batch, not only between 250-row batches.
      if (await outOfBudget(ctx, state)) break;
      await ctx.db.delete(row._id);
      counts.pushSubscriptions += 1;
    }
    if (batch.length < 250) break;
  }

  while (!(await outOfBudget(ctx, state))) {
    const batch = await ctx.db
      .query("lineUsers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(250);
    for (const row of batch) {
      // F18: stop inside the batch, not only between 250-row batches.
      if (await outOfBudget(ctx, state)) break;
      await ctx.db.delete(row._id);
      counts.lineIdentities += 1;
    }
    if (batch.length < 250) break;
  }

  // ---- 8. The private sharing profile itself -----------------------------
  // Deleted last: earlier steps read it to resolve boards. Dropping it also
  // retires the user's shareCode so nobody can link to the purged account.
  // If the write budget ran out in an earlier phase, defer the profile (and
  // everything after it) so a continuation can finish the purge.
  if (state.exhausted) {
    await ctx.scheduler.runAfter(0, internal.purge.continuePurgeUserData, { userId });
    return { success: true, counts, continuation: true };
  }
  while (!(await outOfBudget(ctx, state))) {
    const batch = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(250);
    for (const row of batch) {
      // F18: stop inside the batch, not only between 250-row batches.
      if (await outOfBudget(ctx, state)) break;
      await ctx.db.delete(row._id);
      counts.profiles += 1;
    }
    if (batch.length < 250) break;
  }

  if (state.exhausted) {
    await ctx.scheduler.runAfter(0, internal.purge.continuePurgeUserData, { userId });
    return { success: true, counts, continuation: true };
  }
  return { success: true, counts };
}

/**
 * Permanently deletes the authenticated user's private profile and ALL of their
 * financial data from Convex. Called by Settings -> Reset All Data.
 *
 * Idempotent: calling it twice on an already-purged account is a no-op that
 * still returns success with zero counts.
 */
export const purgeMyAccountData = mutation({
  args: {},
  handler: async (
    ctx,
  ): Promise<{ success: boolean; counts: PurgeCounts; continuation?: boolean }> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      throw new ConvexError("Authentication required");
    }
    return executePurge(ctx, userId);
  },
});

/**
 * Continuation mutation: continues purging user data in a fresh transaction
 * until hasMore is false, at which point userProfiles is deleted.
 */
export const continuePurgeUserData = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, args): Promise<{ success: boolean; counts: PurgeCounts; continuation?: boolean }> => {
    return executePurge(ctx, args.userId);
  },
});