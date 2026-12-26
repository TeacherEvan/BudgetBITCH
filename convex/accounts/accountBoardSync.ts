// convex/accounts/accountBoardSync.ts
import { v, ConvexError } from "convex/values";
import { query, mutation, action } from "../_generated/server";
import { api } from "../_generated/api";
import { getAuthUserId } from "@convex-dev/auth/server";
import {
  mergeRecords,
  stripUnauthorizedDeletes,
  StoredRecord,
  validateBoardPayload,
} from "../boardMerge";
import { MAX_MEMBERS } from "./types";
import {
  retrieveAccount,
  modifyAccountCredentials,
} from "@convex-dev/auth/server";

export const pushAccountBoard = mutation({
  args: {
    boardId: v.string(),
    data: v.any(),
    updatedAt: v.number(),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      return { success: false, reason: "Authentication required" };
    }
    const targetBoardId = args.boardId === "personal" ? `personal_${userId}` : args.boardId;
    let board = await ctx.db
      .query("accountBoards")
      .withIndex("by_boardId", (q) => q.eq("boardId", targetBoardId))
      .unique();
    if (!board) {
      if (args.boardId === "personal" || args.boardId === `personal_${userId}`) {
        const now = Date.now();
        const docId = await ctx.db.insert("accountBoards", {
          boardId: targetBoardId,
          accountId: "personal",
          ownerId: userId,
          members: [userId],
          umbrella: "family",
          name: "Personal Board",
          data: null,
          updatedAt: now,
          updatedBy: userId,
        });
        await ctx.db.insert("boardMembers", {
          boardId: targetBoardId,
          userId,
          role: "owner",
          joinedAt: now,
        });
        board = (await ctx.db.get(docId))!;
      } else {
        return { success: false, reason: "Board not found" };
      }
    }
    let isMember = (await ctx.db
      .query("boardMembers")
      .withIndex("by_user_and_board", (q) =>
        q.eq("userId", userId).eq("boardId", targetBoardId),
      )
      .first()) !== null;
    if (!isMember) {
      // Self-heal for personal board: if caller owns the board, restore ownership membership
      if ((args.boardId === "personal" || args.boardId === `personal_${userId}`) && board.ownerId === userId) {
        await ctx.db.insert("boardMembers", {
          boardId: targetBoardId,
          userId,
          role: "owner",
          joinedAt: Date.now(),
        });
        if (!board.members.includes(userId)) {
          await ctx.db.patch(board._id, {
            members: [...board.members, userId],
          });
        }
        isMember = true;
      } else {
        return { success: false, reason: "Not a member of this board" };
      }
    }

    if (args.data !== null && args.data !== undefined) {
      if (typeof args.data !== "object" || Array.isArray(args.data)) {
        return { success: false, reason: "Invalid payload: data must be an object" };
      }
    }
    const incomingRaw = (args.data ?? {}) as Record<string, StoredRecord>;
    for (const [key, rec] of Object.entries(incomingRaw)) {
      if (!rec || typeof rec !== "object" || rec.value === undefined || rec.updatedAt === undefined) {
        return {
          success: false,
          reason: `Invalid record for key ${key}: missing value or updatedAt`,
        };
      }
    }
    const invalid = validateBoardPayload(incomingRaw);
    if (invalid.length > 0) {
      return {
        success: false,
        reason: `Invalid payload: ${invalid.length} malformed key(s), e.g. ${invalid[0]}`,
      };
    }
    // 512 KB payload cap (Convex doc limit is 1 MB) — mirror pushBoard.
    const dataSize = new TextEncoder().encode(JSON.stringify(args.data ?? {})).length;
    if (dataSize > 512 * 1024) {
      return { success: false, reason: "Push payload exceeds 512 KB limit" };
    }
    // Clamp client clocks to now + 60s so a hostile future timestamp cannot
    // lock a key in LWW forever (per-record and board-level).
    const now = Date.now();
    const clockCeiling = now + 60_000;
    const effectiveUpdatedAt = Math.min(args.updatedAt, clockCeiling);
    const incoming: Record<string, StoredRecord> = {};
    for (const [key, rec] of Object.entries(incomingRaw)) {
      incoming[key] = {
        ...rec,
        updatedAt: Math.min(rec.updatedAt, clockCeiling),
      };
    }
    // Two-party delete consent (F1): only enforce on boards with >= 2 distinct
    // members. Personal and 1-member solo boards have no second party to approve,
    // so stripping tombstones there would break all solo deletes.
    const memberRows = await ctx.db
      .query("boardMembers")
      .withIndex("by_board", (q) => q.eq("boardId", targetBoardId))
      .take(MAX_MEMBERS + 42);
    const isSharedBoard = new Set(memberRows.map((r) => r.userId)).size >= 2;
    const existingData = board.data as Record<string, StoredRecord> | null;
    const { allowed, rejected } = isSharedBoard
      ? stripUnauthorizedDeletes(existingData, incoming)
      : { allowed: incoming, rejected: [] as string[] };
    const { merged, changed } = mergeRecords(existingData, allowed);
    const newUpdatedAt = changed
      ? Math.max(board.updatedAt, effectiveUpdatedAt + 1)
      : board.updatedAt;
    await ctx.db.patch(board._id, {
      data: merged,
      updatedAt: newUpdatedAt,
      updatedBy: userId,
    });
    return {
      success: true,
      applied: true,
      updatedAt: newUpdatedAt,
      rejectedDeletes: rejected,
    };
  },
});

export const getAccountBoard = query({
  args: { boardId: v.string() },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const targetBoardId = args.boardId === "personal" ? `personal_${userId}` : args.boardId;
    const board = await ctx.db
      .query("accountBoards")
      .withIndex("by_boardId", (q) => q.eq("boardId", targetBoardId))
      .unique();
    if (!board) return null;
    const isMember = (await ctx.db
      .query("boardMembers")
      .withIndex("by_user_and_board", (q) =>
        q.eq("userId", userId).eq("boardId", targetBoardId),
      )
      .first()) !== null;
    if (!isMember) return null;
    return board;
  },
});

export const changePassword = action({
  args: {
    oldPassword: v.string(),
    newPassword: v.string(),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Authentication required");

    const email = await ctx.runQuery(api.accounts.getCurrentUserEmail);
    if (!email) throw new ConvexError("User email not found");

    if (!args.newPassword || args.newPassword.length < 8) {
      throw new ConvexError("New password must be at least 8 characters");
    }

    const retrieved = await retrieveAccount(ctx, {
      provider: "password",
      account: { id: email, secret: args.oldPassword },
    });

    if (!retrieved) {
      throw new ConvexError("Incorrect old password");
    }

    await modifyAccountCredentials(ctx, {
      provider: "password",
      account: { id: email, secret: args.newPassword },
    });

    return { success: true };
  },
});