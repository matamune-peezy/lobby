//! Signed signals and actual Noise transport between two clients.
use super::*;

use mv_proto::{
    RELAY_PREFIX,
    RelayClass::{self, *},
    RelayFrame,
};

/// What the client asks for, less the numbers it names its peers by ([`ClientToNode::Route`]), which these tests
/// leave to [`relayed`] and those of routes in `routes.rs`.
fn drain(client: &mut Client) -> Vec<ClientOutput> {
    let named =
        |output: &ClientOutput| matches!(output, ClientOutput::SendNode { message: ClientToNode::Route { .. }, .. });
    super::drain(client).into_iter().filter(|output| !named(output)).collect()
}

/// The frame of a relayed message the client sends, by the number it named the peer or by its key.
fn relayed(output: ClientOutput) -> Option<RelayFrame> {
    match output {
        ClientOutput::SendNode {
            message: ClientToNode::Relay { frame, .. } | ClientToNode::RelayOn { frame, .. },
            ..
        } => Some(frame),
        _ => None,
    }
}

fn pair() -> (Client, Client) {
    let (mut a, mut b) = (client(1), client(2));
    if !is_initiator(&a.key(), &b.key()) {
        std::mem::swap(&mut a, &mut b);
    }
    sign_in(&mut a, N0, T);
    sign_in(&mut b, N0, T);
    introduce(&mut a, N0, &b.identity, true, true, T);
    introduce(&mut b, N0, &a.identity, true, true, T);
    drain(&mut a);
    drain(&mut b);
    (a, b)
}

fn arm(a: &mut Client, b: &mut Client, now: u64) {
    assert!(a.start_relay(b.key(), N0, now));
    assert!(b.start_relay(a.key(), N0, now));
    assert!(!a.start_relay(b.key(), N0, now));
    assert!(!b.start_relay(a.key(), N0, now));
    assert!(drain(b).is_empty());
}

fn take(c: &mut Client) -> Signal {
    let [ClientOutput::SendNode { node: N0, message: ClientToNode::Signal { signal, .. } }]: [ClientOutput; 1] =
        drain(c).try_into().unwrap()
    else {
        panic!("one handshake signal")
    };
    assert!(signal.payload.starts_with(RELAY_PREFIX));
    signal
}

fn step(a: &mut Client, b: &mut Client, now: u64) {
    let signal = take(a);
    deliver_signal(b, N0, &a.identity, signal.clone(), now);
    deliver_signal(b, N0, &a.identity, signal, now);
}

fn connect(a: &mut Client, b: &mut Client, now: u64) {
    arm(a, b, now);
    for _ in 0..2 {
        step(a, b, now);
        step(b, a, now);
    }
    assert_eq!(a.poll_relay(), Some(RelayEvent::Opened(b.key())));
    assert_eq!(b.poll_relay(), Some(RelayEvent::Opened(a.key())));
}

fn seal(a: &mut Client, b: &Client, class: RelayClass, bytes: &[u8]) -> RelayFrame {
    let now = T + 100;
    assert!(a.send_relay_at(b.key(), class, bytes, now));
    if a.relay_upload.deadline().is_some() {
        a.tick(now + 100);
    }
    let [output @ ClientOutput::SendNode { node: N0, .. }]: [ClientOutput; 1] = drain(a).try_into().unwrap() else {
        panic!("one frame")
    };
    relayed(output).expect("one frame")
}

/// What `b` makes of a frame from `a`, which the node sends by the number `b` named `a` if it did.
fn receive(b: &mut Client, a: &Client, frame: RelayFrame) -> Option<RelayEvent> {
    let message = match b.nodes[&N0].introductions.get(&a.key()).and_then(|introduction| introduction.route) {
        Some(route) => NodeToClient::RelayOn { route, frame },
        None => NodeToClient::Relay { from: a.key(), frame },
    };
    b.node_received(N0, message, T);
    b.poll_relay()
}

