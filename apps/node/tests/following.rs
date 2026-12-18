//! A node that follows the published list of its world, read from a small web server on 127.0.0.1.

mod common;

use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mv_node::{NodeHandle, NodeOptions, NodeServer, PublishedList, hex, node_id};
use mv_proto::{BlockBounds, ClaimRefusal, ClientToNode, Message, NodeToClient};
use mv_ws::Client;

use common::{PATIENCE, next_message, sign_in};

/// The name of the node of these tests.
const ME: u8 = 7;

/// What the web server does with a request.
#[derive(Clone)]
enum Answer {
    /// Sends this and closes the connection.
    Say(Vec<u8>),
    /// Says nothing and keeps the connection open.
    Hang,
    /// Begins an answer, and adds a byte now and then for ever.
    Trickle,
}

/// An answer with `body`.
fn page(body: &str) -> Answer {
    Answer::Say(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}", body.len()).into())
}

/// The text of a list of the nodes with these names, each 32 equal bytes.
fn list_of(names: &[u8]) -> String {
    let node = |name: &u8| format!(r#"{{ "id": "{}", "url": "wss://{name}.example" }}"#, hex(&[*name; 32]));
    format!(r#"{{ "nodes": [{}] }}"#, names.iter().map(node).collect::<Vec<_>>().join(","))
}

/// A web server that answers every request for the list with the answer it has been given last. Whoever
/// else comes is sent away and not counted: a computer may have something that looks at every new port.
struct Web {
    addr: SocketAddr,
    answer: Arc<Mutex<Answer>>,
    asked: Arc<AtomicUsize>,
}

impl Web {
    fn new(answer: Answer) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let web =
            Self { addr: listener.local_addr().unwrap(), answer: Arc::new(Mutex::new(answer)), asked: Arc::default() };
        let (answer, asked) = (web.answer.clone(), web.asked.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let (answer, asked) = (answer.clone(), asked.clone());
                std::thread::spawn(move || reply(stream.unwrap(), &answer, &asked));
            }
        });
        web
    }

    fn url(&self) -> String {
        format!("http://{}/", self.addr)
    }

    fn asked(&self) -> usize {
        self.asked.load(Ordering::SeqCst)
    }

    /// Answers with `answer` from now on, and waits until the node has read it and is done with it: it
    /// reads one after the other, so it is done with the one when it comes for the next.
    async fn serve(&self, answer: Answer) {
        *self.answer.lock().unwrap() = answer;
        self.until_asked(self.asked() + 2).await;
    }

    async fn until_asked(&self, times: usize) {
        let start = Instant::now();
        while self.asked() < times {
            assert!(start.elapsed() < PATIENCE, "the node does not come back for the list");
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    }
}

