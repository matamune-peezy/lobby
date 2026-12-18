//! Which rooms peers are in, whom that has them meet, and what the street is told of those inside.

use super::*;
use mv_proto::{BlockCount, Rooms as Said};

const HOST: u64 = 1;

fn bounds() -> BlockBounds {
    BlockBounds { min: [12, 12], size: [20, 20], height: 8 }
}

fn enter(node: &mut Node, conn: u64, street: bool, block: Option<&DeviceIdentity>, now: u64) {
    node.received(ConnId(conn), ClientToNode::Rooms(Said { street, block: block.map(key) }), now);
}

fn inside(conn: u64, host: &DeviceIdentity, people: u16) -> NodeOutput {
    send(conn, NodeToClient::Inside { blocks: vec![BlockCount { host: key(host), people }] })
}

/// A node with a host in no room (connection 1) and these people beside its block, each a visitor of it.
fn with_visitors(people: &[(&DeviceIdentity, u64)]) -> (Node, DeviceIdentity) {
    let (mut node, host) = (node(), device(1));
    sign_in(&mut node, &host, HOST, T0);
    enter(&mut node, HOST, false, None, T0);
    announce(&mut node, HOST, [22.0, 0.0, 22.0], T0);
    node.received(ConnId(HOST), ClientToNode::Claim { bounds: bounds(), max_visitors: 16 }, T0);
    for (person, conn) in people {
        sign_in_quietly(&mut node, person, *conn);
        announce(&mut node, *conn, [2.0, 0.0, *conn as f32], T0);
    }
    node.tick(T0 + 250);
    for (_, conn) in people {
        node.received(ConnId(*conn), ClientToNode::Visit { host: key(&host) }, T0 + 250);
    }
    node.tick(T0 + 500);
    drain(&mut node);
    (node, host)
}

/// Like [`sign_in`], where the node may have more to say.
fn sign_in_quietly(node: &mut Node, device: &DeviceIdentity, conn: u64) {
    node.connected(ConnId(conn), T0);
    let nonce = drain(node)
        .into_iter()
        .find_map(|output| match output {
            NodeOutput::Send { conn: to, message: NodeToClient::Challenge { nonce, .. } } if to == ConnId(conn) => {
                Some(nonce)
            }
            _ => None,
        })
        .expect("a challenge");
    node.received(ConnId(conn), auth(device, node_id(), nonce), T0);
}

fn peers_of(node: &Node, device: &DeviceIdentity) -> BTreeSet<PeerKey> {
    node.sessions[&key(device)].introduced.keys().copied().collect()
}

#[test]
fn a_wall_parts_those_inside_from_the_street_and_leaves_each_its_visit() {
    let (a, b, c) = (device(2), device(3), device(4));
    let (mut node, host) = with_visitors(&[(&a, 2), (&b, 3), (&c, 4)]);
    // On the street all see each other and, as visitors, the host, which is in no room.
    assert_eq!(peers_of(&node, &a), BTreeSet::from([key(&b), key(&c), key(&host)]));

    // At the door `a` meets both.
    enter(&mut node, 3, false, Some(&host), T0 + 600);
    enter(&mut node, 2, true, Some(&host), T0 + 600);
    node.tick(T0 + 850);
    assert_eq!(peers_of(&node, &a), BTreeSet::from([key(&b), key(&c), key(&host)]));
    assert_eq!(peers_of(&node, &c), BTreeSet::from([key(&a), key(&host)]));
    assert_eq!(peers_of(&node, &b), BTreeSet::from([key(&a), key(&host)]));

    // And inside only those inside.
    enter(&mut node, 2, false, Some(&host), T0 + 900);
    node.tick(T0 + 1150);
    assert_eq!(peers_of(&node, &a), BTreeSet::from([key(&b), key(&host)]));
    assert_eq!(peers_of(&node, &c), BTreeSet::from([key(&host)]));
}

#[test]
fn a_host_in_no_room_takes_nobodys_place_and_is_introduced_to_its_visitors_alone() {
    let (a, b) = (device(2), device(3));
    let (mut node, host) = with_visitors(&[(&a, 2)]);
    sign_in_quietly(&mut node, &b, 3);
    announce(&mut node, 3, [0.0, 0.0, 0.0], T0 + 500);
    node.tick(T0 + 750);
    assert_eq!(peers_of(&node, &host), BTreeSet::from([key(&a)]));
    let flags = node.sessions[&key(&a)].introduced[&key(&host)];
    assert!(!flags.receive && !flags.send);
}

