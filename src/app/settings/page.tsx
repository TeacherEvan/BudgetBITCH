// app/settings/page.tsx
'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import {
  Globe,
  Palette,
  Shield,
  Download,
  Users,
  Settings,
  ArrowLeft,
  User,
  Newspaper,
  LogOut,
  X,
} from 'lucide-react';
import { useAuthActions } from '@convex-dev/auth/react';
import { useWizardProfile } from '@/hooks/use-local-db';
import { useCriticalExpense } from '@/hooks/use-critical-expense';
import { useSharedBoard } from '@/hooks/use-shared-board';
import { useDisplayPrefs } from '@/hooks/use-display-prefs';
import { useNewsPrefs } from '@/hooks/use-news-prefs';
import { useDisplayDetection } from '@/hooks/use-display-detection';
import { Button } from '@/components/ui/button';
import { RequireAuth } from '@/components/auth/require-auth';
import { useCurrencyOverride } from '@/hooks/use-currency-override';
import { AccountSettingsCard } from '@/components/settings/account-settings-card';
import { PreferenceSettingsCard } from '@/components/settings/preference-settings-card';
import { PartnerSharingCard } from '@/components/settings/partner-sharing-card';
import { DataBackupCard } from '@/components/settings/data-backup-card';
import { SupportCard } from '@/components/settings/support-card';
import { notify } from '@/lib/ui/notice';

import { BugReportModal } from '@/components/bug-report/bug-report-modal';
import { AdminBugReports } from '@/components/admin/admin-bug-reports';
import { useQuery } from 'convex/react';
import { api } from '../../../convex/_generated/api';
import { Bug } from 'lucide-react';

type SettingsLocale = string;

