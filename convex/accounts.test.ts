/// <reference types="vite/client" />
/* eslint-disable @typescript-eslint/no-explicit-any */
import { convexTest } from "convex-test";
import { expect, test, beforeEach, describe } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

function seedUser(t: ReturnType<typeof convexTest>, label: string) {
  return t.run(async (ctx: any) =>
    ctx.db.insert("users", { email: `${label}@example.com` }),
  ) as Promise<any>;
}

let t: ReturnType<typeof convexTest>;
const asUser = (userId: any) => t.withIdentity({ subject: userId });

beforeEach(() => {
  t = convexTest(schema, modules);
});

async function makeProfile(
  userId: any,
  shareCode: string,
  extra: Record<string, any> = {},
) {
  return t.run(async (ctx: any) =>
    ctx.db.insert("userProfiles", { userId, shareCode, ...extra }),
  );
}

async function createAccount(
  ownerId: any,
  umbrella: string,
  name: string,
) {
  return asUser(ownerId).mutation(api.accounts.createAccount, {
    umbrella,
    name,
  }) as Promise<{ accountId: string; boardId: string; inviteCode: string }>;
}

describe("createAccount", () => {
  test("creates an owned account + board + owner membership", async () => {
    const aliceId = await seedUser(t, "alice");
    const res = await createAccount(aliceId, "business", "Acme Books");
    expect(res.accountId).toBeTruthy();
    expect(res.boardId).toBeTruthy();
    expect(res.inviteCode).toHaveLength(8);

    const listed = await asUser(aliceId).query(api.accounts.listMyAccounts, {});
    expect(listed).toHaveLength(1);
    expect(listed[0].name).toBe("Acme Books");
    expect(listed[0].umbrella).toBe("business");
    expect(listed[0].role).toBe("owner");
    expect(listed[0].memberCount).toBe(1);
    expect(listed[0].inviteCode).toBe(res.inviteCode);
  });

  test("enforces the 5-account cap", async () => {
    const aliceId = await seedUser(t, "alice");
    for (let i = 0; i < 5; i++) {
      await createAccount(aliceId, "family", `Acct ${i}`);
    }
    await expect(
      createAccount(aliceId, "family", "Sixth"),
    ).rejects.toThrow(/at most 5/);
  });

  test("generates a unique invite code per account", async () => {
    const aliceId = await seedUser(t, "alice");
    const a = await createAccount(aliceId, "family", "A");
    const b = await createAccount(aliceId, "family", "B");
    expect(a.inviteCode).not.toBe(b.inviteCode);
  });

  test("rejects invalid umbrella", async () => {
    const aliceId = await seedUser(t, "alice");
    await expect(
      asUser(aliceId).mutation(api.accounts.createAccount, {
        umbrella: "nope",
        name: "X",
      }),
    ).rejects.toThrow(/Invalid umbrella/);
  });

  test("rejects empty / over-long names", async () => {
    const aliceId = await seedUser(t, "alice");
    await expect(
      asUser(aliceId).mutation(api.accounts.createAccount, {
        umbrella: "family",
        name: "   ",
      }),
    ).rejects.toThrow(/1–40/);
    await expect(
      asUser(aliceId).mutation(api.accounts.createAccount, {
        umbrella: "family",
        name: "x".repeat(41),
      }),
    ).rejects.toThrow(/1–40/);
  });
});

