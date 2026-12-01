use serde::{Deserialize, Serialize};

pub fn validate_folder_change(action: &str, name: &str) -> Result<(), String> {
    if !matches!(action, "create" | "rename" | "delete") {
        return Err("folder_invalid_action".into());
    }
    if action != "delete" && (name.trim().is_empty() || name.chars().any(|c| c.is_control() || c == '/')) {
        return Err("folder_invalid_name".into());
    }
    Ok(())
}

pub fn is_protected_folder(name: &str) -> bool {
    matches!(name.to_lowercase().as_str(),
        "inbox" | "sent" | "sentitems" | "sent items" | "drafts" | "trash" | "deleteditems" |
        "deleted items" | "junk" | "junkemail" | "spam" | "snoozed" | "scheduled" |
        "archive" | "archives" | "outbox" | "boîte de réception" | "brouillons" |
        "envoyés" | "éléments envoyés" | "corbeille" | "éléments supprimés" | "indésirables")
}

// ── Canonical shared types ─────────────────────────────────────────────────────

#[derive(Serialize, Debug, Clone)]
pub struct MailThread {
    pub conversation_id: String,
    pub topic: String,
    pub snippet: String,
    pub last_delivery_time: String,
    pub message_count: u32,
    pub unread_count: u32,
    pub from_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_email: Option<String>,
    pub has_attachments: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub to_recipients: Vec<MailRecipient>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cc_recipients: Vec<MailRecipient>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unique_senders: Vec<MailRecipient>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snoozed_until: Option<String>,
}

#[derive(Serialize, Debug, Clone)]
pub struct MailMessage {
    pub item_id: String,
    pub change_key: String,
    pub subject: String,
    pub from_name: Option<String>,
    pub from_email: Option<String>,
    pub to_recipients: Vec<MailRecipient>,
    pub cc_recipients: Vec<MailRecipient>,
    pub body_html: String,
    pub date_time_received: String,
    pub is_read: bool,
    pub has_attachments: bool,
    pub attachments: Vec<MailAttachment>,
    /// ICS text extracted from a calendar MIME part (EWS meeting requests).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ics_mime: Option<String>,
    /// True when the message is a draft (EWS only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_draft: Option<bool>,
    /// Plain-text body for quote-marker detection.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body_text: Option<String>,
    /// RFC 5322 Message-ID (JMAP only, used for threading).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    /// RFC 5322 References header (JMAP only, used for threading).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub references: Option<String>,
}

#[derive(Serialize, Debug, Clone)]
pub struct MailRecipient {
    pub name: Option<String>,
    pub email: String,
}

#[derive(Serialize, Debug, Clone)]
pub struct MailFolder {
    pub folder_id: String,
    pub display_name: String,
    pub total_count: u32,
    pub unread_count: u32,
}

#[derive(Serialize, Debug, Clone)]
pub struct MailAttachment {
    pub attachment_id: String,
    pub name: String,
    pub content_type: String,
    pub size: u64,
    pub is_inline: bool,
}

/// Minimal item reference used by mark-read / mark-unread / move commands.
/// `folder` is never sent from TypeScript — it is set by the Rust IMAP adapter
/// before calling the provider, since IMAP requires a folder context.
#[derive(Deserialize, Debug)]
pub struct MailItemRef {
    pub item_id: String,
    pub change_key: String,
    pub conversation_id: Option<String>,
    #[serde(skip)]
    pub folder: Option<String>,
}

/// A file attachment supplied by the frontend composer (base64-encoded content).
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComposerAttachment {
    pub name: String,
    pub content_type: String,
    pub data: String,
    pub is_inline: Option<bool>,
    pub content_id: Option<String>,
}

/// Normalize search aliases without changing case-sensitive provider folder IDs.
pub fn search_folder_key(folder: &str) -> &str {
    match folder.to_ascii_lowercase().as_str() {
        "inbox" => "inbox",
        "sent" | "sentitems" => "sentitems",
        "trash" | "deleteditems" => "deleteditems",
        "draft" | "drafts" => "drafts",
        "junk" | "spam" => "spam",
        _ => folder,
    }
}

