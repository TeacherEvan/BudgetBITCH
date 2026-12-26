import { mutation, query, internalMutation, internalQuery, type MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { v, ConvexError, type Infer } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { assertUserCanAccessAccount } from "../accounts/helpers";

// F8: verify that an action caller owns or belongs to the requested account
// before making upstream API calls.
export const verifyAccountAccess = internalQuery({
  args: {
    userId: v.id("users"),
    accountId: v.string(),
  },
  handler: async (ctx, args) => {
    await assertUserCanAccessAccount(ctx, args.userId, args.accountId);
    return true;
  },
});

// Internal mutation to save receipt (called from action)
export const saveReceipt = internalMutation({
  args: {
    userId: v.id("users"),
    accountId: v.optional(v.string()),
    amount: v.number(),
    merchant: v.string(),
    category: v.string(),
    date: v.optional(v.string()),
    rawGeminiResponse: v.optional(v.string()),
    imageMimeType: v.string(),
    imageSizeBytes: v.number(),
    parsedAt: v.number(),
    geminiModel: v.string(),
    source: v.optional(v.string()), // "app" (default) | "line"
    clientDraftId: v.optional(v.string()),
    engine: v.optional(v.string()),
    confidence: v.optional(v.any()),
    evidence: v.optional(v.any()),
    ocrText: v.optional(v.string()),
    tax: v.optional(v.number()),
    currency: v.optional(v.string()),
    questionsAsked: v.optional(v.any()),
    status: v.optional(v.string()),
    lineItems: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const accountId = args.accountId?.trim() || undefined;
    if (accountId) {
      await assertUserCanAccessAccount(ctx, args.userId, accountId);
    }
    return await ctx.db.insert("receipts", { ...args, accountId });
  },
});

// Shared insert validator for the idempotent-save variants.
const receiptInsertValidator = v.object({
  userId: v.id("users"),
  accountId: v.optional(v.string()),
  amount: v.number(),
  merchant: v.string(),
  category: v.string(),
  date: v.optional(v.string()),
  rawGeminiResponse: v.optional(v.string()),
  imageMimeType: v.string(),
  imageSizeBytes: v.number(),
  parsedAt: v.number(),
  geminiModel: v.string(),
  source: v.optional(v.string()), // "app" (default) | "line"
  clientDraftId: v.optional(v.string()),
  engine: v.optional(v.string()),
  confidence: v.optional(v.any()),
  evidence: v.optional(v.any()),
  ocrText: v.optional(v.string()),
  tax: v.optional(v.number()),
  currency: v.optional(v.string()),
  questionsAsked: v.optional(v.any()),
  status: v.optional(v.string()),
  lineItems: v.optional(v.any()),
});

type ReceiptInsertArgs = Infer<typeof receiptInsertValidator>;

// P1-C9: insert-then-read claim returning BOTH the winning id and whether this
// call created it, atomically inside one mutation (no second query that can
// race or report a stale `draft._id !== draftId` comparison).
async function saveIdempotentImpl(
  ctx: MutationCtx,
  args: ReceiptInsertArgs,
): Promise<{ draftId: Doc<"receipts">["_id"]; alreadySynced: boolean }> {
  const clientDraftId = args.clientDraftId;
  if (!clientDraftId) {
    const draftId = await ctx.db.insert("receipts", args);
    return { draftId, alreadySynced: false };
  }

  const insertedId = await ctx.db.insert("receipts", args);
  const firstDraft = await ctx.db
    .query("receipts")
    .withIndex("by_user_and_clientDraftId", (q) =>
      q.eq("userId", args.userId).eq("clientDraftId", clientDraftId),
    )
    .order("asc")
    .first();

  if (!firstDraft || firstDraft._id === insertedId) {
    return { draftId: insertedId, alreadySynced: false };
  }

  // Lost the race: remove our insert and report the existing winner.
  await ctx.db.delete(insertedId);
  return { draftId: firstDraft._id, alreadySynced: true };
}

export const saveReceiptIdempotentWithStatus = internalMutation({
  args: receiptInsertValidator.fields,
  handler: async (ctx, args) => saveIdempotentImpl(ctx, args),
});

// Legacy Id-only variant retained for the W3-owned `convex/line.ts` caller,
// which still expects a bare Id. New callers (receipt ingest) must use
// `saveReceiptIdempotentWithStatus` so `alreadySynced` is reported correctly.
export const saveReceiptIdempotent = internalMutation({
  args: receiptInsertValidator.fields,
  handler: async (ctx, args) => (await saveIdempotentImpl(ctx, args)).draftId,
});

// Internal query: get receipt by clientDraftId for a specific user (for tenant-safe idempotency)
export const getReceiptByClientDraftId = internalQuery({
  args: { userId: v.id("users"), clientDraftId: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("receipts")
      .withIndex("by_user_and_clientDraftId", (q) =>
        q.eq("userId", args.userId).eq("clientDraftId", args.clientDraftId)
      )
      .first();
  },
});

// Internal query: verify a Convex user exists (app camera ingest path).
// The app flow sends "app:<userId>" instead of a LINE user ID, so there
// is no lineUsers mapping to resolve — we validate the user directly.
export const getUserForIngest = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId);
    return user ? { _id: user._id } : null;
  },
});

