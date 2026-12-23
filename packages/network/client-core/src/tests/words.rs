//! Who a person says they are, and what people write to each other.

use super::*;
use crate::Said;
use mv_proto::{MAX_ABOUT_LEN, MAX_SAY_LEN, PeerVersion, WORDS_BURST, WORDS_BURST_TAKEN, WORDS_EVERY_MS};

const EVERY: u64 = WORDS_EVERY_MS as u64;

/// A client with these peers joined, who all speak `version`, and no outputs pending.
fn joined_with(peers: &[u8], version: u16) -> (Client, Vec<DeviceIdentity>) {
    let mut client = client(1);
    welcome(&mut client, N0, PARAMS, T);
    let peers: Vec<DeviceIdentity> = peers.iter().map(|n| device(*n)).collect();
    for peer in &peers {
        // A node says it before it introduces them.
        let peers = vec![PeerVersion { peer: peer.key.public(), version }];
        client.node_received(N0, NodeToClient::Versions { peers }, T);
        introduce(&mut client, N0, peer, true, true, T);
        join(&mut client, peer, T);
    }
    drain(&mut client);
    (client, peers)
}

fn joined(version: u16) -> (Client, PeerKey) {
    let (client, peers) = joined_with(&[2], version);
    (client, peers[0].key.public())
}

/// What the client sends peers of words: to whom, and what.
fn sent(client: &mut Client) -> Vec<(PeerKey, PeerReliable)> {
    let words = |output| match output {
        ClientOutput::SendReliable {
            peer,
            message: message @ (PeerReliable::About { .. } | PeerReliable::Say { .. } | PeerReliable::Emote { .. }),
        } => Some((peer, message)),
        _ => None,
    };
    drain(client).into_iter().filter_map(words).collect()
}

/// What the application is told of words.
fn heard(client: &mut Client) -> Vec<ClientEvent> {
    let words = |output| match output {
        ClientOutput::Event(event @ (ClientEvent::PeerAbout { .. } | ClientEvent::PeerSaid { .. })) => Some(event),
        _ => None,
    };
    drain(client).into_iter().filter_map(words).collect()
}

fn say(room: Option<PeerKey>, text: &str) -> PeerReliable {
    PeerReliable::Say { room, text: text.into() }
}

fn about(text: &[u8]) -> PeerReliable {
    PeerReliable::About { statement: text.to_vec() }
}

#[test]
fn whoever_joins_is_told_who_the_person_is_and_told_again_when_that_changes() {
    let (mut client, peer) = joined(PEER_VERSION);
    assert!(client.set_about(b"pat".to_vec(), T));
    assert_eq!(sent(&mut client), [(peer, about(b"pat"))]);
    assert!(client.set_about(b"pat".to_vec(), T));
    assert_eq!(sent(&mut client), [], "they know");
    assert!(!client.set_about(vec![0; MAX_ABOUT_LEN + 1], T));

    let third = device(3);
    introduce(&mut client, N0, &third, true, true, T);
    assert_eq!(sent(&mut client), [], "not before it has proved who it is");
    join(&mut client, &third, T);
    assert_eq!(sent(&mut client), [(third.key.public(), about(b"pat"))]);

    client.set_about(vec![], T);
    assert_eq!(sent(&mut client).len(), 2, "it is taken back from both");
}

#[test]
fn a_change_that_comes_too_soon_goes_out_when_its_time_has_come_and_only_the_last_of_several() {
    let (mut client, peer) = joined(PEER_VERSION);
    for n in 0..WORDS_BURST + 3 {
        client.set_about(vec![n as u8 + 1], T);
    }
    assert_eq!(sent(&mut client).len(), WORDS_BURST as usize);
    assert!(client.next_deadline_ms().is_some_and(|due| due <= T + EVERY));
    client.tick(T + EVERY);
    assert_eq!(sent(&mut client), [(peer, about(&[WORDS_BURST as u8 + 3]))]);
}

