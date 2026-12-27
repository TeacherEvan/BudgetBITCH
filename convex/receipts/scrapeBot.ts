import { Doc } from "../_generated/dataModel";
import { mutation, query } from "../_generated/server";
import { v, ConvexError } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { assertUserCanAccessAccount } from "../accounts/helpers";
import { scrape as scrapeEngine } from "../lib/receipt/engine";
import { parseDate } from "../lib/receipt/currency";
import { applyAnswers, generateQuestions } from "../lib/receipt/questions";
import type { FieldCandidate, FieldName, OcrPayload } from "../lib/receipt/types";
import { normalizeCategory, validateAmount, validateDate, validateMerchant } from "./constants";

// Shared payload validator (mirrors ingestSchema.ts caps)
const ocrPayloadValidator = v.object({
  lines: v.array(v.object({
    text: v.string(),
    conf: v.optional(v.number()),
    y: v.optional(v.number()),
    words: v.optional(v.array(v.any())),
  })),
  width: v.optional(v.number()),
  height: v.optional(v.number()),
  lang: v.optional(v.string()),
  engine: v.optional(v.string()),
  capturedAt: v.optional(v.number()),
  countryHint: v.optional(v.union(v.string(), v.null())),
  currencyHint: v.optional(v.union(v.string(), v.null())),
});

/**
 * P1-C3: receipts store extracted values in real columns (amount/merchant/
 * category/date/tax/currency) — there is no `fields` column. Rebuild the
 * field/confidence maps from those columns so `applyAnswers` folds into the
 * *current* extraction instead of an empty object that erases it.
 */
function fieldsFromReceipt(draft: Doc<"receipts">): {
  fields: Record<FieldName, FieldCandidate | null>;
  confidence: Record<FieldName, number>;
} {
  const candidate = (value: unknown): FieldCandidate | null =>
    value === undefined || value === null
      ? null
      : { value: value as string | number, conf: 1, ruleId: "stored" };

  const fields: Record<FieldName, FieldCandidate | null> = {
    total: candidate(draft.amount),
    date: candidate(draft.date),
    merchant: candidate(draft.merchant),
    category: candidate(draft.category),
    currency: candidate(draft.currency),
    tax: candidate(draft.tax),
  };
  const confidence: Record<FieldName, number> = {
    total: draft.amount !== undefined ? 1 : 0,
    date: draft.date !== undefined ? 1 : 0,
    merchant: draft.merchant ? 1 : 0,
    category: draft.category ? 1 : 0,
    currency: draft.currency !== undefined ? 1 : 0,
    tax: draft.tax !== undefined ? 1 : 0,
  };
  return { fields, confidence };
}

type ReceiptColumns = Pick<
  Doc<"receipts">,
  "amount" | "merchant" | "category" | "date" | "tax" | "currency"
>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function columnsFromFields(
  fields: Record<FieldName, FieldCandidate | null>,
  draft: ReceiptColumns,
) {
  const num = (value: unknown, fallback: number | undefined): number | undefined => {
    if (value === undefined || value === null) return fallback;
    if (typeof value === "string" && value.trim() === "") return fallback;
    return validateAmount(value);
  };
  const validDate =
    fields.date?.value !== undefined && fields.date?.value !== null
      ? validateDate(String(fields.date.value))
      : null;
  const rawCurrency =
    fields.currency?.value !== undefined && fields.currency?.value !== null
      ? String(fields.currency.value).trim().slice(0, 8)
      : "";
  return {
    amount: num(fields.total?.value, draft.amount) ?? 0,
    merchant:
      fields.merchant?.value !== undefined && fields.merchant?.value !== null
        ? validateMerchant(fields.merchant.value)
        : draft.merchant ?? "Unknown Merchant",
    category:
      fields.category?.value !== undefined && fields.category?.value !== null
        ? normalizeCategory(String(fields.category.value))
        : draft.category ?? "other",
    date: validDate ?? draft.date,
    tax: num(fields.tax?.value, draft.tax),
    currency: rawCurrency || draft.currency,
  };
}