describe("pushAccountBoard merge semantics", () => {
  test("incoming records merge by key instead of clobbering the whole board", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    const { accountId, boardId } = await createAccount(
      aliceId,
      "family",
      "Fam",
    );
    // Link Bob in via invite + accept.
    await makeProfile(bobId, "BOB12345");
    await asUser(aliceId).mutation(api.accounts.inviteByCode, {
      accountId,
      code: "BOB12345",
    });
    const invites = await asUser(bobId).query(api.accounts.listInvites, {});
    await asUser(bobId).mutation(api.accounts.acceptInvite, {
      inviteId: invites[0].inviteId,
    });

    const aliceData = {
      "expenses:e1": { value: { id: "e1", merchant: "Grab", amount: 120 }, updatedAt: 1000 },
    };
    await asUser(aliceId).mutation(api.accounts.pushAccountBoard, {
      boardId,
      data: aliceData,
      updatedAt: 1000,
    });
    const bobData = {
      "expenses:e2": { value: { id: "e2", merchant: "Netflix", amount: 429 }, updatedAt: 2000 },
    };
    await asUser(bobId).mutation(api.accounts.pushAccountBoard, {
      boardId,
      data: bobData,
      updatedAt: 2000,
    });

    const board = await asUser(aliceId).query(api.accounts.getAccountBoard, {
      boardId,
    });
    const data = (board as any).data as Record<string, any>;
    expect(Object.keys(data).sort()).toEqual(["expenses:e1", "expenses:e2"]);
    expect(data["expenses:e1"].value.merchant).toBe("Grab");
    expect(data["expenses:e2"].value.merchant).toBe("Netflix");
  });

  test("incoming record does not overwrite a newer same-key local record", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    const { accountId, boardId } = await createAccount(
      aliceId,
      "family",
      "Fam",
    );
    await makeProfile(bobId, "BOB12345");
    await asUser(aliceId).mutation(api.accounts.inviteByCode, {
      accountId,
      code: "BOB12345",
    });
    const invites = await asUser(bobId).query(api.accounts.listInvites, {});
    await asUser(bobId).mutation(api.accounts.acceptInvite, {
      inviteId: invites[0].inviteId,
    });

    await asUser(aliceId).mutation(api.accounts.pushAccountBoard, {
      boardId,
      data: { "expenses:e1": { value: { id: "e1", merchant: "Grab", amount: 999 }, updatedAt: 9000 } },
      updatedAt: 9000,
    });
    await asUser(bobId).mutation(api.accounts.pushAccountBoard, {
      boardId,
      data: { "expenses:e1": { value: { id: "e1", merchant: "Grab", amount: 100 }, updatedAt: 1000 } },
      updatedAt: 1000,
    });
    const board = await asUser(aliceId).query(api.accounts.getAccountBoard, {
      boardId,
    });
    expect(((board as any).data as any)["expenses:e1"].value.amount).toBe(999);
  });
});

describe("invites + membership", () => {
  test("inviteByCode enforces the 8-member cap", async () => {
    const aliceId = await seedUser(t, "alice");
    const { accountId } = await createAccount(aliceId, "friends", "Crew");
    // 7 invited members (owner + 7 = 8).
    const others: any[] = [];
    for (let i = 0; i < 7; i++) {
      const id = await seedUser(t, `p${i}`);
      others.push(id);
      await makeProfile(id, `P${i}XXXXX`.slice(0, 8));
      await asUser(aliceId).mutation(api.accounts.inviteByCode, {
        accountId,
        code: `P${i}XXXXX`.slice(0, 8),
      });
    }
    // 8th should be rejected.
    const extra = await seedUser(t, "extra");
    await makeProfile(extra, "EXTRA999");
    await expect(
      asUser(aliceId).mutation(api.accounts.inviteByCode, {
        accountId,
        code: "EXTRA999",
      }),
    ).rejects.toThrow(/at most 8/);
  });

  test("acceptInvite adds boardMembers + joinedBoardIds", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    const { accountId, boardId } = await createAccount(
      aliceId,
      "family",
      "Fam",
    );
    await makeProfile(bobId, "BOB12345");
    await asUser(aliceId).mutation(api.accounts.inviteByCode, {
      accountId,
      code: "BOB12345",
    });
    const invites = await asUser(bobId).query(api.accounts.listInvites, {});
    expect(invites).toHaveLength(1);
    await asUser(bobId).mutation(api.accounts.acceptInvite, {
      inviteId: invites[0].inviteId,
    });

    const listed = await asUser(bobId).query(api.accounts.listMyAccounts, {});
    expect(listed.find((a: any) => a.boardId === boardId)?.role).toBe("member");

    const board = await asUser(bobId).query(api.accounts.getAccountBoard, {
      boardId,
    });
    expect((board as any).members.length).toBe(2);
  });

  test("invite self / unknown code rejected", async () => {
    const aliceId = await seedUser(t, "alice");
    const { accountId } = await createAccount(aliceId, "family", "Fam");
    await makeProfile(aliceId, "ALICE123");
    await expect(
      asUser(aliceId).mutation(api.accounts.inviteByCode, {
        accountId,
        code: "ALICE123",
      }),
    ).rejects.toThrow(/yourself/);
    await expect(
      asUser(aliceId).mutation(api.accounts.inviteByCode, {
        accountId,
        code: "ZZZZZZZZ",
      }),
    ).rejects.toThrow(/not found/);
  });

  test("resolveInviteCode returns account name", async () => {
    const aliceId = await seedUser(t, "alice");
    const { inviteCode } = await createAccount(aliceId, "charity", "Good Cause");
    const res = await asUser(aliceId).query(api.accounts.resolveInviteCode, {
      code: inviteCode,
    });
    expect((res as any).exists).toBe(true);
    expect((res as any).name).toBe("Good Cause");
  });
});

