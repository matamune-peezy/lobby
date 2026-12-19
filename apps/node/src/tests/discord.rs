use super::*;
use mv_proto::mv_identity::Bytes32;

#[test]
fn only_discord_urls_are_allowed() {
    assert!(valid("https://discord.com/api/webhooks/123/a-b_C"));
    for bad in [
        "http://discord.com/api/webhooks/123/b",
        "https://discord.com/api/webhooks/1/",
        "https://example.com/api/webhooks/1/b",
        "https://discord.com/api/webhooks/1/b?x",
    ] {
        assert!(!valid(bad));
    }
}

#[test]
fn one_visit_across_tabs_and_reconnects() {
    let (queue, work) = sync_channel(8);
    let mut feed = Discord { people: BTreeMap::new(), online: 0, limit: 4, queue };
    let identity = IdentityId(Bytes32([42; 32]));
    let tab = |n, statement| Presence { conn: ConnId(n), identity, statement };
    feed.change(tab(0, Some(vec![])), 0);
    feed.change(tab(1, Some(vec![])), 500);
    feed.tick(2000);
    let first = work.try_recv().unwrap().body(2);
    assert!(first.contains("Guest #2a2a** joined lobby.ws · 1 online"));
    assert!(!first.contains("2a2a2a"));
    assert_eq!(serde_json::from_str::<Value>(&first).unwrap()["allowed_mentions"]["parse"], json!([]));
    feed.change(tab(0, None), 3000);
    feed.tick(50000);
    feed.change(tab(1, None), 51000);
    feed.change(tab(2, Some(vec![])), 60000);
    feed.tick(90000);
    feed.change(tab(2, None), 120000);
    feed.tick(149999);
    assert!(work.try_recv().is_err());
    feed.tick(150000);
    assert!(work.try_recv().unwrap().body(150).contains("left lobby.ws after 2m · 0 online"));
    assert!(feed.people.is_empty());
}

#[test]
fn signed_page_statement_must_be_current_and_for_this_session() {
    // Signed by the page's sign() and deviceDraft().
    let statement = br#"{"kind":30078,"created_at":100,"tags":[["d","ws.lobby.device:2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a"],["t","ws.lobby.device"],["expiration","2592100"]],"content":"{\"name\":\"Pat\"}","pubkey":"1b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f","id":"1534cf2c1fac0543cba9a342033bbbc956a1962dde0bb89c979c8fab91a53667","sig":"3ebd2c61eafeafa4cc4b7b9716a08058b72c25b9be1453df996131a90ccaa5f518e020638cbcedb54e4a83664daf3cea1f9e3a85d50ac564f51d9ee15ee20a5f"}"#;
    assert_eq!(name(statement, &"2a".repeat(32), 101).as_deref(), Some("Pat #1b84"));
    assert!(name(statement, &"aa".repeat(32), 101).is_none());
    assert!(name(statement, &"2a".repeat(32), 3_000_000).is_none());
    let fake = std::str::from_utf8(statement).unwrap().replace("Pat", "Sam");
    assert!(name(fake.as_bytes(), &"2a".repeat(32), 101).is_none());
}

#[path = "../../tests/common/mod.rs"]
mod common;

#[tokio::test]
async fn an_authenticated_page_reaches_the_delivery_queue_over_loopback() {
    use crate::{NodeOptions, NodeServer, node_id};
    use mv_proto::{ClientToNode, Message};

    let (queue, work) = sync_channel(8);
    let options = NodeOptions::new("127.0.0.1:0".parse().unwrap(), node_id([7; 32]));
    let mut server = NodeServer::bind(options).await.unwrap();
    server.discord = Some(Discord { people: BTreeMap::new(), online: 0, limit: 4, queue });
    server.node.watch_presence();
    let handle = server.spawn();
    let mut page = common::sign_in(&handle.url(), 1).await;
    let _other = common::sign_in(&handle.url(), 2).await;
    assert!(page.send(ClientToNode::Presence { statement: vec![] }.encode()));
    let notice = tokio::time::timeout(Duration::from_secs(6), async {
        loop {
            if let Ok(notice) = work.try_recv() {
                break notice;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    assert!(notice.body(0).contains("joined lobby.ws · 1 online"));
    assert!(work.try_recv().is_err());
    handle.stop().await;
}
