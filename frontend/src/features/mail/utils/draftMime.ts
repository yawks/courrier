import type { SaveDraftParams } from '../providers/MailProvider';

const header = (value: string) => value.replace(/[\r\n]/g, ' ');
const base64 = (value: string) => {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};
const wrap = (value: string) => value.match(/.{1,76}/g)?.join('\r\n') ?? '';

export function buildDraftMime(params: SaveDraftParams): string {
  const headers = [
    `To: ${params.to.map(header).join(', ')}`,
    ...(params.cc?.length ? [`Cc: ${params.cc.map(header).join(', ')}`] : []),
    ...(params.bcc?.length ? [`Bcc: ${params.bcc.map(header).join(', ')}`] : []),
    ...(params.fromIdentityId ? [`From: ${header(params.fromIdentityId)}`] : []),
    `Subject: =?UTF-8?B?${base64(params.subject)}?=`,
    'MIME-Version: 1.0',
    ...(params.saveKey ? [`Message-ID: <courrier-draft-${header(params.saveKey)}@local>`] : []),
  ];
  const html = 'Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n'
    + wrap(base64(params.bodyHtml));
  if (!params.attachments?.length) return headers.join('\r\n') + '\r\n' + html;
  const boundary = `courrier-draft-${crypto.randomUUID()}`;
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  const parts = [html, ...params.attachments.map(attachment => {
    const filename = header(attachment.name).replace(/["\\]/g, '_');
    return [
      `Content-Type: ${header(attachment.contentType)}`,
      `Content-Disposition: ${attachment.isInline ? 'inline' : 'attachment'}; filename="${filename}"`,
      ...(attachment.contentId ? [`Content-ID: <${header(attachment.contentId).replace(/[<>]/g, '')}>`] : []),
      'Content-Transfer-Encoding: base64', '', wrap(attachment.data.replace(/\s/g, '')),
    ].join('\r\n');
  })];
  return headers.join('\r\n') + '\r\n\r\n'
    + parts.map(part => `--${boundary}\r\n${part}`).join('\r\n') + `\r\n--${boundary}--\r\n`;
}