describe("authz + deletion", () => {
  test("getAccountBoard returns null for non-member", async () => {
    const aliceId = await seedUser(t, "alice");
    const carolId = await seedUser(t, "carol");
    const { boardId } = await createAccount(aliceId, "family", "Fam");
    const res = await asUser(carolId).query(api.accounts.getAccountBoard, { boardId });
    expect(res).toBeNull();
  });

  test("non-owner cannot rename / invite / remove", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    const { accountId } = await createAccount(
      aliceId,
      "family",
      "Fam",
    );
    await makeProfile(bobId, "BOB12345");
    await asUser(aliceId).mutation(api.accounts.inviteByCode, {
      accountId,
      code: "BOB12345",
    });
    const invites = await asUser(bobId).query(api.accounts.listInvites, {});
    await asUser(bobId).mutation(api.accounts.acceptInvite, {
      inviteId: invites[0].inviteId,
    });

    await expect(
      asUser(bobId).mutation(api.accounts.renameAccount, {
        accountId,
        name: "Hacked",
      }),
    ).rejects.toThrow(/owner can rename/);
    await expect(
      asUser(bobId).mutation(api.accounts.deleteAccount, { accountId }),
    ).rejects.toThrow(/owner can delete/);
    await expect(
      asUser(bobId).mutation(api.accounts.removeMember, {
        accountId,
        userId: aliceId,
      }),
    ).rejects.toThrow(/owner can remove/);
  });

  test("owner cannot be removed or leave", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    const { accountId, boardId } = await createAccount(
      aliceId,
      "family",
      "Fam",
    );
    await makeProfile(bobId, "BOB12345");
    await asUser(aliceId).mutation(api.accounts.inviteByCode, {
      accountId,
      code: "BOB12345",
    });
    const invites = await asUser(bobId).query(api.accounts.listInvites, {});
    await asUser(bobId).mutation(api.accounts.acceptInvite, {
      inviteId: invites[0].inviteId,
    });

    await expect(
      asUser(aliceId).mutation(api.accounts.removeMember, {
        accountId,
        userId: aliceId,
      }),
    ).rejects.toThrow(/cannot be removed/);
    await expect(
      asUser(aliceId).mutation(api.accounts.leaveAccount, { accountId }),
    ).rejects.toThrow(/cannot leave/);
    void boardId;
  });

  test("deleteAccount cleans orphan board + members + invites", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    const { accountId, boardId } = await createAccount(
      aliceId,
      "family",
      "Fam",
    );
    await makeProfile(bobId, "BOB12345");
    await asUser(aliceId).mutation(api.accounts.inviteByCode, {
      accountId,
      code: "BOB12345",
    });
    const invites = await asUser(bobId).query(api.accounts.listInvites, {});
    await asUser(bobId).mutation(api.accounts.acceptInvite, {
      inviteId: invites[0].inviteId,
    });

    await asUser(aliceId).mutation(api.accounts.deleteAccount, { accountId });

    // After deletion the board is gone and bob is no longer a member, so
    // getAccountBoard resolves to null (it never throws on missing boards).
    const orphanBoard = await asUser(bobId).query(
      api.accounts.getAccountBoard,
      { boardId },
    );
    expect(orphanBoard).toBeNull();
    const listed = await asUser(aliceId).query(api.accounts.listMyAccounts, {});
    expect(listed.find((a: any) => a.boardId === boardId)).toBeUndefined();
  });

  test("listMyAccounts surfaces legacy couple board as 'couple' umbrella", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    await makeProfile(aliceId, "ALICE123");
    await makeProfile(bobId, "BOB12345");
    // Wire a legacy couple board manually (mimics useSharedBoard.linkByCode).
    const boardId = "legacy-couple-1";
    await t.run(async (ctx: any) => {
      await ctx.db.insert("sharedBoards", {
        boardId,
        memberA: aliceId,
        memberB: bobId,
        data: null,
        updatedAt: Date.now(),
        updatedBy: aliceId,
      });
      await ctx.db.patch(
        (await ctx.db.query("userProfiles").withIndex("by_user", (q: any) => q.eq("userId", aliceId)).unique())._id,
        { linkedBoardId: boardId },
      );
    });
    const listed = await asUser(aliceId).query(api.accounts.listMyAccounts, {});
    const couple = listed.find((a: any) => a.umbrella === "couple");
    expect(couple).toBeTruthy();
    expect(couple!.boardId).toBe(boardId);
  });

  test("listMyAccounts resolves display names for a member shared across owned accounts (hoisted cache)", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    await makeProfile(aliceId, "ALICE123", { displayName: "alice" });
    await makeProfile(bobId, "BOB12345", { displayName: "bob" });
    // Alice owns two accounts; Bob is a boardMember on both. The hoisted
    // profile lookup must resolve Bob's display name once and surface it
    // on both account summaries.
    for (const [accountId, boardId] of [["acc-a", "board-a"], ["acc-b", "board-b"]] as const) {
      await t.run(async (ctx: any) => {
        await ctx.db.insert("accounts", {
          accountId,
          ownerId: aliceId,
          umbrella: "family",
          name: accountId,
          inviteCode: `CODE-${accountId}`,
          createdAt: Date.now(),
          boardId,
        });
        await ctx.db.insert("accountBoards", {
          boardId,
          accountId,
          ownerId: aliceId,
          members: [aliceId, bobId],
          umbrella: "family",
          name: accountId,
          data: null,
          updatedAt: Date.now(),
          updatedBy: aliceId,
        });
        for (const [uid, role] of [[aliceId, "owner"], [bobId, "member"]] as const) {
          await ctx.db.insert("boardMembers", {
            boardId,
            userId: uid,
            role,
            joinedAt: Date.now(),
          });
        }
      });
    }
    // Include both accounts on Alice's profile.
    await t.run(async (ctx: any) => {
      const mp = await ctx.db
        .query("userProfiles")
        .withIndex("by_user", (q: any) => q.eq("userId", aliceId))
        .unique();
      await ctx.db.patch(mp._id, { accountIds: ["acc-a", "acc-b"] });
    });
    const listed = await asUser(aliceId).query(api.accounts.listMyAccounts, {});
    const a = listed.find((x: any) => x.accountId === "acc-a");
    const b = listed.find((x: any) => x.accountId === "acc-b");
    expect(a?.memberDisplayNames?.[bobId]).toBe("bob");
    expect(b?.memberDisplayNames?.[bobId]).toBe("bob");
  });

  test("resolveShareCode fails closed on duplicate share codes (no Server Error)", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    const carolId = await seedUser(t, "carol");
    // Two different users share the same code (wild duplicates).
    await makeProfile(bobId, "SHARED01");
    await makeProfile(carolId, "SHARED01");
    await expect(
      asUser(aliceId).query(api.sharedBoards.resolveShareCode, { code: "SHARED01" }),
    ).rejects.toThrow(/ambiguous/);
    // inviteByCode surfaces the same failure instead of an opaque error.
    const { accountId: accId } = await createAccount(aliceId, "family", "Fam");
    await expect(
      asUser(aliceId).mutation(api.accounts.inviteByCode, {
        accountId: accId,
        code: "SHARED01",
      }),
    ).rejects.toThrow(/ambiguous/);
  });
});

