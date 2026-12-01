use futures::StreamExt;
use serde::{Deserialize, Serialize};
use std::error::Error;

const CLIENT_ID: &str = "d3590ed6-52b3-4102-aeff-aad2292ab01c";
const EWS_SCOPE: &str = "https://outlook.office.com/EWS.AccessAsUser.All offline_access";
const EWS_ENDPOINT: &str = "https://outlook.office365.com/EWS/Exchange.asmx";
const TOKEN_ENDPOINT: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const DEVICE_CODE_ENDPOINT: &str =
    "https://login.microsoftonline.com/common/oauth2/v2.0/devicecode";

fn request_error(error: reqwest::Error) -> String {
    let mut message = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        message.push_str(": ");
        message.push_str(&cause.to_string());
        source = cause.source();
    }
    message
}

// ── Auth structures ────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug)]
pub struct DeviceAuthResponse {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
    pub message: String,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct TokenResponse {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: u64,
}

// ── Event structures ───────────────────────────────────────────────────────────

#[derive(Serialize, Debug, Clone)]
pub struct EwsAttendee {
    #[serde(default)]
    pub optional: bool,
    pub name: Option<String>,
    pub email: String,
    pub response_type: String,
}

#[derive(Serialize, Debug)]
pub struct EwsEvent {
    pub uid: Option<String>,
    pub sensitivity: Option<String>,
    pub availability: Option<String>,
    pub item_id: String,
    pub change_key: String,
    pub subject: String,
    pub start: String,
    pub end: String,
    pub is_all_day: bool,
    pub location: Option<String>,
    pub organizer_name: Option<String>,
    pub organizer_email: Option<String>,
    pub my_response_type: String,
    pub attendees: Vec<EwsAttendee>,
    pub is_meeting: bool,
    pub is_cancelled: bool,
    /// RecurringMasterId — shared by all occurrences of the same recurring series.
    pub recurring_master_id: Option<String>,
    pub body: Option<String>,
    pub availability_only: bool,
}

// ── Auth commands ──────────────────────────────────────────────────────────────

pub async fn ews_start_device_auth() -> Result<DeviceAuthResponse, String> {
    let client = reqwest::Client::new();
    let body = format!(
        "client_id={}&scope={}",
        CLIENT_ID,
        urlencoding::encode(EWS_SCOPE)
    );

    let response = client
        .post(DEVICE_CODE_ENDPOINT)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(request_error)?;

    let json: serde_json::Value = response.json().await.map_err(|e| e.to_string())?;

    if let Some(error) = json.get("error") {
        return Err(json
            .get("error_description")
            .and_then(|e| e.as_str())
            .unwrap_or_else(|| error.as_str().unwrap_or("Unknown error"))
            .to_string());
    }

    Ok(DeviceAuthResponse {
        device_code: json["device_code"].as_str().unwrap_or("").to_string(),
        user_code: json["user_code"].as_str().unwrap_or("").to_string(),
        verification_uri: json["verification_uri"].as_str().unwrap_or("").to_string(),
        expires_in: json["expires_in"].as_u64().unwrap_or(900),
        interval: json["interval"].as_u64().unwrap_or(5),
        message: json["message"].as_str().unwrap_or("").to_string(),
    })
}

/// Poll after the user has authenticated in the browser.
/// Returns Err("authorization_pending") if the user hasn't confirmed yet — the
/// frontend should keep polling at the indicated interval.
pub async fn ews_poll_device_token(device_code: String) -> Result<TokenResponse, String> {
    let client = reqwest::Client::new();
    let body = format!(
        "client_id={}&grant_type=urn:ietf:params:oauth:grant-type:device_code&device_code={}",
        CLIENT_ID,
        urlencoding::encode(&device_code)
    );

    let response = client
        .post(TOKEN_ENDPOINT)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(request_error)?;

    let json: serde_json::Value = response.json().await.map_err(|e| e.to_string())?;

    if let Some(error) = json.get("error").and_then(|e| e.as_str()) {
        // "authorization_pending" means the user hasn't clicked through yet
        return Err(error.to_string());
    }

    Ok(TokenResponse {
        access_token: json["access_token"].as_str().unwrap_or("").to_string(),
        refresh_token: json["refresh_token"].as_str().map(|s| s.to_string()),
        expires_in: json["expires_in"].as_u64().unwrap_or(3600),
    })
}

/// Exchange a refresh token for a new access token.
pub async fn ews_refresh_access_token(refresh_token: String) -> Result<TokenResponse, String> {
    let client = reqwest::Client::new();
    let body = format!(
        "client_id={}&grant_type=refresh_token&refresh_token={}&scope={}",
        CLIENT_ID,
        urlencoding::encode(&refresh_token),
        urlencoding::encode(EWS_SCOPE)
    );

    let response = client
        .post(TOKEN_ENDPOINT)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(request_error)?;

    let json: serde_json::Value = response.json().await.map_err(|e| e.to_string())?;

    if let Some(error) = json.get("error").and_then(|e| e.as_str()) {
        let desc = json
            .get("error_description")
            .and_then(|e| e.as_str())
            .unwrap_or("");
        return Err(format!("{}: {}", error, desc));
    }

    Ok(TokenResponse {
        access_token: json["access_token"].as_str().unwrap_or("").to_string(),
        refresh_token: json["refresh_token"].as_str().map(|s| s.to_string()),
        expires_in: json["expires_in"].as_u64().unwrap_or(3600),
    })
}

mod throttle;
pub mod recurrence;
pub mod calendar;
pub use calendar::*;
pub mod rooms;

// ── Internal helpers ───────────────────────────────────────────────────────────

pub(crate) fn soap_envelope(body: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"
               xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"
               xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages">
  <soap:Header>
    <t:RequestServerVersion Version="Exchange2013_SP1"/>
  </soap:Header>
  <soap:Body>
    {}
  </soap:Body>
</soap:Envelope>"#,
        body
    )
}

