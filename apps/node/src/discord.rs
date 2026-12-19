//! Optional activity feed. Session changes stay on the node's clock. A single worker verifies
//! the name and posts each notification, so a slow webhook cannot stall the node.
use std::collections::{BTreeMap, BTreeSet};
use std::sync::mpsc::{SyncSender, sync_channel};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use mv_node_core::{ConnId, Presence};
use mv_proto::mv_identity::IdentityId;
use secp256k1::{Secp256k1, XOnlyPublicKey, schnorr::Signature};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::hex;

const JOIN_MS: u64 = 2_000;
const GRACE_MS: u64 = 30_000;

struct Visit {
    since: u64,
    gone: Option<u64>,
    tabs: BTreeSet<ConnId>,
    statement: Vec<u8>,
    announced: bool,
}

struct Notice {
    identity: IdentityId,
    statement: Vec<u8>,
    stayed: Option<u64>,
    online: usize,
}

pub(crate) struct Discord {
    people: BTreeMap<IdentityId, Visit>,
    online: usize,
    limit: usize,
    queue: SyncSender<Notice>,
}

impl Discord {
    pub(crate) fn start(url: String, limit: usize) -> Result<Self, &'static str> {
        if !valid(&url) {
            return Err("invalid DISCORD_WEBHOOK_URL");
        }
        let (queue, work) = sync_channel::<Notice>(128);
        std::thread::Builder::new()
            .name("discord".into())
            .spawn(move || {
                let agent = ureq::Agent::config_builder()
                    .timeout_global(Some(Duration::from_secs(5)))
                    .max_redirects(0)
                    .https_only(true)
                    .http_status_as_error(false)
                    .build()
                    .new_agent();
                for notice in work {
                    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
                    let body = notice.body(now);
                    let post = || agent.post(&url).header("Content-Type", "application/json").send(body.as_bytes());
                    let mut result = post();
                    if let Ok(response) = &result
                        && response.status() == 429
                    {
                        let wait = response
                            .headers()
                            .get("retry-after")
                            .and_then(|h| h.to_str().ok())
                            .and_then(|s| s.parse::<u64>().ok())
                            .unwrap_or(5);
                        std::thread::sleep(Duration::from_secs(wait.clamp(1, 60)));
                        result = post();
                    }
                    if !result.is_ok_and(|r| r.status().is_success()) {
                        eprintln!("Discord activity notification failed");
                    }
                }
            })
            .map_err(|_| "cannot start Discord worker")?;
        Ok(Self { people: BTreeMap::new(), online: 0, limit, queue })
    }

    pub(crate) fn change(&mut self, change: Presence, now: u64) {
        let Presence { identity, conn, statement } = change;
        if let Some(statement) = statement {
            // Bound even the people who have already left and are waiting out the grace period.
            if self.people.len() >= self.limit && !self.people.contains_key(&identity) {
                return;
            }
            let visit = self.people.entry(identity).or_insert_with(|| Visit {
                since: now,
                gone: None,
                tabs: BTreeSet::new(),
                statement: vec![],
                announced: false,
            });
            visit.tabs.insert(conn);
            visit.gone = None;
            visit.statement = statement;
        } else if let Some(visit) = self.people.get_mut(&identity)
            && visit.tabs.remove(&conn)
            && visit.tabs.is_empty()
        {
            visit.gone = Some(now);
        }
    }

    pub(crate) fn tick(&mut self, now: u64) {
        self.people.retain(|&identity, visit| {
            let stayed = if !visit.announced && now >= visit.since + JOIN_MS {
                visit.announced = true;
                self.online += 1;
                None
            } else if let Some(end) = visit.gone
                && now >= end + GRACE_MS
            {
                self.online -= 1;
                Some((end - visit.since) / 1000)
            } else {
                return true;
            };
            // Best effort. Under load drop notices, never presence changes.
            let _ = self.queue.try_send(Notice {
                identity,
                statement: visit.statement.clone(),
                stayed,
                online: self.online,
            });
            stayed.is_none()
        });
    }
}

fn valid(url: &str) -> bool {
    let Some((id, token)) = url.strip_prefix("https://discord.com/api/webhooks/").and_then(|s| s.split_once('/'))
    else {
        return false;
    };
    !id.is_empty()
        && id.bytes().all(|c| c.is_ascii_digit())
        && !token.is_empty()
        && token.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

impl Notice {
    fn body(&self, now: u64) -> String {
        let id = hex(&self.identity.0.0);
        let who = name(&self.statement, &id, now).unwrap_or_else(|| format!("Guest #{}", &id[..4]));
        let line = match self.stayed {
            None => format!("🟢 **{who}** joined lobby.ws"),
            Some(seconds) => format!("🔴 **{who}** left lobby.ws after {}", duration(seconds)),
        };
        json!({"content": format!("{line} · {} online", self.online), "allowed_mentions": {"parse": []}, "flags": 4})
            .to_string()
    }
}

fn duration(seconds: u64) -> String {
    match seconds {
        0..60 => format!("{seconds}s"),
        60..3600 => format!("{}m", seconds / 60),
        _ => format!("{}h {}m", seconds / 3600, seconds / 60 % 60),
    }
}

// The page's signed ws.lobby.device record. Check both the Nostr signature and the binding
// to the authenticated session. Never log or send the record itself.
fn name(bytes: &[u8], identity: &str, now: u64) -> Option<String> {
    let event: Value = serde_json::from_slice(bytes).ok()?;
    let key = event["pubkey"].as_str()?;
    let content = event["content"].as_str()?;
    let tags = event["tags"].as_array()?;
    let tag = |k: &str| tags.iter().find(|t| t[0] == k).and_then(|t| t[1].as_str());
    if event["kind"] != 30078
        || tag("d")? != format!("ws.lobby.device:{identity}")
        || tag("expiration")?.parse::<u64>().ok()? <= now
        || tags.iter().any(|t| !t.as_array().is_some_and(|a| a.iter().all(Value::is_string)))
    {
        return None;
    }
    let created = event["created_at"].as_u64()?;
    let signed = json!([0, key, created, 30078, tags, content]);
    let hash = Sha256::digest(signed.to_string());
    if event["id"] != hex(&hash) {
        return None;
    }
    let public = key.parse::<XOnlyPublicKey>().ok()?;
    let sig = event["sig"].as_str()?.parse::<Signature>().ok()?;
    Secp256k1::verification_only().verify_schnorr(&sig, &hash, &public).ok()?;
    let profile: Value = serde_json::from_str(content).ok()?;
    let clean: String =
        profile["name"].as_str()?.chars().filter(|c| c.is_alphanumeric() || " -'".contains(*c)).take(24).collect();
    let name = clean.trim();
    Some(format!("{} #{}", if name.is_empty() { "Someone" } else { name }, &key[..4]))
}

#[cfg(test)]
#[path = "tests/discord.rs"]
mod tests;