// Scraper Bot: Scrape receipt from OCR payload
export const scrape = mutation({
  args: {
    payload: ocrPayloadValidator,
    accountId: v.optional(v.string()),
    clientDraftId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      throw new ConvexError("Authentication required");
    }

    // F8: validate client-supplied accountId belongs to caller before inserting
    const accountId = args.accountId?.trim() || undefined;
    if (accountId) {
      await assertUserCanAccessAccount(ctx, userId, accountId);
    }

    // 5000 lines cap (mirroring ingestSchema.ts)
    if (args.payload.lines.length < 1) {
      throw new ConvexError("Payload must contain at least one line");
    }
    if (args.payload.lines.length > 5000) {
      throw new ConvexError("Too many lines (max 5000)");
    }

    // 8 MB JSON ceiling (mirroring ingestReceipt)
    const payloadBytes = new TextEncoder().encode(JSON.stringify(args.payload)).length;
    if (payloadBytes > 8_000_000) {
      throw new ConvexError("Payload too large (max 8MB)");
    }

    const payload = args.payload as OcrPayload;
    const result = scrapeEngine(payload);

    const rawTotal = typeof result.fields.total?.value === "number" ? result.fields.total.value : 0;
    // scrapeEngine returns amounts in minor units (cents) — convert to major units
    const amount = rawTotal > 0 ? Math.round(rawTotal) / 100 : 0;
    const merchant = typeof result.fields.merchant?.value === "string" ? result.fields.merchant.value : "Unknown Merchant";
    const category = typeof result.fields.category?.value === "string" ? result.fields.category.value : "other";
    const date = typeof result.fields.date?.value === "string" ? result.fields.date.value : undefined;
    const rawTax = typeof result.fields.tax?.value === "number" ? result.fields.tax.value : undefined;
    const tax = rawTax !== undefined ? Math.round(rawTax) / 100 : undefined;
    const lineItems = ((result.lineItems ?? result.items) ?? []).map((it) => ({
      ...it,
      amount: Math.round(it.amount) / 100,
      ...(typeof it.unitPrice === "number" ? { unitPrice: Math.round(it.unitPrice) / 100 } : {}),
    }));

    const normalizedFields = {
      ...result.fields,
      total: result.fields.total ? { ...result.fields.total, value: amount } : null,
      tax: result.fields.tax && tax !== undefined ? { ...result.fields.tax, value: tax } : null,
    };

    const draftId = await ctx.db.insert("receipts", {
      userId,
      accountId,
      amount,
      merchant,
      category,
      date,
      parsedAt: Date.now(),
      geminiModel: "scraper-bot",
      imageMimeType: "application/json",
      imageSizeBytes: 0,
      clientDraftId: args.clientDraftId,
      engine: "scraper-bot",
      confidence: result.confidence,
      evidence: result.evidence,
      ocrText: payload.lines?.map((l: any) => l.text).join("\n"),
      lineItems,
      tax,
      currency: typeof result.fields.currency?.value === "string" ? result.fields.currency.value : undefined,
      questionsAsked: result.questions,
      status: "draft",
    });

    return {
      draftId,
      fields: normalizedFields,
      confidence: result.confidence,
      evidence: result.evidence,
      questions: result.questions,
      lineItems,
    };
  },
});

const ANSWER_FIELDS: ReadonlySet<string> = new Set([
  "total",
  "date",
  "merchant",
  "category",
  "currency",
  "tax",
]);

const ANSWER_CURRENCY_CODES =
  "THB|JPY|CNY|HKD|TWD|KRW|SGD|MYR|IDR|PHP|VND|INR|BDT|PKR|LKR|NZD|AUD|EUR|GBP|CHF|NOK|SEK|DKK|PLN|CZK|HUF|RUB|TRY|UAH|USD|CAD|MXN|BRL|ARS|CLP|COP|PEN|AED|SAR|ILS|ZAR|EGP|NGN|KES|MAD";