pub(crate) async fn send_ews_request(
    access_token: &str,
    soap_body: &str,
    anchor_mailbox: Option<&str>,
) -> Result<String, String> {
    static NEXT_REQUEST: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    let request_id = NEXT_REQUEST.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let operation = ews_operation(soap_body);
    let budget = throttle::budget(access_token);
    let _permit = budget.acquire().await.map_err(|error| {
        eprintln!("[EWS request] id={request_id} operation={operation} blocked (no HTTP request)");
        error
    })?;
    let client = CLIENT.get_or_init(reqwest::Client::new);
    let started = std::time::Instant::now();
    eprintln!("[EWS request] id={request_id} operation={operation} send");
    let envelope = soap_envelope(soap_body);

    let mut request = client
        .post(EWS_ENDPOINT)
        .header("Authorization", format!("Bearer {}", access_token))
        .header("Content-Type", "text/xml; charset=utf-8");

    if let Some(mailbox) = anchor_mailbox {
        request = request.header("X-AnchorMailbox", mailbox);
    }

    let response = request
        .body(envelope)
        .send()
        .await
        .map_err(|e| {
            eprintln!("[EWS request] id={request_id} operation={operation} transport_error elapsed_ms={}", started.elapsed().as_millis());
            e.to_string()
        })?;

    let status = response.status();
    let retry_after = throttle::retry_after(response.headers());
    let body = response.text().await.map_err(|e| e.to_string())?;
    eprintln!("[EWS request] id={request_id} operation={operation} http={} code={} elapsed_ms={}", status.as_u16(), safe_ews_response_code(&body), started.elapsed().as_millis());
    budget.response(status.as_u16(), &body, retry_after)?;

    if status.as_u16() == 401 {
        return Err("ews_unauthorized".to_string());
    }
    if !status.is_success() {
        return Err(format!("EWS HTTP {}: {}", status, body));
    }

    Ok(body)
}

