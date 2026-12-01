import { mailCommand as invoke } from '../../../shared/api/mailApi';
import { fileService } from '../../../shared/services/fileService';
import { ImapAccount } from '../../../shared/types';
import { MailAttachment, MailFolder, MailMessage, MailSearchQuery, MailThread } from '../types';
import { MailProvider, ProviderType, SendMailParams, SaveDraftParams, MailItemRef } from './MailProvider';

export class ImapMailProvider implements MailProvider {
  readonly providerType: ProviderType = 'imap' as ProviderType;
  readonly capabilities = { snooze: false, scheduledSend: { supported: false } } as const;
  readonly accountId: string;
  private readonly config: ImapAccount;
  private folderMapping: Record<string, string> = {};

  constructor(config: ImapAccount) {
    this.accountId = config.id;
    this.config = config;
  }

  private resolveFolder(folder: string): string {
    const staticMap: Record<string, string> = {
      inbox: 'INBOX',
      drafts: 'Drafts',
      sentitems: 'Sent',
      deleteditems: 'Trash',
      spam: 'Junk',
    };

    const normalized = folder.toLowerCase();
    const key = normalized === 'trash' ? 'deleteditems' : normalized;
    // Return the mapped folder if found, otherwise return the original (handles dynamic folders)
    return this.folderMapping[key] || staticMap[key] || folder;
  }

  private getBackendConfig() {
    return {
      email: this.config.email,
      imap_server: this.config.imapServer,
      imap_port: this.config.imapPort,
      imap_use_ssl: this.config.imapUseSsl,
      imap_use_starttls: this.config.imapUseStarttls,
      imap_username: this.config.imapUsername,
      imap_password: this.config.imapPassword,
      smtp_server: this.config.smtpServer,
      smtp_port: this.config.smtpPort,
      smtp_use_ssl: this.config.smtpUseSsl,
      smtp_use_starttls: this.config.smtpUseStarttls,
      smtp_username: this.config.smtpUsername,
      smtp_password: this.config.smtpPassword,
    };
  }

  async listThreads(folder: string, maxCount?: number, offset = 0, hasAttachment = false, date?: string): Promise<MailThread[]> {
    if (folder === 'scheduled') return [];
    const targetFolder = this.resolveFolder(folder);
    const threads = await invoke<MailThread[]>('imap_list_threads', {
      config: this.getBackendConfig(),
      folder: targetFolder,
      maxCount,
      offset,
      hasAttachment,
      date,
    });
    // For IMAP, we encode the folder in the conversation_id because UIDs are folder-specific
    return threads.map(t => ({
      ...t,
      conversation_id: `${targetFolder}:${t.conversation_id}`
    }));
  }

  async searchThreads(query: MailSearchQuery, maxCount?: number): Promise<MailThread[]> {
    return this.listThreads(query.folder || 'INBOX', maxCount, 0, query.hasAttachment, query.date);
  }

  async getThreadSnippet(conversationId: string): Promise<string> {
    const separator = conversationId.indexOf(':');
    const folder = separator >= 0 ? conversationId.slice(0, separator) : 'INBOX';
    const ids = separator >= 0 ? conversationId.slice(separator + 1) : conversationId;
    return invoke<string>('imap_get_thread_snippet', {
      config: this.getBackendConfig(), folder, conversationId: ids,
    });
  }

  async getThread(conversationId: string, _includeTrash?: boolean, isDraft = false): Promise<MailMessage[]> {
    const [folder, uid] = conversationId.split(':');
    const targetFolder = folder || 'INBOX';
    const messages = await invoke<MailMessage[]>('imap_get_thread', {
      config: this.getBackendConfig(),
      conversationId: uid,
      folder: targetFolder,
    });
    return Promise.all(messages.map(async message => {
      const itemId = `${targetFolder}:${message.item_id}`;
      return {
        ...message,
        ...(isDraft ? await this.getMessageContent(itemId) : {}),
        item_id: itemId,
        body_loaded: isDraft,
      };
    }));
  }

  async getMessageContent(messageId: string) {
    const separator = messageId.indexOf(':');
    const folder = separator >= 0 ? messageId.slice(0, separator) : 'INBOX';
    const id = separator >= 0 ? messageId.slice(separator + 1) : messageId;
    const message = await invoke<MailMessage>('imap_get_message_content', {
      config: this.getBackendConfig(), folder, messageId: id,
    });
    return {
      body_html: message.body_html,
      body_text: message.body_text,
      ics_mime: message.ics_mime,
      attachments: message.attachments,
      has_attachments: message.has_attachments,
    };
  }

  async manageFolder(action: 'create' | 'rename' | 'delete', folderId: string, name: string): Promise<void> {
    await invoke('imap_manage_folder', { config: this.getBackendConfig(), action, folderId, name });
  }