describe("invite token (QR / link)", () => {
  test("owner creates a token, joiner redeems it and becomes a member", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    const { accountId, boardId } = await createAccount(aliceId, "family", "Our Family");

    const { token } = await asUser(aliceId).mutation(api.accounts.createInviteToken, {
      accountId,
    });
    expect(token).toBeTruthy();

    const res = await asUser(bobId).mutation(api.accounts.redeemInviteToken, { token });
    expect(res.accountId).toBe(accountId);
    expect(res.boardId).toBe(boardId);
    expect(res.alreadyMember).toBe(false);

    // Bob now sees the account as a joined member.
    const bobListed = await asUser(bobId).query(api.accounts.listMyAccounts, {});
    const joined = bobListed.find((a: any) => a.accountId === accountId);
    expect(joined).toBeTruthy();
    expect(joined!.role).toBe("member");
    expect(joined!.memberCount).toBe(2);
  });

  test("redeeming an unknown token throws", async () => {
    const bobId = await seedUser(t, "bob");
    await expect(
      asUser(bobId).mutation(api.accounts.redeemInviteToken, { token: "nope" }),
    ).rejects.toThrow(/invalid or expired/);
  });

  test("redeem is idempotent for the same user", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    const { accountId } = await createAccount(aliceId, "friends", "Crew");
    const { token } = await asUser(aliceId).mutation(api.accounts.createInviteToken, {
      accountId,
    });
    await asUser(bobId).mutation(api.accounts.redeemInviteToken, { token });
    const again = await asUser(bobId).mutation(api.accounts.redeemInviteToken, { token });
    expect(again.alreadyMember).toBe(true);
  });

  test("token generation respects the member cap", async () => {
    const aliceId = await seedUser(t, "alice");
    const { accountId } = await createAccount(aliceId, "school", "Class");
    // Fill the board to the cap with members directly.
    const others: any[] = [];
    for (let i = 0; i < 7; i++) others.push(await seedUser(t, `s${i}`));
    await t.run(async (ctx: any) => {
      const acc = await ctx.db
        .query("accounts")
        .withIndex("by_accountId", (q: any) => q.eq("accountId", accountId))
        .unique();
      for (const u of others) {
        await ctx.db.insert("boardMembers", {
          boardId: acc.boardId,
          userId: u,
          role: "member",
          joinedAt: Date.now(),
        });
      }
    });
    await expect(
      asUser(aliceId).mutation(api.accounts.createInviteToken, { accountId }),
    ).rejects.toThrow(/at most 8/);
  });

  test("redeemInviteToken keeps accountBoards.members in sync with boardMembers", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    const { accountId, boardId } = await createAccount(
      aliceId,
      "family",
      "Our Family",
    );

    const { token } = await asUser(aliceId).mutation(
      api.accounts.createInviteToken,
      { accountId },
    );
    await asUser(bobId).mutation(api.accounts.redeemInviteToken, { token });

    // boardMembers is the source of truth.
    const memberRows = await t.run(async (ctx: any) =>
      ctx.db
        .query("boardMembers")
        .withIndex("by_board", (q: any) => q.eq("boardId", boardId))
        .collect(),
    );
    expect(memberRows.length).toBe(2);

    // The redundant members array must not drift (review finding F2).
    const board = await asUser(bobId).query(api.accounts.getAccountBoard, {
      boardId,
    });
    expect((board as any).members.length).toBe(2);
    expect((board as any).members).toContain(bobId);
  });

  test("listMyAccounts returns inviteCode for joined members (F1 fix)", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    const { accountId, inviteCode } = await createAccount(aliceId, "friends", "Squad");
    await makeProfile(bobId, "BOBSHARE");

    await asUser(aliceId).mutation(api.accounts.inviteByCode, {
      accountId,
      code: "BOBSHARE",
    });
    const invites = await asUser(bobId).query(api.accounts.listInvites, {});
    await asUser(bobId).mutation(api.accounts.acceptInvite, {
      inviteId: invites[0].inviteId,
    });

    const bobAccounts = await asUser(bobId).query(api.accounts.listMyAccounts, {});
    const joined = bobAccounts.find((a: any) => a.accountId === accountId);
    expect(joined).toBeTruthy();
    expect(joined!.inviteCode).toBe(inviteCode);
  });

  test("mutations throw ConvexError for unauthorized operations (F4 fix)", async () => {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    const { accountId, boardId } = await createAccount(aliceId, "family", "Fam");

    await expect(
      asUser(bobId).mutation(api.accounts.renameAccount, { accountId, name: "New Name" }),
    ).rejects.toThrow("Only the owner can rename");

    await expect(
      asUser(bobId).mutation(api.accounts.deleteAccount, { accountId }),
    ).rejects.toThrow("Only the owner can delete");

    // Regression test for purchaseNotes bounded indexed check: non-member rejected
    await expect(
      asUser(bobId).mutation(api.accounts.setPurchaseNote, {
        boardId,
        expenseId: "exp_1",
        note: "Hacked note",
      }),
    ).rejects.toThrow("Not a member of this board");

    const notes = await asUser(bobId).query(api.accounts.getPurchaseNotes, {
      boardId,
    });
    expect(notes).toBeNull();
  });

  test("purchaseNotes CRUD correctly stores and returns map keyed by expenseId", async () => {
    const aliceId = await seedUser(t, "alice");
    const { boardId } = await createAccount(aliceId, "family", "Fam");

    // Set first note
    await asUser(aliceId).mutation(api.accounts.setPurchaseNote, {
      boardId,
      expenseId: "exp_1",
      note: "Groceries receipt note",
    });

    // Set second note on another expense
    await asUser(aliceId).mutation(api.accounts.setPurchaseNote, {
      boardId,
      expenseId: "exp_2",
      note: "Dinner with friends",
    });

    // Query notes as member
    const notes = await asUser(aliceId).query(api.accounts.getPurchaseNotes, { boardId });
    expect(notes).toBeDefined();
    expect(notes!["exp_1"]).toMatchObject({
      note: "Groceries receipt note",
      updatedBy: aliceId,
    });
    expect(notes!["exp_2"]).toMatchObject({
      note: "Dinner with friends",
      updatedBy: aliceId,
    });
    expect(notes!["exp_1"].updatedAt).toBeGreaterThan(0);

    // Delete one note
    await asUser(aliceId).mutation(api.accounts.deletePurchaseNote, {
      boardId,
      expenseId: "exp_1",
    });

    const notesAfterDelete = await asUser(aliceId).query(api.accounts.getPurchaseNotes, { boardId });
    expect(notesAfterDelete!["exp_1"]).toBeUndefined();
    expect(notesAfterDelete!["exp_2"]).toBeDefined();
    expect(notesAfterDelete!["exp_2"].note).toBe("Dinner with friends");
  });
});

