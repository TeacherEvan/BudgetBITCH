// components/settings/support-card.tsx
'use client';

import { Heart, ExternalLink } from 'lucide-react';
import { useTranslations } from 'next-intl';

// Shared donation hub across all of Evan's apps. `?game=` only tags the visit
// for attribution; the hub itself (Paystack cards/EFT, Ko-fi, Wise) owns all
// payment rails, so this component is a plain link and nothing more.
const SUPPORT_HUB_URL = 'https://shape-keeper.vercel.app/donate.html?game=budget-boss';

export function SupportCard() {
  const t = useTranslations('support');

  return (
    <section id="settings-support" className="scroll-mt-24">
      <a
        href={SUPPORT_HUB_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm font-medium text-white/70 transition-colors hover:border-[rgba(201,150,12,0.4)] hover:text-[#E8B020] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9960C] focus-visible:ring-offset-2 focus-visible:ring-offset-black"
      >
        <span className="flex items-center gap-2">
          <Heart className="h-4 w-4 text-[#C9960C]" aria-hidden="true" />
          {t('cta')}
        </span>
        <span className="flex items-center gap-1.5 text-xs text-white/40">
          {t('newTab')}
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
      </a>
    </section>
  );
}
