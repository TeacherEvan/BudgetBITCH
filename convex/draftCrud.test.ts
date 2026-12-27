// convex/receipts/draftCrud.test.ts
/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test, beforeEach } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

let t: ReturnType<typeof convexTest>;

function seedUser(t: ReturnType<typeof convexTest>, label: string) {
  return t.run(async (ctx: any) =>
    ctx.db.insert("users", { email: `${label}@example.com` }),
  ) as Promise<any>;
}

function insertReceipt(t: ReturnType<typeof convexTest>, args: any) {
  return t.run(async (ctx: any) => ctx.db.insert("receipts", args));
}

const asUser = (userId: any) => t.withIdentity({ subject: userId });

describe("listReceipts - index-safe windowed pagination", () => {
  beforeEach(() => {
    t = convexTest(schema, modules);
  });

  it("(a) 200 newer app rows + 1 line draft at position 201 with {source:'line',status:'draft',limit:1} returns the line draft", async () => {
    const userId = await seedUser(t, "test");

    // Insert 1 line draft FIRST (older _creationTime, so it will be at the END of the desc index scan)
    const lineDraft = await insertReceipt(t, {
      userId,
      amount: 999,
      merchant: "Line Merchant",
      category: "food",
      parsedAt: Date.now() - 5000, // Older parsedAt
      source: "line",
      status: "draft",
      imageMimeType: "image/jpeg",
      imageSizeBytes: 1000,
      geminiModel: "gemini-2.5-flash",
    });

    // Insert 200 newer app receipts AFTER (newer _creationTime, so they will be at the START of the desc index scan)
    for (let i = 0; i < 200; i++) {
      await insertReceipt(t, {
        userId,
        amount: 10 + i,
        merchant: `App Merchant ${i}`,
        category: "food",
        parsedAt: Date.now() + 10000 - i, // Newer parsedAt
        source: "app",
        status: "draft",
        imageMimeType: "image/jpeg",
        imageSizeBytes: 1000,
        geminiModel: "gemini-2.5-flash",
      });
    }

    // Query with source:'line', status:'draft', limit:1
    // The line draft is at position 201 in the index scan (after 200 app receipts)
    // The original 200-window scan would miss it
    const result = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
      source: "line",
      status: "draft",
      limit: 1,
    });

    expect(result.receipts).toHaveLength(1);
    expect(result.receipts[0]._id).toEqual(lineDraft);
    expect(result.receipts[0].source).toBe("line");
    expect(result.receipts[0].merchant).toBe("Line Merchant");
    expect(result.truncated).toBeUndefined(); // Not truncated, we found the match
  });

  it("(b) limit:1 cursor walks 3 rows in order with nextCursor", async () => {
    const userId = await seedUser(t, "test2");

    // Insert 3 receipts with different timestamps
    const r1 = await insertReceipt(t, {
      userId,
      amount: 100,
      merchant: "Receipt 1",
      category: "food",
      parsedAt: 1000,
      source: "app",
      status: "draft",
      imageMimeType: "image/jpeg",
      imageSizeBytes: 1000,
      geminiModel: "gemini-2.5-flash",
    });

    const r2 = await insertReceipt(t, {
      userId,
      amount: 200,
      merchant: "Receipt 2",
      category: "food",
      parsedAt: 2000,
      source: "app",
      status: "draft",
      imageMimeType: "image/jpeg",
      imageSizeBytes: 1000,
      geminiModel: "gemini-2.5-flash",
    });

    const r3 = await insertReceipt(t, {
      userId,
      amount: 300,
      merchant: "Receipt 3",
      category: "food",
      parsedAt: 3000,
      source: "app",
      status: "draft",
      imageMimeType: "image/jpeg",
      imageSizeBytes: 1000,
      geminiModel: "gemini-2.5-flash",
    });

    // First page - limit:1, no cursor (should get newest: r3)
    const page1 = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
      limit: 1,
    });
    expect(page1.receipts).toHaveLength(1);
    expect(page1.receipts[0]._id).toEqual(r3);
    expect(page1.nextCursor).toMatch(/^3000:/);
    expect(page1.truncated).toBeUndefined();

    // Second page - cursor from page1 (should get r2)
    const page2 = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
      limit: 1,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.receipts).toHaveLength(1);
    expect(page2.receipts[0]._id).toEqual(r2);
    expect(page2.nextCursor).toMatch(/^2000:/);
    expect(page2.truncated).toBeUndefined();

    // Third page - cursor from page2 (should get r1)
    const page3 = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
      limit: 1,
      cursor: page2.nextCursor ?? undefined,
    });
    expect(page3.receipts).toHaveLength(1);
    expect(page3.receipts[0]._id).toEqual(r1);
    expect(page3.nextCursor).toBeNull();
    expect(page3.truncated).toBeUndefined();
  });

  it("(c) a row with missing source matches source:'app'", async () => {
    const userId = await seedUser(t, "test3");

    // Insert receipt with NO source field (missing)
    const receiptNoSource = await insertReceipt(t, {
      userId,
      amount: 100,
      merchant: "No Source Merchant",
      category: "food",
      parsedAt: Date.now(),
      // source is omitted
      status: "draft",
      imageMimeType: "image/jpeg",
      imageSizeBytes: 1000,
      geminiModel: "gemini-2.5-flash",
    });

    // Insert receipt with explicit source: "app"
    const receiptApp = await insertReceipt(t, {
      userId,
      amount: 200,
      merchant: "App Merchant",
      category: "food",
      parsedAt: Date.now() - 1000,
      source: "app",
      status: "draft",
      imageMimeType: "image/jpeg",
      imageSizeBytes: 1000,
      geminiModel: "gemini-2.5-flash",
    });

    // Query with source:'app' - should match both
    const result = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
      source: "app",
      limit: 10,
    });

    expect(result.receipts).toHaveLength(2);
    const merchantNames = result.receipts.map(r => r.merchant).sort();
    expect(merchantNames).toEqual(["App Merchant", "No Source Merchant"]);
    expect(result.truncated).toBeUndefined();
  });

  it("(d) 1100-row adversarial → truncated:true, not silently null", async () => {
    const userId = await seedUser(t, "test4");

    // Insert 50 matching receipts with source="app" FIRST (oldest _creationTime)
    // These will be at the END of the desc index scan
    for (let i = 0; i < 50; i++) {
      await insertReceipt(t, {
        userId,
        amount: 10000 + i,
        merchant: `Match ${i}`,
        category: "food",
        parsedAt: 5000 + i,
        source: "app", // Matches filter
        status: "draft",
        imageMimeType: "image/jpeg",
        imageSizeBytes: 1000,
        geminiModel: "gemini-2.5-flash",
      });
    }

    // Insert 950 "noise" receipts with source="line" (won't match source="app" filter)
    // These will be at the START of the desc index scan (newer _creationTime)
    // Total = 1000 items. We'll scan all 1000 to find the 50 matches at the end.
    for (let i = 0; i < 950; i++) {
      await insertReceipt(t, {
        userId,
        amount: i,
        merchant: `Noise ${i}`,
        category: "food",
        parsedAt: 1000 + i,
        source: "line", // Different source - won't match
        status: "draft",
        imageMimeType: "image/jpeg",
        imageSizeBytes: 1000,
        geminiModel: "gemini-2.5-flash",
      });
    }

    // Query with source:"app", limit:50 - must scan through 950 noise items to find 50 matches
    // This will hit maxTotalScan (1000) exactly after finding all 50 matches
    const result = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
      source: "app",
      limit: 50,
    });

    // Should return all 50 matches but indicate truncation because we hit scan limit
    expect(result.receipts.length).toBe(50);
    expect(result.nextCursor).toBeNull();
    expect(result.truncated).toBe(true);
    
    // All returned receipts should have source="app"
    for (const r of result.receipts) {
      expect(r.source).toBe("app");
    }
  });

  // P1-C1 regression guards: single bounded pass, working external cursor,
  // and dedupe by _id (not _creationTime).
  test("(e) single-pass pagination finds a line draft behind 60 app rows and walks via nextCursor", async () => {
    const userId = await seedUser(t, "p1c1");

    // 60 app receipts with newer parsedAt values.
    for (let i = 0; i < 60; i++) {
      await insertReceipt(t, {
        userId,
        amount: 10 + i,
        merchant: `App ${i}`,
        category: "food",
        parsedAt: 5000 + i,
        source: "app",
        status: "draft",
        imageMimeType: "image/jpeg",
        imageSizeBytes: 10,
        geminiModel: "gemini-2.5-flash",
      });
    }
    // 2 line drafts with older, distinct parsedAt values.
    const line1 = await insertReceipt(t, {
      userId,
      amount: 100,
      merchant: "Line One",
      category: "food",
      parsedAt: 1000,
      source: "line",
      status: "draft",
      imageMimeType: "image/jpeg",
      imageSizeBytes: 10,
      geminiModel: "gemini-2.5-flash",
    });
    const line2 = await insertReceipt(t, {
      userId,
      amount: 200,
      merchant: "Line Two",
      category: "food",
      parsedAt: 900,
      source: "line",
      status: "draft",
      imageMimeType: "image/jpeg",
      imageSizeBytes: 10,
      geminiModel: "gemini-2.5-flash",
    });

    const page1 = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
      source: "line",
      limit: 1,
    });
    expect(page1.receipts).toHaveLength(1);
    expect(page1.receipts[0]._id).toEqual(line1);
    expect(page1.nextCursor).toMatch(/^1000:/);
    // Bounded: a single bounded pass over the 62 existing rows, not repeated
    // growing take() windows that re-read the index head.
    expect((page1 as any).scanned).toBeLessThanOrEqual(62);

    const page2 = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
      source: "line",
      limit: 1,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.receipts).toHaveLength(1);
    expect(page2.receipts[0]._id).toEqual(line2);
    expect(page2.nextCursor).toBeNull();
  });

  test("(f) receipts sharing the same parsedAt are both returned (dedupe by _id)", async () => {
    const userId = await seedUser(t, "p1c1b");
    const base = {
      userId,
      amount: 1,
      merchant: "Same Ms",
      category: "food",
      parsedAt: 4242,
      source: "app",
      status: "draft",
      imageMimeType: "image/jpeg",
      imageSizeBytes: 10,
      geminiModel: "gemini-2.5-flash",
    };
    const a = await insertReceipt(t, base);
    const b = await insertReceipt(t, base);

    const res = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
      limit: 10,
    });
    const ids = res.receipts.map((r: any) => r._id);
    expect(ids).toContain(a);
    expect(ids).toContain(b);
  });

  test("(g) pagination does not skip receipts sharing the boundary parsedAt (F24)", async () => {
    const userId = await seedUser(t, "f24");
    const base = {
      userId,
      amount: 1,
      merchant: "Same Ms",
      category: "food",
      parsedAt: 7777,
      source: "app",
      status: "draft",
      imageMimeType: "image/jpeg",
      imageSizeBytes: 10,
      geminiModel: "gemini-2.5-flash",
    };
    const a = await insertReceipt(t, base);
    const b = await insertReceipt(t, base);
    const c = await insertReceipt(t, base);

    const collected: any[] = [];
    let cursor: string | null | undefined = undefined;
    for (let i = 0; i < 5; i++) {
      const page: any = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
        limit: 1,
        ...(cursor ? { cursor } : {}),
      });
      collected.push(...page.receipts.map((r: any) => r._id));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(new Set(collected).size).toBe(3);
    expect(collected.sort()).toEqual([a, b, c].sort());
  });

  test("(h) malformed or wrong-table cursors fall back cleanly without throwing", async () => {
    const userId = await seedUser(t, "badcursor");
    const r1 = await insertReceipt(t, {
      userId,
      amount: 10,
      merchant: "R1",
      category: "food",
      parsedAt: 1000,
      source: "app",
      status: "draft",
      imageMimeType: "image/jpeg",
      imageSizeBytes: 10,
      geminiModel: "gemini-2.5-flash",
    });
    const r2 = await insertReceipt(t, {
      userId,
      amount: 20,
      merchant: "R2",
      category: "food",
      parsedAt: 2000,
      source: "app",
      status: "draft",
      imageMimeType: "image/jpeg",
      imageSizeBytes: 10,
      geminiModel: "gemini-2.5-flash",
    });

    // Empty timePart ":abc" and blank whitespace cursor must not coerce to timestamp 0.
    const colonRes = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
      cursor: ":abc",
      limit: 10,
    });
    expect(colonRes.receipts.map((r: any) => r._id).sort()).toEqual([r1, r2].sort());

    const blankRes = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
      cursor: "   ",
      limit: 10,
    });
    expect(blankRes.receipts.map((r: any) => r._id).sort()).toEqual([r1, r2].sort());

    // Invalid receipt id and wrong-table id must be ignored via normalizeId, not crash ctx.db.get.
    const invalidIdRes = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
      cursor: "2000:not-an-id",
      limit: 10,
    });
    expect(invalidIdRes.receipts.map((r: any) => r._id)).toEqual([r1]);

    const wrongTableRes = await asUser(userId).query(api.receipts.draftCrud.listReceipts, {
      cursor: `2000:${userId}`,
      limit: 10,
    });
    expect(wrongTableRes.receipts.map((r: any) => r._id)).toEqual([r1]);
  });
});