#[cfg(test)]
mod search_folder_tests {
    use super::search_folder_key;

    #[test]
    fn folder_management_validates_names_and_protects_system_folders() {
        for name in ["", "  ", "Parent/Child", "name\r\ninjection", "bad\u{7f}"] {
            assert!(super::validate_folder_change("create", name).is_err());
            assert!(super::validate_folder_change("rename", name).is_err());
        }
        assert!(super::validate_folder_change("create", "Équipe & clients").is_ok());
        assert!(super::validate_folder_change("delete", "").is_ok());
        assert!(super::validate_folder_change("invalid", "Clients").is_err());
        for name in ["INBOX", "Drafts", "Corbeille", "Snoozed", "Archive"] {
            assert!(super::is_protected_folder(name));
        }
        assert!(!super::is_protected_folder("Clients"));
    }

    #[test]
    fn resolves_aliases_and_preserves_provider_ids() {
        for (input, expected) in [
            ("Trash", "deleteditems"),
            ("TRASH", "deleteditems"),
            ("DeletedItems", "deleteditems"),
            ("INBOX", "inbox"),
            ("Sent", "sentitems"),
            ("Draft", "drafts"),
            ("Junk", "spam"),
            ("AAMkAGCaseSensitiveId", "AAMkAGCaseSensitiveId"),
        ] {
            assert_eq!(search_folder_key(input), expected);
        }
    }

    #[test]
    fn draft_keys_are_stable_and_cannot_inject_headers_or_queries() {
        use super::draft_message_id;
        assert_eq!(draft_message_id(Some("save-123")).unwrap().as_deref(),
            Some("<courrier-draft-save-123@local>"));
        assert_eq!(draft_message_id(None).unwrap(), None);
        for key in ["", "bad\r\nBcc: injected", "bad\"query", "bad<id>"] {
            assert!(draft_message_id(Some(key)).is_err());
        }
    }
}

/// Structured search query forwarded from the TypeScript provider.
#[derive(Deserialize, Debug)]
pub struct MailSearchQuery {
    #[serde(rename = "hasAttachment")]
    pub has_attachment: Option<bool>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub cc: Option<String>,
    pub bcc: Option<String>,
    pub subject: Option<String>,
    /// Free-text search in body/subject.
    pub text: Option<String>,
    /// Well-known folder key or arbitrary provider folder ID.
    pub folder: Option<String>,
    /// 'today', 'yesterday', or 'YYYY-MM-DD'.
    pub date: Option<String>,
    #[serde(rename = "dateRange")]
    pub date_range: Option<[i64; 2]>,
}

#[derive(Serialize, Debug, Clone)]
pub struct MailIdentity {
    pub id: String,
    pub name: String,
    pub email: String,
    pub may_delete: bool,
}

#[derive(Serialize, Debug, Clone)]
pub struct Contact {
    pub email: String,
    pub name: Option<String>,
    pub source: Option<String>,
}

pub struct SendMailParams {
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: String,
    pub body_html: String,
    /// Item to reply to or forward (EWS only).
    pub reply_to_item_id: Option<String>,
    pub reply_to_change_key: Option<String>,
    pub attachments: Option<Vec<ComposerAttachment>>,
    pub is_forward: Option<bool>,
    /// Sending identity (JMAP only).
    pub identity_id: Option<String>,
    /// RFC 5322 In-Reply-To value used for threading.
    pub in_reply_to: Option<String>,
    /// RFC 5322 References chain used for threading.
    pub references: Option<String>,
    /// Server-side delivery date (RFC 3339), or immediate when omitted.
    pub send_at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDraftParams {
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: String,
    pub body_html: String,
    pub attachments: Option<Vec<ComposerAttachment>>,
    pub from_identity_id: Option<String>,
    pub save_key: Option<String>,
}

pub fn draft_message_id(key: Option<&str>) -> Result<Option<String>, String> {
    key.map(|key| {
        if key.is_empty() || key.len() > 80 || !key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-') {
            return Err("Invalid draft save key".to_string());
        }
        Ok(format!("<courrier-draft-{key}@local>"))
    }).transpose()
}