#[test]
fn simultaneous_start_and_duplicates_open_once_and_authenticate_each_channel() {
    let (mut a, mut b) = pair();
    connect(&mut a, &mut b, T);
    for class in [Control, Pose, Blob] {
        let data = vec![0xab; class.max_plaintext()];
        let frame = seal(&mut a, &b, class, &data);
        assert_eq!(frame.sequence, 0);
        assert!(
            ClientToNode::Relay { to: b.key(), frame: frame.clone() }.encode().len() <= mv_proto::MAX_NODE_MESSAGE_LEN
        );
        assert_ne!(&frame.ciphertext[..data.len()], data);
        let mut bad = frame.clone();
        bad.ciphertext[0] ^= 1;
        assert_eq!(receive(&mut b, &a, bad), None);
        assert_eq!(receive(&mut a, &b, frame.clone()), None);
        assert_eq!(receive(&mut b, &a, frame.clone()), Some(RelayEvent::Message(a.key(), class, data)));
        assert_eq!(receive(&mut b, &a, frame), None);
    }
}

#[test]
fn class_and_sequence_are_authenticated_and_only_poses_can_skip() {
    for class in [Control, Blob, Pose] {
        let (mut a, mut b) = pair();
        connect(&mut a, &mut b, T);
        let first = seal(&mut a, &b, class, b"hello");
        let second = seal(&mut a, &b, class, b"later");
        let changed = RelayFrame { class: Pose, sequence: 42, ..first.clone() };
        assert_eq!(receive(&mut b, &a, changed), None);
        if class == Control {
            assert_eq!(receive(&mut b, &a, RelayFrame { class: Blob, ..first.clone() }), None);
        }
        if class == Pose {
            assert!(receive(&mut b, &a, second).is_some());
            assert_eq!(receive(&mut b, &a, first), None);
        } else {
            let forged_gap = RelayFrame { sequence: 42, ..first.clone() };
            assert_eq!(receive(&mut b, &a, forged_gap), None);
            assert_eq!(receive(&mut b, &a, second), Some(RelayEvent::Closed(a.key())));
            assert_eq!(receive(&mut b, &a, first), None);
        }
    }
}

#[test]
fn lost_handshake_steps_expire_and_retry_with_fresh_keys() {
    for dropped in 0..4 {
        let (mut a, mut b) = pair();
        arm(&mut a, &mut b, T);
        for i in 0..dropped {
            if i % 2 == 0 { step(&mut a, &mut b, T) } else { step(&mut b, &mut a, T) }
        }
        let stale = take(if dropped % 2 == 0 { &mut a } else { &mut b });
        assert!(a.poll_relay().is_none());
        a.tick(T + 5000);
        b.tick(T + 5000);
        assert_eq!(a.poll_relay(), Some(RelayEvent::Closed(b.key())));
        if dropped == 3 {
            let close = drain(&mut a)
                .into_iter()
                .find_map(|o| match o {
                    ClientOutput::SendNode { message: ClientToNode::Signal { signal, .. }, .. } => Some(signal),
                    _ => None,
                })
                .unwrap();
            deliver_signal(&mut b, N0, &a.identity, close, T + 5000);
            assert_eq!(b.poll_relay(), Some(RelayEvent::Opened(a.key())));
            assert_eq!(b.poll_relay(), Some(RelayEvent::Closed(a.key())));
        }
        while b.poll_relay().is_some() {}
        drain(&mut a);
        drain(&mut b);
        connect(&mut a, &mut b, T + 5001);
        deliver_signal(&mut a, N0, &b.identity, stale, T + 5002);
        assert!(a.poll_relay().is_none());
    }
}

