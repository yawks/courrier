import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CaseUpper } from 'lucide-react';
import { MailSourceIcon, SOURCE_ICONS_KEY, sourceIcons, type SourceIcon, type SourceIconValue, type SourceIcons } from '../../features/mail/components/MailSourceIcon';
import { useVault } from '../../shared/security/VaultProvider';

export function MailSourceIconPicker({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const vault = useVault();
  const [selected, setSelected] = useState(() => vault.read<SourceIcons>(SOURCE_ICONS_KEY, {})[accountId]);
  const [status, setStatus] = useState<'' | 'loading' | 'saved' | 'invalid'>('');
  const fileInput = useRef<HTMLInputElement>(null);
  function choose(value?: SourceIconValue) {
    const icons = { ...vault.read<SourceIcons>(SOURCE_ICONS_KEY, {}) };
    if (value) icons[accountId] = value;
    else delete icons[accountId];
    vault.write(SOURCE_ICONS_KEY, icons);
    setSelected(value);
    setStatus('');
  }
  async function upload(file: File) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
      setStatus('invalid'); return;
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
      setStatus('saved');
    } catch { setStatus('invalid'); }
    finally { URL.revokeObjectURL(url); }
  }
  return <fieldset className="config-source-icons" disabled={status === 'loading'} aria-busy={status === 'loading'}>
    <legend>{t('config.mailSourceIcon.label')}</legend>
    <div>{([undefined, ...Object.keys(sourceIcons)] as (SourceIcon | undefined)[]).map(value => {
      const name = t(`config.mailSourceIcon.${value ?? 'initial'}`);
      return <label key={value ?? 'initial'} title={name}>
        <input type="radio" name={`mail-source-icon-${accountId}`} aria-label={name}
          checked={value === selected} onChange={() => choose(value)} />
        {value ? <MailSourceIcon value={value} /> : <CaseUpper size={18} aria-hidden="true" />}
      </label>;
    })}
    {typeof selected === 'object' && <span className="config-source-icon-preview" title={t('config.sourceImage.current')}>
      <MailSourceIcon value={selected} />
    </span>}
    <button type="button" className="btn-ghost" onClick={() => fileInput.current?.click()}>
      {t(typeof selected === 'object' ? 'config.sourceImage.replace' : 'config.sourceImage.upload')}
    </button>
    <input hidden ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" onChange={e => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) void upload(file);
    }} /></div>
    <p className="config-source-image-note">{t('config.sourceImage.hint')}</p>
    {status && <p className="config-source-image-note" role={status === 'invalid' ? 'alert' : 'status'}>{t(`config.sourceImage.${status}`)}</p>}
  </fieldset>;
}