fn connect_quietly(node: &mut Node, conn: u64) -> Bytes32 {
    drain(node);
    connect(node, conn, T0)
}

#[test]
fn the_street_is_told_how_many_are_inside_once_in_a_while_and_newcomers_at_once() {
    let (a, b, c) = (device(2), device(3), device(4));
    let (mut node, host) = with_visitors(&[(&a, 2), (&b, 3), (&c, 4)]);
    let counts = |node: &mut Node| -> Vec<NodeOutput> {
        drain(node)
            .into_iter()
            .filter(|output| matches!(output, NodeOutput::Send { message: NodeToClient::Inside { .. }, .. }))
            .collect()
    };
    node.tick(T0 + 2000);
    assert_eq!(counts(&mut node), [], "nobody is inside");

    // At the door one is not inside yet.
    enter(&mut node, 2, true, Some(&host), T0 + 2000);
    node.tick(T0 + 2250);
    assert_eq!(counts(&mut node), []);
    enter(&mut node, 2, false, Some(&host), T0 + 2300);
    assert!(node.next_deadline_ms().unwrap() <= T0 + 2550);
    node.tick(T0 + 2550);
    assert_eq!(counts(&mut node), [inside(2, &host, 1), inside(3, &host, 1), inside(4, &host, 1)]);

    // The next are told a second later, however many came and went.
    enter(&mut node, 3, false, Some(&host), T0 + 2600);
    enter(&mut node, 4, false, Some(&host), T0 + 2700);
    enter(&mut node, 4, true, None, T0 + 2800);
    node.tick(T0 + 3549);
    assert_eq!(counts(&mut node), []);
    node.tick(T0 + 3550);
    assert_eq!(counts(&mut node), [inside(2, &host, 2), inside(3, &host, 2), inside(4, &host, 2)]);
    // One that came and left again in between is no news.
    enter(&mut node, 4, false, Some(&host), T0 + 3600);
    enter(&mut node, 4, true, None, T0 + 3700);
    node.tick(T0 + 4600);
    assert_eq!(counts(&mut node), []);

    // Whoever comes into view is told with the block.
    let late = device(6);
    let nonce = connect_quietly(&mut node, 6);
    node.received(ConnId(6), auth(&late, node_id(), nonce), T0 + 4700);
    announce(&mut node, 6, [0.0; 3], T0 + 4700);
    node.tick(T0 + 4950);
    assert_eq!(counts(&mut node), [inside(6, &host, 2)]);

    // Whoever is gone without a word is inside no longer.
    node.disconnected(ConnId(2), T0 + 5000);
    node.tick(T0 + 5600);
    assert_eq!(counts(&mut node), [inside(3, &host, 1), inside(4, &host, 1), inside(6, &host, 1)]);
    // And a block given up and claimed again begins empty.
    node.received(ConnId(HOST), ClientToNode::Release, T0 + 5700);
    node.received(ConnId(HOST), ClientToNode::Claim { bounds: bounds(), max_visitors: 16 }, T0 + 5700);
    node.tick(T0 + 6600);
    assert_eq!(counts(&mut node), [inside(3, &host, 0), inside(4, &host, 0), inside(6, &host, 0)]);
    assert!(node.counts.due_ms().is_none());
}

#[test]
fn only_visitors_count_whatever_a_peer_says() {
    let (a, b) = (device(2), device(3));
    let (mut node, host) = with_visitors(&[(&a, 2)]);
    sign_in_quietly(&mut node, &b, 3);
    announce(&mut node, 3, [0.0; 3], T0 + 500);
    enter(&mut node, 3, false, Some(&host), T0 + 500);
    node.tick(T0 + 3000);
    assert!(
        !drain(&mut node).iter().any(|o| matches!(o, NodeOutput::Send { message: NodeToClient::Inside { .. }, .. }))
    );
    // Once it is admitted it does.
    node.received(ConnId(3), ClientToNode::Visit { host: key(&host) }, T0 + 3000);
    node.tick(T0 + 3250);
    assert!(drain(&mut node).contains(&inside(2, &host, 1)));
}