#[test]
fn the_host_of_a_block_is_sent_none() {
    let (mut client, peers) = joined_with(&[2, 3], PEER_VERSION);
    let bounds = BlockBounds { min: [20, 12], size: [20, 20], height: 8 };
    let host = Block { host: peers[0].key.public(), owner: peers[0].id(), bounds, max_visitors: 16 };
    client.node_received(N0, NodeToClient::Blocks { updates: vec![host], gone: vec![] }, T);
    drain(&mut client);
    assert_eq!(client.say("hello", T), Said::To(1));
    assert_eq!(sent(&mut client), [(peers[1].key.public(), say(None, "hello"))]);
}

#[test]
fn a_person_writes_so_many_in_a_row_and_then_one_at_a_time() {
    let (mut client, _) = joined(PEER_VERSION);
    assert_eq!((client.say("", T), client.say(&"x".repeat(MAX_SAY_LEN + 1), T)), (Said::BadLength, Said::BadLength));
    for _ in 0..WORDS_BURST {
        assert_eq!(client.say("hello", T), Said::To(1));
    }
    assert_eq!(client.say("hello", T), Said::TooFast);
    assert_eq!(client.say("hello", T + EVERY - 1), Said::TooFast);
    assert_eq!(client.say("hello", T + EVERY), Said::To(1));
    assert_eq!(client.say("hello", T + EVERY), Said::TooFast);
    assert_eq!(sent(&mut client).len(), WORDS_BURST as usize + 1);
}

#[test]
fn only_what_was_said_in_the_room_the_person_sees_is_heard() {
    let (mut client, peer) = joined(PEER_VERSION);
    let host = device(9).key.public();
    client.link_reliable(peer, say(Some(host), "behind a wall"), T);
    client.link_reliable(peer, say(None, "on the street"), T);
    assert_eq!(heard(&mut client), [ClientEvent::PeerSaid { peer, text: "on the street".into() }]);

    client.set_sight(Sight::Inside(host), T);
    drain(&mut client);
    client.link_reliable(peer, say(None, "on the street"), T);
    client.link_reliable(peer, say(Some(host), "in here"), T);
    assert_eq!(heard(&mut client), [ClientEvent::PeerSaid { peer, text: "in here".into() }]);
    client.say("yes", T);
    assert_eq!(sent(&mut client), [(peer, say(Some(host), "yes"))]);

    // Whoever is in a block of their own says the same as those who visit them.
    client.set_sight(Sight::OwnBlock, T);
    client.say("welcome", T);
    let own = client.key();
    assert_eq!(sent(&mut client), [(peer, say(Some(own), "welcome"))]);
}

#[test]
fn a_flood_is_dropped_and_what_is_too_long_ends_the_link() {
    let (mut client, peer) = joined(PEER_VERSION);
    for n in 0..WORDS_BURST_TAKEN + 10 {
        let message = if n % 2 == 0 { say(None, "spam") } else { about(b"spam") };
        client.link_reliable(peer, message, T);
    }
    assert_eq!(heard(&mut client).len(), WORDS_BURST_TAKEN as usize);
    client.link_reliable(peer, say(None, "later"), T + EVERY);
    assert_eq!(heard(&mut client).len(), 1);

    for bad in [say(None, ""), say(None, &"x".repeat(MAX_SAY_LEN + 1)), about(&[0; MAX_ABOUT_LEN + 1])] {
        let (mut client, peer) = joined(PEER_VERSION);
        client.link_reliable(peer, bad, T);
        assert!(drain(&mut client).contains(&event(ClientEvent::PeerLeft { peer })));
    }
}

#[test]
fn nobody_is_heard_before_they_have_proved_who_they_are() {
    let mut client = client(1);
    welcome(&mut client, N0, PARAMS, T);
    let peer = device(2);
    introduce(&mut client, N0, &peer, true, true, T);
    client.link_opened(peer.key.public(), T);
    client.link_reliable(peer.key.public(), say(None, "hello"), T);
    client.link_reliable(peer.key.public(), about(b"pat"), T);
    assert_eq!(heard(&mut client), []);
}