#[test]
fn wrong_peer_version_type_signature_and_stale_reply_never_advance_an_attempt() {
    let (mut a, mut b) = pair();
    arm(&mut a, &mut b, T);
    let request = take(&mut a);
    let stranger = device(3);
    let wrong = signed(&stranger, &b.key(), T, &request.payload);
    deliver_signal(&mut b, N0, &a.identity, wrong, T);
    for offset in [RELAY_PREFIX.len(), RELAY_PREFIX.len() + 1] {
        let mut bytes = request.payload.clone();
        bytes[offset] += 1;
        let invalid = signed(&a.identity, &b.key(), T + 100, &bytes);
        deliver_signal(&mut b, N0, &a.identity, invalid, T);
    }
    let mut forged = request.clone();
    forged.payload[RELAY_PREFIX.len() + 2] ^= 1;
    deliver_signal(&mut b, N0, &a.identity, forged, T);
    assert!(drain(&mut b).is_empty());
    deliver_signal(&mut b, N0, &a.identity, request, T);
    let old = take(&mut b);
    a.close_relay(b.key());
    b.close_relay(a.key());
    a.poll_relay();
    b.poll_relay();
    drain(&mut a);
    drain(&mut b);
    arm(&mut a, &mut b, T + 1);
    deliver_signal(&mut a, N0, &b.identity, old, T + 1);
    assert!(a.poll_relay().is_none());
    step(&mut a, &mut b, T + 1);
    step(&mut b, &mut a, T + 1);
    step(&mut a, &mut b, T + 1);
    step(&mut b, &mut a, T + 1);
    assert_eq!(a.poll_relay(), Some(RelayEvent::Opened(b.key())));
}

#[test]
fn routes_rank_the_pair_and_losing_the_route_forgets_the_keys() {
    let (mut a, mut b) = pair();
    connect(&mut a, &mut b, T);
    let frame = seal(&mut a, &b, Pose, b"old");
    sign_in(&mut b, N1, T);
    introduce(&mut b, N1, &a.identity, true, true, T);
    // Both ends rank the same, whichever end asks: by the pair and the node, not by connection order.
    let rank = |slot: NodeSlot| mv_proto::relay_rank(&a.key(), &b.key(), &NodeId(Bytes32([slot.0 as u8 + 1; 32])));
    let mut expected = [N0, N1];
    expected.sort_by_key(|&slot| rank(slot));
    assert_eq!(b.relay_routes(a.key()), expected);
    assert_eq!(rank(N0), mv_proto::relay_rank(&b.key(), &a.key(), &NodeId(Bytes32([1; 32]))));
    b.node_disconnected(N0, T);
    assert_eq!(b.relay_routes(a.key()), [N1]);
    assert_eq!(b.poll_relay(), Some(RelayEvent::Closed(a.key())));
    a.close_relay(b.key());
    a.poll_relay();
    drain(&mut a);
    sign_in(&mut b, N0, T + 1);
    introduce(&mut b, N0, &a.identity, true, true, T + 1);
    drain(&mut b);
    connect(&mut a, &mut b, T + 1);
    assert_eq!(receive(&mut b, &a, frame), None);
    let fresh = seal(&mut a, &b, Pose, b"old");
    assert!(receive(&mut b, &a, fresh).is_some());
}

#[test]
fn the_last_nonce_closes_the_link() {
    let (mut a, mut b) = pair();
    connect(&mut a, &mut b, T);
    super::super::relay::set_last_nonce(&mut a, b.key());
    assert!(a.send_relay(b.key(), Pose, b"last"));
    let Some(frame) = a.poll_output().and_then(relayed) else { panic!() };
    assert_eq!(frame.sequence, (1 << 62) - 1);
    assert_eq!(a.poll_relay(), Some(RelayEvent::Closed(b.key())));
    assert!(!a.send_relay(b.key(), Pose, b"again"));
    assert!(receive(&mut b, &a, frame).is_some());
    assert_eq!(b.poll_relay(), Some(RelayEvent::Closed(a.key())));
}

