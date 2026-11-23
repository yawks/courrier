import { AndroidCalendarProvider } from './features/calendar/store/AndroidCalendarProvider';
import MailDraftReceiver from './shared/components/MailDraftReceiver';
import { MailArchiveWorker } from './features/mail/components/MailArchiveWorker';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { QueryPersistenceProvider } from './shared/QueryPersistenceProvider';
import { OfflineMailProvider } from './shared/store/OfflineMailStore';
import { MailNotificationProvider } from './shared/store/MailNotificationStore';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { LayoutProvider, useLayout } from './shared/store/LayoutStore';
import { FontSizeProvider } from './shared/store/FontSizeStore';
import { MailContentRulesProvider } from './shared/store/MailContentRulesStore';
import { SignatureProvider } from './shared/store/SignatureStore';

import { CalendarGroupProvider } from './features/calendar/store/CalendarGroupStore';
import CalendarPage from './features/calendar/CalendarPage';
import { CalendarProvider } from './features/calendar/store/CalendarStore';
import ConfigPage from './pages/ConfigPage';
import { ExchangeAuthProvider } from './shared/store/ExchangeAuthStore';
import { GoogleAuthProvider } from './shared/store/GoogleAuthStore';
import { ImapAuthProvider } from './shared/store/ImapAuthStore';
import { JmapAuthProvider } from './shared/store/JmapAuthStore';
import { LanguageProvider } from './shared/store/LanguageStore';
import { LogoDevTokenProvider } from './shared/store/LogoDevTokenStore';
import MailApp from './features/mail/MailPage';
import { TagProvider } from './features/calendar/store/TagStore';
import { ThemeProvider } from './shared/store/ThemeStore';
import WelcomeScreen from './shared/components/WelcomeScreen';
import { useAppCapabilities } from './shared/hooks/useAppCapabilities';
import { NativeDeepLinks } from './shared/platform/NativeDeepLinks';
import { VaultProvider } from './shared/security/VaultProvider';

// Fenêtre calendrier secondaire (mode windows uniquement, route /calendar)
function CalendarWindowView() {
  const { hasSource } = useAppCapabilities();

  if (!hasSource) return <WelcomeScreen />;

  return <CalendarPage />;
}

function RootView() {
  const { layout, activeTab } = useLayout();
  const { hasSource, hasCalendar, hasMail } = useAppCapabilities();

  if (!hasSource) return <WelcomeScreen />;

  if (layout === 'tabbed') {
    const visibleTab = activeTab === 'calendar' && hasCalendar
      ? 'calendar'
      : activeTab === 'mail' && hasMail
        ? 'mail'
        : hasCalendar ? 'calendar' : 'mail';

    return visibleTab === 'calendar' ? <CalendarPage /> : <MailApp />;
  }

  // En mode fenêtres, la fenêtre principale privilégie le mail lorsqu'il est disponible.
  return hasMail ? <MailApp /> : <CalendarPage />;
}

export default function App() {
  const isCalendarWindow = new URLSearchParams(globalThis.location.search).get('window') === 'calendar';
  return (
    <QueryPersistenceProvider>
      <ThemeProvider>
      <OfflineMailProvider>
      <VaultProvider>
        <LanguageProvider>
        <MailNotificationProvider>
          <FontSizeProvider>
            <MailContentRulesProvider><SignatureProvider>
            <LogoDevTokenProvider>
            <LayoutProvider>
            <GoogleAuthProvider>
              <ExchangeAuthProvider>
                <JmapAuthProvider>
                  <ImapAuthProvider>
                    <CalendarProvider>
                      <AndroidCalendarProvider>
                      <CalendarGroupProvider>
                        <TagProvider>
                          <BrowserRouter>
                            <NativeDeepLinks />
                            <MailDraftReceiver />
                            {!isCalendarWindow && <MailArchiveWorker />}
                            <Routes>
                              <Route path="/" element={isCalendarWindow ? <CalendarWindowView /> : <RootView />} />
                              <Route path="/mail" element={<RootView />} />
                              <Route path="/calendar" element={<CalendarWindowView />} />
                              <Route path="/config" element={<ConfigPage />} />
                            </Routes>
                          </BrowserRouter>
                        </TagProvider>
                      </CalendarGroupProvider>
                      </AndroidCalendarProvider>
                    </CalendarProvider>
                  </ImapAuthProvider>
                </JmapAuthProvider>
              </ExchangeAuthProvider>
            </GoogleAuthProvider>
          </LayoutProvider>
            </LogoDevTokenProvider>
            </SignatureProvider></MailContentRulesProvider>
          </FontSizeProvider>
        </MailNotificationProvider>
      </LanguageProvider>
      </VaultProvider>
      </OfflineMailProvider>
      </ThemeProvider>
      {import.meta.env.DEV && new URLSearchParams(location.search).has('queryDevtools') && <ReactQueryDevtools initialIsOpen={false} />}
    </QueryPersistenceProvider>
  );
}
