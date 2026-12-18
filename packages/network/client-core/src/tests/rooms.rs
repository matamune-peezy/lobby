//! Which rooms the client says it is in, and when.

use super::*;
use mv_proto::BlockCount;

const STREET: Rooms = Rooms::STREET;

/// The block every test is about: from 10 to 30 along x by the count of `beside(x)`, which
/// walks up to it and into it.
fn block(host: &DeviceIdentity) -> Block {
    let bounds = BlockBounds { min: [20, 12], size: [20, 20], height: 8 };
    Block { host: host.key.public(), owner: host.id(), bounds, max_visitors: 16 }
}

fn beside(x: f32) -> Pose {
    let mut pose = pose_at(x + 10.0);
    pose.position[2] = 22.0;
    pose
}

/// A client that visits the block of the second, from 5 m away.
fn visiting() -> (Client, PeerKey) {
    let (mut client, host) = (client(1), device(2));
    welcome(&mut client, N0, PARAMS, T);
    client.set_pose(beside(5.0), T);
    client.node_received(N0, NodeToClient::Blocks { updates: vec![block(&host)], gone: vec![] }, T);
    client.node_received(N0, NodeToClient::Visiting { host: host.key.public() }, T);
    client.set_pose(beside(5.0), T);
    drain(&mut client);
    (client, host.key.public())
}

fn said(client: &mut Client) -> Vec<Rooms> {
    let rooms = |output| match output {
        ClientOutput::SendNode { message: ClientToNode::Rooms(rooms), .. } => Some(rooms),
        _ => None,
    };
    drain(client).into_iter().filter_map(rooms).collect()
}

fn both(host: PeerKey) -> Rooms {
    Rooms { street: true, block: Some(host) }
}

fn only(host: PeerKey) -> Rooms {
    Rooms { street: false, block: Some(host) }
}

#[test]
fn a_person_is_in_both_rooms_at_the_door_and_for_a_moment_after_it() {
    let (mut client, host) = visiting();
    assert_eq!((client.rooms(), said(&mut client)), (STREET, vec![]), "a session begins on the street");
    // Within a metre of the box.
    client.set_pose(beside(9.5), T + 1000);
    assert_eq!(said(&mut client), [both(host)]);
    client.set_pose(beside(10.5), T + 1200);
    client.set_sight(Sight::Inside(host), T + 1200);
    assert_eq!(said(&mut client), []);
    client.tick(T + 1200 + ROOM_KEPT_MS - 1);
    assert_eq!(said(&mut client), []);
    assert!(client.next_deadline_ms().unwrap() <= T + 1200 + ROOM_KEPT_MS);
    client.tick(T + 1200 + ROOM_KEPT_MS);
    assert_eq!(said(&mut client), [only(host)]);

    // Out again: the street at once, and those inside until it is gone from the door and some time has passed.
    client.set_sight(Sight::Street, T + 5_000);
    assert_eq!(said(&mut client), [both(host)]);
    client.set_pose(beside(8.0), T + 9_000);
    assert_eq!(said(&mut client), [], "still at the box, for which 3 m count once it was there");
    client.set_pose(beside(6.0), T + 9_100);
    assert_eq!(said(&mut client), [STREET]);
}

#[test]
fn whoever_is_inside_a_block_that_goes_away_is_on_the_street_again_whatever_the_application_says() {
    let (mut client, host) = visiting();
    client.set_sight(Sight::Inside(host), T);
    client.tick(T + ROOM_KEPT_MS);
    assert_eq!(said(&mut client).last(), Some(&only(host)));
    client.node_received(N0, NodeToClient::Blocks { updates: vec![], gone: vec![host] }, T + 5_000);
    client.tick(T + 5_100);
    assert_eq!(said(&mut client), [both(host)]);
    client.node_received(N0, NodeToClient::Blocks { updates: vec![block(&device(2))], gone: vec![] }, T + 6_000);
    client.tick(T + 6_100);
    assert_eq!(said(&mut client), [only(host)]);
}

#[test]
fn whoever_turns_around_in_the_door_changes_no_room() {
    let (mut client, host) = visiting();
    client.set_pose(beside(9.5), T);
    said(&mut client);
    for turn in 0..10 {
        let sight = if turn % 2 == 0 { Sight::Inside(host) } else { Sight::Street };
        client.set_sight(sight, T + turn * 1000);
        client.tick(T + turn * 1000 + 500);
    }
    assert_eq!(said(&mut client), []);
}

#[test]
fn whoever_walks_past_a_block_stays_out_of_its_room() {
    let (mut client, _) = visiting();
    for step in 0..40 {
        let mut pose = beside(8.0);
        pose.position[2] = step as f32 - 6.0;
        client.set_pose(pose, T + step * 100);
    }
    assert_eq!(said(&mut client), []);
}

#[test]
fn a_node_is_told_before_the_first_announce() {
    let mut client = client(1);
    client.set_sight(Sight::OwnBlock, T);
    client.set_pose(beside(0.0), T);
    welcome(&mut client, N0, PARAMS, T);
    let own = Rooms { street: false, block: Some(client.key()) };
    let messages: Vec<ClientToNode> = drain(&mut client)
        .into_iter()
        .filter_map(|output| match output {
            ClientOutput::SendNode { message, .. } => Some(message),
            _ => None,
        })
        .collect();
    let at = |found: fn(&ClientToNode) -> bool| messages.iter().position(found).unwrap();
    assert_eq!(messages[at(|m| matches!(m, ClientToNode::Rooms(_)))], ClientToNode::Rooms(own));
    assert_eq!(at(|m| matches!(m, ClientToNode::Speaks { .. })), 1);
    assert!(at(|m| matches!(m, ClientToNode::Rooms(_))) < at(|m| matches!(m, ClientToNode::Announce { .. })));
    // A new session with the node begins on the street again, so it is told again.
    client.node_disconnected(N0, T);
    welcome(&mut client, N0, PARAMS, T);
    assert_eq!(said(&mut client), [own]);
}

#[test]
fn the_application_is_told_how_many_are_inside_as_long_as_the_block_is_there() {
    let (mut client, host) = visiting();
    let tell = |client: &mut Client, slot, people| {
        client.node_received(slot, NodeToClient::Inside { blocks: vec![BlockCount { host, people }] }, T);
        drain(client)
    };
    let changed = |people| vec![event(ClientEvent::PeopleInside { host, people })];
    assert_eq!(tell(&mut client, N0, 3), changed(3));
    assert_eq!(tell(&mut client, N0, 3), []);
    // Another node knows of more people, and then goes away.
    welcome(&mut client, N1, PARAMS, T);
    client.node_received(N1, NodeToClient::Blocks { updates: vec![block(&device(2))], gone: vec![] }, T);
    drain(&mut client);
    assert_eq!(tell(&mut client, N1, 5), changed(5));
    client.node_disconnected(N1, T);
    assert!(drain(&mut client).contains(&changed(3)[0]));
    assert_eq!(client.people_inside(host), 3);

    client.node_received(N0, NodeToClient::Blocks { updates: vec![], gone: vec![host] }, T);
    assert!(drain(&mut client).contains(&event(ClientEvent::BlockGone { host })));
    assert_eq!(client.people_inside(host), 0);
    assert_eq!(tell(&mut client, N0, 4), [], "of a block that is not listed");
    client.node_received(N0, NodeToClient::Blocks { updates: vec![block(&device(2))], gone: vec![] }, T);
    assert_eq!(client.people_inside(host), 0);
}
