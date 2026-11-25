// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AttachmentPreviewModal } from './AttachmentPreviewModal';

const mocks = vi.hoisted(() => ({ fail: false, scales: [] as number[], destroy: vi.fn(), load: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../utils', () => ({ FileTypeIcon: () => null }));
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => {
    mocks.load();
    return {
      destroy: mocks.destroy,
      promise: Promise.resolve({ numPages: 1, getPage: async () => ({
        getViewport: ({ scale }: { scale: number }) => { mocks.scales.push(scale); return { width: 600 * scale, height: 800 * scale }; },
        render: () => ({ promise: mocks.fail ? Promise.reject(new Error('invalid PDF')) : Promise.resolve() }),
      }) }),
    };
  },
}));

const attachment = { attachment_id: 'pdf', name: 'document.pdf', content_type: 'application/pdf', size: 4, is_inline: false };
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
const button = (key: string) => document.querySelector<HTMLButtonElement>(`[aria-label="mail.office.${key}"]`)!;
const render = async (props = {}) => {
  await act(async () => root.render(<AttachmentPreviewModal attachment={attachment} loading={false} data="dGVzdA==" onClose={() => {}} {...props} />));
};

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.fail = false;
  mocks.scales.length = 0;
  mocks.destroy.mockClear();
  mocks.load.mockClear();
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('decodes plain text using the declared charset, including an empty attachment', async () => {
  const txt = { ...attachment, name: 'notes.txt', content_type: 'text/plain; charset=iso-8859-1' };
  await render({ attachment: txt, data: btoa('café\n<note>') });
  expect(document.querySelector('pre')?.textContent).toBe('café\n<note>');
  expect(document.querySelector('note')).toBeNull();
  await render({ attachment: txt, data: '' });
  expect(document.querySelector('pre')?.textContent).toBe('');
});

it.each([
  ['README.MD', '# Title\n<img src=x>'],
  ['example.ts', 'const tag = "<img src=x>";'],
])('highlights %s while keeping embedded markup inert', async (name, source) => {
  await render({ attachment: { ...attachment, name, content_type: 'application/octet-stream' }, data: btoa(source) });
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(document.querySelector('pre span[class^="hljs-"]')).not.toBeNull();
  expect(document.querySelector('pre')?.textContent).toBe(source);
  expect(document.querySelector('pre img')).toBeNull();
});

it('changes actual PDF canvas dimensions, enforces bounds and resets for another attachment', async () => {
  await render();
  expect(document.querySelector('iframe')).toBeNull();
  expect(document.querySelector('canvas')?.style.width).toBe('600px');
  await act(async () => button('zoomIn').click());
  expect(document.querySelector('canvas')?.style.width).toBe('750px');
  expect(document.querySelector('canvas')?.width).toBe(750);
  expect(document.querySelector('.mail-preview-modal__pdf-toolbar [role="status"]')?.textContent).toBe('125%');
  for (let i = 0; i < 10; i++) await act(async () => button('zoomIn').click());
  expect(button('zoomIn').disabled).toBe(true);
  expect(document.querySelector('canvas')?.style.width).toBe('1800px');
  for (let i = 0; i < 12; i++) await act(async () => button('zoomOut').click());
  expect(button('zoomOut').disabled).toBe(true);
  expect(document.querySelector('canvas')?.style.width).toBe('300px');
  await render({ attachment: { ...attachment, attachment_id: 'other' } });
  expect(document.querySelector('canvas')?.style.width).toBe('600px');
});

it('disables zoom while loading and does not show PDF controls for images', async () => {
  await render({ loading: true, data: null });
  expect(button('zoomIn').disabled).toBe(true);
  expect(button('zoomOut').disabled).toBe(true);
  await render({ attachment: { ...attachment, name: 'image.png', content_type: 'image/png' } });
  expect(document.querySelector('.mail-preview-modal__pdf-toolbar')).toBeNull();
});

it('cleans up obsolete documents without leaving duplicate canvases', async () => {
  await render();
  expect(document.querySelector('canvas')?.style.width).toBe('600px');
  await act(async () => button('zoomIn').click());
  expect(document.querySelector('canvas')?.style.width).toBe('750px');
  expect(document.querySelectorAll('canvas')).toHaveLength(1);
  expect(mocks.destroy).toHaveBeenCalledOnce();
  await act(async () => button('zoomOut').click());
  expect(document.querySelector('canvas')?.style.width).toBe('600px');
});

it('keeps the rendered PDF on repeated size notifications and rerenders on a real resize', async () => {
  let notifyResize: () => void = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notifyResize = callback; }
    observe = vi.fn();
    disconnect = vi.fn();
  });
  await render();
  const canvas = document.querySelector('canvas');
  expect(mocks.load).toHaveBeenCalledOnce();
  for (let i = 0; i < 5; i++) await act(async () => notifyResize());
  expect(document.querySelector('canvas')).toBe(canvas);
  expect(mocks.load).toHaveBeenCalledOnce();
  expect(mocks.destroy).not.toHaveBeenCalled();
  expect(document.querySelector('.mail-preview-modal__pdf-viewport')?.getAttribute('aria-busy')).toBe('false');

  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(480);
  await act(async () => notifyResize());
  expect(document.querySelector('canvas')?.style.width).toBe('480px');
  expect(document.querySelectorAll('canvas')).toHaveLength(1);
  expect(mocks.load).toHaveBeenCalledTimes(2);
  expect(mocks.destroy).toHaveBeenCalledOnce();
});

it('announces rendering errors instead of claiming the preview is ready', async () => {
  mocks.fail = true;
  await render();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('mail.office.error');
  expect(document.querySelector('.mail-preview-modal__pdf-viewport')?.getAttribute('aria-busy')).toBe('false');
});
