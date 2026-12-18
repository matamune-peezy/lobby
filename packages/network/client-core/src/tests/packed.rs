//! Poses packed small where they pack, and as they are where they do not.

use super::*;
use mv_proto::{PACKED_TIME_BITS, PeerVersion};

/// A client joined to a peer that a node said speaks `version` at the newest, with no outputs pending.
fn joined_at(version: u16) -> (Client, PeerKey) {
    let mut client = client(1);
    welcome(&mut client, N0, PARAMS, T);
    let peer = device(2);
    let peers = vec![PeerVersion { peer: peer.key.public(), version }];
    client.node_received(N0, NodeToClient::Versions { peers }, T);
    introduce(&mut client, N0, &peer, true, true, T);
    join(&mut client, &peer, T);
    drain(&mut client);
    (client, peer.key.public())
}

/// The datagrams the client sends.
fn datagrams(client: &mut Client) -> Vec<PeerDatagram> {
    let sent = |output| match output {
        ClientOutput::SendDatagram { message, .. } => Some(message),
        _ => None,
    };
    drain(client).into_iter().filter_map(sent).collect()
}

/// What the client tells of the poses it was sent: their times and poses.
fn heard(client: &mut Client) -> Vec<(u64, Pose)> {
    let heard = |output| match output {
        ClientOutput::Event(ClientEvent::PeerPose { time_ms, pose, .. }) => Some((time_ms, pose)),
        _ => None,
    };
    drain(client).into_iter().filter_map(heard).collect()
}

#[test]
fn a_peer_is_sent_packed_poses_with_a_section_and_without() {
    let (mut client, key) = joined_at(PEER_VERSION);
    client.set_pose(pose_at(1.0), T + 10);
    client.set_section(vec![7], &[key], false, T + 10);
    client.tick(T + 1_010);
    let sent = datagrams(&mut client);
    assert_eq!(sent.len(), 2);
    assert!(matches!(sent[0], PeerDatagram::Packed { .. }), "{:?}", sent[0]);
    assert!(matches!(sent[1], PeerDatagram::PackedWith { .. }), "{:?}", sent[1]);
    let posed = posed(&sent[0]);
    assert_eq!((posed.sequence, posed.time_ms, posed.pose), (0, T + 10, as_sent(pose_at(1.0))));
}

#[test]
fn a_pose_no_whole_number_holds_goes_as_it_is_to_a_peer_that_reads_packed_ones() {
    let (mut client, _) = joined_at(PEER_VERSION);
    client.set_pose(pose_at(3_000_000.0), T + 10);
    assert!(matches!(datagrams(&mut client)[..], [PeerDatagram::Pose { .. }]));
}

#[test]
fn a_packed_pose_is_heard_with_the_time_it_was_sent_whatever_the_clocks() {
    let span = 1u64 << PACKED_TIME_BITS;
    let packed = |sequence: u16, time_ms: u64| {
        PeerDatagram::of_pose(Posed { sequence, time_ms, interval_ms: 125, pose: pose_at(1.0), program: None })
    };

    // The two clocks agree: the sender's time.
    let (mut client, key) = joined_at(PEER_VERSION);
    client.link_datagram(key, packed(0, T + 3), T + 5);
    client.link_datagram(key, packed(1, T + 128), T + 140);
    assert_eq!(heard(&mut client).iter().map(|(time, _)| *time).collect::<Vec<_>>(), [T + 3, T + 128]);

    // The sender's clock is a day ahead: the first is taken near this one, and each after it as far from the
    // one before as the sender says, also across the wrap of the low bits and after a gap of half an hour.
    let (mut client, key) = joined_at(PEER_VERSION);
    // Its low bits wrap between the first pose and the second.
    let ahead = (T + 86_400_000).next_multiple_of(span) - 100;
    let times = [ahead, ahead + 125, ahead + 250, ahead + 1_800_250, ahead + 1_800_375];
    for (sequence, time) in times.into_iter().enumerate() {
        client.link_datagram(key, packed(sequence as u16, time), T + 5 + sequence as u64 * 125);
    }
    let taken: Vec<u64> = heard(&mut client).iter().map(|(time, _)| *time).collect();
    assert_eq!(taken.len(), times.len());
    assert!(taken[0].abs_diff(T + 5) <= span / 2);
    assert_eq!(taken[0] % span, ahead % span);
    let since: Vec<u64> = taken.iter().map(|time| time - taken[0]).collect();
    assert_eq!(since, times.map(|time| time - ahead));

    // A pose that is not newer is dropped, and what is taken near is the last kept.
    let (mut client, key) = joined_at(PEER_VERSION);
    client.link_datagram(key, packed(5, T + 500), T + 500);
    client.link_datagram(key, packed(4, T + 500 + span / 2 + 10), T + 510);
    client.link_datagram(key, packed(6, T + 625), T + 625);
    assert_eq!(heard(&mut client).iter().map(|(time, _)| *time).collect::<Vec<_>>(), [T + 500, T + 625]);
}

#[test]
fn a_packed_pose_with_a_section_is_heard_with_it() {
    let (mut client, key) = joined_at(PEER_VERSION);
    let posed = Posed { sequence: 0, time_ms: T, interval_ms: 125, pose: pose_at(2.0), program: Some(vec![1, 2, 3]) };
    client.link_datagram(key, PeerDatagram::of_pose(posed), T);
    assert_eq!(
        drain(&mut client),
        [
            event(ClientEvent::PeerPose { peer: key, pose: as_sent(pose_at(2.0)), time_ms: T, interval_ms: 125 }),
            event(ClientEvent::PeerSection { peer: key, bytes: vec![1, 2, 3] }),
        ]
    );
}