fn reply(mut stream: TcpStream, answer: &Mutex<Answer>, asked: &AtomicUsize) {
    let request = BufReader::new(stream.try_clone().unwrap()).lines();
    let request: Vec<String> = request.map_while(Result::ok).take_while(|line| !line.is_empty()).collect();
    if request.first().is_none_or(|line| line != "GET /world.json HTTP/1.1") {
        return;
    }
    let answer = answer.lock().unwrap().clone();
    asked.fetch_add(1, Ordering::SeqCst);
    match answer {
        // The node may have hung up: it need not read to the end what it has seen to be too long.
        Answer::Say(text) => drop(stream.write_all(&text)),
        Answer::Hang => std::thread::sleep(2 * PATIENCE),
        Answer::Trickle => {
            let mut more = "HTTP/1.1 200 OK\r\n\r\n";
            while stream.write_all(more.as_bytes()).is_ok() {
                more = " ";
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    }
}

/// Starts the node alone in its world, and has it follow the list beside `web`'s page.
async fn node_following(web: &Web, patience: Duration) -> NodeHandle {
    let mut options = NodeOptions::new("127.0.0.1:0".parse().unwrap(), node_id([ME; 32]));
    let list = PublishedList::of_world_file(&format!(r#"{{ "page": "{}" }}"#, web.url()));
    let mut list = list.unwrap().unwrap();
    (list.every, list.patience) = (Duration::from_millis(20), patience);
    options.follow = Some(list);
    NodeServer::bind(options).await.unwrap().spawn()
}

/// What the node answers to a claim of one of a row of boxes in the district at the origin, none of which
/// is in the way of another.
async fn claim(client: &mut Client, place: i32) -> Result<(), ClaimRefusal> {
    claim_box(client, BlockBounds { min: [12 + 15 * place, 12], size: [5, 5], height: 5 }).await
}

/// What the node answers to a claim of `bounds`.
async fn claim_box(client: &mut Client, bounds: BlockBounds) -> Result<(), ClaimRefusal> {
    assert!(client.send(ClientToNode::Claim { bounds, max_visitors: 4 }.encode()));
    loop {
        match next_message(client).await.expect("the node keeps the connection") {
            NodeToClient::Claimed { .. } => return Ok(()),
            NodeToClient::ClaimRefused { reason, .. } => return Err(reason),
            NodeToClient::Alive => {}
            other => panic!("expected an answer to a claim, got {other:?}"),
        }
    }
}

#[tokio::test]
async fn a_claim_is_judged_by_the_list_that_is_published_now_and_a_granted_one_stands() {
    let web = Web::new(page(&list_of(&[ME])));
    let node = node_following(&web, PATIENCE).await;
    let (mut early, mut late) = (sign_in(&node.url(), 1).await, sign_in(&node.url(), 2).await);
    assert_eq!(claim(&mut early, 0).await, Ok(()));

    web.serve(page(&list_of(&[8, 9]))).await;
    assert_eq!(claim(&mut late, 1).await, Err(ClaimRefusal::NotOwner));
    assert_eq!(node.counters().now.blocks, 1, "the block that stood stands");

    web.serve(page(&list_of(&[8, ME]))).await;
    assert_eq!(claim(&mut late, 1).await, Ok(()));
    assert_eq!(node.counters().now.blocks, 2);
    node.stop().await;
}

/// The text of a list of the nodes with these names and the harbour, which is district (1, 0) alone and
/// handed to `harbour`, with a margin of 20 m. `more` are other areas, after it.
fn list_with_harbour(names: &[u8], harbour: u8, more: &str) -> String {
    let list = list_of(names);
    let area = format!(
        r#"{{ "name": "harbour", "districts": [1, 0, 1, 0], "nodes": ["{}"], "rules": {{ "margin": 20 }} }}"#,
        hex(&[harbour; 32])
    );
    format!(r#"{}, "areas": [{area}{more}] }}"#, list.strip_suffix(" }").unwrap())
}

#[tokio::test]
async fn the_areas_of_the_published_list_are_taken_and_one_that_breaks_a_rule_is_not() {
    let web = Web::new(page(&list_with_harbour(&[ME, 8], 8, "")));
    let node = node_following(&web, PATIENCE).await;
    web.until_asked(2).await;
    let mut host = sign_in(&node.url(), 1).await;
    let harbour = |x: i32| BlockBounds { min: [256 + x, 20], size: [5, 5], height: 5 };
    // The harbour is the other node's, and the rest of the ground this one's alone.
    assert_eq!(claim_box(&mut host, harbour(20)).await, Err(ClaimRefusal::NotOwner));
    assert_eq!(claim(&mut host, 0).await, Ok(()));

    // A list that would hand the harbour to this node, with a second area on the ground at the start.
    let broken = r#", { "name": "start", "districts": [0, 0, 0, 0], "nodes": ["#.to_owned()
        + &format!(r#""{}"] }}"#, hex(&[8; 32]));
    web.serve(page(&list_with_harbour(&[ME, 8], ME, &broken))).await;
    assert_eq!(claim_box(&mut host, harbour(20)).await, Err(ClaimRefusal::NotOwner), "the world it had stays");

    web.serve(page(&list_with_harbour(&[ME, 8], ME, ""))).await;
    assert_eq!(claim_box(&mut host, harbour(19)).await, Err(ClaimRefusal::OutOfBounds), "the harbour's margin");
    assert_eq!(claim_box(&mut host, harbour(20)).await, Ok(()));
    assert_eq!(claim(&mut host, 1).await, Err(ClaimRefusal::NotOwner), "the ground at the start is the other's now");
    node.stop().await;
}

#[tokio::test]
async fn whatever_else_is_at_the_address_the_node_keeps_the_list_it_has() {
    let others = list_of(&[8, 9]);
    let elsewhere = Web::new(page(&others));
    let web = Web::new(page(&list_of(&[ME])));
    let node = node_following(&web, PATIENCE).await;
    let mut host = sign_in(&node.url(), 1).await;

    let redirect = |code: u16| {
        let there = format!("{}world.json", elsewhere.url());
        Answer::Say(format!("HTTP/1.1 {code} Moved\r\nLocation: {there}\r\nContent-Length: 0\r\n\r\n").into())
    };
    for (place, (what, answer)) in [
        ("another page", page("<!doctype html>")),
        ("an empty list", page(&list_of(&[]))),
        ("a list with a node twice", page(&list_of(&[8, 8]))),
        ("a list that is too long", page(&format!("{others}{}", " ".repeat(64 * 1024)))),
        // Hosts and pages take neither of these two (`packages/engine/tests/world-list.test.mjs`).
        ("a list after a byte order mark", page(&format!("\u{feff}{others}"))),
        (
            "a list that is not UTF-8",
            Answer::Say([b"HTTP/1.1 200 OK\r\n\r\n{\"by\":\"\xe9\",", &others.as_bytes()[1..]].concat()),
        ),
        ("half a list", Answer::Say(format!("HTTP/1.1 200 OK\r\nContent-Length: 4000\r\n\r\n{others}").into())),
        ("an error with a list", Answer::Say(format!("HTTP/1.1 503 Busy\r\n\r\n{others}").into())),
        ("bytes that are no HTTP", Answer::Say("\0\u{1}".into())),
        ("nothing", Answer::Say(Vec::new())),
        ("a redirect", redirect(302)),
        ("a redirect for good", redirect(308)),
    ]
    .into_iter()
    .enumerate()
    {
        web.serve(answer).await;
        // The six boxes that fit are claimed in turn: each is another than the one before.
        assert_eq!(claim(&mut host, place as i32 % 6).await, Ok(()), "{what}");
    }
    assert_eq!(elsewhere.asked(), 0, "nobody is sent away from this computer");

    // And after all that it still takes one that is in order, up to the longest there may be.
    web.serve(page(&format!("{others}{}", " ".repeat(64 * 1024 - others.len())))).await;
    assert_eq!(claim(&mut host, 0).await, Err(ClaimRefusal::NotOwner), "another box than the one it holds");
    node.stop().await;
}

#[tokio::test]
async fn a_web_server_that_hangs_neither_holds_the_node_up_nor_keeps_it_from_the_next_list() {
    for stuck in [Answer::Hang, Answer::Trickle] {
        let web = Web::new(stuck);
        let patience = Duration::from_secs(2);
        let started = Instant::now();
        let node = node_following(&web, patience).await;
        web.until_asked(1).await;
        let mut host = sign_in(&node.url(), 1).await;
        assert_eq!(claim(&mut host, 0).await, Ok(()));
        assert_eq!(web.asked(), 1, "the node has answered while its first reading hangs");

        *web.answer.lock().unwrap() = page(&list_of(&[8, 9]));
        web.until_asked(3).await;
        assert!(started.elapsed() >= patience);
        assert_eq!(claim(&mut host, 1).await, Err(ClaimRefusal::NotOwner));
        node.stop().await;
    }
}

#[tokio::test]
async fn a_node_that_has_stopped_reads_no_more_lists() {
    let web = Web::new(page(&list_of(&[ME])));
    let node = node_following(&web, PATIENCE).await;
    web.until_asked(2).await;
    node.stop().await;
    // The reading it is at may still come to its end.
    tokio::time::sleep(Duration::from_millis(100)).await;
    let asked = web.asked();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(web.asked(), asked);
}
