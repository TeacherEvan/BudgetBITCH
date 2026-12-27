/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { describe, expect, test } from 'vitest';
import { api } from './_generated/api';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');

describe('Receipt scraper backend API', () => {
  test('supports inserting and querying receiptTemplates and merchantAliases', async () => {
    const t = convexTest(schema, modules);

    const templateId = await t.run(async (ctx) => {
      return await ctx.db.insert('receiptTemplates', {
        templateId: 'za.checkers.v1',
        version: '1.0',
        country: 'ZA',
        fingerprint: ['CHECKERS'],
        fields: {},
        currency: 'ZAR',
        vatRate: 0.15,
        enabled: true,
        updatedAt: Date.now(),
      });
    });

    expect(templateId).toBeDefined();

    const template = await t.run(async (ctx) => {
      return await ctx.db
        .query('receiptTemplates')
        .withIndex('by_templateId', (q) => q.eq('templateId', 'za.checkers.v1'))
        .first();
    });

    expect(template?.country).toBe('ZA');
  });

  test('receipts.scrape mutation requires auth and creates a draft receipt', async () => {
    const t = convexTest(schema, modules);

    // Unauthenticated call should fail
    await expect(
      t.mutation(api.receipts.scrape, {
        payload: {
          lines: [
            {
              text: 'CHECKERS HYPER 53.98',
              conf: 90,
              y: 10,
              words: [],
            },
          ],
          width: 300,
          height: 400,
          lang: 'eng',
          engine: 'tesseract.js@6',
          capturedAt: Date.now(),
        },
      })
    ).rejects.toThrow('Authentication required');

    // Authenticated user
    const userId = await t.run(async (ctx) => {
      return await ctx.db.insert('users', { name: 'Alice' });
    });
    const authedT = t.withIdentity({ subject: userId });

    const result = await authedT.mutation(api.receipts.scrape, {
      payload: {
        lines: [
          {
            text: 'CHECKERS HYPER BRACKENFELL',
            conf: 95,
            y: 10,
            words: [],
          },
          {
            text: 'TOTAL R 53.98',
            conf: 90,
            y: 50,
            words: [],
          },
        ],
        width: 300,
        height: 400,
        lang: 'eng',
        engine: 'tesseract.js@6',
        capturedAt: Date.now(),
      },
    });

    expect(result.draftId).toBeDefined();
    expect(result.fields.total?.value).toBe(53.98); // Converted from 5398 minor units to 53.98 major units

    // Verify persisted draft row
    const draftRow = await authedT.run(async (ctx) => {
      return await ctx.db.get(result.draftId);
    });

    expect(draftRow?.status).toBe('draft');
    expect(draftRow?.engine).toBe('scraper-bot');
  });

  test('receipts.answer mutation updates draft and folds answers', async () => {
    const t = convexTest(schema, modules);
    const userId = await t.run(async (ctx) => {
      return await ctx.db.insert('users', { name: 'Bob' });
    });
    const authedT = t.withIdentity({ subject: userId });

    const scraped = await authedT.mutation(api.receipts.scrape, {
      payload: {
        lines: [{ text: 'UNKNOWN 100.00', conf: 50, y: 10, words: [] }],
        width: 300,
        height: 400,
        lang: 'eng',
        engine: 'tesseract.js@6',
        capturedAt: Date.now(),
      },
    });

    const answered = await authedT.mutation(api.receipts.answer, {
      draftId: scraped.draftId,
      answers: { merchant: 'SUPERSPAR' },
    });

    expect(answered.fields.merchant?.value).toBe('SUPERSPAR');
    expect(answered.confidence.merchant).toBe(1.0);
  });

  test('receipts.confirm promotes draft to confirmed and learns merchant alias', async () => {
    const t = convexTest(schema, modules);
    const userId = await t.run(async (ctx) => {
      return await ctx.db.insert('users', { name: 'Charlie' });
    });
    const authedT = t.withIdentity({ subject: userId });

    const scraped = await authedT.mutation(api.receipts.scrape, {
      payload: {
        lines: [{ text: 'CHECKERS 50.00', conf: 90, y: 10, words: [] }],
        width: 300,
        height: 400,
        lang: 'eng',
        engine: 'tesseract.js@6',
        capturedAt: Date.now(),
      },
    });

    await authedT.mutation(api.receipts.confirm, {
      draftId: scraped.draftId,
    });

    // Check confirmed status
    const confirmedRow = await authedT.run(async (ctx) => {
      return await ctx.db.get(scraped.draftId);
    });
    expect(confirmedRow?.status).toBe('confirmed');

    // Check alias created
    const alias = await authedT.run(async (ctx) => {
      return await ctx.db
        .query('merchantAliases')
        .withIndex('by_user_and_normalised', (q) => q.eq('userId', userId).eq('normalised', 'checkers 50.00'))
        .first();
    });
    expect(alias).toBeDefined();
  });

  test('receipts.syncOfflineDraft is idempotent by clientDraftId (no duplicate on retry)', async () => {
    const t = convexTest(schema, modules);
    const userId = await t.run(async (ctx) => {
      return await ctx.db.insert('users', { name: 'Dave' });
    });
    const authedT = t.withIdentity({ subject: userId });

    const args = {
      clientDraftId: 'draft-123',
      payload: {
        lines: [{ text: 'PICK N PAY 120.50', conf: 90, y: 10, words: [] }],
        width: 300,
        height: 400,
        lang: 'eng',
        engine: 'tesseract.js@6',
        capturedAt: Date.now(),
      },
    };

    const first = await authedT.mutation(api.receipts.syncOfflineDraft, args);
    expect(first.alreadySynced).toBe(false);

    const second = await authedT.mutation(api.receipts.syncOfflineDraft, args);
    expect(second.alreadySynced).toBe(true);
    expect(second.receiptId).toBe(first.receiptId);

    const rows = await authedT.run(async (ctx) => {
      return await ctx.db
        .query('receipts')
        .withIndex('by_user_and_clientDraftId', (q) => q.eq('userId', userId).eq('clientDraftId', 'draft-123'))
        .collect();
    });
    expect(rows).toHaveLength(1);
  });

  // P1-C3 regression guards: answers must reconstruct stored fields from the
  // receipt's real columns, and confirm must persist corrected columns.
  test('answer preserves previously extracted amount/tax/currency/category columns', async () => {
    const t = convexTest(schema, modules);
    const userId = await t.run(async (ctx) => ctx.db.insert('users', { name: 'Fields' }));
    const authedT = t.withIdentity({ subject: userId });

    const draftId = await authedT.run(async (ctx) =>
      ctx.db.insert('receipts', {
        userId,
        amount: 53.98,
        merchant: 'CHECKERS',
        category: 'food',
        date: '2026-01-15',
        tax: 7.03,
        currency: 'ZAR',
        parsedAt: Date.now(),
        geminiModel: 'scraper-bot',
        imageMimeType: 'application/json',
        imageSizeBytes: 0,
        status: 'draft',
        engine: 'scraper-bot',
      } as any),
    );

    const answered = await authedT.mutation(api.receipts.answer, {
      draftId,
      answers: { merchant: 'SUPERSPAR' },
    });

    // The returned field/confidence map must reconstruct the *stored* columns,
    // not an empty object that makes every other field look unextracted.
    expect(answered.fields.total?.value).toBe(53.98);
    expect(answered.fields.tax?.value).toBe(7.03);
    expect(answered.fields.currency?.value).toBe('ZAR');
    expect(answered.confidence.total).toBe(1);

    const row = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.merchant).toBe('SUPERSPAR');
    expect(row.amount).toBe(53.98);
    expect(row.tax).toBe(7.03);
    expect(row.currency).toBe('ZAR');
    expect(row.category).toBe('food');
    expect(row.date).toBe('2026-01-15');
  });

  test('confirm persists corrected amount/merchant/category/date/tax/currency/lineItems', async () => {
    const t = convexTest(schema, modules);
    const userId = await t.run(async (ctx) => ctx.db.insert('users', { name: 'Confirm' }));
    const authedT = t.withIdentity({ subject: userId });

    const draftId = await authedT.run(async (ctx) =>
      ctx.db.insert('receipts', {
        userId,
        amount: 10,
        merchant: 'OLD SHOP',
        category: 'other',
        parsedAt: Date.now(),
        geminiModel: 'scraper-bot',
        imageMimeType: 'application/json',
        imageSizeBytes: 0,
        status: 'draft',
        engine: 'scraper-bot',
      } as any),
    );

    await authedT.mutation(api.receipts.confirm, {
      draftId,
      overrides: {
        amount: 75.5,
        merchant: 'NEW SHOP',
        category: 'food',
        date: '2026-02-02',
        tax: 5,
        currency: 'ZAR',
        lineItems: [{ description: 'Bread', amount: 75.5 }],
      },
    });

    const row: any = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.status).toBe('confirmed');
    expect(row.amount).toBe(75.5);
    expect(row.merchant).toBe('NEW SHOP');
    expect(row.category).toBe('food');
    expect(row.date).toBe('2026-02-02');
    expect(row.tax).toBe(5);
    expect(row.currency).toBe('ZAR');
    expect(row.lineItems).toEqual([{ description: 'Bread', amount: 75.5 }]);
    expect(row.corrections.merchant).toBe('NEW SHOP');
  });

  // P2-N2 regression guard.
  test('syncOfflineDraft replay applies answers and confirmed instead of short-circuiting', async () => {
    const t = convexTest(schema, modules);
    const userId = await t.run(async (ctx) => ctx.db.insert('users', { name: 'Replay' }));
    const authedT = t.withIdentity({ subject: userId });
    const payload = {
      lines: [{ text: 'SHOP 12.50', conf: 90, y: 10, words: [] }],
      width: 300,
      height: 400,
      lang: 'eng',
      engine: 'tesseract.js@6',
      capturedAt: Date.now(),
    };

    const first = await authedT.mutation(api.receipts.syncOfflineDraft, {
      clientDraftId: 'replay-1',
      payload,
    });
    expect(first.alreadySynced).toBe(false);

    const replay = await authedT.mutation(api.receipts.syncOfflineDraft, {
      clientDraftId: 'replay-1',
      payload,
      answers: { merchant: 'LATE EDIT', total: '0' },
      confirmed: true,
    });

    expect(replay.receiptId).toBe(first.receiptId);
    expect(replay.alreadySynced).toBe(false); // a mutation actually occurred

    const row: any = await authedT.run(async (ctx: any) => ctx.db.get(first.receiptId));
    expect(row.status).toBe('confirmed');
    expect(row.merchant).toBe('LATE EDIT');
    expect(row.amount).toBe(0); // "0" parsed as a number, not left as a string
  });
});