fn ews_operation(body: &str) -> &'static str {
    for operation in ["FindItem", "GetItem", "GetConversationItems", "GetUserPhoto", "GetAttachment", "CreateItem", "UpdateItem", "DeleteItem", "MoveItem", "CopyItem", "SendItem", "GetFolder", "FindFolder", "GetUserAvailabilityRequest", "ResolveNames", "Subscribe", "GetRooms", "GetRoomLists"] {
        if body.trim_start().starts_with(&format!("<m:{operation}>")) || body.trim_start().starts_with(&format!("<m:{operation} ")) {
            return operation;
        }
    }
    "Other"
}

fn safe_ews_response_code(xml: &str) -> String {
    xml_content_ns(xml, "m:ResponseCode")
        .filter(|code| code.len() < 96 && (code == "NoError" || code.starts_with("Error")) && code.bytes().all(|byte| byte.is_ascii_alphanumeric()))
        .unwrap_or_else(|| "UnknownEwsResponse".into())
}

#[cfg(test)]
mod diagnostics_tests {
    use super::{ews_operation, safe_ews_response_code};

    #[test]
    fn identifies_history_and_photo_requests_without_exposing_arguments() {
        assert_eq!(ews_operation(" \n<m:GetConversationItems><private-data/></m:GetConversationItems>"), "GetConversationItems");
        assert_eq!(ews_operation("<m:GetUserPhoto Size=\"HR48x48\">private-data</m:GetUserPhoto>"), "GetUserPhoto");
        assert_eq!(ews_operation("<m:Unknown>private-data</m:Unknown>"), "Other");
    }

    #[test]
    fn response_diagnostics_reject_arbitrary_server_text() {
        assert_eq!(safe_ews_response_code("<m:ResponseCode>ErrorItemNotFound</m:ResponseCode>"), "ErrorItemNotFound");
        assert_eq!(safe_ews_response_code("<m:ResponseCode>Error private-data@example.com</m:ResponseCode>"), "UnknownEwsResponse");
    }
}

/// Wait until Exchange reports a mail change through an EWS streaming
/// subscription. The caller reconciles the mailbox after this returns.
pub async fn ews_wait_for_change(
    access_token: String,
    anchor_mailbox: Option<String>,
) -> Result<(), String> {
    let subscribe = r#"<m:Subscribe>
  <m:StreamingSubscriptionRequest SubscribeToAllFolders="false">
    <t:FolderIds><t:DistinguishedFolderId Id="inbox"/></t:FolderIds>
    <t:EventTypes>
      <t:EventType>NewMailEvent</t:EventType>
      <t:EventType>CreatedEvent</t:EventType>
      <t:EventType>ModifiedEvent</t:EventType>
      <t:EventType>MovedEvent</t:EventType>
      <t:EventType>DeletedEvent</t:EventType>
    </t:EventTypes>
  </m:StreamingSubscriptionRequest>
</m:Subscribe>"#;
    let response = send_ews_request(&access_token, subscribe, anchor_mailbox.as_deref()).await?;
    if response.contains("ResponseClass=\"Error\"") {
        return Err(xml_content_ns(&response, "m:ResponseCode")
            .unwrap_or_else(|| "ews_subscribe_failed".to_string()));
    }
    let subscription_id = xml_content_ns(&response, "m:SubscriptionId")
        .ok_or_else(|| "ews_subscription_id_missing".to_string())?;
    let request_body = format!(
        r#"<m:GetStreamingEvents>
  <m:SubscriptionIds><t:SubscriptionId>{}</t:SubscriptionId></m:SubscriptionIds>
  <m:ConnectionTimeout>30</m:ConnectionTimeout>
</m:GetStreamingEvents>"#,
        xml_escape(&subscription_id)
    );
    let envelope = soap_envelope(&request_body);
    let client = reqwest::Client::new();
    let mut request = client
        .post(EWS_ENDPOINT)
        .header("Authorization", format!("Bearer {}", access_token))
        .header("Content-Type", "text/xml; charset=utf-8");
    if let Some(mailbox) = anchor_mailbox.as_deref() {
        request = request.header("X-AnchorMailbox", mailbox);
    }
    let budget = throttle::budget(&access_token);
    let permit = budget.acquire().await?;
    let response = request.body(envelope).send().await.map_err(request_error)?;
    let status = response.status();
    if status.as_u16() == 401 {
        return Err("ews_unauthorized".to_string());
    }
    let retry_after = throttle::retry_after(response.headers());
    if !status.is_success() {
        let body = response.text().await.map_err(request_error)?;
        budget.response(status.as_u16(), &body, retry_after)?;
        return Err(format!("EWS HTTP {}", status));
    }
    drop(permit);

    let mut stream = response.bytes_stream();
    let mut buffer = String::new();
    while let Some(chunk) = stream.next().await {
        buffer.push_str(&String::from_utf8_lossy(&chunk.map_err(request_error)?));
        let error_complete = buffer.split("</").skip(1).any(|tail| {
            matches!(tail.split('>').next().and_then(|tag| tag.rsplit(':').next()),
                Some("Fault" | "GetStreamingEventsResponseMessage"))
        });
        if error_complete { budget.response(status.as_u16(), &buffer, retry_after)?; }
        if contains_mail_change_event(&buffer) {
            return Ok(());
        }
        if error_complete && buffer.contains("ResponseClass=\"Error\"") {
            return Err(xml_content_ns(&buffer, "m:ResponseCode")
                .unwrap_or_else(|| "ews_stream_failed".to_string()));
        }
        // Status events can keep a connection alive for 30 minutes. Bound the
        // retained XML while preserving enough tail for a split event tag.
        if buffer.len() > 65_536 {
            buffer.drain(..buffer.len() - 4_096);
        }
    }
    budget.response(status.as_u16(), &buffer, retry_after)?;
    Err("ews_stream_closed".to_string())
}

