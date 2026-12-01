import type { MailFolder } from '../types';
import { DISPLAY_TO_STATIC } from '../utils';

export function isManageableMailFolder(folder: MailFolder) {
  const id = folder.folder_id.toLowerCase();
  return !id.startsWith('__virtual__:') && !DISPLAY_TO_STATIC[id]
    && !DISPLAY_TO_STATIC[folder.display_name.toLowerCase()]
    && !['sentitems', 'deleteditems', 'archive', 'archives', 'outbox', 'all', 'starred', 'important'].includes(id)
    && !/^archives?$/i.test(folder.display_name);
}
