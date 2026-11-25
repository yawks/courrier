import { type CSSProperties } from 'react';
import { Layers, RefreshCw, Settings } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MailSourceIcon } from '../../mail/components/MailSourceIcon';
import type { CalendarSourceItem } from '../hooks/useCalendarSources';

interface CalendarSourcesSidebarProps {
  readonly sources: CalendarSourceItem[];
  readonly selectedSourceId: string;
  readonly onSelectSource: (id: string) => void;
  readonly loading: boolean;
  readonly onRefresh: () => void | Promise<void>;
}

export function CalendarSourcesSidebar({
  sources,
  selectedSourceId,
  onSelectSource,
  loading,
  onRefresh,
}: CalendarSourcesSidebarProps) {
  const { t } = useTranslation();

  return (
    <nav className="calendar-account-tabs mail-account-tabs" aria-label={t('sidebar.sources', 'Sources')}>
      <div className="mail-account-tabs__accounts">
        <button
          type="button"
          className={`mail-account-tab${selectedSourceId === 'all' ? ' mail-account-tab--active' : ''}`}
          onClick={() => onSelectSource('all')}
          title={t('sidebar.allSources', 'All calendars')}
          aria-label={t('sidebar.allSources', 'All calendars')}
          aria-pressed={selectedSourceId === 'all'}
        >
          <Layers size={16} />
        </button>

        {sources.map((source) => {
          const isSelected = selectedSourceId === source.id;
          return (
            <button
              key={source.id}
              type="button"
              className={`mail-account-tab${isSelected ? ' mail-account-tab--active' : ''}`}
              onClick={() => onSelectSource(source.id)}
              title={source.name}
              aria-label={source.name}
              aria-pressed={isSelected}
              style={{ '--mail-account-color': source.color || 'var(--primary)' } as CSSProperties}
            >
              {source.sourceIcon ? (
                <MailSourceIcon value={source.sourceIcon} fallback={source.initial} />
              ) : source.icon ? (
                source.icon
              ) : (
                source.initial
              )}
            </button>
          );
        })}
      </div>

      <div className="mail-account-tabs__utilities">
        <button
          type="button"
          className="btn-icon app-mobile-header__sync"
          onClick={() => void onRefresh()}
          disabled={loading}
          title={t('header.refresh', 'Refresh')}
          aria-label={t('header.refresh', 'Refresh')}
        >
          <RefreshCw size={18} className={loading ? 'spin' : ''} />
        </button>
        <Link
          to="/config"
          className="btn-icon calendar-header-desktop-action"
          title={t('header.configCalendars', 'Settings')}
          aria-label={t('header.configCalendars', 'Settings')}
        >
          <Settings size={17} />
        </Link>
      </div>
    </nav>
  );
}
