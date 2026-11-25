// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SourceIconPicker } from './MailSourceIconPicker';
import { SOURCE_ICONS_KEY } from '../../features/mail/components/MailSourceIcon';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mockVault = {
  data: {} as Record<string, any>,
  read: vi.fn((key: string, fallback: any) => mockVault.data[key] ?? fallback),
  write: vi.fn((key: string, value: any) => {
    mockVault.data[key] = value;
  }),
};

vi.mock('../../shared/security/VaultProvider', () => ({
  useVault: () => mockVault,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

describe('SourceIconPicker', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    mockVault.data = {};
    mockVault.read.mockClear();
    mockVault.write.mockClear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('renders radio options and checks default initial when no icon is saved', async () => {
    await act(async () => root.render(<SourceIconPicker accountId="acc-1" />));

    const radios = container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(radios.length).toBeGreaterThan(1);
    expect(radios[0].checked).toBe(true);
  });

  it('writes chosen icon to vault when a radio button is selected', async () => {
    await act(async () => root.render(<SourceIconPicker accountId="acc-1" />));

    const radios = container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    // Index 1 corresponds to the first predefined icon (e.g. work)
    await act(async () => {
      radios[1].click();
    });

    expect(mockVault.write).toHaveBeenCalledWith(SOURCE_ICONS_KEY, expect.objectContaining({
      'acc-1': expect.any(String),
    }));
  });

  it('deletes icon from vault when default initial radio is selected', async () => {
    mockVault.data[SOURCE_ICONS_KEY] = { 'acc-1': 'work' };

    await act(async () => root.render(<SourceIconPicker accountId="acc-1" />));

    const radios = container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    // radios[0] is the initial/default option
    await act(async () => {
      radios[0].click();
    });

    expect(mockVault.write).toHaveBeenCalledWith(SOURCE_ICONS_KEY, {});
  });

  it('renders custom legend when provided', async () => {
    await act(async () => root.render(<SourceIconPicker accountId="acc-1" legend="Custom Legend" />));

    const legend = container.querySelector('legend');
    expect(legend?.textContent).toBe('Custom Legend');
  });

  it('renders live preview with custom image and removes it when clicking reset', async () => {
    mockVault.data[SOURCE_ICONS_KEY] = {
      'acc-1': { png: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' },
    };

    await act(async () => root.render(<SourceIconPicker accountId="acc-1" accountTitle="Alice" />));

    const img = container.querySelector('.source-icon-picker__custom-img');
    expect(img).not.toBeNull();

    const resetBtn = container.querySelector<HTMLButtonElement>('.source-icon-picker__btn--reset');
    expect(resetBtn).not.toBeNull();

    await act(async () => {
      resetBtn!.click();
    });

    expect(mockVault.write).toHaveBeenCalledWith(SOURCE_ICONS_KEY, {});
  });

  it('handles drag over and drag leave events', async () => {
    await act(async () => root.render(<SourceIconPicker accountId="acc-1" />));

    const fieldset = container.querySelector('fieldset')!;
    await act(async () => {
      fieldset.dispatchEvent(new Event('dragover', { bubbles: true }));
    });
    expect(fieldset.classList.contains('source-icon-picker--dragging')).toBe(true);

    await act(async () => {
      fieldset.dispatchEvent(new Event('dragleave', { bubbles: true }));
    });
    expect(fieldset.classList.contains('source-icon-picker--dragging')).toBe(false);
  });
});