impl From<SaveDraftParams> for SendMailParams {
    fn from(draft: SaveDraftParams) -> Self {
        Self {
            to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject,
            body_html: draft.body_html, attachments: draft.attachments,
            identity_id: draft.from_identity_id, reply_to_item_id: None,
            reply_to_change_key: None, is_forward: None, in_reply_to: None,
            references: None, send_at: None,
        }
    }
}

// ── Trait ─────────────────────────────────────────────────────────────────────

/// Contract that every mail backend must satisfy.
/// Add a new provider by creating a struct and implementing this trait.
/// Methods with default bodies return `Err("not_supported")` — override only what
/// the backend actually supports.
pub trait MailProvider {
    // ── Required ──────────────────────────────────────────────────────────────

    async fn list_folders(&self) -> Result<Vec<MailFolder>, String>;
    async fn get_inbox_unread(&self) -> Result<u32, String>;
    async fn list_threads(
        &self,
        folder: &str,
        max_count: Option<u32>,
    ) -> Result<Vec<MailThread>, String>;
    async fn get_thread(
        &self,
        conversation_id: &str,
        include_trash: Option<bool>,
        is_draft: Option<bool>,
        include_drafts: Option<bool>,
    ) -> Result<Vec<MailMessage>, String>;
    async fn mark_read(&self, items: &[MailItemRef]) -> Result<(), String>;
    async fn mark_unread(&self, items: &[MailItemRef]) -> Result<(), String>;
    async fn move_to_trash(&self, item_id: &str) -> Result<(), String>;
    async fn permanently_delete(&self, item_id: &str) -> Result<(), String>;
    async fn bulk_move_to_trash(&self, item_ids: Vec<String>) -> Result<(), String>;
    async fn bulk_permanently_delete(&self, item_ids: Vec<String>) -> Result<(), String>;
    async fn send_mail(&self, params: SendMailParams) -> Result<(), String>;
    /// `message_id` and `folder` are only used by IMAP (which needs both to locate
    /// the body section). EWS and JMAP pass `None` for these.
    async fn get_attachment_data(
        &self,
        attachment_id: &str,
        message_id: Option<&str>,
        folder: Option<&str>,
    ) -> Result<String, String>;

    // ── Optional (default: not_supported) ─────────────────────────────────────

    async fn search_threads(
        &self,
        _query: &MailSearchQuery,
        _max_count: Option<u32>,
    ) -> Result<Vec<MailThread>, String> {
        Err("not_supported".to_string())
    }
    async fn save_draft(&self, _params: SaveDraftParams) -> Result<String, String> {
        Err("not_supported".to_string())
    }
    async fn open_attachment(&self, _attachment_id: &str, _filename: &str) -> Result<(), String> {
        Err("not_supported".to_string())
    }
    async fn move_to_folder(&self, _item_id: &str, _folder_id: &str) -> Result<(), String> {
        Err("not_supported".to_string())
    }
    async fn bulk_move_to_folder(
        &self,
        _item_ids: Vec<String>,
        _folder_id: &str,
    ) -> Result<(), String> {
        Err("not_supported".to_string())
    }
    async fn find_or_create_snoozed_folder(&self) -> Result<String, String> {
        Err("not_supported".to_string())
    }
    async fn snooze(&self, _item_id: &str) -> Result<String, String> {
        Err("not_supported".to_string())
    }
    async fn list_identities(&self) -> Result<Vec<MailIdentity>, String> {
        Err("not_supported".to_string())
    }
    async fn search_contacts(
        &self,
        _query: &str,
        _max_count: Option<u32>,
    ) -> Result<Vec<Contact>, String> {
        Err("not_supported".to_string())
    }
    /// Returns the contact photo as a base64-encoded string (JPEG/PNG), or `None` if unavailable.
    async fn get_contact_photo(&self, _email: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
}