describe('answer/confirm payload validation (F25)', () => {
  async function draftFor() {
    const t = convexTest(schema, modules);
    const userId = await t.run(async (ctx) => ctx.db.insert('users', { name: 'Val' }));
    const authedT = t.withIdentity({ subject: userId });
    const draftId = await authedT.run(async (ctx) =>
      ctx.db.insert('receipts', {
        userId,
        amount: 10,
        merchant: 'OLD SHOP',
        category: 'other',
        parsedAt: Date.now(),
        geminiModel: 'scraper-bot',
        imageMimeType: 'application/json',
        imageSizeBytes: 0,
        status: 'draft',
        engine: 'scraper-bot',
      } as any),
    );
    return { authedT, draftId };
  }

  test('answer rejects non-object answers', async () => {
    const { authedT, draftId } = await draftFor();
    await expect(
      authedT.mutation(api.receipts.answer, { draftId, answers: 'merchant=HACK' as any }),
    ).rejects.toThrow(/must be an object/);
  });

  test('answer rejects a nested object value for a known field', async () => {
    const { authedT, draftId } = await draftFor();
    await expect(
      authedT.mutation(api.receipts.answer, {
        draftId,
        answers: { merchant: { nested: 'value' } },
      }),
    ).rejects.toThrow(/Invalid value/);
  });

  test('answer ignores unknown keys and truncates long values', async () => {
    const { authedT, draftId } = await draftFor();
    const res: any = await authedT.mutation(api.receipts.answer, {
      draftId,
      answers: { merchant: 'M'.repeat(500), evilKey: 'x' },
    });
    expect(res.fields.merchant.value.length).toBe(200);
  });

  test('confirm rejects non-array lineItems and clamps line-item fields', async () => {
    const { authedT, draftId } = await draftFor();
    await expect(
      authedT.mutation(api.receipts.confirm, {
        draftId,
        overrides: { lineItems: 'not-an-array' },
      }),
    ).rejects.toThrow(/lineItems must be an array/);

    await authedT.mutation(api.receipts.confirm, {
      draftId,
      overrides: {
        lineItems: [{ description: 'x'.repeat(500), amount: '12.346', category: 'FOOD' }],
      },
    });
    const row: any = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.lineItems[0]).toEqual({ description: 'x'.repeat(200), amount: 12.35, category: 'food' });
  });

  test('confirm rejects non-plain overrides and strips unknown keys from corrections', async () => {
    const { authedT, draftId } = await draftFor();
    await expect(
      authedT.mutation(api.receipts.confirm, { draftId, overrides: 'bad' as any }),
    ).rejects.toThrow(/plain object/);
    await expect(
      authedT.mutation(api.receipts.confirm, { draftId, overrides: [] as any }),
    ).rejects.toThrow(/plain object/);
    await expect(
      authedT.mutation(api.receipts.confirm, { draftId, overrides: null as any }),
    ).rejects.toThrow(/plain object/);

    await authedT.mutation(api.receipts.confirm, {
      draftId,
      overrides: { merchant: 'CLEAN', arbitrary: 'x'.repeat(5000) },
    });
    const row: any = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.corrections).toEqual({ merchant: 'CLEAN' });
    expect('arbitrary' in row.corrections).toBe(false);
  });

  test('confirm validates and persists bot overrides.items', async () => {
    const { authedT, draftId } = await draftFor();
    await expect(
      authedT.mutation(api.receipts.confirm, {
        draftId,
        overrides: { items: 'not-an-array' },
      }),
    ).rejects.toThrow(/items must be an array/);
    await expect(
      authedT.mutation(api.receipts.confirm, {
        draftId,
        overrides: { items: Array.from({ length: 101 }, () => ({ title: 'A', type: 'food', amount: 1 })) },
      }),
    ).rejects.toThrow(/Too many items/);

    await authedT.mutation(api.receipts.confirm, {
      draftId,
      overrides: {
        items: [{ title: `  ${'P'.repeat(250)}  `, type: 'INVALID', amount: '19.996' }],
      },
    });
    const row: any = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.items).toEqual([{ title: 'P'.repeat(200), type: 'other', amount: 20 }]);
    expect(row.corrections.items).toEqual(row.items);
  });

  test('answer validates category/currency, omits negative amounts, and throws on invalid dates', async () => {
    const { authedT, draftId } = await draftFor();
    await authedT.run(async (ctx: any) => ctx.db.patch(draftId, { date: '2026-01-10' }));

    await expect(
      authedT.mutation(api.receipts.answer, {
        draftId,
        answers: {
          date: 'not-a-date',
        },
      }),
    ).rejects.toThrow(/Invalid date/i);

    await authedT.mutation(api.receipts.answer, {
      draftId,
      answers: {
        total: '-999',
        tax: '-5',
        category: 'bogus',
        currency: '  USDEXTRA123  ',
      },
    });
    const row: any = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.amount).toBe(10); // negative omitted, preserves existing draft amount
    expect(row.tax).toBeUndefined();
    expect(row.category).toBe('other');
    expect(row.date).toBe('2026-01-10');
    expect(row.currency).toBe('USDEXTRA');
  });

  test('answer parses currency-formatted and thousands-separated totals/tax', async () => {
    const { authedT, draftId } = await draftFor();

    await authedT.mutation(api.receipts.answer, {
      draftId,
      answers: { total: '$45.20', tax: 'R 5.10' },
    });
    let row: any = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.amount).toBe(45.2);
    expect(row.tax).toBe(5.1);

    await authedT.mutation(api.receipts.answer, {
      draftId,
      answers: { total: '฿150', tax: '1,250.50' },
    });
    row = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.amount).toBe(150);
    expect(row.tax).toBe(1250.5);

    await authedT.mutation(api.receipts.answer, {
      draftId,
      answers: { total: '$0.00' },
    });
    row = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.amount).toBe(0);
  });

  test('answer omits blank, non-numeric, and negative totals/tax without overwriting extracted values', async () => {
    const { authedT, draftId } = await draftFor();
    await authedT.run(async (ctx: any) =>
      ctx.db.patch(draftId, { amount: 53.98, tax: 7.03, date: '2026-01-15' }),
    );

    for (const bad of ['', '   ', 'abc', '$', 'Random 10', '-5', '-$10']) {
      await authedT.mutation(api.receipts.answer, {
        draftId,
        answers: { total: bad, tax: bad, date: '   ' },
      });
      const row: any = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
      expect(row.amount).toBe(53.98);
      expect(row.tax).toBe(7.03);
      expect(row.date).toBe('2026-01-15');
    }
  });

  test('answer trims ISO dates, normalizes slash/dash dates, and throws ConvexError on invalid dates', async () => {
    const { authedT, draftId } = await draftFor();

    await authedT.mutation(api.receipts.answer, {
      draftId,
      answers: { date: ' 2026-08-01 ' },
    });
    let row: any = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.date).toBe('2026-08-01');

    await authedT.mutation(api.receipts.answer, {
      draftId,
      answers: { date: '25/08/2026' },
    });
    row = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.date).toBe('2026-08-25');

    await authedT.mutation(api.receipts.answer, {
      draftId,
      answers: { date: '2026/08/01' },
    });
    row = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.date).toBe('2026-08-01');

    await authedT.mutation(api.receipts.answer, {
      draftId,
      answers: { date: '01/08/2026', currency: 'ZAR' },
    });
    row = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.date).toBe('2026-08-01');

    await authedT.mutation(api.receipts.answer, {
      draftId,
      answers: { date: '01/08/2026', currency: 'USD' },
    });
    row = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.date).toBe('2026-01-08');

    await authedT.mutation(api.receipts.answer, {
      draftId,
      answers: { date: '01-Aug-2026' },
    });
    row = await authedT.run(async (ctx: any) => ctx.db.get(draftId));
    expect(row.date).toBe('2026-08-01');

    for (const badDate of ['not-a-date', '99/99/9999', '31/02/2026', '2099-01-01', 'foo 2026-01-15']) {
      await expect(
        authedT.mutation(api.receipts.answer, {
          draftId,
          answers: { date: badDate },
        }),
      ).rejects.toThrow(/Invalid date/i);
    }
  });

  test('syncOfflineDraft validates answers (omits negative amounts, rejects invalid dates)', async () => {
    const t = convexTest(schema, modules);
    const userId = await t.run(async (ctx) => ctx.db.insert('users', { name: 'SyncVal' }));
    const authedT = t.withIdentity({ subject: userId });

    await expect(
      authedT.mutation(api.receipts.syncOfflineDraft, {
        clientDraftId: 'sync-val-bad-date',
        payload: {
          lines: [{ text: 'SHOP 10.00', conf: 90, y: 10, words: [] }],
          width: 300,
          height: 400,
          lang: 'eng',
          engine: 'tesseract.js@6',
          capturedAt: Date.now(),
        },
        answers: {
          date: '99/99/9999',
        },
      }),
    ).rejects.toThrow(/Invalid date/i);

    const res = await authedT.mutation(api.receipts.syncOfflineDraft, {
      clientDraftId: 'sync-val-1',
      payload: {
        lines: [{ text: 'SHOP 10.00', conf: 90, y: 10, words: [] }],
        width: 300,
        height: 400,
        lang: 'eng',
        engine: 'tesseract.js@6',
        capturedAt: Date.now(),
      },
      answers: {
        total: '-42',
        tax: '-3',
        category: 'not-real',
        currency: '  THB123456789  ',
      },
    });
    const row: any = await authedT.run(async (ctx: any) => ctx.db.get(res.receiptId));
    expect(row.amount).toBe(10); // negative omitted, preserves engine amount
    expect(row.tax).toBeUndefined();
    expect(row.category).toBe('other');
    expect(row.date).toBeUndefined();
    expect(row.currency).toBe('THB12345');
  });
});

