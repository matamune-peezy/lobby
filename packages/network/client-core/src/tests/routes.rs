//! Relayed frames by the numbers the client gives its peers at each node ([`ClientToNode::Route`]).

use super::*;
use mv_proto::{MAX_ROUTES, RelayClass, RelayFrame};

/// A client signed in to `N0` and introduced there to these peers, with no outputs pending.
fn introduced(peers: &[DeviceIdentity]) -> Client {
    let mut client = client(1);
    welcome(&mut client, N0, PARAMS, T);
    for peer in peers {
        introduce(&mut client, N0, peer, true, true, T);
    }
    drain(&mut client);
    client
}

/// The numbers the client names peers by among `outputs`.
fn named(outputs: &[ClientOutput]) -> Vec<(u16, PeerKey)> {
    let named = |output: &ClientOutput| match output {
        ClientOutput::SendNode { node: N0, message: ClientToNode::Route { route, peer } } => Some((*route, *peer)),
        _ => None,
    };
    outputs.iter().filter_map(named).collect()
}

/// Two clients introduced to each other at `N0` with a relay open between them, and no outputs pending.
fn open() -> (Client, Client, Vec<ClientOutput>) {
    let (mut a, mut b) = (client(1), client(2));
    for (one, other) in [(&mut a, device(2)), (&mut b, device(1))] {
        welcome(one, N0, PARAMS, T);
        introduce(one, N0, &other, true, true, T);
        drain(one);
    }
    let mut said = Vec::new();
    assert!(a.start_relay(b.key(), N0, T) && b.start_relay(a.key(), N0, T));
    // The handshake goes by signals: pass them until both have opened.
    let mut pass = |from: &mut Client, to: &mut Client| {
        for output in drain(from) {
            if let ClientOutput::SendNode { message: ClientToNode::Signal { signal, .. }, .. } = &output {
                to.node_received(N0, NodeToClient::Signal { from: from.key(), signal: signal.clone() }, T);
            }
            said.push(output);
        }
    };
    for _ in 0..4 {
        pass(&mut a, &mut b);
        pass(&mut b, &mut a);
    }
    assert_eq!(a.poll_relay(), Some(RelayEvent::Opened(b.key())));
    assert_eq!(b.poll_relay(), Some(RelayEvent::Opened(a.key())));
    (a, b, said)
}

/// The one message `a` sends for one frame to `b`.
fn sent(a: &mut Client, b: &Client, bytes: &[u8]) -> ClientToNode {
    assert!(a.send_relay(b.key(), RelayClass::Pose, bytes));
    let [ClientOutput::SendNode { node: N0, message }]: [ClientOutput; 1] = drain(a).try_into().unwrap() else {
        panic!("one message")
    };
    message
}

#[test]
fn each_end_names_the_other_once_as_it_arms_and_frames_go_by_those_numbers() {
    let (mut a, mut b, said) = open();
    assert_eq!(named(&said), [(0, b.key()), (0, a.key())]);
    let ClientToNode::RelayOn { route: 0, frame } = sent(&mut a, &b, b"pose") else { panic!("by number") };
    b.node_received(N0, NodeToClient::RelayOn { route: 0, frame }, T);
    assert_eq!(b.poll_relay(), Some(RelayEvent::Message(a.key(), RelayClass::Pose, b"pose".to_vec())));
    // What comes by key is taken all the same.
    let ClientToNode::RelayOn { frame, .. } = sent(&mut a, &b, b"again") else { panic!("by number") };
    b.node_received(N0, NodeToClient::Relay { from: a.key(), frame }, T);
    assert_eq!(b.poll_relay(), Some(RelayEvent::Message(a.key(), RelayClass::Pose, b"again".to_vec())));
    // A number it gave nobody is nobody's.
    let ClientToNode::RelayOn { frame, .. } = sent(&mut a, &b, b"lost") else { panic!("by number") };
    b.node_received(N0, NodeToClient::RelayOn { route: 1, frame }, T);
    assert_eq!(b.poll_relay(), None);
    assert_eq!(drain(&mut b), []);
}

#[test]
fn numbers_are_the_lowest_free_and_go_with_the_introduction() {
    let peers = [device(2), device(3), device(4)];
    let mut client = introduced(&peers);
    for peer in &peers {
        assert!(client.start_relay(peer.key.public(), N0, T));
    }
    let keys = peers.each_ref().map(|peer| peer.key.public());
    assert_eq!(named(&drain(&mut client)), [(0, keys[0]), (1, keys[1]), (2, keys[2])]);
    // Arming again, or an update of the flags, names nobody anew.
    client.close_relay(keys[0]);
    assert!(client.start_relay(keys[0], N0, T));
    introduce(&mut client, N0, &peers[0], false, true, T);
    assert_eq!(named(&drain(&mut client)), []);
    // The node no longer introduces the second: its number is free, for the next peer that needs one.
    gone(&mut client, N0, &peers[1], T);
    let fifth = device(5);
    introduce(&mut client, N0, &fifth, true, true, T);
    drain(&mut client);
    assert!(client.start_relay(fifth.key.public(), N0, T));
    assert_eq!(named(&drain(&mut client)), [(1, fifth.key.public())]);
    // A frame by a number the client gave nobody is nobody's.
    let frame = RelayFrame { class: RelayClass::Pose, sequence: 0, ciphertext: vec![0; 40] };
    introduce(&mut client, N0, &peers[1], true, true, T);
    drain(&mut client);
    while client.poll_relay().is_some() {}
    client.node_received(N0, NodeToClient::RelayOn { route: 3, frame }, T);
    assert_eq!(client.poll_relay(), None);
}

#[test]
fn with_every_number_taken_frames_go_by_key() {
    let peer = device(2);
    let mut client = introduced(std::slice::from_ref(&peer));
    let other = device(3).key.public();
    client.nodes.get_mut(&N0).unwrap().routes.extend((0..MAX_ROUTES).map(|route| (route, other)));
    assert_eq!(client.route_to(N0, peer.key.public()), None);
    assert_eq!(drain(&mut client), []);
    client.nodes.get_mut(&N0).unwrap().routes.remove(&(MAX_ROUTES / 2));
    assert_eq!(client.route_to(N0, peer.key.public()), Some(MAX_ROUTES / 2));
}
