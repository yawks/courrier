import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMailProviders } from '../hooks/useMailProviders';
import { useStatsArchiveLocation } from '../hooks/useStatsArchiveLocation';
import { loadAccountDays, monday, plusDays } from '../utils/mailStatsArchive';

export function MailArchiveWorker() {
  const location = useStatsArchiveLocation();
  return location ? <ActiveWorker location={location} /> : null;
}

function ActiveWorker({ location }: { location: NonNullable<ReturnType<typeof useStatsArchiveLocation>> }) {
  const { allProviders } = useMailProviders();
  const [notice, setNotice] = useState('');
  const { t } = useTranslation();
  useEffect(() => {
    let active = true, running = false, lastCheck = 0;
    async function check() {
      if (running || !active || Date.now() - lastCheck < 2000) return;
      running = true;
      lastCheck = Date.now();
      const now = new Date();
      const from = plusDays(monday(now), -7);
      try {
        const results = await Promise.allSettled([...allProviders.values()].map(provider =>
          loadAccountDays(provider, [{ from, to: from }], location, now, () => active)));
        if (active && results.some(r => r.status === 'rejected')) setNotice('archiveFailed');
        else if (active && results.some(r => r.status === 'fulfilled' && r.value.created)) setNotice('archiveDone');
      } finally { running = false; }
    }
    const visible = () => { if (document.visibilityState === 'visible') void check(); };
    void check();
    window.addEventListener('focus', visible);
    window.addEventListener('online', visible);
    window.addEventListener('courrier:resume', visible);
    document.addEventListener('visibilitychange', visible);
    // Desktop sleep can suspend timers without changing focus or visibility.
    let tick = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (now - tick > 90_000 || monday(new Date(now)).getTime() !== monday(new Date(tick)).getTime()) visible();
      tick = now;
    }, 60_000);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', visible);
      window.removeEventListener('online', visible);
      window.removeEventListener('courrier:resume', visible);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [allProviders, location]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 6500);
    return () => clearTimeout(timer);
  }, [notice]);
  return notice ? <div className="mail-archive-toast" role={notice === 'archiveFailed' ? 'alert' : 'status'}>{t(`settings.configSync.${notice}`)}</div> : null;
}
