//! A node serves the previews it holds over plain HTTP, by tiles, on its WebSocket port: real TCP on
//! 127.0.0.1.

mod common;

use mv_node::{NodeOptions, NodeServer, node_id};
use mv_proto::{BlockBounds, ClientToNode, Facade, FacadeDelta, Message, NodeToClient, SkylineTile};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use common::{PATIENCE, next_message, sign_in};

/// An answer: its status, its headers in lower case, and its body.
struct Answer {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Answer {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(n, _)| n == name).map(|(_, value)| value.as_str())
    }
}

async fn request(addr: std::net::SocketAddr, head: &str) -> Answer {
    let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
    stream.write_all(head.as_bytes()).await.unwrap();
    let mut bytes = Vec::new();
    tokio::time::timeout(PATIENCE, stream.read_to_end(&mut bytes)).await.expect("the node answers").unwrap();
    let end = bytes.windows(4).position(|w| w == b"\r\n\r\n").expect("a head") + 4;
    let text = String::from_utf8(bytes[..end].to_vec()).unwrap();
    let mut lines = text.split("\r\n");
    let status = lines.next().unwrap().split(' ').nth(1).unwrap().parse().unwrap();
    let headers = lines
        .filter_map(|line| line.split_once(": "))
        .map(|(name, value)| (name.to_ascii_lowercase(), value.to_owned()))
        .collect();
    Answer { status, headers, body: bytes[end..].to_vec() }
}

async fn get(addr: std::net::SocketAddr, path: &str, etag: Option<&str>) -> Answer {
    let condition = etag.map(|etag| format!("If-None-Match: {etag}\r\n")).unwrap_or_default();
    request(addr, &format!("GET {path} HTTP/1.1\r\nHost: x\r\nOrigin: https://page.example\r\n{condition}\r\n")).await
}

#[tokio::test]
async fn a_node_serves_the_previews_it_holds_by_tiles_over_http() {
    let options = NodeOptions::new("127.0.0.1:0".parse().unwrap(), node_id([7; 32]));
    let node = NodeServer::bind(options).await.unwrap().spawn();
    let addr = node.local_addr();

    // An empty tile.
    let empty = get(addr, "/skyline/0/0", None).await;
    assert_eq!((empty.status, empty.body.len()), (200, 0));
    let empty_tag = empty.header("etag").expect("a tag").to_owned();
    for (name, value) in [
        ("content-type", "application/octet-stream"),
        ("cache-control", "no-cache"),
        ("access-control-allow-origin", "*"),
        ("access-control-expose-headers", "ETag"),
    ] {
        assert_eq!(empty.header(name), Some(value), "{name}");
    }

    // A host claims, publishes its preview, and claims the same box again: the answer to that comes after
    // the node has taken the preview.
    let mut host = sign_in(&node.url(), 1).await;
    let bounds = BlockBounds { min: [300, 20], size: [40, 40], height: 20 };
    let parts = [0, 128, 255, 63, 0, 255].repeat(10);
    for message in [
        ClientToNode::Claim { bounds, max_visitors: 4 },
        ClientToNode::PublishFacade(parts.clone()),
        ClientToNode::Claim { bounds, max_visitors: 4 },
    ] {
        assert!(host.send(message.encode()));
    }
    for _ in 0..2 {
        assert_eq!(next_message(&mut host).await, Some(NodeToClient::Claimed { bounds }));
    }

    let tile = get(addr, &SkylineTile { x: 0, z: 0 }.path(), Some(&empty_tag)).await;
    assert_eq!(tile.status, 200);
    let tag = tile.header("etag").expect("a tag").to_owned();
    assert_ne!(tag, empty_tag);
    let set = FacadeDelta::Set(Facade { bounds, parts: parts[..Facade::FAR_BYTES].to_vec() });
    let extend = FacadeDelta::Extend(bounds.min, parts[Facade::FAR_BYTES..].to_vec());
    assert_eq!(FacadeDelta::tile(&tile.body), Some(vec![set, extend]));

    // Unchanged: no body. HEAD: the length and no body.
    let same = get(addr, "/skyline/0/0", Some(&tag)).await;
    assert_eq!((same.status, same.body.len(), same.header("etag")), (304, 0, Some(tag.as_str())));
    assert_eq!(same.header("access-control-expose-headers"), Some("ETag"));
    let head = request(addr, "HEAD /skyline/0/0 HTTP/1.1\r\nHost: x\r\n\r\n").await;
    assert_eq!((head.status, head.body.len()), (200, 0));
    assert_eq!(head.header("content-length"), Some(tile.body.len().to_string().as_str()));
    // Another tile has none of it.
    assert_eq!(get(addr, "/skyline/-1/0", None).await.body.len(), 0);

    // A preflight from a page, bad tiles and other paths.
    let preflight = request(addr, "OPTIONS /skyline/0/0 HTTP/1.1\r\nHost: x\r\n\r\n").await;
    assert_eq!(preflight.status, 204);
    assert_eq!(preflight.header("access-control-allow-headers"), Some("If-None-Match"));
    for (path, status) in
        [("/skyline/x/0", 400), ("/skyline/0/9999999999", 400), ("/skyline/0", 404), ("/skyline/0/0/0", 404)]
    {
        let answer = get(addr, path, None).await;
        assert_eq!(answer.status, status, "{path}");
        assert_eq!(answer.header("access-control-allow-origin"), Some("*"));
    }
    let info = get(addr, "/", None).await;
    assert!(String::from_utf8_lossy(&info.body).contains("mv-node"));

    // The host leaves: the tile is empty again, with a tag of its own.
    drop(host);
    let mut gone = get(addr, "/skyline/0/0", Some(&tag)).await;
    for _ in 0..100 {
        if gone.body.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        gone = get(addr, "/skyline/0/0", Some(&tag)).await;
    }
    assert_eq!((gone.status, gone.body.len()), (200, 0));

    // Counted: every request for a tile that the node answers itself (not a preflight), the unchanged ones,
    // and the bytes of the bodies, also of the one HEAD left out.
    let counters = node.counters();
    assert!(counters.tile_requests >= 10, "{}", counters.tile_requests);
    assert_eq!(counters.tiles_unchanged, 1);
    assert_eq!(counters.tile_bytes, 2 * tile.body.len() as u64);
    node.stop().await;
}