describe('scrape accountId ownership validation (F8)', () => {
  test('allows account member and rejects non-member for accountId', async () => {
    const t = convexTest(schema, modules);
    const aliceId = await t.run(async (ctx) => ctx.db.insert('users', { name: 'Alice' }));
    const bobId = await t.run(async (ctx) => ctx.db.insert('users', { name: 'Bob' }));
    const eveId = await t.run(async (ctx) => ctx.db.insert('users', { name: 'Eve' }));

    const asAlice = t.withIdentity({ subject: aliceId });
    const asBob = t.withIdentity({ subject: bobId });
    const asEve = t.withIdentity({ subject: eveId });

    const { accountId } = (await asAlice.mutation(api.accounts.createAccount, {
      umbrella: 'family',
      name: 'F8 Scrape Board',
    })) as { accountId: string };

    await t.run(async (ctx) =>
      ctx.db.insert('userProfiles', { userId: bobId, shareCode: 'F8SCRBOB' }),
    );
    await asAlice.mutation(api.accounts.inviteByCode, { accountId, code: 'F8SCRBOB' });
    const invites = await asBob.query(api.accounts.listInvites, {});
    await asBob.mutation(api.accounts.acceptInvite, { inviteId: invites[0].inviteId });

    const payload = {
      lines: [{ text: 'SHOP 25.00', conf: 90, y: 10, words: [] }],
      width: 300,
      height: 400,
      lang: 'eng',
      engine: 'tesseract.js@6',
      capturedAt: Date.now(),
    };

    const ok = await asBob.mutation(api.receipts.scrape, { payload, accountId });
    const row = await t.run(async (ctx) => ctx.db.get(ok.draftId));
    expect(row?.accountId).toBe(accountId);

    await expect(
      asEve.mutation(api.receipts.scrape, { payload, accountId }),
    ).rejects.toThrow(/not authorized/i);
  });
});