#[test]
fn a_late_responder_uses_the_verified_request_despite_faster_direct_signals() {
    let (mut a, mut b) = pair();
    sign_in(&mut a, N1, T);
    sign_in(&mut b, N1, T);
    introduce(&mut a, N1, &b.identity, true, true, T);
    introduce(&mut b, N1, &a.identity, true, true, T);
    drain(&mut a);
    drain(&mut b);
    assert!(a.start_relay(b.key(), N0, T));
    let request = take(&mut a);
    let other = signed(&a.identity, &b.key(), T + 1, b"candidate");
    deliver_signal(&mut b, N1, &a.identity, other, T + 10);
    drain(&mut b);
    deliver_signal(&mut b, N0, &a.identity, request, T + 50);
    assert_eq!(b.requested_relay(a.key()), Some(N0));
    assert!(b.start_relay(a.key(), N0, T + 100));
    step(&mut b, &mut a, T + 150);
    step(&mut a, &mut b, T + 200);
    step(&mut b, &mut a, T + 250);
    assert_eq!(a.poll_relay(), Some(RelayEvent::Opened(b.key())));
}
#[test]
fn stale_busy_is_scoped_to_the_route_and_a_signed_close_reaches_the_peer() {
    let (mut a, mut b) = pair();
    arm(&mut a, &mut b, T);
    let request = take(&mut a);
    let attempt = request.signature.0.0[..16].try_into().unwrap();
    deliver_signal(&mut b, N0, &a.identity, request, T);
    step(&mut b, &mut a, T);
    step(&mut a, &mut b, T);
    step(&mut b, &mut a, T);
    a.poll_relay();
    b.poll_relay();
    a.close_relay(b.key());
    step(&mut a, &mut b, T + 1);
    assert_eq!(a.poll_relay(), Some(RelayEvent::Closed(b.key())));
    assert_eq!(b.poll_relay(), Some(RelayEvent::Closed(a.key())));
    connect(&mut a, &mut b, T + 2);
    a.node_received(N0, NodeToClient::RelayBusy { peer: b.key(), attempt }, T + 3);
    assert!(a.poll_relay().is_none());
    assert!(a.send_relay(b.key(), Pose, b"ok"));
}

#[test]
fn fresh_request_replaces_orphan_after_lost_close() {
    let (mut a, mut b) = pair();
    connect(&mut a, &mut b, T);
    a.close_relay(b.key());
    drain(&mut a);
    a.poll_relay();
    assert!(a.start_relay(b.key(), N0, T + 1));
    step(&mut a, &mut b, T + 1);
    assert_eq!(b.poll_relay(), Some(RelayEvent::Closed(a.key())));
    assert!(b.start_relay(a.key(), N0, T + 2));
    step(&mut b, &mut a, T + 2);
    step(&mut a, &mut b, T + 2);
    step(&mut b, &mut a, T + 2);
    assert!(matches!(a.poll_relay(), Some(RelayEvent::Opened(_))));
}

