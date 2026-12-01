use crate::mail_provider::*;
use base64::Engine;
use chrono::DateTime;
use futures::future::join_all;
use jmap_client::client::{Client, Credentials};
use jmap_client::email::query::Comparator as EmailComparator;
use jmap_client::email::query::Filter as EmailFilter;
use jmap_client::email::Property as EmailProperty;
use jmap_client::email_submission::query::Comparator as SubmissionComparator;
use jmap_client::email_submission::Property as SubmissionProperty;
use jmap_client::mailbox::Role;
use jmap_client::URI;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Mutex;

const SINGLE_EMAIL_THREAD_PREFIX: &str = "__jmap_email__:";

fn search_date_filters(query: &MailSearchQuery) -> Result<Vec<EmailFilter>, String> {
    if query.date.is_none() {
        return Ok(Vec::new());
    }
    let [start, end] = query.date_range.ok_or("Missing date search bounds")?;
    if start >= end || [start, end].iter().any(|&t| DateTime::from_timestamp(t, 0).is_none()) {
        return Err("Invalid date search bounds".into());
    }
    Ok(vec![EmailFilter::after(start), EmailFilter::before(end)])
}

#[test]
fn date_search_restricts_received_at_to_the_requested_local_day() {
    use serde_json::json;
    let bounds = ["2026-11-18T23:00:00Z", "2026-11-19T23:00:00Z"];
    let query = serde_json::from_value(json!({
        "date": "2026-11-19", "dateRange": bounds.map(|s| DateTime::parse_from_rfc3339(s).unwrap().timestamp())
    })).unwrap();
    assert_eq!(serde_json::to_value(search_date_filters(&query).unwrap()).unwrap(),
        json!([{"after": bounds[0]}, {"before": bounds[1]}]));
}

fn single_email_thread_id(email_id: &str) -> String {
    format!("{SINGLE_EMAIL_THREAD_PREFIX}{email_id}")
}

fn single_email_id(thread_id: &str) -> Option<&str> {
    thread_id.strip_prefix(SINGLE_EMAIL_THREAD_PREFIX)
}

fn matches_message_scope(scope: &str, deleted: bool) -> bool {
    match scope {
        "active" => !deleted,
        "trash" => deleted,
        _ => true,
    }
}

#[test]
fn deleted_history_scope_never_mixes_deleted_and_active_messages() {
    assert!(matches_message_scope("active", false));
    assert!(!matches_message_scope("active", true));
    assert!(matches_message_scope("trash", true));
    assert!(!matches_message_scope("trash", false));
    assert!(matches_message_scope("all", false));
    assert!(matches_message_scope("all", true));
}

#[derive(Deserialize, Debug, Clone)]
pub struct JmapConfig {
    pub email: String,
    pub session_url: String,
    pub token: String,
    pub auth_type: Option<String>,
    pub color: Option<String>,
    pub fastmail_token: Option<String>,
    pub fastmail_cookie: Option<String>,
    /// Internal cursor used only by jmap_list_threads; never persisted in an account.
    #[serde(default)]
    pub list_offset: u32,
    #[serde(default)]
    pub load_message_bodies: bool,
    #[serde(default)]
    pub single_message_id: Option<String>,
    /// Internal read scope for the conversation reader, never persisted.
    #[serde(default)]
    pub message_scope: Option<String>,
}

// ── Persistent client + folder-ID cache ──────────────────────────────────────

pub struct JmapClientState {
    /// One Arc<Client> per account (key = session_url|token). Connecting is
    /// expensive (well-known fetch + auth), so we reuse across commands.
    clients: Mutex<HashMap<String, Arc<Client>>>,
    /// Maps role/name strings ("inbox", "sentitems", "deleteditems", "drafts",
    /// "snoozed") to JMAP mailbox IDs, per account. Avoids a Mailbox/get
    /// round-trip on every list_threads / move_to_trash / etc.
    folder_ids: Mutex<HashMap<String, HashMap<String, String>>>,
}

impl JmapClientState {
    pub fn new() -> Self {
        Self {
            clients: Mutex::new(HashMap::new()),
            folder_ids: Mutex::new(HashMap::new()),
        }
    }
}

pub struct JmapProvider {
    config: JmapConfig,
    state: Arc<JmapClientState>,
}