const LEADING_CURRENCY_RE = new RegExp(
  `^(?:(?:US|CA|AU|NZ|SG|HK|MX|NT|R|A|C|S)\\$|[\\p{Sc}]|(?:${ANSWER_CURRENCY_CODES})|RM|Rp|kr|Fr|zł|R)(?=\\s|[\\d.]|[\\p{Sc}]|$)`,
  "iu",
);
const TRAILING_CURRENCY_RE = new RegExp(
  `(?:\\s*(?:(?:US|CA|AU|NZ|SG|HK|MX|NT|R|A|C|S)\\$|[\\p{Sc}])|\\s*(?:${ANSWER_CURRENCY_CODES})|\\s+(?:RM|Rp|kr|Fr|zł|R))$`,
  "iu",
);
const DATE_CANDIDATE_RE =
  /^\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}$|^\d{1,2}[-\s/]+[A-Za-z]{3}[-\s/]+\d{4}$/;

/**
 * Parse a user-entered total/tax answer from a plain text input.
 * Strips surrounding currency symbols/codes and thousands separators while
 * returning `null` for blank, negative, or non-numeric strings so callers
 * omit them instead of overwriting extracted draft values with 0.
 */
function parseAnswerAmount(raw: string): number | null {
  let s = raw.trim();
  if (!s) return null;

  for (let i = 0; i < 2; i++) {
    const next = s.replace(LEADING_CURRENCY_RE, "").trim();
    if (next === s) break;
    s = next;
  }
  for (let i = 0; i < 2; i++) {
    const next = s.replace(TRAILING_CURRENCY_RE, "").trim();
    if (next === s) break;
    s = next;
  }
  if (!s) return null;

  let normalized: string | null = null;
  if (/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$|^\.\d+$/.test(s)) {
    normalized = s.replace(/,/g, "");
  } else if (/^\d{1,3}(?:\s\d{3})+(?:\.\d+)?$/.test(s)) {
    normalized = s.replace(/\s+/g, "");
  } else if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(s)) {
    normalized = s.replace(/\./g, "").replace(",", ".");
  } else if (/^\d+,\d{1,2}$/.test(s)) {
    normalized = s.replace(",", ".");
  }

  if (normalized === null) return null;
  const num = Number(normalized);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100) / 100;
}

/** F25: coerce a client `answers` payload to known field names + validated scalars. */
function validateAnswers(raw: unknown, currencyHint?: string): Record<string, string> {
  if (!isPlainObject(raw)) {
    throw new ConvexError("answers must be an object of field: value pairs");
  }
  const entries = Object.entries(raw);
  if (entries.length > 20) {
    throw new ConvexError("answers payload has too many fields");
  }
  const effectiveCurrency =
    typeof raw.currency === "string" && raw.currency.trim()
      ? raw.currency.trim().toUpperCase().slice(0, 8)
      : currencyHint?.trim().toUpperCase() || "USD";
  const clean: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!ANSWER_FIELDS.has(key)) continue;
    let rawStr: string;
    if (typeof value === "string") {
      rawStr = value.slice(0, 200);
    } else if (typeof value === "number" && Number.isFinite(value)) {
      rawStr = String(value);
    } else if (typeof value === "boolean") {
      continue;
    } else {
      throw new ConvexError(`Invalid value for answer ${key}`);
    }
    if (key === "total" || key === "tax") {
      const parsed = parseAnswerAmount(rawStr);
      if (parsed !== null) {
        clean[key] = String(parsed);
      }
    } else if (key === "category") {
      clean[key] = normalizeCategory(rawStr);
    } else if (key === "date") {
      const trimmed = rawStr.trim();
      if (!trimmed) continue;
      let validDate = validateDate(trimmed);
      if (validDate === null && DATE_CANDIDATE_RE.test(trimmed)) {
        const normalized = parseDate(trimmed, effectiveCurrency);
        if (normalized !== null) {
          validDate = validateDate(normalized);
        }
      }
      if (validDate === null) {
        throw new ConvexError(`Invalid date for answer: ${trimmed}`);
      }
      clean[key] = validDate;
    } else if (key === "currency") {
      const trimmed = rawStr.trim().slice(0, 8);
      if (trimmed) clean[key] = trimmed;
    } else if (key === "merchant") {
      clean[key] = validateMerchant(rawStr);
    }
  }
  return clean;
}

