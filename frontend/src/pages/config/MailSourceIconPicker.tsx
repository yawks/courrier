import {
  type CSSProperties,
  type DragEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  Camera,
  CaseUpper,
  Check,
  ImagePlus,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  MailSourceIcon,
  SOURCE_ICONS_KEY,
  sourceIcons,
  type SourceIcon,
  type SourceIconValue,
  type SourceIcons,
} from '../../features/mail/components/MailSourceIcon';
import { useVault } from '../../shared/security/VaultProvider';

export function SourceIconPicker({
  accountId,
  legend,
  accountColor,
  accountTitle,
}: {
  accountId: string;
  legend?: string;
  accountColor?: string;
  accountTitle?: string;
}) {
  const { t } = useTranslation();
  const vault = useVault();
  const instanceId = useId();
  const [selected, setSelected] = useState(() => vault.read<SourceIcons>(SOURCE_ICONS_KEY, {})[accountId]);
  const [status, setStatus] = useState<'' | 'loading' | 'saved' | 'invalid'>('');
  const [isDragging, setIsDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setSelected(vault.read<SourceIcons>(SOURCE_ICONS_KEY, {})[accountId]);
  }, [vault, accountId]);

  function choose(value?: SourceIconValue) {
    const icons = { ...vault.read<SourceIcons>(SOURCE_ICONS_KEY, {}) };
    if (value) icons[accountId] = value;
    else delete icons[accountId];
    vault.write(SOURCE_ICONS_KEY, icons);
    setSelected(value);
    setStatus('saved');
    setTimeout(() => {
      setStatus((s) => (s === 'saved' ? '' : s));
    }, 2000);
  }

  async function upload(file: File) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
      setStatus('invalid');
      return;
    }
    setStatus('loading');
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 96;
      const ctx = canvas.getContext('2d');
      if (!ctx || !img.naturalWidth || !img.naturalHeight) throw new Error();
      const scale = 96 / Math.max(img.naturalWidth, img.naturalHeight);
      const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
      ctx.drawImage(img, (96 - w) / 2, (96 - h) / 2, w, h);
      choose({ png: canvas.toDataURL('image/png') });
    } catch {
      setStatus('invalid');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function handleDragOver(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  }

  function handleDragLeave(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void upload(file);
  }

  const cleanTitle = accountTitle?.trim();
  const initial = (
    cleanTitle
      ? cleanTitle.charAt(0)
      : accountId.replace(/^(google|exchange|nextcloud):/, '').charAt(0) || 'A'
  ).toUpperCase();

  const isCustomImage = typeof selected === 'object';
  const hasCustomValue = selected !== undefined;

  return (
    <fieldset
      className={`source-icon-picker config-source-icons${isDragging ? ' source-icon-picker--dragging' : ''}`}
      disabled={status === 'loading'}
      aria-busy={status === 'loading'}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <legend className="source-icon-picker__legend">
        {legend ?? t('config.sourceIconPicker.title', 'Icône du compte')}
      </legend>

      <div className="source-icon-picker__header">
        <div
          className="source-icon-picker__avatar-wrap"
          style={{ '--picker-color': accountColor || 'var(--primary)' } as CSSProperties}
          onClick={() => fileInput.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInput.current?.click();
            }
          }}
          title={t('config.sourceImage.upload', 'Importer une image')}
          aria-label={t('config.sourceImage.upload', 'Importer une image')}
        >
          {isCustomImage ? (
            <img src={selected.png} alt="" className="source-icon-picker__custom-img" />
          ) : selected ? (
            <MailSourceIcon value={selected} size={24} />
          ) : (
            <span className="source-icon-picker__initial">{initial}</span>
          )}
          <div className="source-icon-picker__avatar-overlay" aria-hidden="true">
            <Camera size={18} />
          </div>
        </div>

        <div className="source-icon-picker__meta">
          <div className="source-icon-picker__title-row">
            <h4 className="source-icon-picker__title">
              {legend ?? t('config.sourceIconPicker.title', 'Icône du compte')}
            </h4>
            {isCustomImage ? (
              <span className="source-icon-picker__badge source-icon-picker__badge--custom">
                <Sparkles size={11} aria-hidden="true" />
                {t('config.sourceIconPicker.customImageActive', 'Image personnalisée')}
              </span>
            ) : selected ? (
              <span className="source-icon-picker__badge">
                {t(`config.mailSourceIcon.${selected}`)}
              </span>
            ) : (
              <span className="source-icon-picker__badge source-icon-picker__badge--default">
                {t('config.sourceIconPicker.defaultInitial', 'Initiale')}
              </span>
            )}
          </div>

          <p className="source-icon-picker__subtitle">
            {t('config.sourceIconPicker.subtitle', 'Personnalisez l’icône affichée dans la barre latérale')}
          </p>

          <div className="source-icon-picker__actions">
            <button
              type="button"
              className="btn-ghost source-icon-picker__btn"
              onClick={() => fileInput.current?.click()}
            >
              <ImagePlus size={14} aria-hidden="true" />
              <span>{t(isCustomImage ? 'config.sourceImage.replace' : 'config.sourceImage.upload')}</span>
            </button>

            {hasCustomValue && (
              <button
                type="button"
                className="btn-ghost source-icon-picker__btn source-icon-picker__btn--reset"
                onClick={() => choose(undefined)}
                title={t(isCustomImage ? 'config.sourceImage.remove' : 'config.sourceImage.reset')}
              >
                {isCustomImage ? (
                  <Trash2 size={13} aria-hidden="true" />
                ) : (
                  <RotateCcw size={13} aria-hidden="true" />
                )}
                <span>{t(isCustomImage ? 'config.sourceImage.remove' : 'config.sourceImage.reset')}</span>
              </button>
            )}

            <input
              hidden
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void upload(file);
              }}
            />
          </div>
        </div>
      </div>

      <div className="source-icon-picker__body">
        <span className="source-icon-picker__presets-label">
          {t('config.sourceIconPicker.presetsLabel', 'Icônes suggérées')}
        </span>

        <div className="source-icon-picker__chips" role="radiogroup" aria-label={t('config.sourceIconPicker.presetsLabel')}>
          {([undefined, ...Object.keys(sourceIcons)] as (SourceIcon | undefined)[]).map((value) => {
            const name = t(`config.mailSourceIcon.${value ?? 'initial'}`);
            const isChecked = value === selected;
            return (
              <label
                key={value ?? 'initial'}
                className={`source-icon-chip${isChecked ? ' source-icon-chip--active' : ''}`}
                title={name}
              >
                <input
                  type="radio"
                  name={`source-icon-${accountId}-${instanceId}`}
                  aria-label={name}
                  checked={isChecked}
                  onChange={() => choose(value)}
                />
                {value ? (
                  <MailSourceIcon value={value} size={18} />
                ) : (
                  <CaseUpper size={18} aria-hidden="true" />
                )}
              </label>
            );
          })}
        </div>
      </div>

      <div className="source-icon-picker__footer">
        <p className="source-icon-picker__note">
          {isDragging ? t('config.sourceIconPicker.dropHint') : t('config.sourceImage.hint')}
        </p>

        {status === 'loading' && (
          <p className="source-icon-picker__status source-icon-picker__status--loading" role="status">
            <Loader2 size={13} className="spin" aria-hidden="true" />
            <span>{t('config.sourceImage.loading')}</span>
          </p>
        )}
        {status === 'invalid' && (
          <p className="source-icon-picker__status source-icon-picker__status--error" role="alert">
            <AlertCircle size={13} aria-hidden="true" />
            <span>{t('config.sourceImage.invalid')}</span>
          </p>
        )}
        {status === 'saved' && (
          <p className="source-icon-picker__status source-icon-picker__status--saved" role="status">
            <Check size={13} aria-hidden="true" />
            <span>{t('config.sourceImage.saved')}</span>
          </p>
        )}
      </div>
    </fieldset>
  );
}

export const MailSourceIconPicker = SourceIconPicker;
