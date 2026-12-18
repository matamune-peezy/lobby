//! Whom the person follows, and where those are who follow them back.

use super::*;
use mv_proto::{Cell, Friend, MAX_FOLLOWING};

fn following(client: &mut Client) -> Vec<(NodeSlot, Vec<IdentityId>)> {
    let lists = |output| match output {
        ClientOutput::SendNode { node, message: ClientToNode::Following { people } } => Some((node, people)),
        _ => None,
    };
    drain(client).into_iter().filter_map(lists).collect()
}

fn told(client: &mut Client) -> Vec<ClientEvent> {
    let friends = |output| match output {
        ClientOutput::Event(event @ (ClientEvent::FriendSeen { .. } | ClientEvent::FriendGone { .. })) => Some(event),
        _ => None,
    };
    drain(client).into_iter().filter_map(friends).collect()
}

fn friend(of: &DeviceIdentity, x: i32) -> Friend {
    Friend { peer: of.key.public(), identity: of.id(), cell: Cell { x, z: 0 } }
}

fn found(client: &mut Client, slot: NodeSlot, friend: Friend) {
    client.node_received(slot, NodeToClient::Friends { found: vec![friend], gone: vec![] }, T);
}

fn lost(client: &mut Client, slot: NodeSlot, peer: &DeviceIdentity) {
    client.node_received(slot, NodeToClient::Friends { found: vec![], gone: vec![peer.key.public()] }, T);
}

/// A client signed in to two nodes that follows device 2, and that device.
fn follower() -> (Client, DeviceIdentity) {
    let (mut client, peer) = (client(1), device(2));
    welcome(&mut client, N0, PARAMS, T);
    welcome(&mut client, N1, PARAMS, T);
    client.set_following(vec![peer.id()], T);
    drain(&mut client);
    (client, peer)
}

#[test]
fn every_node_is_given_the_list_also_one_that_signs_in_later() {
    let mut client = client(1);
    welcome(&mut client, N0, PARAMS, T);
    assert_eq!(following(&mut client), [], "a session begins with nobody");
    let mut people = vec![device(3).id(), device(2).id()];
    // Twice the same, and the person themselves, are not sent.
    client.set_following(vec![people[0], people[1], people[0], client.id()], T);
    people.sort();
    assert_eq!(following(&mut client), [(N0, people.clone())]);
    client.set_following(people.clone(), T);
    assert_eq!(following(&mut client), []);
    welcome(&mut client, N1, PARAMS, T);
    assert_eq!(client.node_version(N1), Some(NODE_VERSION));
    assert_eq!(following(&mut client), [(N1, people)]);
    client.set_following(vec![], T);
    assert_eq!(following(&mut client), [(N0, vec![]), (N1, vec![])]);
}

#[test]
fn a_list_is_cut_at_the_most_a_node_takes() {
    let mut client = client(1);
    welcome(&mut client, N0, PARAMS, T);
    let people = (0..MAX_FOLLOWING + 5).map(|n| {
        let mut bytes = [0; 32];
        bytes[..8].copy_from_slice(&(n as u64 + 1).to_le_bytes());
        IdentityId(Bytes32(bytes))
    });
    client.set_following(people.collect(), T);
    assert_eq!(following(&mut client)[0].1.len(), MAX_FOLLOWING);
}

#[test]
fn a_friend_is_there_while_any_node_says_so() {
    let (mut client, peer) = follower();
    let key = peer.key.public();
    found(&mut client, N0, friend(&peer, 4));
    found(&mut client, N1, friend(&peer, 4));
    assert_eq!(told(&mut client), [ClientEvent::FriendSeen { friend: friend(&peer, 4) }]);
    found(&mut client, N0, friend(&peer, 5));
    assert_eq!(told(&mut client), [ClientEvent::FriendSeen { friend: friend(&peer, 5) }]);
    lost(&mut client, N1, &peer);
    assert_eq!(told(&mut client), []);
    lost(&mut client, N0, &peer);
    assert_eq!(told(&mut client), [ClientEvent::FriendGone { peer: key }]);

    found(&mut client, N0, friend(&peer, 4));
    drain(&mut client);
    client.node_disconnected(N0, T);
    assert_eq!(told(&mut client), [ClientEvent::FriendGone { peer: key }]);
}

#[test]
fn whoever_is_followed_no_longer_or_never_was_is_not_there_whatever_a_node_says() {
    let (mut client, peer) = follower();
    found(&mut client, N0, friend(&device(5), 1));
    assert_eq!(told(&mut client), []);
    found(&mut client, N0, friend(&peer, 4));
    drain(&mut client);
    client.set_following(vec![], T);
    assert_eq!(told(&mut client), [ClientEvent::FriendGone { peer: peer.key.public() }]);
}