// Scraper Bot: Answer verification questions
export const answer = mutation({
  args: {
    draftId: v.id("receipts"),
    answers: v.any(),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Authentication required");

    const draft = await ctx.db.get(args.draftId);
    if (!draft || draft.userId !== userId) {
      throw new ConvexError("Draft not found or access denied");
    }

    const { fields: currentFields, confidence: currentConfidence } = fieldsFromReceipt(draft);

    // F25: `answers` arrives as v.any(). Only the known FieldName keys with
    // short scalar values may be folded into a receipt — no objects, arrays,
    // unbounded strings or non-finite numbers.
    const cleanAnswers = validateAnswers(args.answers, draft.currency);
    const folded = applyAnswers(currentFields, currentConfidence, cleanAnswers);
    const questions = generateQuestions(folded.updatedFields, folded.updatedConfidence);
    const columns = columnsFromFields(folded.updatedFields, draft);

    await ctx.db.patch(args.draftId, {
      ...columns,
      confidence: folded.updatedConfidence,
      questionsAsked: questions,
    });

    return {
      fields: folded.updatedFields,
      confidence: folded.updatedConfidence,
      questions,
    };
  },
});

// Scraper Bot: Confirm draft receipt & learn merchant aliases
export const confirm = mutation({
  args: {
    draftId: v.id("receipts"),
    overrides: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Authentication required");

    const draft = await ctx.db.get(args.draftId);
    if (!draft || draft.userId !== userId) {
      throw new ConvexError("Draft not found or access denied");
    }

    // P1-C3 / F25: overrides are edits to the receipt itself, not just an audit
    // note. Reject non-plain objects and store only sanitized validated fields
    // in both the receipt columns and `corrections`.
    if (args.overrides !== undefined && !isPlainObject(args.overrides)) {
      throw new ConvexError("overrides must be a plain object");
    }
    const overrides = (args.overrides ?? {}) as Record<string, unknown>;
    const cleanOverrides: Record<string, unknown> = {};
    const patch: Record<string, unknown> = {
      status: "confirmed",
    };
    if (overrides.amount !== undefined) {
      const amount = validateAmount(overrides.amount);
      patch.amount = amount;
      cleanOverrides.amount = amount;
    }
    if (overrides.merchant !== undefined) {
      const merchant = validateMerchant(overrides.merchant);
      patch.merchant = merchant;
      cleanOverrides.merchant = merchant;
    }
    if (overrides.category !== undefined) {
      const category = normalizeCategory(String(overrides.category));
      patch.category = category;
      cleanOverrides.category = category;
    }
    if (overrides.date !== undefined) {
      const validatedDate = validateDate(overrides.date);
      if (validatedDate !== null) {
        patch.date = validatedDate;
        cleanOverrides.date = validatedDate;
      }
    }
    if (overrides.tax !== undefined) {
      const tax = validateAmount(overrides.tax);
      patch.tax = tax;
      cleanOverrides.tax = tax;
    }
    if (overrides.currency !== undefined) {
      const currency = String(overrides.currency).trim().slice(0, 8);
      patch.currency = currency;
      cleanOverrides.currency = currency;
    }
    if (overrides.lineItems !== undefined) {
      // F25: line items are persisted verbatim — keep only well-formed rows.
      if (!Array.isArray(overrides.lineItems)) {
        throw new ConvexError("lineItems must be an array");
      }
      if (overrides.lineItems.length > 100) {
        throw new ConvexError("Too many line items (max 100)");
      }
      const cleanLineItems = overrides.lineItems.map((item: unknown) => {
        if (!isPlainObject(item)) {
          throw new ConvexError("Invalid line item");
        }
        return {
          description: String(item.description ?? "").slice(0, 200),
          amount: validateAmount(item.amount),
          ...(typeof item.category === "string"
            ? { category: normalizeCategory(item.category) }
            : {}),
        };
      });
      patch.lineItems = cleanLineItems;
      cleanOverrides.lineItems = cleanLineItems;
    }
    if (overrides.items !== undefined) {
      // F25: bot drafts send `overrides.items` (title/type/amount shape).
      if (!Array.isArray(overrides.items)) {
        throw new ConvexError("items must be an array");
      }
      if (overrides.items.length > 100) {
        throw new ConvexError("Too many items (max 100)");
      }
      const cleanItems = overrides.items.map((item: unknown) => {
        if (!isPlainObject(item)) {
          throw new ConvexError("Invalid item");
        }
        return {
          title: String(item.title ?? "").trim().slice(0, 200),
          type: normalizeCategory(String(item.type ?? "other")),
          amount: validateAmount(item.amount),
          ...(typeof item.description === "string"
            ? { description: item.description.slice(0, 200) }
            : {}),
          ...(typeof item.qty === "number" && Number.isFinite(item.qty) && item.qty >= 0
            ? { qty: item.qty }
            : {}),
          ...(item.unitPrice !== undefined ? { unitPrice: validateAmount(item.unitPrice) } : {}),
        };
      });
      patch.items = cleanItems;
      cleanOverrides.items = cleanItems;
    }
    if (args.overrides !== undefined) {
      patch.corrections = cleanOverrides;
    }
    await ctx.db.patch(args.draftId, patch);

    const merchantName = String(patch.merchant ?? draft.merchant ?? "") || "Unknown";
    const normalised = merchantName.toLowerCase().trim();

    const existingAlias = await ctx.db
      .query("merchantAliases")
      .withIndex("by_user_and_normalised", (q) => q.eq("userId", userId).eq("normalised", normalised))
      .first();

    if (existingAlias) {
      await ctx.db.patch(existingAlias._id, {
        hits: existingAlias.hits + 1,
        category: String(patch.category ?? draft.category),
        updatedAt: Date.now(),
      });
    } else {
      await ctx.db.insert("merchantAliases", {
        userId,
        normalised,
        displayName: merchantName,
        category: String(patch.category ?? draft.category),
        hits: 1,
        updatedAt: Date.now(),
      });
    }

    return { success: true };
  },
});

