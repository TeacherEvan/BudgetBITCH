// app/share-target/route.ts
// PWA Web Share Target endpoint. The manifest declares `share_target` with a
// POST to this route; Android's share sheet posts multipart/form-data and we
// forward the SMS text to the confirm page via a 303 redirect (GET) so the
// result is shareable / refresh-safe and never re-POSTed on reload.
import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// Shared values become part of the redirect Location, so cap them to keep the
// URL bounded. A `File` part is not a valid shared text value and must not be
// cast to string — trimming it used to throw and return a 500.
const MAX_SHARED_TEXT_LENGTH = 4096;

export async function POST(request: NextRequest) {
  let text = '';

  try {
    // Both urlencoded and multipart share posts are parsed by formData(); the
    // original content-type branch was redundant and both paths did the same.
    const params = await request.formData();
    // F36: an empty `text` part must fall through to `url`, and the manifest
    // also declares `title` — take the first non-empty STRING among the three
    // (a File part is never a valid shared text value).
    for (const key of ['text', 'url', 'title']) {
      const value = params.get(key);
      if (typeof value === 'string' && value.trim()) {
        text = value.slice(0, MAX_SHARED_TEXT_LENGTH);
        break;
      }
    }
  } catch {
    text = '';
  }

  const trimmed = text.trim();
  const target = trimmed
    ? `/sms-confirm?text=${encodeURIComponent(trimmed)}`
    : '/sms-confirm';

  return NextResponse.redirect(new URL(target, request.url), 303);
}