#[test]
fn only_share_a_name_with_a_host_on_entry_and_by_choice() {
    let (mut client, peer) = joined(PEER_VERSION);
    let bounds = BlockBounds { min: [20, 12], size: [20, 20], height: 8 };
    let host = Block { host: peer, owner: device(2).id(), bounds, max_visitors: 16 };
    client.node_received(N0, NodeToClient::Blocks { updates: vec![host], gone: vec![] }, T);
    client.set_presence(false, T);
    client.set_about(b"name".to_vec(), T);
    assert!(sent(&mut client).is_empty());
    client.set_sight(Sight::Inside(peer), T);
    assert!(sent(&mut client).iter().all(|(_, msg)| *msg == about(b"")));
    client.set_presence(true, T);
    assert_eq!(sent(&mut client), [(peer, about(b"name"))]);
    assert_eq!(client.say("hello", T), Said::To(0));
    client.set_presence(false, T);
    assert_eq!(sent(&mut client), [(peer, about(b""))]);
}

#[test]
fn emotes_send_a_clip_once_per_slot_and_link_and_never_to_an_older_version() {
    for version in [1, mv_proto::EMOTE_VERSION - 1] {
        let (mut old, _) = joined(version);
        assert!(old.set_emote(1, vec![], T));
        assert!(drain(&mut old).is_empty(), "to version {version}");
    }
    let (mut client, peer) = joined(PEER_VERSION);
    let sent = |client: &mut Client| {
        drain(client)
            .into_iter()
            .filter_map(|out| match out {
                ClientOutput::SendReliable { peer, message: PeerReliable::Emote { id, clip, elapsed_ms } } => {
                    Some((peer, id, clip.len(), elapsed_ms))
                }
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let max = mv_proto::MAX_EMOTE_LEN;
    assert!(!client.set_emote(9, vec![0; max + 1], T));
    assert!(!client.set_emote(17, vec![1], T));
    assert!(!client.set_emote(1, vec![2], T));
    assert!(!client.set_emote(9, vec![], T));
    assert!(client.set_emote(9, vec![1; max], T));
    assert_eq!(sent(&mut client), [(peer, 9, max, 0)]);
    assert!(client.set_emote(0, vec![], T));
    assert!(client.set_emote(9, vec![1; max], T));
    assert_eq!(sent(&mut client), [(peer, 0, 0, 0), (peer, 9, 0, 0)]);
    assert!(client.set_emote(9, vec![2; max], T));
    assert_eq!(sent(&mut client), [(peer, 9, max, 0)]);
    let third = device(3);
    introduce(&mut client, N0, &third, true, true, T + 40);
    join(&mut client, &third, T + 40);
    assert_eq!(sent(&mut client), [(third.key.public(), 9, max, 40)]);
    client.link_reliable(peer, PeerReliable::Emote { id: 12, clip: vec![0; max + 1], elapsed_ms: 0 }, T + 41);
    assert!(drain(&mut client).is_empty());
}

#[test]
fn ground_poses_are_built_in_and_leave_the_custom_slots_alone() {
    let (mut client, peer) = joined(PEER_VERSION);
    for id in [17, 18] {
        assert!(!client.set_emote(id, vec![1], T));
        assert!(client.set_emote(id, vec![], T));
        assert_eq!(sent(&mut client), [(peer, PeerReliable::Emote { id, elapsed_ms: 0, clip: vec![] })]);
        client.link_reliable(peer, PeerReliable::Emote { id, elapsed_ms: 0, clip: vec![1] }, T);
        assert!(drain(&mut client).is_empty());
    }
    assert!(!client.set_emote(19, vec![], T));
}

#[test]
fn fast_emote_changes_coalesce_without_using_the_chat_budget() {
    let (mut client, peer) = joined(PEER_VERSION);
    for _ in 0..WORDS_BURST {
        client.set_emote(1, vec![], T);
    }
    drain(&mut client);
    client.set_emote(3, vec![], T);
    client.set_emote(0, vec![], T);
    assert!(drain(&mut client).is_empty());
    assert_eq!(client.say("hello", T), Said::To(1));
    drain(&mut client);
    client.tick(T + EVERY);
    assert!(drain(&mut client).iter().any(|out| matches!(
        out,
        ClientOutput::SendReliable { peer: who, message: PeerReliable::Emote { id: 0, .. } } if *who == peer
    )));
}