fn account_key(config: &JmapConfig) -> String {
    format!("{}|{}", config.session_url, config.token)
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn extract_host(url: &str) -> Option<String> {
    let after_scheme = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let host = after_scheme.split('/').next().filter(|h| !h.is_empty())?;
    Some(host.to_string())
}

fn jmap_base_url(session_url: &str) -> String {
    if let Some(after_scheme) = session_url
        .strip_prefix("https://")
        .or_else(|| session_url.strip_prefix("http://"))
    {
        let scheme = if session_url.starts_with("https") {
            "https"
        } else {
            "http"
        };
        let host = after_scheme.split('/').next().unwrap_or(after_scheme);
        return format!("{}://{}", scheme, host);
    }
    session_url.to_string()
}

fn timestamp_to_rfc3339(ts: i64) -> String {
    DateTime::from_timestamp(ts, 0)
        .map(|dt| dt.to_rfc3339())
        .unwrap_or_default()
}

fn sanitise_mime_header(value: &str) -> String {
    value.replace(['\r', '\n'], " ")
}

fn wrap_base64(value: &str) -> String {
    value
        .as_bytes()
        .chunks(76)
        .map(|chunk| std::str::from_utf8(chunk).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("\r\n")
}

pub(crate) fn build_mime_message(from: &str, params: &SendMailParams) -> Result<Vec<u8>, String> {
    let mut headers = format!(
        "From: {}\r\nTo: {}\r\nSubject: {}\r\nMIME-Version: 1.0\r\n",
        sanitise_mime_header(from),
        params
            .to
            .iter()
            .map(|v| sanitise_mime_header(v))
            .collect::<Vec<_>>()
            .join(", "),
        sanitise_mime_header(&params.subject),
    );
    if !params.cc.is_empty() {
        headers.push_str(&format!(
            "Cc: {}\r\n",
            params
                .cc
                .iter()
                .map(|v| sanitise_mime_header(v))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    if !params.bcc.is_empty() {
        headers.push_str(&format!(
            "Bcc: {}\r\n",
            params
                .bcc
                .iter()
                .map(|v| sanitise_mime_header(v))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    if let Some(ref value) = params.in_reply_to {
        headers.push_str(&format!("In-Reply-To: {}\r\n", sanitise_mime_header(value)));
    }
    if let Some(ref value) = params.references {
        headers.push_str(&format!("References: {}\r\n", sanitise_mime_header(value)));
    }
    if let Some(ref value) = params.send_at {
        let date = chrono::DateTime::parse_from_rfc3339(value)
            .map_err(|e| format!("Invalid scheduled-send date: {e}"))?;
        headers.push_str(&format!("Date: {}\r\n", date.to_rfc2822()));
    }

    let body = params.body_html.replace('\r', "").replace('\n', "\r\n");
    let attachments = params.attachments.as_deref().unwrap_or_default();
    if attachments.is_empty() {
        headers.push_str("Content-Type: text/html; charset=utf-8\r\n\r\n");
        return Ok(format!("{}{}", headers, body).into_bytes());
    }

    let boundary = format!(
        "calendar-desktop-{}",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
    );
    headers.push_str(&format!(
        "Content-Type: multipart/mixed; boundary=\"{}\"\r\n\r\n",
        boundary
    ));
    let mut message = format!(
        "{}--{}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n{}\r\n",
        headers, boundary, body,
    );
    for attachment in attachments {
        let compact: String = attachment
            .data
            .chars()
            .filter(|c| !c.is_ascii_whitespace())
            .collect();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(compact.as_bytes())
            .map_err(|e| format!("Invalid base64 attachment '{}': {}", attachment.name, e))?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        let filename = sanitise_mime_header(&attachment.name).replace(['"', '\\'], "_");
        let content_type = sanitise_mime_header(&attachment.content_type);
        let disposition = if attachment.is_inline.unwrap_or(false) {
            "inline"
        } else {
            "attachment"
        };
        message.push_str(&format!(
            "--{}\r\nContent-Type: {}; name=\"{}\"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: {}; filename=\"{}\"\r\n",
            boundary, content_type, filename, disposition, filename,
        ));
        if let Some(content_id) = attachment.content_id.as_deref() {
            message.push_str(&format!(
                "Content-ID: <{}>\r\n",
                sanitise_mime_header(content_id).trim_matches(['<', '>'])
            ));
        }
        message.push_str(&format!("\r\n{}\r\n", wrap_base64(&encoded)));
    }
    message.push_str(&format!("--{}--\r\n", boundary));
    Ok(message.into_bytes())
}

#[cfg(test)]
mod mime_tests {
    use super::*;

    #[test]
    fn accepts_current_and_future_jmap_mailbox_roles() {
        assert_eq!(
            serde_json::from_str::<Role>(r#""scheduled""#).unwrap(),
            Role::Scheduled
        );
        assert_eq!(
            serde_json::from_str::<Role>(r#""future-role""#).unwrap(),
            Role::None
        );
    }

    #[test]
    fn builds_multipart_message_with_attachment() {
        let params = SendMailParams {
            to: vec!["recipient@example.com".into()],
            cc: vec![],
            bcc: vec![],
            subject: "Attachment test".into(),
            body_html: "<p>Hello</p>".into(),
            attachments: Some(vec![ComposerAttachment {
                name: "hello.txt".into(),
                content_type: "text/plain".into(),
                data: base64::engine::general_purpose::STANDARD.encode(b"hello"),
                is_inline: Some(false),
                content_id: None,
            }]),
            reply_to_item_id: None,
            reply_to_change_key: None,
            is_forward: None,
            identity_id: None,
            in_reply_to: None,
            references: None,
            send_at: None,
        };

        let raw =
            String::from_utf8(build_mime_message("sender@example.com", &params).unwrap()).unwrap();
        assert!(raw.contains("Content-Type: multipart/mixed"));
        assert!(raw.contains("Content-Disposition: attachment; filename=\"hello.txt\""));
        assert!(raw.contains("\r\naGVsbG8=\r\n"));
    }

    #[test]
    fn displays_non_utf8_raw_message_source_lossily() {
        let source = b"Subject: test\r\nContent-Transfer-Encoding: 8bit\r\n\r\nhello \xe9 world";

        let displayed = raw_message_source_to_string(source);

        assert!(displayed.starts_with("Subject: test\r\n"));
        assert!(displayed.ends_with("hello \u{fffd} world"));
    }

    #[test]
    fn retries_regional_fastmail_attachment_host_via_canonical_host() {
        let urls = attachment_download_urls(
            "https://phl-www.fastmailusercontent.com/jmap/download/u1/blob/attachment?type=application/octet-stream",
        );

        assert_eq!(urls.len(), 2);
        assert_eq!(urls[0], "https://phl-www.fastmailusercontent.com/jmap/download/u1/blob/attachment?type=application/octet-stream");
        assert_eq!(urls[1], "https://www.fastmailusercontent.com/jmap/download/u1/blob/attachment?type=application/octet-stream");
    }

    #[test]
    fn does_not_rewrite_non_fastmail_attachment_hosts() {
        let urls = attachment_download_urls("https://mail.example.com/download/blob");
        assert_eq!(urls, ["https://mail.example.com/download/blob"]);
    }

    #[test]
    fn prefers_canonical_fastmail_host_for_inline_resources() {
        let url = preferred_inline_download_url(
            "https://phl-www.fastmailusercontent.com/jmap/download/u1/blob/logo?type=image/png",
        );

        assert_eq!(
            url,
            "https://www.fastmailusercontent.com/jmap/download/u1/blob/logo?type=image/png"
        );
    }
}

fn raw_message_source_to_string(source: &[u8]) -> String {
    // RFC 5322/MIME messages can contain non-UTF-8 8-bit or binary body parts.
    // The frontend displays the source as a JavaScript string, so keep every
    // valid UTF-8 segment and replace only undecodable byte sequences.
    String::from_utf8_lossy(source).into_owned()
}

fn build_auth_header(config: &JmapConfig) -> String {
    match config.auth_type.as_deref() {
        Some("basic") => {
            let creds = base64::engine::general_purpose::STANDARD
                .encode(format!("{}:{}", config.email, config.token));
            format!("Basic {}", creds)
        }
        _ => format!("Bearer {}", config.token),
    }
}

fn attachment_download_urls(advertised_url: &str) -> Vec<String> {
    let mut urls = vec![advertised_url.to_string()];
    let Ok(mut canonical_url) = reqwest::Url::parse(advertised_url) else {
        return urls;
    };
    let Some(host) = canonical_url.host_str().map(str::to_string) else {
        return urls;
    };

    // Fastmail now advertises region-specific content hosts (for example
    // phl-www.fastmailusercontent.com). Some system DNS resolvers cannot reach
    // those aliases even though Fastmail's canonical download host remains
    // available, so retry the exact same JMAP resource through that host.
    if host.ends_with(".fastmailusercontent.com")
        && host != "www.fastmailusercontent.com"
        && canonical_url
            .set_host(Some("www.fastmailusercontent.com"))
            .is_ok()
    {
        urls.push(canonical_url.into());
    }
    urls
}

fn preferred_inline_download_url(advertised_url: &str) -> String {
    // Inline resources are on the critical path for displaying a message.
    // Prefer Fastmail's canonical content host immediately instead of waiting
    // for a region-specific hostname to fail before trying the fallback.
    attachment_download_urls(advertised_url)
        .into_iter()
        .last()
        .unwrap_or_else(|| advertised_url.to_string())
}

async fn download_attachment_bytes(
    advertised_url: &str,
    auth_header: &str,
) -> Result<Vec<u8>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("JMAP download client error: {e}"))?;
    let mut failures = Vec::new();

    for url in attachment_download_urls(advertised_url) {
        match client
            .get(&url)
            .header("Authorization", auth_header)
            .send()
            .await
        {
            Ok(response) if response.status().is_success() => {
                return response
                    .bytes()
                    .await
                    .map(|bytes| bytes.to_vec())
                    .map_err(|e| format!("JMAP attachment response body: {e}"));
            }
            Ok(response) => failures.push(format!("{} returned {}", url, response.status())),
            Err(error) => failures.push(format!("{}: {}", url, error)),
        }
    }

    Err(format!(
        "JMAP attachment download failed: {}",
        failures.join("; ")
    ))
}

// ── Client cache ──────────────────────────────────────────────────────────────

async fn connect_client(config: &JmapConfig) -> Result<Client, String> {
    let base_url = jmap_base_url(&config.session_url);
    let mut trusted: Vec<String> = Vec::new();
    for url in [config.session_url.as_str(), base_url.as_str()] {
        if let Some(host) = extract_host(url) {
            if !trusted.contains(&host) {
                trusted.push(host.clone());
            }
            let parts: Vec<&str> = host.split('.').collect();
            if parts.len() >= 2 {
                let base = format!("{}.{}", parts[parts.len() - 2], parts[parts.len() - 1]);
                for sub in ["jmap", "api", "mail", "imap", "smtp", "www"] {
                    let sibling = format!("{}.{}", sub, base);
                    if !trusted.contains(&sibling) {
                        trusted.push(sibling);
                    }
                }
            }
        }
    }
    let credentials = match config.auth_type.as_deref() {
        Some("basic") => Credentials::basic(&config.email, &config.token),
        _ => Credentials::Bearer(config.token.clone()),
    };
    Client::new()
        .credentials(credentials)
        .follow_redirects(trusted)
        .connect(&base_url)
        .await
        .map_err(|e| format!("JMAP connection error: {}", e))
}

async fn get_client(state: &JmapClientState, config: &JmapConfig) -> Result<Arc<Client>, String> {
    let key = account_key(config);
    {
        let cache = state.clients.lock().await;
        if let Some(client) = cache.get(&key) {
            return Ok(Arc::clone(client));
        }
    }
    let client = Arc::new(connect_client(config).await?);
    state.clients.lock().await.insert(key, Arc::clone(&client));
    Ok(client)
}

async fn fastmail_private_call(
    client: &Client,
    config: &JmapConfig,
    body: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let raw_token = config
        .fastmail_token
        .as_deref()
        .filter(|token| !token.trim().is_empty())
        .ok_or_else(|| "Fastmail web token required".to_string())?;
    let raw_cookie = config
        .fastmail_cookie
        .as_deref()
        .filter(|cookie| !cookie.trim().is_empty())
        .ok_or_else(|| {
            "Fastmail session cookie required; copy the complete curl -b value".to_string()
        })?;
    let trimmed = raw_token.trim();
    let token = trimmed
        .strip_prefix("Bearer ")
        .or_else(|| trimmed.strip_prefix("bearer "))
        .unwrap_or(trimmed)
        .trim();
    if token.is_empty() || token.chars().any(char::is_whitespace) {
        return Err(
            "Fastmail web token has an invalid format; paste only the fma1… value".to_string(),
        );
    }
    let cookie = raw_cookie
        .trim()
        .strip_prefix("Cookie:")
        .or_else(|| raw_cookie.trim().strip_prefix("cookie:"))
        .unwrap_or(raw_cookie.trim())
        .trim()
        .trim_matches(['\'', '"']);
    let account_id = client.default_account_id();
    let separator = if client.session().api_url().contains('?') {
        '&'
    } else {
        '?'
    };
    let user_id = account_id.strip_prefix('u').unwrap_or(account_id);
    let url = format!("{}{}u={}", client.session().api_url(), separator, user_id);
    let response = reqwest::Client::new()
        .post(url)
        // Keep this byte-for-byte equivalent to Fastmail's web client. This
        // explicit form was validated against the private endpoint; do not use
        // reqwest's bearer_auth convenience here.
        .header("authorization", format!("Bearer {token}"))
        .header("cookie", cookie)
        .header("Origin", "https://app.fastmail.com")
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Fastmail private API request: {e}"))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|e| format!("Fastmail private API response: {e}"))?;
    if !status.is_success() {
        let token_shape = if token.starts_with("fma1-") {
            "fma1"
        } else {
            "unexpected-prefix"
        };
        return Err(format!(
            "Fastmail private API: {status}: {text} (token format: {token_shape}, length: {})",
            token.len()
        ));
    }
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| format!("Fastmail private API invalid JSON: {e}"))?;
    if let Some(error) = value
        .get("methodResponses")
        .and_then(|responses| responses.as_array())
        .and_then(|responses| {
            responses
                .iter()
                .find(|response| response.get(0).and_then(|v| v.as_str()) == Some("error"))
        })
    {
        return Err(format!("Fastmail private API rejected request: {error}"));
    }
    Ok(value)
}

fn config_has_fastmail_credentials(config: &JmapConfig) -> bool {
    config
        .fastmail_token
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty())
        && config
            .fastmail_cookie
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
}

// ── Folder ID cache ───────────────────────────────────────────────────────────

/// Returns a map of role/name → JMAP mailbox ID for the account.
/// Keys: "inbox", "sentitems", "deleteditems", "drafts", and "snoozed" when present.
/// Fetches from server only on first call per session; subsequent calls hit the cache.
async fn get_folder_ids(
    state: &JmapClientState,
    client: &Client,
    config: &JmapConfig,
) -> Result<HashMap<String, String>, String> {
    let key = account_key(config);
    {
        let cache = state.folder_ids.lock().await;
        if let Some(folders) = cache.get(&key) {
            return Ok(folders.clone());
        }
    }
    let mut req = client.build();
    req.get_mailbox();
    let mut resp = req.send().await.map_err(|e| e.to_string())?;
    let mailboxes = resp
        .method_response_by_pos(0)
        .unwrap_get_mailbox()
        .map_err(|e| e.to_string())?;

    let mut folders: HashMap<String, String> = HashMap::new();
    for m in mailboxes.list() {
        let Some(id) = m.id() else { continue };
        match m.role() {
            Role::Inbox => {
                folders.insert("inbox".to_string(), id.to_string());
            }
            Role::Sent => {
                folders.insert("sentitems".to_string(), id.to_string());
            }
            Role::Trash => {
                folders.insert("deleteditems".to_string(), id.to_string());
            }
            Role::Drafts => {
                folders.insert("drafts".to_string(), id.to_string());
            }
            Role::Junk => {
                folders.insert("spam".to_string(), id.to_string());
            }
            Role::Scheduled => {
                folders.insert("scheduled".to_string(), id.to_string());
            }
            _ => {}
        }
        if let Some(name) = m.name() {
            if name.eq_ignore_ascii_case("Snoozed") {
                folders.insert("snoozed".to_string(), id.to_string());
            }
            if name.eq_ignore_ascii_case("Scheduled") || name.eq_ignore_ascii_case("Programmés") {
                folders.insert("scheduled".to_string(), id.to_string());
            }
        }
    }
    state.folder_ids.lock().await.insert(key, folders.clone());
    Ok(folders)
}

/// Returns the Snoozed mailbox ID, creating the mailbox if it doesn't exist.
async fn get_or_create_snoozed_id(
    state: &JmapClientState,
    client: &Client,
    config: &JmapConfig,
) -> Result<String, String> {
    let folder_ids = get_folder_ids(state, client, config).await?;
    if let Some(id) = folder_ids.get("snoozed") {
        return Ok(id.clone());
    }
    let created = client
        .mailbox_create("Snoozed", None::<String>, Role::None)
        .await
        .map_err(|e| format!("JMAP create Snoozed mailbox: {}", e))?;
    let id = created
        .id()
        .map(|s| s.to_string())
        .ok_or_else(|| "No ID in JMAP mailbox create response".to_string())?;
    state
        .folder_ids
        .lock()
        .await
        .entry(account_key(config))
        .or_default()
        .insert("snoozed".to_string(), id.clone());
    Ok(id)
}

// ── MailProvider impl ─────────────────────────────────────────────────────────

impl MailProvider for JmapProvider {
    async fn list_folders(&self) -> Result<Vec<MailFolder>, String> {
        let client = get_client(&self.state, &self.config).await?;
        let mut request = client.build();
        request.get_mailbox();
        let mut response = request.send().await.map_err(|e| e.to_string())?;
        let mailboxes = response
            .method_response_by_pos(0)
            .unwrap_get_mailbox()
            .map_err(|e| e.to_string())?;

        let mut folders = Vec::new();
        for mailbox in mailboxes.list() {
            let raw_id = mailbox.id().unwrap_or_default().to_string();
            let folder_id = match mailbox.role() {
                Role::Inbox => "inbox".to_string(),
                Role::Sent => "sentitems".to_string(),
                Role::Drafts => "drafts".to_string(),
                Role::Trash => "deleteditems".to_string(),
                Role::Junk => "spam".to_string(),
                Role::Scheduled => "scheduled".to_string(),
                _ => raw_id,
            };
            folders.push(MailFolder {
                folder_id,
                display_name: mailbox.name().unwrap_or_default().to_string(),
                total_count: mailbox.total_emails() as u32,
                unread_count: mailbox.unread_emails() as u32,
            });
        }
        Ok(folders)
    }

    async fn get_inbox_unread(&self) -> Result<u32, String> {
        let client = get_client(&self.state, &self.config).await?;
        let mut request = client.build();
        request.get_mailbox();
        let mut response = request.send().await.map_err(|e| e.to_string())?;
        let mailboxes = response
            .method_response_by_pos(0)
            .unwrap_get_mailbox()
            .map_err(|e| e.to_string())?;
        for mailbox in mailboxes.list() {
            if mailbox.role() == Role::Inbox
                || mailbox
                    .name()
                    .map(|n| n.to_lowercase() == "inbox")
                    .unwrap_or(false)
            {
                return Ok(mailbox.unread_emails() as u32);
            }
        }
        Ok(0)
    }

    async fn list_threads(
        &self,
        folder: &str,
        max_count: Option<u32>,
    ) -> Result<Vec<MailThread>, String> {
        let client = get_client(&self.state, &self.config).await?;
        let count = max_count.unwrap_or(50);

        if folder == "scheduled" {
            let mut query_request = client.build();
            query_request
                .query_email_submission()
                .sort([SubmissionComparator::sent_at().descending()])
                .limit((count * 4) as usize);
            let mut query_response = query_request.send().await.map_err(|e| e.to_string())?;
            let submission_ids = query_response
                .method_response_by_pos(0)
                .unwrap_query_email_submission()
                .map_err(|e| e.to_string())?
                .take_ids();
            if submission_ids.is_empty() {
                return Ok(vec![]);
            }

            let mut submission_request = client.build();
            submission_request
                .get_email_submission()
                .ids(submission_ids.iter().map(String::as_str))
                .properties([
                    SubmissionProperty::EmailId,
                    SubmissionProperty::ThreadId,
                    SubmissionProperty::Envelope,
                    SubmissionProperty::SendAt,
                ]);
            let mut submission_response =
                submission_request.send().await.map_err(|e| e.to_string())?;
            let submissions = submission_response
                .method_response_by_pos(0)
                .unwrap_get_email_submission()
                .map_err(|e| e.to_string())?;
            let now = chrono::Utc::now();
            let scheduled: Vec<(String, String, String)> = submissions
                .list()
                .iter()
                .filter_map(|submission| {
                    let hold_until = submission
                        .send_at()
                        .and_then(|timestamp| {
                            chrono::DateTime::<chrono::Utc>::from_timestamp(timestamp, 0)
                        })
                        .or_else(|| {
                            submission
                                .mail_from()
                                .and_then(|from| from.parameter("holdUntil"))
                                .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
                                .map(|date| date.with_timezone(&chrono::Utc))
                        })?;
                    if hold_until <= now {
                        return None;
                    }
                    Some((
                        submission.email_id()?.to_string(),
                        submission.thread_id()?.to_string(),
                        hold_until.to_rfc3339(),
                    ))
                })
                .collect();
            if scheduled.is_empty() {
                return Ok(vec![]);
            }

            let mut email_request = client.build();
            email_request
                .get_email()
                .ids(scheduled.iter().map(|(email_id, _, _)| email_id.as_str()))
                .properties([
                    EmailProperty::Id,
                    EmailProperty::Subject,
                    EmailProperty::From,
                    EmailProperty::To,
                    EmailProperty::Cc,
                    EmailProperty::Preview,
                    EmailProperty::HasAttachment,
                ]);
            let mut email_response = email_request.send().await.map_err(|e| e.to_string())?;
            let emails = email_response
                .method_response_by_pos(0)
                .unwrap_get_email()
                .map_err(|e| e.to_string())?;
            let schedule_by_email: HashMap<&str, (&str, &str)> = scheduled
                .iter()
                .map(|(email_id, thread_id, date)| {
                    (email_id.as_str(), (thread_id.as_str(), date.as_str()))
                })
                .collect();
            let mut threads: Vec<MailThread> = emails
                .list()
                .iter()
                .filter_map(|email| {
                    let (thread_id, scheduled_at) = schedule_by_email.get(email.id()?)?;
                    let from = email.from().and_then(|addresses| addresses.first());
                    let recipients = |addresses: Option<&[jmap_client::email::EmailAddress]>| {
                        addresses
                            .unwrap_or_default()
                            .iter()
                            .map(|address| MailRecipient {
                                name: address.name().map(str::to_string),
                                email: address.email().to_string(),
                            })
                            .collect()
                    };
                    Some(MailThread {
                        conversation_id: (*thread_id).to_string(),
                        topic: email.subject().unwrap_or_default().to_string(),
                        snippet: email.preview().unwrap_or_default().to_string(),
                        last_delivery_time: (*scheduled_at).to_string(),
                        message_count: 1,
                        unread_count: 0,
                        from_name: from.and_then(|address| address.name().map(str::to_string)),
                        from_email: from.map(|address| address.email().to_string()),
                        has_attachments: email.has_attachment(),
                        to_recipients: recipients(email.to()),
                        cc_recipients: recipients(email.cc()),
                        unique_senders: vec![],
                        snoozed_until: None,
                    })
                })
                .collect();
            threads.sort_by(|a, b| a.last_delivery_time.cmp(&b.last_delivery_time));
            threads.truncate(count as usize);
            return Ok(threads);
        }

        let mailbox_id = match folder {
            "inbox" | "sentitems" | "deleteditems" | "drafts" | "spam" => {
                let ids = get_folder_ids(&self.state, &client, &self.config).await?;
                ids.get(folder)
                    .cloned()
                    .unwrap_or_else(|| folder.to_string())
            }
            "snoozed" => get_or_create_snoozed_id(&self.state, &client, &self.config).await?,
            _ => folder.to_string(),
        };

        let is_snoozed = folder == "snoozed";

        let mut request = client.build();
        {
            let q = request
                .query_email()
                .filter(EmailFilter::in_mailbox(&mailbox_id))
                .sort([EmailComparator::received_at().descending()])
                // The UI offset and folder total are conversation-based. Let
                // JMAP paginate the same collapsed result set; multiplying the
                // offset by an estimated messages-per-thread ratio can skip
                // conversations and stop pagination prematurely.
                .position(self.config.list_offset as i32)
                .limit(count as usize);
            q.arguments().collapse_threads(true);
        }
        let ref_ = request.last_result_reference("/ids");
        request.get_email().ids_ref(ref_).properties([
            EmailProperty::Id,
            EmailProperty::ThreadId,
            EmailProperty::Subject,
            EmailProperty::From,
            EmailProperty::To,
            EmailProperty::Cc,
            EmailProperty::ReceivedAt,
            EmailProperty::Preview,
            EmailProperty::HasAttachment,
            EmailProperty::Keywords,
        ]);

        let mut response = request.send().await.map_err(|e| e.to_string())?;
        let emails = response
            .method_response_by_pos(1)
            .unwrap_get_email()
            .map_err(|e| e.to_string())?;

        // Fastmail's wake-up time is a private Email property. The standard
        // client deliberately does not deserialize it, so enrich rows from
        // the same private endpoint used to create snoozes.
        let snoozed_by_thread: HashMap<String, String> = if is_snoozed
            && config_has_fastmail_credentials(&self.config)
        {
            let ids: Vec<String> = emails
                .list()
                .iter()
                .filter_map(|email| email.id().map(str::to_string))
                .collect();
            let body = serde_json::json!({
                "using": ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "https://www.fastmail.com/dev/mail"],
                "methodCalls": [["Email/get", {
                    "accountId": client.default_account_id(),
                    "ids": ids,
                    "properties": ["id", "threadId", "snoozed"]
                }, "0"]]
            });
            match fastmail_private_call(&client, &self.config, body).await {
                Ok(value) => value
                    .pointer("/methodResponses/0/1/list")
                    .and_then(serde_json::Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|email| {
                        Some((
                            email.get("threadId")?.as_str()?.to_string(),
                            email.pointer("/snoozed/until")?.as_str()?.to_string(),
                        ))
                    })
                    .collect(),
                Err(error) => {
                    eprintln!("[jmap] Could not load Fastmail snooze dates: {error}");
                    HashMap::new()
                }
            }
        } else {
            HashMap::new()
        };

        let mut thread_map: HashMap<String, MailThread> = HashMap::new();
        let mut thread_order: Vec<String> = Vec::new();
        // Track unique senders per thread (excluding own email)
        let mut sender_seen: HashMap<String, std::collections::HashSet<String>> = HashMap::new();
        let own_email = self.config.email.to_lowercase();

        for email in emails.list() {
            // Legacy messages can exceptionally be returned without a
            // threadId. Keep them visible as a one-message conversation;
            // dropping the row makes Email/query's authoritative total
            // impossible to reach (for example 49 displayed out of 51).
            let thread_id = email
                .thread_id()
                .filter(|id| !id.is_empty())
                .map(str::to_string)
                .or_else(|| email.id().map(single_email_thread_id));
            let Some(thread_id) = thread_id else { continue };
            let from_addr = email.from().and_then(|f| f.first());
            let from_email_str = from_addr.map(|a| a.email().to_string()).unwrap_or_default();

            if let Some(thread) = thread_map.get_mut(&thread_id) {
                thread.message_count += 1;
                if !email.keywords().contains(&"$seen") {
                    thread.unread_count += 1;
                }
                if email.has_attachment() {
                    thread.has_attachments = true;
                }
                // Accumulate additional unique senders
                let seen = sender_seen.entry(thread_id.clone()).or_default();
                let key = from_email_str.to_lowercase();
                if !key.is_empty() && key != own_email && !seen.contains(&key) {
                    seen.insert(key);
                    thread.unique_senders.push(MailRecipient {
                        name: from_addr.and_then(|a| a.name().map(|s| s.to_string())),
                        email: from_email_str,
                    });
                }
            } else {
                thread_order.push(thread_id.clone());
                let from_name = from_addr.and_then(|a| a.name().map(|s| s.to_string()));
                let from_email = from_addr.map(|a| a.email().to_string());
                let to_recipients = email
                    .to()
                    .map(|list| {
                        list.iter()
                            .map(|a| MailRecipient {
                                name: a.name().map(|s| s.to_string()),
                                email: a.email().to_string(),
                            })
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                let cc_recipients = email
                    .cc()
                    .map(|list| {
                        list.iter()
                            .map(|a| MailRecipient {
                                name: a.name().map(|s| s.to_string()),
                                email: a.email().to_string(),
                            })
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                // First sender for this thread
                let mut unique_senders = Vec::new();
                let key = from_email_str.to_lowercase();
                if !key.is_empty() && key != own_email {
                    let seen = sender_seen.entry(thread_id.clone()).or_default();
                    seen.insert(key);
                    unique_senders.push(MailRecipient {
                        name: from_addr.and_then(|a| a.name().map(|s| s.to_string())),
                        email: from_email_str,
                    });
                } else {
                    sender_seen.entry(thread_id.clone()).or_default();
                }
                thread_map.insert(
                    thread_id.clone(),
                    MailThread {
                        conversation_id: thread_id.clone(),
                        topic: email.subject().map(|s| s.to_string()).unwrap_or_default(),
                        snippet: email.preview().unwrap_or_default().to_string(),
                        last_delivery_time: email
                            .received_at()
                            .map(timestamp_to_rfc3339)
                            .unwrap_or_default(),
                        message_count: 1,
                        unread_count: if email.keywords().contains(&"$seen") {
                            0
                        } else {
                            1
                        },
                        from_name,
                        from_email,
                        has_attachments: email.has_attachment(),
                        to_recipients,
                        cc_recipients,
                        unique_senders,
                        snoozed_until: snoozed_by_thread.get(&thread_id).cloned(),
                    },
                );
            }
        }

        let mut threads: Vec<MailThread> = thread_order
            .into_iter()
            .filter_map(|id| thread_map.remove(&id))
            .collect();
        threads.truncate(count as usize);

        // Email/query above is intentionally restricted to the selected mailbox,
        // so counting those rows alone misses messages that share the thread but
        // remain in another mailbox (notably Sent). Thread/get returns the global
        // emailIds for all visible rows in one batched request.
        if !threads.is_empty() {
            let thread_ids: Vec<String> = threads
                .iter()
                .map(|thread| thread.conversation_id.clone())
                .collect();
            let mut count_request = client.build();
            count_request
                .get_thread()
                .ids(thread_ids.iter().map(|id| id.as_str()));
            let mut count_response = count_request.send().await.map_err(|e| e.to_string())?;
            let thread_get = count_response
                .method_response_by_pos(0)
                .unwrap_get_thread()
                .map_err(|e| e.to_string())?;
            let global_counts: HashMap<&str, u32> = thread_get
                .list()
                .iter()
                .map(|thread| (thread.id(), thread.email_ids().len() as u32))
                .collect();
            for thread in &mut threads {
                if let Some(global_count) = global_counts.get(thread.conversation_id.as_str()) {
                    thread.message_count = *global_count;
                }
            }
        }
        Ok(threads)
    }

    async fn get_thread(
        &self,
        conversation_id: &str,
        _include_trash: Option<bool>,
        _is_draft: Option<bool>,
        _include_drafts: Option<bool>,
    ) -> Result<Vec<MailMessage>, String> {
        let client = get_client(&self.state, &self.config).await?;

        let email_ids: Vec<String> = if let Some(email_id) = single_email_id(conversation_id) {
            vec![email_id.to_string()]
        } else if conversation_id.is_empty() {
            let message_id = self
                .config
                .single_message_id
                .as_ref()
                .ok_or("JMAP message id required")?;
            vec![message_id.clone()]
        } else {
            let mut thread_request = client.build();
            thread_request.get_thread().ids([conversation_id]);
            let mut thread_response = thread_request
                .send()
                .await
                .map_err(|e| format!("Thread/get request failed: {e}"))?;
            let thread_get = thread_response
                .method_response_by_pos(0)
                .unwrap_get_thread()
                .map_err(|e| format!("Thread/get response failed: {e}"))?;
            let thread = thread_get.list().first().ok_or("Thread not found")?;
            let ids = thread.email_ids().to_vec();
            if let Some(message_id) = self.config.single_message_id.as_ref() {
                ids.into_iter().filter(|id| id == message_id).collect()
            } else {
                ids
            }
        };
        if email_ids.is_empty() {
            return Err("JMAP message not found in thread".to_string());
        }

        let scope = self.config.message_scope.as_deref().unwrap_or("all");
        if !matches!(scope, "all" | "active" | "trash") {
            return Err("Invalid JMAP conversation scope".into());
        }
        let trash_id = if scope != "all" {
            get_folder_ids(&self.state, &client, &self.config).await?.get("deleteditems").cloned()
        } else { None };
        let mut email_request = client.build();
        {
            let get_req = email_request.get_email();
            get_req.ids(email_ids.iter().map(|s| s.as_str()));
            let mut properties = if self.config.load_message_bodies {
                vec![
                    EmailProperty::Id,
                    EmailProperty::ThreadId,
                    EmailProperty::Subject,
                    EmailProperty::From,
                    EmailProperty::To,
                    EmailProperty::Cc,
                    EmailProperty::ReceivedAt,
                    EmailProperty::Preview,
                    EmailProperty::HasAttachment,
                    EmailProperty::Keywords,
                    EmailProperty::HtmlBody,
                    EmailProperty::TextBody,
                    EmailProperty::BodyValues,
                    EmailProperty::Attachments,
                    EmailProperty::MessageId,
                    EmailProperty::InReplyTo,
                    EmailProperty::References,
                ]
            } else {
                vec![
                    EmailProperty::Id,
                    EmailProperty::ThreadId,
                    EmailProperty::Subject,
                    EmailProperty::From,
                    EmailProperty::To,
                    EmailProperty::Cc,
                    EmailProperty::ReceivedAt,
                    EmailProperty::Preview,
                    EmailProperty::HasAttachment,
                    EmailProperty::Keywords,
                    EmailProperty::MessageId,
                    EmailProperty::InReplyTo,
                    EmailProperty::References,
                ]
            };
            properties.push(EmailProperty::MailboxIds);
            get_req.properties(properties);
            if self.config.load_message_bodies {
                get_req
                    .arguments()
                    .fetch_html_body_values(true)
                    .fetch_text_body_values(true)
                    .fetch_all_body_values(true);
            }
        }
        let mut response = email_request
            .send()
            .await
            .map_err(|e| format!("Email/get request failed: {e}"))?;
        let emails = response
            .method_response_by_pos(0)
            .unwrap_get_email()
            .map_err(|e| format!("Email/get response failed: {e}"))?;

        let auth_header = build_auth_header(&self.config);
        let account_id = client
            .session()
            .primary_accounts()
            .next()
            .map(|a| a.1.as_str())
            .unwrap_or_default()
            .to_string();
        let dl_template = client.session().download_url().to_string();
        let dl_client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|e| format!("JMAP download client error: {e}"))?;

        let mut messages = Vec::new();
        for email in emails.list() {
            let deleted = trash_id.as_ref().is_some_and(|id| email.mailbox_ids().iter().any(|mailbox| mailbox == id));
            if !matches_message_scope(scope, deleted) { continue; }
            let body_text = email
                .text_body()
                .and_then(|b| b.first())
                .and_then(|p| p.part_id())
                .and_then(|id| email.body_value(id))
                .map(|v| v.value().to_string());

            let html_part = email.html_body().and_then(|b| b.first());
            let html_content_type = html_part
                .and_then(|p| p.content_type())
                .unwrap_or("text/html");
            let is_plain_text_part = html_content_type == "text/plain";

            let mut body_html = html_part
                .and_then(|p| p.part_id())
                .and_then(|id| email.body_value(id))
                .map(|v| {
                    let text = v.value().to_string();
                    if is_plain_text_part {
                        let escaped = text
                            .replace('&', "&amp;")
                            .replace('<', "&lt;")
                            .replace('>', "&gt;");
                        format!(
                            "<pre style=\"white-space:pre-wrap;font-family:inherit\">{}</pre>",
                            escaped
                        )
                    } else {
                        text
                    }
                })
                .or_else(|| {
                    body_text.as_deref().map(|t| {
                        let escaped = t
                            .replace('&', "&amp;")
                            .replace('<', "&lt;")
                            .replace('>', "&gt;");
                        format!(
                            "<pre style=\"white-space:pre-wrap;font-family:inherit\">{}</pre>",
                            escaped
                        )
                    })
                })
                .unwrap_or_default();

            struct InlinePart {
                needle_dq: String,
                needle_sq: String,
                url: String,
                content_type: String,
            }
            let inline_parts: Vec<InlinePart> = email
                .attachments()
                .unwrap_or(&[])
                .iter()
                .filter_map(|part| {
                    let cid = part.content_id()?;
                    let blob_id = part.blob_id()?;
                    let ct = part.content_type().unwrap_or("application/octet-stream");
                    let cid_clean = cid.trim_matches('<').trim_matches('>');
                    let needle_dq = format!("src=\"cid:{}\"", cid_clean);
                    let needle_sq = format!("src='cid:{}'", cid_clean);
                    if !body_html.contains(&needle_dq) && !body_html.contains(&needle_sq) {
                        return None;
                    }
                    let url = dl_template
                        .replace("{blobId}", blob_id)
                        .replace("{accountId}", &account_id)
                        .replace("{name}", cid_clean)
                        .replace("{type}", ct);
                    Some(InlinePart {
                        needle_dq,
                        needle_sq,
                        url: preferred_inline_download_url(&url),
                        content_type: ct.to_string(),
                    })
                })
                .collect();

            let dl_results: Vec<Option<String>> = join_all(inline_parts.iter().map(|p| {
                let auth_header = auth_header.clone();
                let dl_client = dl_client.clone();
                let url = p.url.clone();
                async move {
                    let resp = dl_client
                        .get(&url)
                        .header("Authorization", auth_header)
                        .send()
                        .await
                        .ok()?;
                    let bytes = resp.bytes().await.ok()?;
                    Some(base64::engine::general_purpose::STANDARD.encode(&bytes))
                }
            }))
            .await;

            for (part, data_b64) in inline_parts.iter().zip(dl_results) {
                if let Some(b64) = data_b64 {
                    let data_uri = format!("data:{};base64,{}", part.content_type, b64);
                    body_html =
                        body_html.replace(&part.needle_dq, &format!("src=\"{}\"", data_uri));
                    body_html = body_html.replace(&part.needle_sq, &format!("src='{}'", data_uri));
                }
            }

            let mut attachments = Vec::new();
            for part in email.attachments().unwrap_or(&[]) {
                if part.content_id().is_some() {
                    continue;
                }
                attachments.push(MailAttachment {
                    attachment_id: part.blob_id().unwrap_or_default().to_string(),
                    name: part.name().unwrap_or_default().to_string(),
                    content_type: part.content_type().unwrap_or_default().to_string(),
                    size: part.size() as u64,
                    is_inline: false,
                });
            }

            messages.push(MailMessage {
                item_id: email.id().unwrap_or_default().to_string(),
                change_key: String::new(),
                subject: email.subject().unwrap_or_default().to_string(),
                from_name: email
                    .from()
                    .and_then(|f| f.first())
                    .and_then(|a| a.name().map(|s| s.to_string())),
                from_email: email
                    .from()
                    .and_then(|f| f.first())
                    .map(|a| a.email().to_string()),
                to_recipients: email
                    .to()
                    .map(|list| {
                        list.iter()
                            .map(|a| MailRecipient {
                                name: a.name().map(|s| s.to_string()),
                                email: a.email().to_string(),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
                cc_recipients: email
                    .cc()
                    .map(|list| {
                        list.iter()
                            .map(|a| MailRecipient {
                                name: a.name().map(|s| s.to_string()),
                                email: a.email().to_string(),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
                body_html,
                date_time_received: email
                    .received_at()
                    .map(timestamp_to_rfc3339)
                    .unwrap_or_default(),
                is_read: email.keywords().contains(&"$seen"),
                has_attachments: email.has_attachment(),
                attachments,
                message_id: email.message_id().and_then(|ids| ids.first()).map(|id| {
                    if id.starts_with('<') {
                        id.to_string()
                    } else {
                        format!("<{}>", id)
                    }
                }),
                references: email.references().map(|ids| {
                    ids.iter()
                        .map(|id| {
                            if id.starts_with('<') {
                                id.to_string()
                            } else {
                                format!("<{}>", id)
                            }
                        })
                        .collect::<Vec<_>>()
                        .join(" ")
                }),
                body_text,
                ics_mime: None,
                is_draft: Some(email.keywords().contains(&"$draft")),
            });
        }

        messages.sort_by(|a, b| a.date_time_received.cmp(&b.date_time_received));
        Ok(messages)
    }

    async fn mark_read(&self, items: &[MailItemRef]) -> Result<(), String> {
        let client = get_client(&self.state, &self.config).await?;
        let mut request = client.build();
        let set = request.set_email();
        for item in items {
            set.update(&item.item_id).keyword("$seen", true);
        }
        request.send().await.map_err(|e| e.to_string())?;
        Ok(())
    }

    async fn mark_unread(&self, items: &[MailItemRef]) -> Result<(), String> {
        let client = get_client(&self.state, &self.config).await?;
        let mut request = client.build();
        let set = request.set_email();
        for item in items {
            set.update(&item.item_id).keyword("$seen", false);
        }
        request.send().await.map_err(|e| e.to_string())?;
        Ok(())
    }

    async fn move_to_trash(&self, item_id: &str) -> Result<(), String> {
        let client = get_client(&self.state, &self.config).await?;
        let folder_ids = get_folder_ids(&self.state, &client, &self.config).await?;
        let trash_id = folder_ids
            .get("deleteditems")
            .cloned()
            .ok_or("Trash mailbox not found")?;
        let sent_id = folder_ids.get("sentitems").cloned();
        jmap_move_email(&client, item_id, &trash_id, sent_id.as_deref()).await?;
        Ok(())
    }

    async fn permanently_delete(&self, item_id: &str) -> Result<(), String> {
        let client = get_client(&self.state, &self.config).await?;
        let mut request = client.build();
        request.set_email().destroy([item_id]);
        let mut response = request.send().await.map_err(|e| e.to_string())?;
        let set_resp = response
            .method_response_by_pos(0)
            .unwrap_set_email()
            .map_err(|e| format!("Email/set response error: {}", e))?;
        if let Some(mut not_destroyed) = set_resp.not_destroyed_ids() {
            if not_destroyed.any(|i| i == item_id) {
                return Err(format!(
                    "Email/set destroy refused by server for {}",
                    item_id
                ));
            }
        }
        Ok(())
    }

    async fn bulk_move_to_trash(&self, item_ids: Vec<String>) -> Result<(), String> {
        if item_ids.is_empty() {
            return Ok(());
        }
        let client = get_client(&self.state, &self.config).await?;
        let folder_ids = get_folder_ids(&self.state, &client, &self.config).await?;
        let trash_id = folder_ids
            .get("deleteditems")
            .cloned()
            .ok_or("Trash mailbox not found")?;

        let email_ids = jmap_thread_ids_to_email_ids(&client, &item_ids).await?;
        if email_ids.is_empty() {
            return Ok(());
        }

        let trash_ref = trash_id.as_str();
        let mut request = client.build();
        let set = request.set_email();
        for id in &email_ids {
            set.update(id.as_str()).mailbox_ids([trash_ref]);
        }
        request.send().await.map_err(|e| e.to_string())?;
        Ok(())
    }

    async fn bulk_permanently_delete(&self, item_ids: Vec<String>) -> Result<(), String> {
        if item_ids.is_empty() {
            return Ok(());
        }
        let client = get_client(&self.state, &self.config).await?;
        let email_ids = jmap_thread_ids_to_email_ids(&client, &item_ids).await?;
        if email_ids.is_empty() {
            return Ok(());
        }
        let mut request = client.build();
        request
            .set_email()
            .destroy(email_ids.iter().map(|s| s.as_str()));
        request.send().await.map_err(|e| e.to_string())?;
        Ok(())
    }

    async fn send_mail(&self, params: SendMailParams) -> Result<(), String> {
        if params.send_at.is_some()
            && self
                .config
                .fastmail_token
                .as_deref()
                .is_none_or(|token| token.trim().is_empty())
        {
            return Err("Fastmail web token required for scheduled send".to_string());
        }
        let client = get_client(&self.state, &self.config).await?;

        let mut req = client.build();
        req.add_capability(URI::Submission);
        req.get_identity();
        req.get_mailbox();
        let mut resp = req
            .send()
            .await
            .map_err(|e| format!("Identity+Mailbox/get: {}", e))?;
        let identities = resp
            .method_response_by_pos(0)
            .unwrap_get_identity()
            .map_err(|e| format!("Identity/get: {}", e))?;
        // method_response_by_pos removes the selected entry. After consuming
        // Identity/get at index 0, Mailbox/get has shifted to index 0 as well.
        let mailboxes = resp
            .method_response_by_pos(0)
            .unwrap_get_mailbox()
            .map_err(|e| format!("Mailbox/get: {}", e))?;

        let identity = if let Some(ref id) = params.identity_id {
            identities
                .list()
                .iter()
                .find(|i| i.id() == Some(id.as_str()))
                .or_else(|| identities.list().iter().find(|i| !i.may_delete()))
                .or_else(|| identities.list().first())
        } else {
            identities
                .list()
                .iter()
                .find(|i| !i.may_delete())
                .or_else(|| identities.list().first())
        };

        let from_email = identity
            .and_then(|i| i.email())
            .unwrap_or(self.config.email.as_str());
        let from_name = identity.and_then(|i| i.name()).unwrap_or_default();
        let resolved_identity_id = identity
            .and_then(|i| i.id())
            .map(|s| s.to_string())
            .unwrap_or_default();

        let from_header = if from_name.is_empty() {
            from_email.to_string()
        } else {
            format!("{} <{}>", from_name, from_email)
        };

        let sent_id = mailboxes
            .list()
            .iter()
            .find(|m| m.role() == Role::Sent)
            .and_then(|m| m.id())
            .map(|s| s.to_string());
        let drafts_id = mailboxes
            .list()
            .iter()
            .find(|m| m.role() == Role::Drafts)
            .and_then(|m| m.id())
            .map(str::to_string);
        let scheduled_id = mailboxes
            .list()
            .iter()
            .find(|m| {
                m.role() == Role::Scheduled
                    || m.name().is_some_and(|name| {
                        name.eq_ignore_ascii_case("scheduled")
                            || name.eq_ignore_ascii_case("programmés")
                    })
            })
            .and_then(|m| m.id())
            .map(str::to_string);

        let scheduled_at = params
            .send_at
            .as_deref()
            .map(|value| {
                chrono::DateTime::parse_from_rfc3339(value)
                    .map(|date| date.with_timezone(&chrono::Utc))
                    .map_err(|e| format!("Invalid scheduled-send date: {e}"))
            })
            .transpose()?;
        if scheduled_at.is_some_and(|date| date <= chrono::Utc::now()) {
            return Err("Scheduled-send date must be in the future".to_string());
        }
        let raw_message = build_mime_message(&from_header, &params)?;

        let is_scheduled = params.send_at.is_some();
        let mailbox_ids: Vec<String> = if is_scheduled {
            vec![drafts_id
                .clone()
                .ok_or("Fastmail Drafts mailbox not found")?]
        } else {
            sent_id.clone().into_iter().collect()
        };
        let keywords = is_scheduled.then_some(vec!["$seen", "$draft", "$x-me-annot-2"]);
        let email = client
            .email_import(
                raw_message,
                mailbox_ids,
                keywords,
                scheduled_at.as_ref().map(|date| date.timestamp()),
            )
            .await
            .map_err(|e| format!("Email/import: {}", e))?;
        let email_id = email.id().unwrap_or_default().to_string();

        if let Some(send_at) = scheduled_at {
            let hold_until = send_at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
            let sent_id = sent_id.ok_or("Fastmail Sent mailbox not found")?;
            let drafts_id = drafts_id.ok_or("Fastmail Drafts mailbox not found")?;
            let scheduled_id = scheduled_id.ok_or("Fastmail Scheduled mailbox not found")?;
            let recipients: Vec<_> = params
                .to
                .iter()
                .chain(&params.cc)
                .chain(&params.bcc)
                .map(|address| serde_json::json!({"email": address, "parameters": null}))
                .collect();
            let account_id = client.default_account_id();
            let body = serde_json::json!({
                "using": ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission", "https://www.fastmail.com/dev/mail"],
                "methodCalls": [["EmailSubmission/set", {
                    "accountId": account_id,
                    "create": {"c0": {
                        "identityId": resolved_identity_id,
                        "emailId": email_id,
                        "envelope": {
                            "mailFrom": {"email": from_email, "parameters": {"holdUntil": hold_until}},
                            "rcptTo": recipients
                        },
                        "onSend": {"moveToMailboxId": sent_id}
                    }},
                    "onSuccessUpdateEmail": {"#c0": {
                        format!("keywords/$draft"): null,
                        format!("mailboxIds/{drafts_id}"): null,
                        format!("mailboxIds/{scheduled_id}"): true
                    }}
                }, "0"]]
            });
            let response = fastmail_private_call(&client, &self.config, body).await?;
            let not_created = response.pointer("/methodResponses/0/1/notCreated");
            if not_created.is_some_and(|value| !value.is_null()) {
                return Err(format!("Fastmail scheduled send rejected: {not_created:?}"));
            }
            let submission_id = response
                .pointer("/methodResponses/0/1/created/c0/id")
                .and_then(|value| value.as_str())
                .ok_or("Fastmail scheduled send returned no submission id")?;
            let verify_body = serde_json::json!({
                "using": ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:submission"],
                "methodCalls": [["EmailSubmission/get", {
                    "accountId": client.default_account_id(),
                    "ids": [submission_id]
                }, "0"]]
            });
            let verification = fastmail_private_call(&client, &self.config, verify_body).await?;
            let retained_date = verification
                .pointer("/methodResponses/0/1/list/0/envelope/mailFrom/parameters/holdUntil")
                .and_then(|value| value.as_str())
                .or_else(|| {
                    verification
                        .pointer("/methodResponses/0/1/list/0/sendAt")
                        .and_then(|value| value.as_str())
                });
            let retained_date =
                retained_date.ok_or("Fastmail created the submission without a scheduled date")?;
            let retained_at = chrono::DateTime::parse_from_rfc3339(retained_date)
                .map_err(|e| format!("Fastmail returned an invalid scheduled date: {e}"))?
                .with_timezone(&chrono::Utc);
            if (retained_at.timestamp() - send_at.timestamp()).abs() > 1 {
                return Err(format!(
                    "Fastmail changed the scheduled date (requested {}, retained {})",
                    send_at.to_rfc3339(),
                    retained_at.to_rfc3339()
                ));
            }
        } else {
            client
                .email_submission_create(&email_id, &resolved_identity_id)
                .await
                .map_err(|e| format!("EmailSubmission/set: {}", e))?;
        }
        Ok(())
    }

    async fn get_attachment_data(
        &self,
        attachment_id: &str,
        _message_id: Option<&str>,
        _folder: Option<&str>,
    ) -> Result<String, String> {
        let client = get_client(&self.state, &self.config).await?;
        let account_id = client
            .session()
            .primary_accounts()
            .next()
            .map(|a| a.1.as_str().to_string())
            .unwrap_or_default();
        let dl_template = client.session().download_url().to_string();
        let download_url = dl_template
            .replace("{blobId}", attachment_id)
            .replace("{accountId}", &account_id)
            .replace("{name}", "attachment")
            .replace("{type}", "application/octet-stream");

        let auth_header = build_auth_header(&self.config);
        let bytes = download_attachment_bytes(&download_url, &auth_header).await?;
        Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
    }

    async fn search_threads(
        &self,
        query: &MailSearchQuery,
        max_count: Option<u32>,
    ) -> Result<Vec<MailThread>, String> {
        use jmap_client::core::query::Filter as QFilter;

        let client = get_client(&self.state, &self.config).await?;
        let count = max_count.unwrap_or(50);

        let mut filters = search_date_filters(query)?;
        if query.has_attachment == Some(true) {
            filters.push(EmailFilter::has_attachment(true));
        }
        if let Some(folder) = &query.folder {
            let folder_ids = get_folder_ids(&self.state, &client, &self.config).await?;
            let key = search_folder_key(folder);
            let mailbox_id = folder_ids.get(key).map(String::as_str).unwrap_or(key);
            filters.push(EmailFilter::in_mailbox(mailbox_id));
        }
        if let Some(ref from) = query.from {
            filters.push(EmailFilter::from(from.clone()));
        }
        if let Some(ref to) = query.to {
            filters.push(EmailFilter::to(to.clone()));
        }
        if let Some(ref subject) = query.subject {
            filters.push(EmailFilter::subject(subject.clone()));
        }
        if let Some(ref text) = query.text {
            filters.push(EmailFilter::body(text.clone()));
        }

        let mut request = client.build();
        {
            let q = request.query_email();
            match filters.len() {
                0 => {}
                1 => {
                    q.filter(filters.remove(0));
                }
                _ => {
                    q.filter(QFilter::and(filters));
                }
            }
            q.sort([EmailComparator::received_at().descending()])
                .limit(count as usize);
        }
        let ref_ = request.last_result_reference("/ids");
        request.get_email().ids_ref(ref_).properties([
            EmailProperty::Id,
            EmailProperty::ThreadId,
            EmailProperty::Subject,
            EmailProperty::From,
            EmailProperty::To,
            EmailProperty::Cc,
            EmailProperty::ReceivedAt,
            EmailProperty::HasAttachment,
            EmailProperty::Keywords,
        ]);

        let mut response = request.send().await.map_err(|e| e.to_string())?;
        let emails = response
            .method_response_by_pos(1)
            .unwrap_get_email()
            .map_err(|e| e.to_string())?;

        let mut thread_map: HashMap<String, MailThread> = HashMap::new();
        let mut thread_order: Vec<String> = Vec::new();

        let own_email = self.config.email.to_lowercase();
        for email in emails.list() {
            let thread_id = email.thread_id().unwrap_or_default().to_string();
            if thread_id.is_empty() {
                continue;
            }
            if !thread_map.contains_key(&thread_id) {
                thread_order.push(thread_id.clone());
                let from_addr = email.from().and_then(|f| f.first());
                let from_name = from_addr.and_then(|a| a.name().map(|s| s.to_string()));
                let from_email_str = from_addr.map(|a| a.email().to_string()).unwrap_or_default();
                let to_recipients = email
                    .to()
                    .map(|list| {
                        list.iter()
                            .map(|a| MailRecipient {
                                name: a.name().map(|s| s.to_string()),
                                email: a.email().to_string(),
                            })
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                let cc_recipients = email
                    .cc()
                    .map(|list| {
                        list.iter()
                            .map(|a| MailRecipient {
                                name: a.name().map(|s| s.to_string()),
                                email: a.email().to_string(),
                            })
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                let unique_senders =
                    if !from_email_str.is_empty() && from_email_str.to_lowercase() != own_email {
                        vec![MailRecipient {
                            name: from_addr.and_then(|a| a.name().map(|s| s.to_string())),
                            email: from_email_str.clone(),
                        }]
                    } else {
                        vec![]
                    };
                thread_map.insert(
                    thread_id.clone(),
                    MailThread {
                        conversation_id: thread_id.clone(),
                        topic: email.subject().map(|s| s.to_string()).unwrap_or_default(),
                        snippet: email.preview().unwrap_or_default().to_string(),
                        last_delivery_time: email
                            .received_at()
                            .map(timestamp_to_rfc3339)
                            .unwrap_or_default(),
                        message_count: 1,
                        unread_count: if email.keywords().contains(&"$seen") {
                            0
                        } else {
                            1
                        },
                        from_name,
                        from_email: if from_email_str.is_empty() {
                            None
                        } else {
                            Some(from_email_str)
                        },
                        has_attachments: email.has_attachment(),
                        to_recipients,
                        cc_recipients,
                        unique_senders,
                        snoozed_until: None,
                    },
                );
            }
        }

        Ok(thread_order
            .into_iter()
            .filter_map(|id| thread_map.remove(&id))
            .collect())
    }

    async fn move_to_folder(&self, item_id: &str, folder_id: &str) -> Result<(), String> {
        let client = get_client(&self.state, &self.config).await?;
        let folder_ids = get_folder_ids(&self.state, &client, &self.config).await?;
        let sent_id = folder_ids.get("sentitems").cloned();
        let resolved_folder_id = folder_ids
            .get(folder_id)
            .cloned()
            .unwrap_or_else(|| folder_id.to_string());
        jmap_move_email(&client, item_id, &resolved_folder_id, sent_id.as_deref()).await?;
        Ok(())
    }

    async fn bulk_move_to_folder(
        &self,
        item_ids: Vec<String>,
        folder_id: &str,
    ) -> Result<(), String> {
        if item_ids.is_empty() {
            return Ok(());
        }
        let client = get_client(&self.state, &self.config).await?;
        let email_ids = jmap_thread_ids_to_email_ids(&client, &item_ids).await?;
        if email_ids.is_empty() {
            return Ok(());
        }
        let folder_ids_map = get_folder_ids(&self.state, &client, &self.config).await?;
        // `snoozed` is an application-level well-known key, not a JMAP mailbox
        // ID. Resolve (or create) it before building Email/set; sending the
        // literal string "snoozed" makes standards-compliant servers reject the
        // whole update.
        let resolved_folder_id = if folder_id == "snoozed" {
            get_or_create_snoozed_id(&self.state, &client, &self.config).await?
        } else {
            folder_ids_map
                .get(folder_id)
                .cloned()
                .unwrap_or_else(|| folder_id.to_string())
        };
        let sent_id = folder_ids_map.get("sentitems").cloned();

        // Find which emails have Sent membership so we can preserve it.
        let sent_email_ids: std::collections::HashSet<String> = if let Some(ref sid) = sent_id {
            let mut fetch = client.build();
            fetch
                .get_email()
                .ids(email_ids.iter().map(|s| s.as_str()))
                .properties([EmailProperty::Id, EmailProperty::MailboxIds]);
            let mut fetch_resp = fetch
                .send()
                .await
                .map_err(|e| format!("Email/get mailboxIds: {}", e))?;
            let fetched = fetch_resp
                .method_response_by_pos(0)
                .unwrap_get_email()
                .map_err(|e| format!("Email/get mailboxIds parse: {}", e))?;
            fetched
                .list()
                .iter()
                .filter(|e| {
                    let mids: Vec<String> = e.mailbox_ids().iter().map(|s| s.to_string()).collect();
                    mids.iter().any(|m| m == sid)
                })
                .filter_map(|e| e.id().map(|s| s.to_string()))
                .collect()
        } else {
            std::collections::HashSet::new()
        };

        let folder_ref = resolved_folder_id.as_str();
        let mut request = client.build();
        let set = request.set_email();
        for id in &email_ids {
            if sent_email_ids.contains(id.as_str()) {
                if let Some(ref sid) = sent_id {
                    set.update(id.as_str())
                        .mailbox_ids([folder_ref, sid.as_str()]);
                } else {
                    set.update(id.as_str()).mailbox_ids([folder_ref]);
                }
            } else {
                set.update(id.as_str()).mailbox_ids([folder_ref]);
            }
        }
        request.send().await.map_err(|e| e.to_string())?;
        Ok(())
    }

    async fn find_or_create_snoozed_folder(&self) -> Result<String, String> {
        let client = get_client(&self.state, &self.config).await?;
        get_or_create_snoozed_id(&self.state, &client, &self.config).await
    }

    async fn snooze(&self, item_id: &str) -> Result<String, String> {
        let client = get_client(&self.state, &self.config).await?;
        let snoozed_id = get_or_create_snoozed_id(&self.state, &client, &self.config).await?;
        let folder_ids = get_folder_ids(&self.state, &client, &self.config).await?;
        let sent_id = folder_ids.get("sentitems").cloned();
        jmap_move_email(&client, item_id, &snoozed_id, sent_id.as_deref()).await?;
        Ok(snoozed_id)
    }

    async fn list_identities(&self) -> Result<Vec<MailIdentity>, String> {
        let client = get_client(&self.state, &self.config).await?;
        let mut request = client.build();
        request.add_capability(URI::Submission);
        request.get_identity();
        let mut response = request.send().await.map_err(|e| e.to_string())?;
        let identity_get = response
            .method_response_by_pos(0)
            .unwrap_get_identity()
            .map_err(|e| e.to_string())?;
        Ok(identity_get
            .list()
            .iter()
            .map(|i| MailIdentity {
                id: i.id().unwrap_or_default().to_string(),
                name: i.name().unwrap_or_default().to_string(),
                email: i.email().unwrap_or_default().to_string(),
                may_delete: i.may_delete(),
            })
            .collect())
    }
}

// ── Public provider operations ────────────────────────────────────────────────

pub async fn jmap_manage_folder(state: &Arc<JmapClientState>, config: JmapConfig, action: &str, folder_id: &str, name: &str) -> Result<(), String> {
    crate::mail_provider::validate_folder_change(action, name)?;
    let client = get_client(state, &config).await?;
    if action == "create" {
        client.mailbox_create(name.trim(), None::<String>, Role::None).await.map_err(|e| e.to_string())?;
    } else {
        let mut request = client.build();
        request.get_mailbox();
        let mut response = request.send().await.map_err(|e| e.to_string())?;
        let mailboxes = response.method_response_by_pos(0).unwrap_get_mailbox().map_err(|e| e.to_string())?;
        let mailbox = mailboxes.list().iter().find(|mailbox| mailbox.id() == Some(folder_id)).ok_or("folder_not_found")?;
        if mailbox.role() != Role::None || crate::mail_provider::is_protected_folder(mailbox.name().unwrap_or_default()) {
            return Err("folder_protected".into());
        }
        if action == "rename" {
            client.mailbox_rename(folder_id, name.trim()).await.map_err(|e| e.to_string())?;
        } else {
            if mailbox.total_emails() != 0 || mailboxes.list().iter().any(|child| child.parent_id() == Some(folder_id)) {
                return Err("folder_not_empty".into());
            }
            // Never enable onDestroyRemoveEmails: a concurrent delivery must not lose mail.
            client.mailbox_destroy(folder_id, false).await.map_err(|e| e.to_string())?;
        }
    }
    state.folder_ids.lock().await.remove(&account_key(&config));
    Ok(())
}

pub async fn jmap_list_folders(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
) -> Result<Vec<MailFolder>, String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .list_folders()
    .await
}

pub async fn jmap_get_inbox_unread(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
) -> Result<u32, String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .get_inbox_unread()
    .await
}

pub async fn jmap_list_threads(
    state: &Arc<JmapClientState>,
    mut config: JmapConfig,
    folder: String,
    max_count: Option<u32>,
    offset: Option<u32>,
) -> Result<Vec<MailThread>, String> {
    config.list_offset = offset.unwrap_or(0);
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .list_threads(&folder, max_count)
    .await
}

pub async fn jmap_get_thread_count(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    folder: String,
) -> Result<u32, String> {
    let client = get_client(&state, &config).await?;
    let mailbox_id = match folder.as_str() {
        "inbox" | "sentitems" | "deleteditems" | "drafts" | "spam" => {
            let ids = get_folder_ids(&state, &client, &config).await?;
            ids.get(&folder).cloned().unwrap_or(folder)
        }
        "snoozed" => get_or_create_snoozed_id(&state, &client, &config).await?,
        _ => folder,
    };

    let mut request = client.build();
    {
        let query = request
            .query_email()
            .filter(EmailFilter::in_mailbox(&mailbox_id))
            .limit(1)
            .calculate_total(true);
        query.arguments().collapse_threads(true);
    }
    let mut response = request.send().await.map_err(|e| e.to_string())?;
    let result = response
        .method_response_by_pos(0)
        .unwrap_query_email()
        .map_err(|e| e.to_string())?;
    Ok(result.total().unwrap_or(result.ids().len()) as u32)
}

pub async fn jmap_get_thread_snippet(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    conversation_id: String,
) -> Result<String, String> {
    let client = get_client(&state, &config).await?;
    let newest_email_id = if let Some(email_id) = single_email_id(&conversation_id) {
        email_id.to_string()
    } else {
        // Thread/get is part of the standard JMAP mail model and gives us the
        // ordered email ids. Some servers do not implement the non-standard
        // Email/query `inThread` filter, which previously left the skeleton stuck.
        let mut thread_request = client.build();
        thread_request.get_thread().ids([conversation_id.as_str()]);
        let mut thread_response = thread_request.send().await.map_err(|e| e.to_string())?;
        let threads = thread_response
            .method_response_by_pos(0)
            .unwrap_get_thread()
            .map_err(|e| e.to_string())?;
        threads
            .list()
            .first()
            .and_then(|thread| thread.email_ids().last())
            .cloned()
            .ok_or_else(|| "JMAP thread contains no email".to_string())?
    };

    let mut email_request = client.build();
    email_request
        .get_email()
        .ids([newest_email_id.as_str()])
        .properties([EmailProperty::Preview]);
    let mut email_response = email_request.send().await.map_err(|e| e.to_string())?;
    let emails = email_response
        .method_response_by_pos(0)
        .unwrap_get_email()
        .map_err(|e| e.to_string())?;
    Ok(emails
        .list()
        .first()
        .and_then(|email| email.preview())
        .unwrap_or_default()
        .to_string())
}

pub async fn jmap_search_threads(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    query: MailSearchQuery,
    max_count: Option<u32>,
) -> Result<Vec<MailThread>, String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .search_threads(&query, max_count)
    .await
}

pub async fn jmap_get_thread(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    conversation_id: String,
) -> Result<Vec<MailMessage>, String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .get_thread(&conversation_id, None, None, None)
    .await
}

pub async fn jmap_get_message_content(
    state: &Arc<JmapClientState>,
    mut config: JmapConfig,
    message_id: String,
    _conversation_id: Option<String>,
) -> Result<MailMessage, String> {
    config.load_message_bodies = true;
    config.single_message_id = Some(message_id.clone());
    // The caller already has the exact Email id. Passing the conversation id
    // made get_thread perform a redundant Thread/get before Email/get, adding a
    // full network round trip to every lazily loaded JMAP body.
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .get_thread("", None, None, None)
    .await?
    .into_iter()
    .find(|message| message.item_id == message_id)
    .ok_or_else(|| "JMAP message not found in thread".to_string())
}

pub async fn jmap_get_raw_message(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    item_id: String,
) -> Result<String, String> {
    let client = get_client(&state, &config).await?;
    let mut request = client.build();
    request
        .get_email()
        .ids([item_id.as_str()])
        .properties([EmailProperty::BlobId]);
    let mut response = request
        .send()
        .await
        .map_err(|e| format!("Email/get: {e}"))?;
    let emails = response
        .method_response_by_pos(0)
        .unwrap_get_email()
        .map_err(|e| format!("Email/get parse: {e}"))?;
    let blob_id = emails
        .list()
        .first()
        .and_then(|email| email.blob_id())
        .ok_or_else(|| "JMAP message has no blobId".to_string())?;
    let source = client
        .download(blob_id)
        .await
        .map_err(|e| format!("JMAP message download: {e}"))?;
    Ok(raw_message_source_to_string(&source))
}

pub async fn jmap_import_raw_message(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    raw_message: String,
    folder_id: String,
) -> Result<(), String> {
    let client = get_client(state, &config).await?;
    // list_folders deliberately exposes stable application keys for system
    // mailboxes. Email/import, however, only accepts the server's opaque JMAP
    // mailbox ID, so resolve those keys exactly as move_to_folder does.
    let folder_ids = get_folder_ids(state, &client, &config).await?;
    let resolved_folder_id = if folder_id == "snoozed" {
        get_or_create_snoozed_id(state, &client, &config).await?
    } else {
        folder_ids.get(&folder_id).cloned().unwrap_or(folder_id)
    };
    client
        .email_import(
            raw_message.into_bytes(),
            vec![resolved_folder_id],
            None::<Vec<&str>>,
            None,
        )
        .await
        .map_err(|e| format!("Email/import: {e}"))?;
    Ok(())
}

pub async fn jmap_save_draft(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    params: SaveDraftParams,
) -> Result<String, String> {
    let client = get_client(state, &config).await?;
    let folders = get_folder_ids(state, &client, &config).await?;
    let drafts = folders.get("drafts").ok_or("JMAP Drafts mailbox not found")?;
    let message_id = draft_message_id(params.save_key.as_deref())?;
    if let Some(ref message_id) = message_id {
        let mut request = client.build();
        request.query_email().filter(EmailFilter::Header {
            value: vec!["Message-ID".to_string(), message_id.clone()],
        }).limit(2);
        let mut response = request.send().await.map_err(|e| format!("Email/query draft: {e}"))?;
        let result = response.method_response_by_pos(0).unwrap_query_email()
            .map_err(|e| format!("Email/query draft: {e}"))?;
        if result.ids().len() == 1 { return Ok(result.ids()[0].clone()); }
        if result.ids().len() > 1 { return Err("Ambiguous saved draft".to_string()); }
    }
    let mut request = client.build();
    request.add_capability(URI::Submission);
    request.get_identity();
    let mut response = request.send().await.map_err(|e| format!("Identity/get: {e}"))?;
    let identities = response.method_response_by_pos(0).unwrap_get_identity()
        .map_err(|e| format!("Identity/get: {e}"))?;
    let identity = identities.list().iter()
        .find(|identity| identity.id() == params.from_identity_id.as_deref())
        .or_else(|| identities.list().iter().find(|identity| !identity.may_delete()));
    let from = identity.and_then(|identity| identity.email()).unwrap_or(&config.email);
    let mut raw = build_mime_message(from, &params.into())?;
    if let Some(message_id) = message_id {
        raw.splice(0..0, format!("Message-ID: {message_id}\r\n").bytes());
    }
    let email = client.email_import(raw, vec![drafts.clone()], Some(vec!["$seen", "$draft"]), None)
        .await.map_err(|e| format!("Email/import draft: {e}"))?;
    email.id().filter(|id| !id.is_empty()).map(str::to_string)
        .ok_or_else(|| "JMAP draft response has no email ID".to_string())
}

pub async fn jmap_mark_read(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    ids: Vec<String>,
) -> Result<(), String> {
    let items: Vec<MailItemRef> = ids
        .into_iter()
        .map(|id| MailItemRef {
            item_id: id,
            change_key: String::new(),
            conversation_id: None,
            folder: None,
        })
        .collect();
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .mark_read(&items)
    .await
}

pub async fn jmap_mark_unread(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    ids: Vec<String>,
) -> Result<(), String> {
    let items: Vec<MailItemRef> = ids
        .into_iter()
        .map(|id| MailItemRef {
            item_id: id,
            change_key: String::new(),
            conversation_id: None,
            folder: None,
        })
        .collect();
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .mark_unread(&items)
    .await
}

/// Move a single email to `target_mailbox_id`, preserving Sent membership.
async fn jmap_move_email(
    client: &Client,
    id: &str,
    target_mailbox_id: &str,
    sent_mailbox_id: Option<&str>,
) -> Result<bool, String> {
    let mut fetch = client.build();
    fetch
        .get_email()
        .ids([id])
        .properties([EmailProperty::Id, EmailProperty::MailboxIds]);
    let mut fetch_resp = fetch
        .send()
        .await
        .map_err(|e| format!("Email/get mailboxIds: {}", e))?;
    let emails = fetch_resp
        .method_response_by_pos(0)
        .unwrap_get_email()
        .map_err(|e| format!("Email/get mailboxIds parse: {}", e))?;

    let current_mailbox_ids: Vec<String> = emails
        .list()
        .first()
        .map(|e| e.mailbox_ids().iter().map(|s| s.to_string()).collect())
        .unwrap_or_default();

    // Full mailboxIds replacement: target + Sent (if email was already in Sent).
    // Sent-only emails are included — they get [target, Sent] so the full thread
    // is visible in the destination folder while remaining in Sent.
    // We avoid the patch API because jmap-client serialises `false` instead of
    // `null`, and JMAP servers require `null` to remove map entries.
    let mut new_ids: Vec<&str> = vec![target_mailbox_id];
    if let Some(sent_id) = sent_mailbox_id {
        if current_mailbox_ids.iter().any(|m| m.as_str() == sent_id) {
            new_ids.push(sent_id);
        }
    }

    let mut request = client.build();
    let update = request.set_email().update(id);
    update.mailbox_ids(new_ids);

    let mut response = request.send().await.map_err(|e| e.to_string())?;
    let set_resp = response
        .method_response_by_pos(0)
        .unwrap_set_email()
        .map_err(|e| format!("Email/set response error: {}", e))?;
    set_resp
        .unwrap_update_errors()
        .map_err(|e| format!("Email/set update error: {}", e))?;
    Ok(true)
}

/// Resolve thread IDs → email IDs via Thread/get in a single JMAP call.
async fn jmap_thread_ids_to_email_ids(
    client: &Client,
    thread_ids: &[String],
) -> Result<Vec<String>, String> {
    let mut email_ids: Vec<String> = thread_ids
        .iter()
        .filter_map(|thread_id| single_email_id(thread_id).map(str::to_string))
        .collect();
    let regular_thread_ids: Vec<&str> = thread_ids
        .iter()
        .filter(|thread_id| single_email_id(thread_id).is_none())
        .map(String::as_str)
        .collect();
    if regular_thread_ids.is_empty() {
        return Ok(email_ids);
    }
    let mut thread_req = client.build();
    thread_req
        .get_thread()
        .ids(regular_thread_ids);
    let mut thread_resp = thread_req.send().await.map_err(|e| e.to_string())?;
    let thread_get = thread_resp
        .method_response_by_pos(0)
        .unwrap_get_thread()
        .map_err(|e| e.to_string())?;
    email_ids.extend(
        thread_get
            .list()
            .iter()
            .flat_map(|thread| thread.email_ids().to_vec()),
    );
    Ok(email_ids)
}

pub async fn jmap_move_to_trash(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    id: String,
) -> Result<(), String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .move_to_trash(&id)
    .await
}

pub async fn jmap_move_to_folder(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    id: String,
    folder_id: String,
) -> Result<(), String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .move_to_folder(&id, &folder_id)
    .await
}

pub async fn jmap_permanently_delete(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    id: String,
) -> Result<(), String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .permanently_delete(&id)
    .await
}

pub async fn jmap_bulk_move_to_trash(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    thread_ids: Vec<String>,
) -> Result<(), String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .bulk_move_to_trash(thread_ids)
    .await
}

pub async fn jmap_bulk_permanently_delete(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    thread_ids: Vec<String>,
) -> Result<(), String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .bulk_permanently_delete(thread_ids)
    .await
}

pub async fn jmap_bulk_move_to_folder(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    thread_ids: Vec<String>,
    folder_id: String,
) -> Result<(), String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .bulk_move_to_folder(thread_ids, &folder_id)
    .await
}

pub async fn jmap_find_or_create_snoozed_folder(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
) -> Result<String, String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .find_or_create_snoozed_folder()
    .await
}

pub async fn jmap_snooze(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    id: String,
    until: Option<String>,
) -> Result<String, String> {
    if config
        .fastmail_token
        .as_deref()
        .is_none_or(|token| token.trim().is_empty())
    {
        return Err("Fastmail web token required for snooze".to_string());
    }
    let client = get_client(&state, &config).await?;
    let snoozed_id = get_or_create_snoozed_id(&state, &client, &config).await?;
    let folders = get_folder_ids(&state, &client, &config).await?;
    let inbox_id = folders.get("inbox").cloned();
    let sent_id = folders.get("sentitems").cloned();
    let until = until.ok_or_else(|| "JMAP snooze requires an awaken time".to_string())?;
    let until = chrono::DateTime::parse_from_rfc3339(&until)
        .map_err(|e| format!("Invalid snooze date: {e}"))?
        .with_timezone(&chrono::Utc);

    let mut fetch = client.build();
    fetch
        .get_email()
        .ids([id.as_str()])
        .properties([EmailProperty::Id, EmailProperty::MailboxIds]);
    let mut fetch_response = fetch
        .send()
        .await
        .map_err(|e| format!("Email/get before snooze: {e}"))?;
    let emails = fetch_response
        .method_response_by_pos(0)
        .unwrap_get_email()
        .map_err(|e| format!("Email/get before snooze parse: {e}"))?;
    let was_sent = sent_id.as_ref().is_some_and(|sent| {
        emails
            .list()
            .first()
            .is_some_and(|email| email.mailbox_ids().iter().any(|mailbox| mailbox == sent))
    });

    let mut update = serde_json::Map::new();
    update.insert(
        format!("mailboxIds/{snoozed_id}"),
        serde_json::Value::Bool(true),
    );
    if let Some(inbox_id) = inbox_id {
        update.insert(format!("mailboxIds/{inbox_id}"), serde_json::Value::Null);
    }
    if was_sent {
        if let Some(sent_id) = sent_id {
            update.insert(
                format!("mailboxIds/{sent_id}"),
                serde_json::Value::Bool(true),
            );
        }
    }
    update.insert(
        "snoozed".to_string(),
        serde_json::json!({
            "until": until.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            "setKeywords": {"$new": true}
        }),
    );
    let body = serde_json::json!({
        "using": ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "https://www.fastmail.com/dev/mail"],
        "methodCalls": [["Email/set", {
            "accountId": client.default_account_id(),
            "update": {id.clone(): serde_json::Value::Object(update)}
        }, "0"]]
    });
    let response = fastmail_private_call(&client, &config, body).await?;
    let not_updated = response.pointer("/methodResponses/0/1/notUpdated");
    if not_updated.is_some_and(|value| !value.is_null()) {
        return Err(format!("Fastmail snooze rejected: {not_updated:?}"));
    }
    Ok(snoozed_id)
}

pub async fn jmap_list_identities(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
) -> Result<Vec<MailIdentity>, String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .list_identities()
    .await
}

pub async fn jmap_send(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    to: Vec<String>,
    cc: Vec<String>,
    bcc: Vec<String>,
    subject: String,
    body_html: String,
    attachments: Option<Vec<ComposerAttachment>>,
    identity_id: Option<String>,
    in_reply_to: Option<String>,
    references: Option<String>,
    send_at: Option<String>,
) -> Result<(), String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .send_mail(SendMailParams {
        to,
        cc,
        bcc,
        subject,
        body_html,
        identity_id,
        in_reply_to,
        references,
        reply_to_item_id: None,
        reply_to_change_key: None,
        attachments,
        is_forward: None,
        send_at,
    })
    .await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JmapProviderCapabilities {
    snooze: bool,
    scheduled_send: ScheduledSendCapability,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledSendCapability {
    supported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_delay_seconds: Option<usize>,
}

pub async fn jmap_get_capabilities(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
) -> Result<JmapProviderCapabilities, String> {
    let has_fastmail_token = config
        .fastmail_token
        .as_deref()
        .is_some_and(|token| !token.trim().is_empty())
        && config
            .fastmail_cookie
            .as_deref()
            .is_some_and(|cookie| !cookie.trim().is_empty());
    let client = get_client(&state, &config).await?;
    let session = client.session();
    // maxDelayedSend is a server-level capability, not account-level.
    let max_delay = session
        .submission_capabilities()
        .map(|c| c.max_delayed_send())
        .unwrap_or(0);
    Ok(JmapProviderCapabilities {
        snooze: has_fastmail_token,
        scheduled_send: ScheduledSendCapability {
            // A configured Fastmail web token gives access to the private
            // holdUntil/onSend flow observed in the web client. Some private
            // sessions omit maxDelayedSend even though that flow is available.
            supported: has_fastmail_token || max_delay > 0,
            max_delay_seconds: (max_delay > 0).then_some(max_delay),
        },
    })
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JmapScheduledSendInfo {
    submission_id: String,
    email_id: String,
    scheduled_at: String,
}

pub async fn jmap_get_scheduled_send(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    email_id: String,
) -> Result<Option<JmapScheduledSendInfo>, String> {
    let client = get_client(&state, &config).await?;
    let account_id = client.default_account_id();
    let body = serde_json::json!({
        "using": ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:submission"],
        "methodCalls": [
            ["EmailSubmission/query", {"accountId": account_id, "filter": {"emailIds": [email_id]}}, "0"],
            ["EmailSubmission/get", {"accountId": account_id, "#ids": {"resultOf": "0", "name": "EmailSubmission/query", "path": "/ids"}}, "1"]
        ]
    });
    let response = fastmail_private_call(&client, &config, body).await?;
    let Some(submission) = response.pointer("/methodResponses/1/1/list/0") else {
        return Ok(None);
    };
    let submission_id = submission
        .get("id")
        .and_then(|value| value.as_str())
        .ok_or("Scheduled submission has no id")?;
    let returned_email_id = submission
        .get("emailId")
        .and_then(|value| value.as_str())
        .unwrap_or(&email_id);
    let scheduled_at = submission
        .get("sendAt")
        .and_then(|value| value.as_str())
        .or_else(|| {
            submission
                .pointer("/envelope/mailFrom/parameters/holdUntil")
                .and_then(|value| value.as_str())
        })
        .ok_or("Scheduled submission has no holdUntil date")?;
    Ok(Some(JmapScheduledSendInfo {
        submission_id: submission_id.to_string(),
        email_id: returned_email_id.to_string(),
        scheduled_at: scheduled_at.to_string(),
    }))
}

pub async fn jmap_cancel_scheduled_send(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    submission_id: String,
) -> Result<(), String> {
    let client = get_client(&state, &config).await?;
    let folders = get_folder_ids(&state, &client, &config).await?;
    let drafts_id = folders
        .get("drafts")
        .ok_or("Fastmail Drafts mailbox not found")?;
    let scheduled_id = folders
        .get("scheduled")
        .ok_or("Fastmail Scheduled mailbox not found")?;
    let account_id = client.default_account_id();
    let body = serde_json::json!({
        "using": ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission"],
        "methodCalls": [["EmailSubmission/set", {
            "accountId": account_id,
            "update": {submission_id.clone(): {"undoStatus": "canceled"}},
            "onSuccessUpdateEmail": {submission_id: {
                "keywords/$draft": true,
                format!("mailboxIds/{drafts_id}"): true,
                format!("mailboxIds/{scheduled_id}"): null
            }}
        }, "0"]]
    });
    let response = fastmail_private_call(&client, &config, body).await?;
    let not_updated = response.pointer("/methodResponses/0/1/notUpdated");
    if not_updated.is_some_and(|value| !value.is_null()) {
        return Err(format!(
            "Fastmail cancel scheduled send rejected: {not_updated:?}"
        ));
    }
    Ok(())
}

pub async fn jmap_get_attachment_data(
    state: &Arc<JmapClientState>,
    config: JmapConfig,
    blob_id: String,
) -> Result<String, String> {
    JmapProvider {
        config,
        state: Arc::clone(&state),
    }
    .get_attachment_data(&blob_id, None, None)
    .await
}