// Query: List receipts for user (paginated, newest first) - index-safe windowed pagination
export const listReceipts = query({
  args: {
    accountId: v.optional(v.string()),
    cursor: v.optional(v.string()), // ISO timestamp string for parsedAt
    limit: v.optional(v.number()), // Max 50
    source: v.optional(v.string()), // Optional filter: "app" | "line"
    status: v.optional(v.string()), // Optional filter: "draft" | "confirmed"
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { receipts: [], nextCursor: null, scanned: 0, truncated: false };

    const limit = Math.min(args.limit || 20, 50);

    // The external cursor is `${parsedAt}` (legacy) or `${parsedAt}:${_id}`.
    // The row id tie-break (F24) keeps receipts that share a parsedAt from
    // being skipped when the page boundary lands inside a same-millisecond
    // group: with the id we can seek with `lte` and resume right after it.
    let externalCursorTime: number | undefined;
    let cursorId: Id<"receipts"> | undefined;
    if (args.cursor) {
      const [timePart = "", idPart] = args.cursor.split(":");
      const trimmedTime = timePart.trim();
      if (trimmedTime !== "") {
        const parsed = Number(trimmedTime);
        if (Number.isFinite(parsed)) externalCursorTime = parsed;
      }
      if (idPart) {
        const normalized = ctx.db.normalizeId("receipts", idPart);
        if (normalized) cursorId = normalized;
      }
    }

    // Only treat the id as a resumable position when we can see the row it
    // points at (deleted rows fall back to the legacy strict-`lt` seek).
    let resumeAfterId: Id<"receipts"> | undefined;
    if (cursorId && externalCursorTime !== undefined) {
      const cursorDoc = await ctx.db.get(cursorId);
      if (
        cursorDoc &&
        cursorDoc.userId === userId &&
        cursorDoc.parsedAt === externalCursorTime
      ) {
        resumeAfterId = cursorId;
      }
    }

    const MAX_SCAN = 1000;
    const page = await ctx.db
      .query("receipts")
      .withIndex("by_user_parsedAt", (q) => {
        const scoped = q.eq("userId", userId);
        if (externalCursorTime === undefined) return scoped;
        return resumeAfterId !== undefined
          ? scoped.lte("parsedAt", externalCursorTime)
          : scoped.lt("parsedAt", externalCursorTime);
      })
      .order("desc")
      .take(MAX_SCAN);

    const results: Doc<"receipts">[] = [];
    const seenIds = new Set<string>();
    let scanned = 0;
    let matchedBeyondLimit = false;

    // Skip the already-returned prefix of the index scan (everything up to and
    // including the cursor row) when resuming from an id cursor.
    let skippingToCursor = resumeAfterId !== undefined;
    for (const receipt of page) {
      if (skippingToCursor) {
        scanned++;
        if (receipt._id === resumeAfterId) skippingToCursor = false;
        continue;
      }
      // P1-C1: dedupe by document id. `_creationTime` is NOT unique and using
      // it as the dedupe key silently dropped receipts parsed in the same ms.
      if (seenIds.has(receipt._id)) continue;
      seenIds.add(receipt._id);
      scanned++;

      if (args.accountId !== undefined && receipt.accountId !== args.accountId) continue;
      // Legacy rows without a `source` are app receipts.
      if (args.source !== undefined && (receipt.source ?? "app") !== args.source) continue;
      if (args.status !== undefined && (receipt.status ?? "draft") !== args.status) continue;

      if (results.length < limit) {
        results.push(receipt);
      } else {
        matchedBeyondLimit = true;
      }
    }

    const truncated = scanned >= MAX_SCAN;
    let nextCursor: string | null = null;
    if (matchedBeyondLimit && !truncated && results.length === limit) {
      const last = results[results.length - 1];
      nextCursor = `${last.parsedAt}:${last._id}`;
    }

    return { receipts: results, nextCursor, scanned, ...(truncated ? { truncated } : {}) };
  },
});

// Query: Get single receipt by ID (with auth check)
export const getReceipt = query({
  args: { receiptId: v.id("receipts") },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;

    const receipt = await ctx.db.get(args.receiptId);
    if (!receipt || receipt.userId !== userId) {
      return null;
    }
    return receipt;
  },
});

// Mutation: Delete receipt (with auth check)
export const deleteReceipt = mutation({
  args: { receiptId: v.id("receipts") },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      throw new ConvexError("Authentication required");
    }

    const receipt = await ctx.db.get(args.receiptId);
    if (!receipt || receipt.userId !== userId) {
      throw new ConvexError("Receipt not found or access denied");
    }

    if (receipt.imageStorageId) {
      try {
        await ctx.storage.delete(receipt.imageStorageId);
      } catch (err) {
        console.warn("Failed to delete receipt image storage:", err);
      }
    }

    await ctx.db.delete(args.receiptId);
    return { success: true };
  },
});