// Scraper Bot: Sync offline draft (idempotent by clientDraftId)
export const syncOfflineDraft = mutation({
  args: {
    clientDraftId: v.string(),
    payload: ocrPayloadValidator,
    answers: v.optional(v.any()),
    confirmed: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Authentication required");

    // Idempotent by clientDraftId: a retry (offline queue flush) must not
    // create a duplicate draft. Checked before engine work so a replay
    // short-circuits even if the payload would now exceed caps.
    const existing = await ctx.db
      .query("receipts")
      .withIndex("by_user_and_clientDraftId", (q) =>
        q.eq("userId", userId).eq("clientDraftId", args.clientDraftId)
      )
      .first();
    if (existing) {
      // P2-N2: an offline replay may carry the user's final answers and the
      // confirmed flag. The first insert created the row, but a retry that
      // adds those must still apply them (and report that it did).
      if (args.answers === undefined && !args.confirmed) {
        return { receiptId: existing._id, alreadySynced: true };
      }

      const patch: Record<string, unknown> = {};
      let changed = false;

      if (args.answers !== undefined) {
        const { fields: storedFields, confidence: storedConfidence } = fieldsFromReceipt(existing);
        const folded = applyAnswers(
          storedFields,
          storedConfidence,
          validateAnswers(args.answers, existing.currency),
        );
        Object.assign(patch, columnsFromFields(folded.updatedFields, existing), {
          confidence: folded.updatedConfidence,
          questionsAsked: generateQuestions(folded.updatedFields, folded.updatedConfidence),
        });
        changed = true;
      }
      if (args.confirmed && existing.status !== "confirmed") {
        patch.status = "confirmed";
        changed = true;
      }

      if (changed) await ctx.db.patch(existing._id, patch);
      return { receiptId: existing._id, alreadySynced: !changed };
    }

    // 5000 lines cap (mirroring ingestSchema.ts)
    if (args.payload.lines.length < 1) {
      throw new ConvexError("Payload must contain at least one line");
    }
    if (args.payload.lines.length > 5000) {
      throw new ConvexError("Too many lines (max 5000)");
    }

    // 8 MB JSON ceiling (mirroring ingestReceipt)
    const payloadBytes = new TextEncoder().encode(JSON.stringify(args.payload)).length;
    if (payloadBytes > 8_000_000) {
      throw new ConvexError("Payload too large (max 8MB)");
    }

    const payload = args.payload as OcrPayload;
    const result = scrapeEngine(payload);

    // The engine reports minor units. Normalise to major units BEFORE folding
    // answers so a user-entered total is not divided by 100 a second time.
    const rawTotal = typeof result.fields.total?.value === "number" ? result.fields.total.value : 0;
    const engineAmount = Math.round(rawTotal) / 100;
    const rawTax = typeof result.fields.tax?.value === "number" ? result.fields.tax.value : undefined;
    const engineTax = rawTax !== undefined ? Math.round(rawTax) / 100 : undefined;
    let fields: typeof result.fields = {
      ...result.fields,
      total: result.fields.total ? { ...result.fields.total, value: engineAmount } : null,
      tax: result.fields.tax && engineTax !== undefined
        ? { ...result.fields.tax, value: engineTax }
        : null,
    };
    let confidence = result.confidence;

    if (args.answers !== undefined) {
      const engineCurrency =
        typeof result.fields.currency?.value === "string"
          ? result.fields.currency.value
          : undefined;
      const folded = applyAnswers(
        fields,
        confidence,
        validateAnswers(args.answers, engineCurrency),
      );
      fields = folded.updatedFields;
      confidence = folded.updatedConfidence;
    }

    const columns = columnsFromFields(fields, {
      amount: engineAmount,
      merchant: "Unknown Merchant",
      category: "other",
      date: undefined,
      tax: engineTax,
      currency: undefined,
    });
    const { amount, merchant, category, date, tax, currency } = columns;

    const receiptId = await ctx.db.insert("receipts", {
      userId,
      amount,
      merchant,
      category,
      date,
      parsedAt: Date.now(),
      geminiModel: "scraper-bot",
      imageMimeType: "application/json",
      imageSizeBytes: 0,
      clientDraftId: args.clientDraftId,
      engine: "scraper-bot",
      confidence,
      tax,
      currency,
      status: args.confirmed ? "confirmed" : "draft",
    });

    return { receiptId, alreadySynced: false };
  },
});

// Scraper Bot: Template & alias snapshot for offline caching
export const templateSnapshot = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      return { templates: [], aliases: [] };
    }

    const templates = await ctx.db
      .query("receiptTemplates")
      .withIndex("by_enabled", (q) => q.eq("enabled", true))
      .take(100);

    let aliases: Doc<"merchantAliases">[] = [];
    if (userId) {
      aliases = await ctx.db
        .query("merchantAliases")
        .withIndex("by_user_and_normalised", (q) => q.eq("userId", userId))
        .take(100);
    }

    return { templates, aliases };
  },
});