describe("pushAccountBoard consent + clock guards (F1/F7)", () => {
  async function familyWithBob() {
    const aliceId = await seedUser(t, "alice");
    const bobId = await seedUser(t, "bob");
    const { accountId, boardId } = await createAccount(aliceId, "family", "Fam");
    await makeProfile(bobId, "BOB12345");
    await asUser(aliceId).mutation(api.accounts.inviteByCode, {
      accountId,
      code: "BOB12345",
    });
    const invites = await asUser(bobId).query(api.accounts.listInvites, {});
    await asUser(bobId).mutation(api.accounts.acceptInvite, {
      inviteId: invites[0].inviteId,
    });
    return { aliceId, bobId, boardId };
  }

  test("refuses a client-authored tombstone over a live record and keeps it alive", async () => {
    const { aliceId, bobId, boardId } = await familyWithBob();
    await asUser(aliceId).mutation(api.accounts.pushAccountBoard, {
      boardId,
      data: { "expenses:e1": { value: { id: "e1", amount: 120 }, updatedAt: 1000 } },
      updatedAt: 1000,
    });
    const now = Date.now();
    const res = (await asUser(bobId).mutation(api.accounts.pushAccountBoard, {
      boardId,
      data: { "expenses:e1": { value: null, updatedAt: now, deleted: true } },
      updatedAt: now,
    })) as any;
    expect(res.success).toBe(true);
    expect(res.rejectedDeletes).toEqual(["expenses:e1"]);

    const board = (await asUser(aliceId).query(api.accounts.getAccountBoard, { boardId })) as any;
    expect(board.data["expenses:e1"].deleted).not.toBe(true);
    expect(board.data["expenses:e1"].value.amount).toBe(120);
  });

  test("clamps future-dated records and the board clock to now + 60s", async () => {
    const { aliceId, boardId } = await familyWithBob();
    const before = Date.now();
    const farFuture = before + 10 * 365 * 24 * 60 * 60 * 1000;
    await asUser(aliceId).mutation(api.accounts.pushAccountBoard, {
      boardId,
      data: { "expenses:e1": { value: { id: "e1", amount: 10 }, updatedAt: farFuture } },
      updatedAt: farFuture,
    });
    const after = Date.now();
    const board = (await asUser(aliceId).query(api.accounts.getAccountBoard, { boardId })) as any;
    expect(board.data["expenses:e1"].updatedAt).toBeLessThanOrEqual(after + 60_000);
    expect(board.data["expenses:e1"].updatedAt).toBeGreaterThanOrEqual(before + 59_000);
    expect(board.updatedAt).toBeLessThanOrEqual(after + 61_000);
  });

  test("rejects payloads above the 512 KB cap", async () => {
    const { aliceId, boardId } = await familyWithBob();
    const big = "x".repeat(600 * 1024);
    const res = (await asUser(aliceId).mutation(api.accounts.pushAccountBoard, {
      boardId,
      data: { "expenses:e1": { value: { id: "e1", note: big }, updatedAt: 1000 } },
      updatedAt: 1000,
    })) as any;
    expect(res.success).toBe(false);
    expect(res.reason).toMatch(/512 KB/);
  });

  test("allows deletes on the personal board (1 distinct member)", async () => {
    const aliceId = await seedUser(t, "alice");
    await asUser(aliceId).mutation(api.accounts.pushAccountBoard, {
      boardId: "personal",
      data: { "expenses:p1": { value: { id: "p1", amount: 50 }, updatedAt: 1000 } },
      updatedAt: 1000,
    });
    const now = Date.now();
    const res = (await asUser(aliceId).mutation(api.accounts.pushAccountBoard, {
      boardId: "personal",
      data: { "expenses:p1": { value: null, updatedAt: now, deleted: true } },
      updatedAt: now,
    })) as any;
    expect(res.success).toBe(true);
    expect(res.rejectedDeletes).toEqual([]);

    const board = (await asUser(aliceId).query(api.accounts.getAccountBoard, {
      boardId: "personal",
    })) as any;
    expect(board.data["expenses:p1"].deleted).toBe(true);
    expect(board.data["expenses:p1"].value).toBeNull();
  });

  test("allows deletes on a solo 1-member custom account board", async () => {
    const aliceId = await seedUser(t, "alice");
    const { boardId } = await createAccount(aliceId, "family", "Solo Fam");
    await asUser(aliceId).mutation(api.accounts.pushAccountBoard, {
      boardId,
      data: { "expenses:s1": { value: { id: "s1", amount: 80 }, updatedAt: 1000 } },
      updatedAt: 1000,
    });
    const now = Date.now();
    const res = (await asUser(aliceId).mutation(api.accounts.pushAccountBoard, {
      boardId,
      data: { "expenses:s1": { value: null, updatedAt: now, deleted: true } },
      updatedAt: now,
    })) as any;
    expect(res.success).toBe(true);
    expect(res.rejectedDeletes).toEqual([]);

    const board = (await asUser(aliceId).query(api.accounts.getAccountBoard, { boardId })) as any;
    expect(board.data["expenses:s1"].deleted).toBe(true);
    expect(board.data["expenses:s1"].value).toBeNull();
  });

  test("refuses { value: null } without deleted: true on a 2-member board", async () => {
    const { aliceId, bobId, boardId } = await familyWithBob();
    await asUser(aliceId).mutation(api.accounts.pushAccountBoard, {
      boardId,
      data: { "expenses:e1": { value: { id: "e1", amount: 120 }, updatedAt: 1000 } },
      updatedAt: 1000,
    });
    const now = Date.now();
    const res = (await asUser(bobId).mutation(api.accounts.pushAccountBoard, {
      boardId,
      data: { "expenses:e1": { value: null, updatedAt: now } },
      updatedAt: now,
    })) as any;
    expect(res.success).toBe(true);
    expect(res.rejectedDeletes).toEqual(["expenses:e1"]);

    const board = (await asUser(aliceId).query(api.accounts.getAccountBoard, { boardId })) as any;
    expect(board.data["expenses:e1"].value.amount).toBe(120);
  });

  test("rejects records missing value (value === undefined)", async () => {
    const { aliceId, boardId } = await familyWithBob();
    const res = (await asUser(aliceId).mutation(api.accounts.pushAccountBoard, {
      boardId,
      data: { "expenses:e1": { updatedAt: 1000 } },
      updatedAt: 1000,
    })) as any;
    expect(res.success).toBe(false);
    expect(res.reason).toMatch(/missing value or updatedAt/);
  });
});