fn contains_mail_change_event(xml: &str) -> bool {
    [
        "NewMailEvent",
        "CreatedEvent",
        "ModifiedEvent",
        "MovedEvent",
        "DeletedEvent",
    ]
    .iter()
    .any(|event| xml.contains(&format!("<t:{}", event)) || xml.contains(&format!("<{}", event)))
}

/// Escape XML special characters in a text value.
pub(crate) fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// Extract the text content of the first occurrence of `<tag>…</tag>`.
/// Uses exact tag-name matching: the character immediately after the tag name must be
/// `>` or whitespace, so that `<t:Content` does NOT match `<t:ContentType>`.
pub(crate) fn xml_content(xml: &str, tag: &str) -> Option<String> {
    let open_prefix = format!("<{}", tag);
    let close_tag = format!("</{}>", tag);
    let bytes = xml.as_bytes();

    let mut search_from = 0;
    let open_pos = loop {
        let rel = xml[search_from..].find(&open_prefix)?;
        let pos = search_from + rel;
        // The byte right after the tag name must be '>', ' ', '\t', '\n', '\r', or '/'
        // (self-closing tags), but NOT another identifier character.
        match bytes.get(pos + open_prefix.len()) {
            Some(b'>') | Some(b' ') | Some(b'\t') | Some(b'\n') | Some(b'\r') | Some(b'/')
            | None => break pos,
            _ => search_from = pos + 1,
        }
    };

    let gt_pos = xml[open_pos..].find('>')? + open_pos + 1;
    let close_pos = xml[gt_pos..].find(&close_tag)? + gt_pos;

    Some(xml[gt_pos..close_pos].to_string())
}

pub(crate) fn xml_content_ns(xml: &str, tag: &str) -> Option<String> {
    if let Some(content) = xml_content(xml, tag) {
        return Some(content);
    }
    if let Some(colon) = tag.find(':') {
        return xml_content(xml, &tag[colon + 1..]);
    }
    xml_content(xml, &format!("t:{}", tag))
}

pub(crate) fn xml_all_ns(xml: &str, tag: &str) -> Vec<String> {
    let res = xml_all(xml, tag);
    if !res.is_empty() {
        return res;
    }
    if let Some(colon) = tag.find(':') {
        xml_all(xml, &tag[colon + 1..])
    } else {
        xml_all(xml, &format!("t:{}", tag))
    }
}