  async listFolders(): Promise<MailFolder[]> {
    const folders = await invoke<MailFolder[]>('imap_list_folders', {
      config: this.getBackendConfig(),
    });

    // Update mapping based on common folder names if they are not already mapped
    for (const f of folders) {
      const lower = f.display_name.toLowerCase();
      if (lower === 'inbox') this.folderMapping['inbox'] = f.folder_id;
      else if (lower.includes('sent') || lower.includes('envoyé')) this.folderMapping['sentitems'] = f.folder_id;
      else if (lower.includes('trash') || lower.includes('corbeille') || lower.includes('supprimé')) this.folderMapping['deleteditems'] = f.folder_id;
      else if (lower.includes('draft') || lower.includes('brouillon')) this.folderMapping['drafts'] = f.folder_id;
      else if (lower.includes('junk') || lower.includes('spam') || lower.includes('indésirable')) this.folderMapping['spam'] = f.folder_id;
    }

    return folders;
  }

  async sendMail(params: SendMailParams): Promise<void> {
    return invoke<void>('imap_send', {
      config: this.getBackendConfig(),
      to: params.to,
      cc: params.cc || [],
      bcc: params.bcc || [],
      subject: params.subject,
      bodyHtml: params.bodyHtml,
      attachments: params.attachments,
      inReplyTo: params.inReplyTo,
      references: params.references,
    });
  }

  async markRead(items: MailItemRef[]): Promise<void> {
    const byFolder = this.groupByFolder(items);
    for (const [folder, ids] of byFolder.entries()) {
      await invoke<void>('imap_mark_read', {
        config: this.getBackendConfig(),
        folder,
        ids,
      });
    }
  }

  async markUnread(items: MailItemRef[]): Promise<void> {
    const byFolder = this.groupByFolder(items);
    for (const [folder, ids] of byFolder.entries()) {
      await invoke<void>('imap_mark_unread', {
        config: this.getBackendConfig(),
        folder,
        ids,
      });
    }
  }

  private groupByFolder(items: MailItemRef[]): Map<string, string[]> {
    const map = new Map<string, string[]>();
    for (const item of items) {
      const [folder, uid] = item.item_id.split(':');
      const f = folder || 'INBOX';
      if (!map.has(f)) map.set(f, []);
      map.get(f)!.push(uid);
    }
    return map;
  }

  async moveToTrash(itemId: string): Promise<void> {
    const [folder, uid] = itemId.split(':');
    return invoke<void>('imap_move_to_trash', {
      config: this.getBackendConfig(),
      folder: folder || 'INBOX',
      id: uid,
    });
  }

  async permanentlyDelete(itemId: string): Promise<void> {
    const [folder, uid] = itemId.split(':');
    return invoke<void>('imap_permanently_delete', {
      config: this.getBackendConfig(),
      folder: folder || 'INBOX',
      id: uid,
    });
  }

  private groupConversationsByFolder(conversationIds: string[]): Map<string, string[]> {
    const map = new Map<string, string[]>();
    for (const convId of conversationIds) {
      const [folder, uid] = convId.split(':');
      const f = folder || 'INBOX';
      if (!map.has(f)) map.set(f, []);
      map.get(f)!.push(uid);
    }
    return map;
  }

  async bulkMoveToTrash(conversationIds: string[]): Promise<void> {
    if (!conversationIds.length) return;
    for (const [folder, ids] of this.groupConversationsByFolder(conversationIds)) {
      await invoke<void>('imap_bulk_move_to_trash', { config: this.getBackendConfig(), folder, ids });
    }
  }

  async bulkPermanentlyDelete(conversationIds: string[]): Promise<void> {
    if (!conversationIds.length) return;
    for (const [folder, ids] of this.groupConversationsByFolder(conversationIds)) {
      await invoke<void>('imap_bulk_permanently_delete', { config: this.getBackendConfig(), folder, ids });
    }
  }

  async bulkMoveToFolder(_conversationIds: string[], _folderId: string): Promise<void> {
    // IMAP folder move not yet implemented for bulk
  }

  async openAttachment(attachment: MailAttachment): Promise<void> {
    const data = await this.getAttachmentData(attachment);
    fileService.downloadBase64(attachment.name, data, attachment.content_type);
  }

  async getAttachmentData(attachment: MailAttachment): Promise<string> {
    // attachment_id for IMAP is encoded as "folder:messageUid:attachmentIndex"
    const [folder, messageId, attachmentId] = attachment.attachment_id.split(':');
    return invoke<string>('imap_get_attachment_data', {
      config: this.getBackendConfig(),
      folder: folder || 'INBOX',
      messageId,
      attachmentId,
    });
  }

  async saveDraft(params: SaveDraftParams): Promise<string> {
    await this.listFolders();
    return invoke<string>('imap_save_draft', {
      config: this.getBackendConfig(), folder: this.resolveFolder('drafts'),
      params: { ...params, cc: params.cc ?? [], bcc: params.bcc ?? [] },
    });
  }

  async findOrCreateSnoozedFolder(): Promise<string> {
    return 'Snoozed';
  }

  async moveToFolder(_itemId: string, _folderId: string): Promise<void> {
    // Basic move logic would go here
  }

  async snooze(_itemId: string): Promise<string> {
    return 'Snoozed';
  }

  async getInboxUnread(): Promise<number> {
    const inbox = this.resolveFolder('inbox');
    return invoke<number>('imap_get_inbox_unread', {
      config: this.getBackendConfig(),
      folder: inbox,
    });
  }
}
