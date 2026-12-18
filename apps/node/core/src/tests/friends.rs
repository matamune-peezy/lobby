//! Who is told where whom is, however far apart they are.

use super::*;
use mv_proto::{Friend, MAX_FOLLOWING};

/// Far beyond what interest or the view of blocks reach.
const FAR: f32 = 64_000.0;

fn follow(node: &mut Node, conn: u64, whom: &[&DeviceIdentity], now: u64) {
    let people = whom.iter().map(|device| device.id()).collect();
    node.received(ConnId(conn), ClientToNode::Following { people }, now);
}

/// Everything said of friends since, by connection.
fn told(node: &mut Node) -> Vec<(u64, Vec<Friend>, Vec<PeerKey>)> {
    let of = |output| match output {
        NodeOutput::Send { conn, message: NodeToClient::Friends { found, gone } } => Some((conn.0, found, gone)),
        _ => None,
    };
    drain(node).into_iter().filter_map(of).collect()
}

fn at(device: &DeviceIdentity, x: i32) -> Friend {
    Friend { peer: key(device), identity: device.id(), cell: Cell { x, z: 0 } }
}

/// Two people a thousand cells apart.
fn two() -> (Node, DeviceIdentity, DeviceIdentity) {
    let (mut node, a, b) = (node(), device(1), device(2));
    sign_in(&mut node, &a, 1, T0);
    sign_in(&mut node, &b, 2, T0);
    announce(&mut node, 1, [0.0; 3], T0);
    announce(&mut node, 2, [FAR, 0.0, 0.0], T0);
    node.tick(T0 + 250);
    drain(&mut node);
    (node, a, b)
}

#[test]
fn two_who_follow_each_other_are_told_where_the_other_is_and_lose_each_other_when_one_stops() {
    let (mut node, a, b) = two();
    follow(&mut node, 1, &[&b], T0 + 300);
    node.tick(T0 + 2_000);
    assert_eq!(told(&mut node), [], "one who is not followed back learns nothing, nor does the other");

    follow(&mut node, 2, &[&a], T0 + 2_100);
    node.tick(T0 + 3_100);
    assert_eq!(told(&mut node), [(1, vec![at(&b, 1000)], vec![]), (2, vec![at(&a, 0)], vec![])]);

    // Within a cell nothing is said, and in another both are still found.
    announce(&mut node, 1, [60.0, 0.0, 0.0], T0 + 3_200);
    node.tick(T0 + 4_500);
    assert_eq!(told(&mut node), []);
    announce(&mut node, 1, [70.0, 0.0, 0.0], T0 + 4_600);
    node.tick(T0 + 4_850);
    node.tick(T0 + 5_900);
    assert_eq!(told(&mut node), [(2, vec![at(&a, 1)], vec![])]);

    follow(&mut node, 2, &[], T0 + 6_000);
    node.tick(T0 + 7_000);
    assert_eq!(told(&mut node), [(1, vec![], vec![key(&b)]), (2, vec![], vec![key(&a)])]);
}

#[test]
fn a_friend_who_goes_is_gone_and_is_found_again_when_back() {
    let (mut node, a, b) = two();
    follow(&mut node, 1, &[&b], T0 + 300);
    follow(&mut node, 2, &[&a], T0 + 300);
    node.tick(T0 + 1_000);
    assert_eq!(told(&mut node).len(), 2);
    node.received(ConnId(2), ClientToNode::Bye, T0 + 1_100);
    node.tick(T0 + 2_100);
    assert_eq!(told(&mut node), [(1, vec![], vec![key(&b)])]);

    sign_in(&mut node, &b, 3, T0 + 2_200);
    follow(&mut node, 3, &[&a], T0 + 2_300);
    node.tick(T0 + 3_300);
    assert_eq!(told(&mut node), [], "a session has no place until it announces one");
    announce(&mut node, 3, [FAR, 0.0, 0.0], T0 + 3_400);
    node.tick(T0 + 3_650);
    node.tick(T0 + 4_700);
    assert_eq!(told(&mut node), [(1, vec![at(&b, 1000)], vec![]), (3, vec![at(&a, 0)], vec![])]);
}

#[test]
fn many_lists_in_a_short_time_cost_one_look_and_the_last_counts() {
    let (mut node, a, b) = two();
    follow(&mut node, 2, &[&a], T0 + 300);
    node.tick(T0 + 300);
    drain(&mut node);
    for n in 0..50 {
        let whom = if n % 2 == 0 { vec![&b] } else { vec![] };
        follow(&mut node, 1, &whom, T0 + 310 + n);
        node.tick(T0 + 310 + n);
    }
    assert_eq!(told(&mut node), []);
    assert_eq!(node.friends.due_ms(), Some(T0 + 1_300));
    follow(&mut node, 1, &[&b], T0 + 400);
    node.tick(T0 + 1_300);
    assert_eq!(told(&mut node).len(), 2);
    assert_eq!(node.friends.due_ms(), None);
}

#[test]
fn a_list_that_is_too_long_ends_the_connection() {
    let (mut node, a, _) = two();
    let people = vec![a.id(); MAX_FOLLOWING];
    node.received(ConnId(1), ClientToNode::Following { people: people.clone() }, T0 + 300);
    assert_eq!(drain(&mut node), []);
    let people = [people, vec![a.id()]].concat();
    node.received(ConnId(1), ClientToNode::Following { people }, T0 + 300);
    assert_eq!(drain(&mut node)[..2], [bye(1, ByeReason::ProtocolError), close(1)]);
}

#[test]
fn a_full_list_and_a_full_message_fit_on_the_wire() {
    let people = vec![device(1).id(); MAX_FOLLOWING];
    let message = ClientToNode::Following { people };
    assert_eq!(ClientToNode::decode(&message.encode()).as_ref(), Ok(&message));
    let cell = Cell { x: i32::MIN, z: i32::MIN };
    let found = vec![Friend { cell, ..at(&device(1), 0) }; crate::friends::MAX_ENTRIES];
    let message = NodeToClient::Friends { found, gone: vec![] };
    assert_eq!(NodeToClient::decode(&message.encode()).as_ref(), Ok(&message));
}