/// Extract the value of an XML attribute from an element string.
pub(crate) fn xml_attr(element: &str, attr: &str) -> Option<String> {
    let needle = format!("{}=\"", attr);
    let start = element.find(&needle)? + needle.len();
    let end = element[start..].find('"')? + start;
    Some(element[start..end].to_string())
}

/// Collect all occurrences of `<tag …>…</tag>` in `xml`.
pub(crate) fn xml_all(xml: &str, tag: &str) -> Vec<String> {
    let open_prefix = format!("<{}", tag);
    let close_tag = format!("</{}>", tag);
    let mut results = Vec::new();
    let mut pos = 0;

    while let Some(rel_start) = xml[pos..].find(&open_prefix) {
        let start = pos + rel_start;
        let gt = match xml[start..].find('>') {
            Some(i) => start + i + 1,
            None => break,
        };
        match xml[gt..].find(&close_tag) {
            Some(rel_end) => {
                let end = gt + rel_end + close_tag.len();
                results.push(xml[start..end].to_string());
                pos = end;
            }
            None => break,
        }
    }

    results
}

fn parse_calendar_events(xml: &str) -> Result<Vec<EwsEvent>, String> {
    // Surface EWS-level errors before trying to parse items
    if xml.contains("ResponseClass=\"Error\"") {
        let msg =
            xml_content(xml, "m:MessageText").unwrap_or_else(|| "Unknown EWS error".to_string());
        return Err(msg);
    }

    let mut events = Vec::new();

    for item_xml in xml_all(xml, "t:CalendarItem") {
        // ItemId (self-closing tag: <t:ItemId Id="…" ChangeKey="…"/>)
        let item_id_str = item_xml
            .find("<t:ItemId ")
            .and_then(|s| item_xml[s..].find("/>").map(|e| &item_xml[s..s + e]));

        let (item_id, change_key) = match item_id_str {
            Some(elem) => (
                xml_attr(elem, "Id").unwrap_or_default(),
                xml_attr(elem, "ChangeKey").unwrap_or_default(),
            ),
            None => continue,
        };

        let subject = xml_decode(&xml_content(&item_xml, "t:Subject").unwrap_or_default());
        let start = xml_content(&item_xml, "t:Start").unwrap_or_default();
        let end = xml_content(&item_xml, "t:End").unwrap_or_default();
        let is_all_day = xml_content(&item_xml, "t:IsAllDayEvent")
            .map(|v| v == "true")
            .unwrap_or(false);
        let is_meeting = xml_content(&item_xml, "t:IsMeeting")
            .map(|v| v == "true")
            .unwrap_or(false);
        let is_cancelled = xml_content(&item_xml, "t:IsCancelled")
            .map(|v| v == "true")
            .unwrap_or(false);
        let location = xml_content(&item_xml, "t:Location").filter(|s| !s.is_empty());
        let my_response_type =
            xml_content(&item_xml, "t:MyResponseType").unwrap_or_else(|| "Unknown".to_string());

        // CalendarView expands recurring series into occurrences and exceptions.
        let calendar_item_type = xml_content(&item_xml, "t:CalendarItemType").unwrap_or_default();
        let recurring_master_id = (calendar_item_type == "Occurrence"
            || calendar_item_type == "Exception")
            .then(|| item_id.clone());

        // recurring_master_id may be enriched later via batch GetItem (CleanGlobalObjectId) if available.
        let recurring_master_id = recurring_master_id;

        // Organizer is inside <t:Organizer><t:Mailbox>…</t:Mailbox></t:Organizer>
        let organizer_xml = xml_content(&item_xml, "t:Organizer");
        let organizer_name = organizer_xml
            .as_deref()
            .and_then(|o| xml_content(o, "t:Name"))
            .filter(|s| !s.is_empty());
        let organizer_email = organizer_xml
            .as_deref()
            .and_then(|o| xml_content(o, "t:EmailAddress"))
            .filter(|s| !s.is_empty());

        // Attendees
        let mut attendees: Vec<EwsAttendee> = Vec::new();

        for list_tag in &["t:RequiredAttendees", "t:OptionalAttendees"] {
            if let Some(list_xml) = xml_content(&item_xml, list_tag) {
                for att_xml in xml_all(&list_xml, "t:Attendee") {
                    let routing_type = xml_content(&att_xml, "t:RoutingType").unwrap_or_default();
                    let email = if routing_type.eq_ignore_ascii_case("SMTP") {
                        xml_content(&att_xml, "t:EmailAddress").unwrap_or_default()
                    } else {
                        String::new()
                    };
                    let name = xml_content(&att_xml, "t:Name").filter(|s| !s.is_empty());
                    let response_type = xml_content(&att_xml, "t:ResponseType")
                        .unwrap_or_else(|| "Unknown".to_string());
                    attendees.push(EwsAttendee {
                        optional: *list_tag == "t:OptionalAttendees",
                        email,
                        name,
                        response_type,
                    });
                }
            }
        }

        events.push(EwsEvent {
            uid: xml_content(&item_xml, "t:UID"),
            sensitivity: xml_content(&item_xml, "t:Sensitivity"),
            availability: xml_content(&item_xml, "t:LegacyFreeBusyStatus"),
            availability_only: false,
            item_id,
            change_key,
            subject,
            start,
            end,
            is_all_day,
            location,
            organizer_name,
            organizer_email,
            my_response_type,
            attendees,
            is_meeting,
            is_cancelled,
            recurring_master_id,
            body: None,
        });
    }

    Ok(events)
}