#[test]
fn replays_of_every_signal_never_cut_an_open_link() {
    let (mut a, mut b) = pair();
    let mut seen = vec![];
    for round in 0..3 {
        let now = T + round * 10;
        assert!(a.start_relay(b.key(), N0, now));
        assert!(b.start_relay(a.key(), N0, now));
        for i in 0..4 {
            let s = if i % 2 == 0 { take(&mut a) } else { take(&mut b) };
            let (from, to) = if i % 2 == 0 { (&mut a, &mut b) } else { (&mut b, &mut a) };
            deliver_signal(to, N0, &from.identity, s.clone(), now);
            seen.push((i % 2 == 0, s));
        }
        while a.poll_relay().is_some() {}
        while b.poll_relay().is_some() {}
        for (to_b, s) in &seen {
            if *to_b {
                deliver_signal(&mut b, N0, &a.identity, s.clone(), now);
            } else {
                deliver_signal(&mut a, N0, &b.identity, s.clone(), now);
            }
        }
        assert!(a.poll_relay().is_none() && b.poll_relay().is_none());
        for class in [Control, Blob, Pose] {
            let f = seal(&mut a, &b, class, b"ok");
            assert!(receive(&mut b, &a, f).is_some());
        }
        drain(&mut b); // the blob acknowledgement
        if round == 2 {
            break;
        }
        a.close_relay(b.key());
        let s = take(&mut a);
        deliver_signal(&mut b, N0, &a.identity, s.clone(), now);
        seen.push((true, s));
        while a.poll_relay().is_some() {}
        while b.poll_relay().is_some() {}
        a.tick(now + 2000);
        b.tick(now + 2000);
        drain(&mut a);
        drain(&mut b);
    }
}
#[test]
fn another_node_cannot_cut_a_link_it_does_not_carry() {
    let (mut a, mut b) = pair();
    sign_in(&mut a, N1, T);
    introduce(&mut a, N1, &b.identity, true, true, T);
    drain(&mut a);
    sign_in(&mut b, N1, T);
    introduce(&mut b, N1, &a.identity, true, true, T);
    drain(&mut b);
    // N1 withholds a request and its close, then the pair opens on N0.
    assert!(a.start_relay(b.key(), N1, T));
    let grab = |c: &mut Client| {
        drain(c)
            .into_iter()
            .filter_map(|o| match o {
                ClientOutput::SendNode { message: ClientToNode::Signal { signal, .. }, .. } => Some(signal),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let mut held = grab(&mut a);
    a.close_relay(b.key());
    held.extend(grab(&mut a));
    assert_eq!(held.len(), 2);
    while a.poll_relay().is_some() {}
    assert!(a.start_relay(b.key(), N0, T + 1));
    assert!(b.start_relay(a.key(), N0, T + 1));
    let mut tag = [0; 16];
    for i in 0..4 {
        let (f, t) = if i % 2 == 0 { (&mut a, &mut b) } else { (&mut b, &mut a) };
        let s = take(f);
        if i == 0 {
            tag = s.signature.0.0[..16].try_into().unwrap();
        }
        deliver_signal(t, N0, &f.identity, s, T + 1);
    }
    while a.poll_relay().is_some() {}
    while b.poll_relay().is_some() {}
    for s in held {
        deliver_signal(&mut b, N1, &a.identity, s.clone(), T + 2);
        deliver_signal(&mut b, N0, &a.identity, s, T + 2);
    }
    let keys = [a.key(), b.key()];
    for c in [&mut a, &mut b] {
        for p in keys {
            c.node_received(N1, NodeToClient::RelayBusy { peer: p, attempt: tag }, T + 2);
        }
        assert!(c.poll_relay().is_none());
    }
}

#[test]
fn only_fresh_authenticated_receipts_release_sealed_blob_bytes() {
    let (mut a, mut b) = pair();
    connect(&mut a, &mut b, T);
    let first = seal(&mut a, &b, Blob, &[1; 4096]);
    assert!(a.send_relay(b.key(), Blob, &[2; 2048]));
    assert_eq!(a.relay_queued(b.key()), 6144);
    assert!(receive(&mut b, &a, first.clone()).is_some());
    assert!(receive(&mut b, &a, first).is_none());
    let [receipt]: [ClientOutput; 1] = drain(&mut b).try_into().unwrap();
    let frame = relayed(receipt).expect("expected exactly one receipt");
    let mut bad = frame.clone();
    bad.ciphertext[0] ^= 1;
    assert_eq!(receive(&mut a, &b, bad), None);
    assert_eq!(a.relay_queued(b.key()), 6144);
    for _ in 0..2 {
        assert_eq!(receive(&mut a, &b, frame.clone()), None);
        assert_eq!(a.relay_queued(b.key()), 2048);
    }
    // An authenticated peer cannot acknowledge unsent bytes.
    let excess = seal(&mut b, &a, Control, &[0xfe, 0, 0, 0, 1]);
    assert_eq!(receive(&mut a, &b, excess), Some(RelayEvent::Closed(b.key())));
    assert_eq!(a.relay_queued(b.key()), 0);
}

/// Voice goes on relay control behind its own marker byte, [`mv_proto::RELAY_VOICE`]: the client seals it
/// and opens it as any control message and hands it on as it came, marker and all, for the driver to give to voice.
/// Of the bytes that begin a control message only 0xfe with four more, and 0xff alone, mean something to the relay.
#[test]
fn voice_on_relay_control_passes_through_unchanged_beside_the_markers() {
    let (mut a, mut b) = pair();
    connect(&mut a, &mut b, T);
    let messages: [&[u8]; 5] = [
        &[mv_proto::RELAY_VOICE],
        &[mv_proto::RELAY_VOICE, 0, 0, 0, 1],
        &[mv_proto::RELAY_VOICE, 0xff],
        &[mv_proto::RELAY_VOICE, 0xfe, 0, 0, 0, 1],
        &[mv_proto::RELAY_VOICE; 8192],
    ];
    for message in messages {
        let frame = seal(&mut a, &b, Control, message);
        assert_eq!(receive(&mut b, &a, frame), Some(RelayEvent::Message(a.key(), Control, message.to_vec())));
        // Nothing is acknowledged or ended by it.
        assert!(drain(&mut b).is_empty());
        assert_eq!(b.poll_relay(), None);
    }
}

#[test]
fn a_clock_that_is_set_back_holds_up_no_relay() {
    let (mut a, b) = pair();
    // An attempt that nobody answers ends in time.
    assert!(a.start_relay(b.key(), N0, AHEAD));
    a.tick(T);
    assert_eq!(a.poll_relay(), None);
    a.tick(T + 5_000);
    assert_eq!(a.poll_relay(), Some(RelayEvent::Closed(b.key())));

    // The upload goes on at its pace, which is about 46 of these messages a second.
    let (mut a, mut b) = pair();
    connect(&mut a, &mut b, AHEAD);
    for _ in 0..50 {
        assert!(a.send_relay_at(b.key(), Blob, &[1; 4096], AHEAD));
    }
    a.tick(T);
    drain(&mut a);
    let sent = |a: &mut Client| {
        let outputs = drain(a).into_iter();
        outputs.filter(|output| matches!(output, ClientOutput::SendNode { .. })).count()
    };
    let mut count = 0;
    for now in T + 1..=T + 500 {
        a.tick(now);
        count += sent(&mut a);
    }
    assert!((22..=24).contains(&count), "{count}");
}

#[test]
fn both_ends_bind_the_version_between_them() {
    // The keys of the two peers and the name of the node.
    let (first, second, node) = (device(1).key.public(), device(2).key.public(), NodeId(Bytes32([0xcc; 32])));
    let route = super::super::relay::Route { first, second, node, version: 258 };
    let mut bytes = b"\xffmv-relay\x01\x02\x01".to_vec();
    bytes.extend(first.0.0);
    bytes.extend(second.0.0);
    bytes.extend([0xcc; 32]);
    assert_eq!(route.prologue(), bytes);

    // Two peers a node told different things of each other do not come together.
    for (said, opens) in [(PEER_VERSION, true), (PEER_VERSION + 1, true), (PEER_VERSION - 1, false)] {
        let (mut a, mut b) = (client(1), client(2));
        if !is_initiator(&a.key(), &b.key()) {
            std::mem::swap(&mut a, &mut b);
        }
        welcome(&mut a, N0, PARAMS, T);
        welcome(&mut b, N0, PARAMS, T);
        let peers = vec![PeerVersion { peer: b.key(), version: said }];
        a.node_received(N0, NodeToClient::Versions { peers }, T);
        introduce(&mut a, N0, &b.identity, true, true, T);
        introduce(&mut b, N0, &a.identity, true, true, T);
        drain(&mut a);
        drain(&mut b);
        arm(&mut a, &mut b, T);
        step(&mut a, &mut b, T);
        step(&mut b, &mut a, T);
        assert_eq!(a.poll_relay(), (!opens).then_some(RelayEvent::Closed(b.key())), "told {said}");
    }
}

/// Two clients introduced by both test nodes and joined over a relay on the node on slot 0.
fn joined_over_a_relay() -> (Client, Client) {
    let (mut a, mut b) = pair();
    sign_in(&mut a, N1, T);
    sign_in(&mut b, N1, T);
    introduce(&mut a, N1, &b.identity, true, true, T);
    introduce(&mut b, N1, &a.identity, true, true, T);
    drain(&mut a);
    drain(&mut b);
    connect(&mut a, &mut b, T);
    join(&mut a, &b.identity, T);
    join(&mut b, &a.identity, T);
    drain(&mut a);
    drain(&mut b);
    (a, b)
}

#[test]
fn a_link_whose_relay_went_with_its_node_is_opened_again_at_once_if_another_node_has_the_peer() {
    let (mut a, mut b) = joined_over_a_relay();
    let (one, other) = (a.key(), b.key());
    for (me, peer) in [(&mut a, other), (&mut b, one)] {
        me.node_disconnected(N0, T + 100);
        assert_eq!(me.poll_relay(), Some(RelayEvent::Closed(peer)));
        drain(me);
        // The transport says that the link has gone with it.
        me.link_closed(peer, T + 101);
        let initiator = is_initiator(&me.key(), &peer);
        let outputs = drain(me);
        assert_eq!(
            outputs,
            [event(ClientEvent::PeerLeft { peer }), ClientOutput::OpenLink { peer, initiator }],
            "with no wait"
        );
        assert_eq!(me.relay_routes(peer), [N1]);
        assert!(me.start_relay(peer, N1, T + 101));
        // If this attempt fails too, the usual wait is back.
        me.close_relay(peer);
        me.poll_relay();
        drain(me);
        me.link_closed(peer, T + 102);
        assert_eq!(drain(me), []);
        me.tick(T + 102 + 1_999);
        assert_eq!(drain(me), []);
        me.tick(T + 102 + 2_000);
        assert_eq!(drain(me), [ClientOutput::OpenLink { peer, initiator }]);
    }
}

#[test]
fn a_relay_that_fails_for_any_other_reason_is_waited_for_as_ever() {
    // Closed by the other end, while both nodes are there.
    let (mut a, b) = joined_over_a_relay();
    a.close_relay(b.key());
    a.poll_relay();
    a.link_closed(b.key(), T + 100);
    assert!(!drain(&mut a).iter().any(|output| matches!(output, ClientOutput::OpenLink { .. })));

    // The link was closed by this end in the same moment, so it is already waiting.
    let (mut a, b) = joined_over_a_relay();
    a.node_disconnected(N0, T + 100);
    a.close_peer(b.key(), T + 100);
    a.link_closed(b.key(), T + 100);
    assert!(!drain(&mut a).iter().any(|output| matches!(output, ClientOutput::OpenLink { .. })));

    // No other node introduces the peer: it is gone, and there is nothing to open.
    let (mut a, mut b) = pair();
    connect(&mut a, &mut b, T);
    a.node_disconnected(N0, T + 100);
    a.link_closed(b.key(), T + 100);
    assert!(!drain(&mut a).iter().any(|output| matches!(output, ClientOutput::OpenLink { .. })));
}

#[test]
fn a_request_at_another_node_shows_that_the_one_the_link_ran_over_is_gone() {
    // The end that sends the request has noticed and begins again at the other node. This end is
    // still connected to the first.
    let (mut a, mut b) = joined_over_a_relay();
    a.node_disconnected(N0, T + 100);
    a.poll_relay();
    drain(&mut a);
    a.link_closed(b.key(), T + 100);
    drain(&mut a);
    assert!(a.start_relay(b.key(), N1, T + 100));
    let [(N1, _, request)] = &sent_signals(&drain(&mut a))[..] else { panic!("one request") };

    deliver_signal(&mut b, N1, &a.identity, request.clone(), T + 150);
    assert_eq!(b.poll_relay(), Some(RelayEvent::Closed(a.key())));
    drain(&mut b);
    b.link_closed(a.key(), T + 150);
    assert!(drain(&mut b).contains(&ClientOutput::OpenLink { peer: a.key(), initiator: false }));
    assert_eq!(b.requested_relay(a.key()), Some(N1));
    assert!(b.start_relay(a.key(), N1, T + 150));
    assert!(matches!(&sent_signals(&drain(&mut b))[..], [(N1, _, _)]), "it answers the request that waited");
}

#[test]
fn relay_ranks_spread_pairs_evenly_over_shared_nodes() {
    let nodes: Vec<NodeId> = (0..4u8).map(|i| NodeId(Bytes32([0x40 + i; 32]))).collect();
    let mut first = [0usize; 4];
    let people: Vec<_> = (0..100u8).map(|i| device(100 + i).key.public()).collect();
    for (i, a) in people.iter().enumerate() {
        for b in &people[i + 1..] {
            let best = (0..4).min_by_key(|&n| mv_proto::relay_rank(a, b, &nodes[n])).unwrap();
            first[best] += 1;
        }
    }
    // 4950 pairs: a fair split is 1237.5 each; allow 5 %.
    for count in first {
        assert!((1175..=1300).contains(&count), "{first:?}");
    }
}