export default function SettingsPage() {
  const localeRaw = useLocale();
  const locale: SettingsLocale = localeRaw === 'th' ? 'th' : 'en';
  const router = useRouter();
  const { signOut } = useAuthActions();

  const handleSignOut = async () => {
    try {
      await signOut();
      await (await import("@/lib/db/data-owner")).clearLocalDataOnSignOut();
      router.replace('/');
    } catch (e) {
      console.error('Sign out failed:', e);
      notify('Sign out failed. Please try again.', 'error');
    }
  };

  // `window.close()` is a no-op for any tab the script did not open, so the
  // button used to do nothing at all in a normal browser. Only offer it where
  // it can actually work, and tell the user when it cannot.
  const closeProbeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (closeProbeTimer.current) clearTimeout(closeProbeTimer.current);
    },
    [],
  );
  const handleCloseApp = () => {
    const before = Date.now();
    window.close();
    // If we are still alive a tick later the platform refused to close us.
    if (closeProbeTimer.current) clearTimeout(closeProbeTimer.current);
    closeProbeTimer.current = setTimeout(() => {
      if (Date.now() - before >= 0 && !window.closed) {
        notify('Your browser will not let the app close this window — close the tab manually.', 'info');
      }
    }, 300);
  };

  const { profile, clear: clearProfile } = useWizardProfile();
  const { commitment } = useCriticalExpense();
  const shared = useSharedBoard();
  const { graphType, setGraphType, accentColor, setAccentColor } = useDisplayPrefs();
  const { isGenreEnabled, toggleGenre } = useNewsPrefs();
  const { override, setOverride } = useCurrencyOverride();
  const { isStandalone } = useDisplayDetection();

  const [showBugModal, setShowBugModal] = useState(false);
  const currentUser = useQuery(api.feedback.getCurrentUser);
  const amAdmin = useQuery(api.feedback.isAdmin);
  const isAdmin = amAdmin === true;

  const [lastSync, setLastSync] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      try {
        return localStorage.getItem('budgetbitch:lastSync');
      } catch {
        return null;
      }
    }
    return null;
  });

  return (
    <RequireAuth>
      <div className="min-h-screen bg-black">
        <header className="sticky top-0 z-40 bg-black/95 backdrop-blur-xl border-b border-white/10">
          <div className="max-w-4xl mx-auto px-4 py-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => router.push('/dashboard')}
                aria-label={'Back'}
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 text-white/70 transition-colors hover:border-[rgba(201,150,12,0.4)] hover:text-[#E8B020]"
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
              <h1 className="text-xl font-bold text-white">
                {'Settings'}
              </h1>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={handleSignOut}
              className="flex items-center gap-1.5 border-rose-500/30 text-rose-400 hover:bg-rose-500/10 hover:text-rose-300"
            >
              <LogOut className="h-4 w-4" />
              <span>{'Sign Out'}</span>
            </Button>
            {isStandalone && (
              <Button
                variant="secondary"
                size="sm"
                onClick={handleCloseApp}
                title={'Best-effort: closes the standalone app window if the platform allows it'}
                className="flex items-center gap-1.5 border-white/10 text-white/60 hover:bg-white/5 hover:text-white"
              >
                <X className="h-4 w-4" />
                <span>{'Close'}</span>
              </Button>
            )}
          </div>

          {/* Section nav tabs */}
          <nav
            aria-label="Settings sections"
            className="max-w-4xl mx-auto px-4 pb-3 flex gap-1 overflow-x-auto scrollbar-none"
          >
            {(
              [
                { id: 'general', label: { en: 'General' }, icon: <Globe className="w-3.5 h-3.5" /> },
                { id: 'profile', label: { en: 'Profile' }, icon: <User className="w-3.5 h-3.5" /> },
                { id: 'display', label: { en: 'Display' }, icon: <Palette className="w-3.5 h-3.5" /> },
                { id: 'news', label: { en: 'News' }, icon: <Newspaper className="w-3.5 h-3.5" /> },
                { id: 'data', label: { en: 'Data' }, icon: <Download className="w-3.5 h-3.5" /> },
                { id: 'shared', label: { en: 'Shared Board' }, icon: <Users className="w-3.5 h-3.5" /> },
                { id: 'privacy', label: { en: 'Privacy' }, icon: <Shield className="w-3.5 h-3.5" /> },
                { id: 'feedback', label: { en: 'Feedback' }, icon: <Settings className="w-3.5 h-3.5" /> },
              ] as const
            ).map((tab) => (
              <a
                key={tab.id}
                href={`#settings-${tab.id}`}
                className="flex items-center gap-1.5 whitespace-nowrap rounded-full border border-white/10 px-3 py-1.5 text-xs font-medium text-white/60 transition-colors hover:border-[rgba(201,150,12,0.4)] hover:text-[#E8B020] flex-shrink-0"
              >
                {tab.icon}
                {tab.label.en}
              </a>
            ))}
          </nav>
        </header>

        <main className="max-w-4xl mx-auto px-4 py-6 space-y-10 pb-24">
          <PreferenceSettingsCard
            locale={locale}
            override={override}
            setOverride={setOverride}
            graphType={graphType}
            setGraphType={setGraphType}
            accentColor={accentColor}
            setAccentColor={setAccentColor}
            isGenreEnabled={isGenreEnabled}
            toggleGenre={toggleGenre}
          />

          <AccountSettingsCard
            locale={locale}
            profile={profile}
            override={override}
            clearProfile={clearProfile}
          />

          <PartnerSharingCard
            locale={locale}
            shared={shared}
          />

          <DataBackupCard
            locale={locale}
            lastSync={lastSync}
            setLastSync={setLastSync}
            clearProfile={clearProfile}
            commitment={commitment}
            profile={profile}
            override={override}
          />

          {/* Feedback / Bug report section */}
          <section id="settings-feedback" className="scroll-mt-24">
            <h2 className="text-xs font-bold uppercase tracking-[0.15em] text-[#C9960C] mb-4">
              {'Report Bug & Feedback'}
            </h2>
            <div className="p-4 rounded-2xl border border-white/10 bg-white/5 space-y-3">
              <p className="text-sm text-white/60">
                {'Found a bug or issue? Report to the in-app admin dashboard with attached 20 action logs.'}
              </p>
              <Button
                variant="primary"
                className="w-full gap-2 justify-center bg-amber-400 text-black hover:bg-amber-300 font-semibold"
                onClick={() => setShowBugModal(true)}
              >
                <Bug className="w-4 h-4" />
                {'Report Bug (with 20 Action Logs)'}
              </Button>
            </div>
          </section>

          {/* Support link — a single outbound link to the shared donation hub. */}
          <SupportCard />

          {/* Admin Dashboard view (visible to ewieboth@gmail.com) */}
          {isAdmin && (
            <div className="pt-6 border-t border-amber-400/20">
              <AdminBugReports locale={locale} />
            </div>
          )}

          {/* Close / Exit — only meaningful in PWA / standalone mode where the
              browser's own close control is hidden. In a normal tab
              window.close() is a no-op, so we don't render a dead button. */}
          {isStandalone && (
            <section className="pt-6">
              <div className="p-4 rounded-2xl border border-white/10 bg-white/5 space-y-3">
                <p className="text-sm text-white/60">
                  {'Close the app (useful in PWA / standalone mode where the window close control is hidden).'}
                </p>
                <Button
                  variant="secondary"
                  className="w-full gap-2 justify-center"
                  onClick={handleCloseApp}
                >
                  {'Close App'}
                </Button>
              </div>
            </section>
          )}
        </main>

        <BugReportModal
          isOpen={showBugModal}
          onClose={() => setShowBugModal(false)}
          userEmail={currentUser?.email || undefined}
          locale={locale}
        />
      </div>
    </RequireAuth>
  );
}