/// Parse a `GetItem` response and return a minimal struct with only
/// item_id + attendees + organizer (the fields missing from FindItem).
struct GetItemDetail {
    item_id: String,
    organizer_name: Option<String>,
    organizer_email: Option<String>,
    attendees: Vec<EwsAttendee>,
    /// CleanGlobalObjectId (MAPI prop 0x0023 in PSETID_Meeting) — identical for all
    /// occurrences of the same recurring series.
    clean_global_object_id: Option<String>,
    body: Option<String>,
    inline_images: Vec<CalendarInlineImage>,
}

struct CalendarInlineImage {
    attachment_id: String,
    content_id: String,
    content_type: String,
}

fn parse_get_item_response(xml: &str) -> Vec<GetItemDetail> {
    let mut results = Vec::new();

    for item_xml in xml_all(xml, "t:CalendarItem") {
        let item_id_str = item_xml
            .find("<t:ItemId ")
            .and_then(|s| item_xml[s..].find("/>").map(|e| &item_xml[s..s + e]));

        let item_id = match item_id_str.and_then(|e| xml_attr(e, "Id")) {
            Some(id) => id,
            None => continue,
        };

        let organizer_xml = xml_content(&item_xml, "t:Organizer");
        let organizer_name = organizer_xml
            .as_deref()
            .and_then(|o| xml_content(o, "t:Name"))
            .filter(|s| !s.is_empty());
        let organizer_email = organizer_xml
            .as_deref()
            .and_then(|o| xml_content(o, "t:EmailAddress"))
            .filter(|s| !s.is_empty());

        let mut attendees: Vec<EwsAttendee> = Vec::new();
        for list_tag in &["t:RequiredAttendees", "t:OptionalAttendees"] {
            if let Some(list_xml) = xml_content(&item_xml, list_tag) {
                for att_xml in xml_all(&list_xml, "t:Attendee") {
                    let routing_type = xml_content(&att_xml, "t:RoutingType").unwrap_or_default();
                    let email = if routing_type.eq_ignore_ascii_case("SMTP") {
                        xml_content(&att_xml, "t:EmailAddress").unwrap_or_default()
                    } else {
                        String::new()
                    };
                    let name = xml_content(&att_xml, "t:Name").filter(|s| !s.is_empty());
                    let response_type = xml_content(&att_xml, "t:ResponseType")
                        .unwrap_or_else(|| "Unknown".to_string());
                    attendees.push(EwsAttendee {
                        optional: *list_tag == "t:OptionalAttendees",
                        email,
                        name,
                        response_type,
                    });
                }
            }
        }

        // CleanGlobalObjectId is in an ExtendedProperty block with PropertyId="35"
        let clean_global_object_id = xml_all(&item_xml, "t:ExtendedProperty")
            .into_iter()
            .find(|ep| ep.contains("PropertyId=\"35\""))
            .and_then(|ep| xml_content(&ep, "t:Value"))
            .filter(|s| !s.is_empty())
            // Fallback: for recurring exceptions, RecurringMasterId is a stable series identifier.
            .or_else(|| xml_content(&item_xml, "t:RecurringMasterId").filter(|s| !s.is_empty()));

        let body = xml_content(&item_xml, "t:Body")
            .filter(|s| !s.is_empty())
            .map(|s| xml_decode(&s));

        let mut inline_images = Vec::new();
        if let Some(attachments_xml) = xml_content_ns(&item_xml, "t:Attachments") {
            for attachment_xml in xml_all_ns(&attachments_xml, "t:FileAttachment") {
                let id_element = attachment_xml
                    .find("<t:AttachmentId ")
                    .or_else(|| attachment_xml.find("<AttachmentId "))
                    .and_then(|start| {
                        attachment_xml[start..]
                            .find("/>")
                            .map(|end| &attachment_xml[start..start + end])
                    });
                let Some(attachment_id) = id_element.and_then(|element| xml_attr(element, "Id"))
                else {
                    continue;
                };
                let Some(content_id) = xml_content_ns(&attachment_xml, "t:ContentId") else {
                    continue;
                };
                let content_id = content_id.trim().trim_matches(['<', '>']).to_string();
                let content_type = xml_content_ns(&attachment_xml, "t:ContentType")
                    .unwrap_or_else(|| "image/png".to_string());
                // Outlook calendar invitations sometimes omit IsInline (or set it
                // to false) even though the HTML references the attachment by CID.
                // A ContentId on an image is the reliable signal here.
                if !content_type.to_ascii_lowercase().starts_with("image/") {
                    continue;
                }
                inline_images.push(CalendarInlineImage {
                    attachment_id,
                    content_id,
                    content_type,
                });
            }
        }

        results.push(GetItemDetail {
            item_id,
            organizer_name,
            organizer_email,
            attendees,
            clean_global_object_id,
            body,
            inline_images,
        });
    }

    results
}

fn xml_decode(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

#[cfg(test)]
mod streaming_tests {
    use super::contains_mail_change_event;

    #[test]
    fn mail_events_trigger_reconciliation() {
        for event in [
            "NewMailEvent",
            "CreatedEvent",
            "ModifiedEvent",
            "MovedEvent",
            "DeletedEvent",
        ] {
            assert!(contains_mail_change_event(&format!(
                "<t:{event}><t:ItemId/></t:{event}>"
            )));
        }
    }

    #[test]
    fn status_events_do_not_trigger_reconciliation() {
        assert!(!contains_mail_change_event(
            "<t:StatusEvent><t:Watermark>x</t:Watermark></t:StatusEvent>"
        ));
    }
}

#[cfg(test)]
mod calendar_title_tests {
    use super::*;

    #[test]
    fn decodes_calendar_subject_entities_once_as_plain_text() {
        let xml = r#"<t:CalendarItem><t:ItemId Id="item" ChangeKey="key"/><t:UID>meeting-uid</t:UID><t:Subject>R&amp;D &lt;Planning&gt; &quot;Équipe&quot; d&apos;été &amp;quot; &amp;amp;</t:Subject><t:Start>2026-10-19T10:00:00Z</t:Start><t:End>2026-10-19T11:00:00Z</t:End></t:CalendarItem>"#;
        let events = parse_calendar_events(xml).unwrap();
        assert_eq!(events[0].uid.as_deref(), Some("meeting-uid"));
        assert_eq!(events[0].subject, "R&D <Planning> \"Équipe\" d'été &quot; &amp;");
        assert_eq!(xml_decode("R&D, café"), "R&D, café");
    }
}
