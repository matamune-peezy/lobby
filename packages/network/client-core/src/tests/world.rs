//! The world's list of nodes changes while the client runs.
//!
//! Most of these tests are about a district whose nodes are, out of the three test nodes, the one on slot 0
//! and then the one on slot 1. With the former off the list they are the one on slot 1 and then the one on
//! slot 2.
use super::hosting::{by_the_first, hosting};
use super::*;

const MINUTE: u64 = 60_000;

const SUSPENDED: ClientOutput = ClientOutput::Event(ClientEvent::BlockSuspended);

fn ground() -> BlockBounds {
    bounds_between(N0, N1, 0)
}

/// The same block, grown.
fn wider() -> BlockBounds {
    BlockBounds { size: [30, 10], ..ground() }
}

/// The three test nodes but for this one.
fn without(slot: NodeSlot) -> Vec<NodeId> {
    world_of_three().into_iter().filter(|node| *node != challenge(slot).0).collect()
}

/// A client with this list, signed in to these nodes, which ask for no announce for a long time.
fn client_at(world: Vec<NodeId>, slots: &[NodeSlot]) -> Client {
    let mut client = client(1);
    client.set_world(World::plain(world));
    for slot in slots {
        sign_in_with(&mut client, *slot, QUIET, T);
    }
    drain(&mut client);
    client
}

/// A client whose block is live at the nodes on slots 0 and 1, and signed in to all three.
fn host() -> Client {
    let mut client = client_at(world_of_three(), &[N0, N1, N2]);
    client.claim(ground(), 16, T);
    grant(&mut client, N1, ground());
    grant(&mut client, N0, ground());
    assert_eq!(drain(&mut client), [claim_sent(N1, ground()), claim_sent(N0, ground()), live(ground())]);
    client
}

fn granted_at(client: &mut Client, slot: NodeSlot, bounds: BlockBounds, now: u64) -> Vec<ClientOutput> {
    client.node_received(slot, NodeToClient::Claimed { bounds }, now);
    drain(client)
}

fn refused_at(client: &mut Client, slot: NodeSlot, reason: ClaimRefusal, now: u64) -> Vec<ClientOutput> {
    client.node_received(slot, NodeToClient::ClaimRefused { bounds: ground(), reason }, now);
    drain(client)
}

fn ticked(client: &mut Client, now: u64) -> Vec<ClientOutput> {
    client.tick(now);
    // Which rooms a visitor is in is told too, and tested in `rooms.rs`.
    let rooms =
        |output: &ClientOutput| matches!(output, ClientOutput::SendNode { message: ClientToNode::Rooms(_), .. });
    drain(client).into_iter().filter(|output| !rooms(output)).collect()
}

/// The client takes another list at `now`, and is ticked as it asks to be.
fn taken(client: &mut Client, world: Vec<NodeId>, now: u64) -> Vec<ClientOutput> {
    client.set_world(World::plain(world));
    assert_eq!(client.next_deadline_ms(), Some(0), "work is due now");
    ticked(client, now)
}

fn lost(slot: NodeSlot, reason: NodeLostReason) -> ClientOutput {
    event(ClientEvent::NodeLost { node: slot, reason })
}

/// What ends the connection to a node that is off the list.
fn removed(slot: NodeSlot) -> [ClientOutput; 2] {
    [lost(slot, NodeLostReason::Removed), ClientOutput::DisconnectNode { node: slot }]
}

// ---------------------------------------------------------------------------------------------
// The client's own block
// ---------------------------------------------------------------------------------------------

#[test]
fn a_live_block_is_claimed_at_the_new_node_of_its_district_and_given_up_at_the_old_one_after_five_minutes() {
    let mut client = host();
    let now = T + MINUTE;
    assert_eq!(taken(&mut client, without(N0), now), [claim_sent(N2, ground())]);
    assert!(client.hosting().is_some_and(|hosting| hosting.live && hosting.first), "the second has become the first");
    assert_eq!(granted_at(&mut client, N2, ground(), now + 10), []);
    assert_eq!(client.next_deadline_ms(), Some(now + WORLD_GRACE_MS));
    assert_eq!(ticked(&mut client, now + WORLD_GRACE_MS - 1), []);

    // The node that is off the list has nothing left to do.
    let outputs = ticked(&mut client, now + WORLD_GRACE_MS);
    assert_eq!(outputs, [&[release_sent(N0)][..], &removed(N0)].concat());
    assert_eq!(client.hosting(), hosting(ground(), true));
    assert_eq!(client.next_deadline_ms(), None);
}

#[test]
fn a_clock_that_is_set_back_after_the_list_has_changed_does_not_put_the_five_minutes_off() {
    let mut client = host();
    let before = T + 60 * MINUTE;
    assert_eq!(taken(&mut client, without(N0), before), [claim_sent(N2, ground())]);
    assert_eq!(granted_at(&mut client, N2, ground(), before), []);
    assert_eq!(ticked(&mut client, T), []);
    assert_eq!(client.next_deadline_ms(), Some(T + WORLD_GRACE_MS));
    let outputs = ticked(&mut client, T + WORLD_GRACE_MS);
    assert_eq!(outputs, [&[release_sent(N0)][..], &removed(N0)].concat());
}

#[test]
fn a_node_that_is_still_on_the_list_is_released_and_kept() {
    // The list grows by the node on slot 0, which is the first of the district, and the one on slot 2 is
    // the second no longer.
    let mut client = client_at(without(N0), &[N1, N2]);
    client.claim(ground(), 16, T);
    grant(&mut client, N2, ground());
    grant(&mut client, N1, ground());
    drain(&mut client);

    assert_eq!(taken(&mut client, world_of_three(), T), []);
    assert_eq!(client.hosting(), Some(Hosting { first: false, ..hosting(ground(), true).unwrap() }));
    // The new node is claimed at as soon as the client is signed in there.
    sign_in_with(&mut client, N0, QUIET, T + 100);
    assert!(drain(&mut client).contains(&claim_sent(N0, ground())));
    assert_eq!(granted_at(&mut client, N0, ground(), T + 200), []);
    assert_eq!(client.hosting(), hosting(ground(), true));

    assert_eq!(client.next_deadline_ms(), Some(T + WORLD_GRACE_MS));
    assert_eq!(ticked(&mut client, T + WORLD_GRACE_MS), [release_sent(N2)]);
    assert_eq!(client.next_deadline_ms(), None);
    assert_eq!(client.node_id(N2), Some(challenge(N2).0));
}

#[test]
fn a_new_node_that_has_the_old_list_is_asked_every_thirty_seconds() {
    let mut client = host();
    assert_eq!(taken(&mut client, without(N0), T), [claim_sent(N2, ground())]);
    for round in 0..4 {
        let now = T + round * CLAIM_NOT_OWNER_RETRY_MS;
        assert_eq!(refused_at(&mut client, N2, ClaimRefusal::NotOwner, now), []);
        assert_eq!(client.next_deadline_ms(), Some(now + CLAIM_NOT_OWNER_RETRY_MS));
        assert_eq!(ticked(&mut client, now + CLAIM_NOT_OWNER_RETRY_MS), [claim_sent(N2, ground())]);
    }
    assert_eq!(granted_at(&mut client, N2, ground(), T + 2 * MINUTE), []);
    assert_eq!(client.next_deadline_ms(), Some(T + WORLD_GRACE_MS));
}

#[test]
fn a_block_is_not_given_up_at_the_old_node_before_a_present_one_holds_it() {
    let mut client = host();
    taken(&mut client, without(N0), T);
    // The new one is of no use, and the one both lists have goes down.
    refused_at(&mut client, N2, ClaimRefusal::Taken, T);
    client.node_disconnected(N1, T + 100);
    assert_eq!(drain(&mut client), [lost(N1, NodeLostReason::Disconnected)]);
    let by_the_old_one = Some(Hosting { first: false, ..by_the_first(ground()).unwrap() });
    for minutes in 1..15 {
        // It goes on asking.
        assert_eq!(ticked(&mut client, T + minutes * MINUTE), [claim_sent(N2, ground())]);
        refused_at(&mut client, N2, ClaimRefusal::Taken, T + minutes * MINUTE);
        assert_eq!(client.hosting(), by_the_old_one);
    }

    // With the other back the old node is needed no longer.
    let now = T + 14 * MINUTE + 1_000;
    sign_in_with(&mut client, N1, QUIET, now);
    drain(&mut client);
    let outputs = granted_at(&mut client, N1, ground(), now);
    assert_eq!(outputs, [release_sent(N0)]);
    assert!(client.next_deadline_ms().is_some_and(|at_ms| at_ms <= now), "nothing keeps the node");
    assert_eq!(ticked(&mut client, now), removed(N0));
}

#[test]
fn a_node_that_is_off_the_list_is_gone_after_fifteen_minutes_even_if_it_alone_holds_the_block() {
    let mut client = host();
    taken(&mut client, without(N0), T);
    for slot in [N1, N2] {
        client.node_disconnected(slot, T + 100);
    }
    drain(&mut client);
    assert_eq!(client.next_deadline_ms(), Some(T + WORLD_LEAVING_MS));
    assert_eq!(ticked(&mut client, T + WORLD_LEAVING_MS - 1), []);
    let outputs = ticked(&mut client, T + WORLD_LEAVING_MS);
    assert_eq!(outputs, [&removed(N0)[..], &[SUSPENDED]].concat());
    assert_eq!(client.hosting(), hosting(ground(), false), "and is claimed at whichever of the two comes back");
}

#[test]
fn losing_the_old_node_is_no_news_while_another_holds_the_block() {
    let mut client = host();
    taken(&mut client, without(N0), T);
    client.node_disconnected(N0, T + 100);
    assert_eq!(drain(&mut client), [lost(N0, NodeLostReason::Disconnected)]);
    assert_eq!(client.hosting(), by_the_first(ground()), "the new one has yet to answer");
    // It held the block alone.
    let mut client = host();
    client.node_disconnected(N1, T);
    taken(&mut client, without(N0), T);
    refused_at(&mut client, N2, ClaimRefusal::NotOwner, T);
    client.node_disconnected(N0, T + 100);
    assert_eq!(drain(&mut client), [lost(N0, NodeLostReason::Disconnected), SUSPENDED]);
    // Now it settles as a new claim does, at the new two.
    sign_in_with(&mut client, N1, QUIET, T + 200);
    assert!(drain(&mut client).contains(&claim_sent(N1, ground())), "the second is passed over");
    assert_eq!(granted_at(&mut client, N1, ground(), T + 300), [live(ground())]);
}

#[test]
fn a_node_that_is_back_on_the_list_in_time_goes_on_as_if_nothing_had_been() {
    let mut client = host();
    taken(&mut client, without(N0), T);
    granted_at(&mut client, N2, ground(), T);
    // It still holds the block, so nothing is asked of it, and it is the new one's turn to wait.
    assert_eq!(taken(&mut client, world_of_three(), T + 4 * MINUTE), []);
    assert_eq!(client.hosting(), hosting(ground(), true));
    assert_eq!(client.next_deadline_ms(), Some(T + 4 * MINUTE + WORLD_GRACE_MS));
    assert_eq!(ticked(&mut client, T + 4 * MINUTE + WORLD_GRACE_MS), [release_sent(N2)]);

    // Off the list again: its five minutes begin afresh.
    let now = T + 20 * MINUTE;
    assert_eq!(taken(&mut client, without(N0), now), [claim_sent(N2, ground())]);
    granted_at(&mut client, N2, ground(), now);
    assert_eq!(client.next_deadline_ms(), Some(now + WORLD_GRACE_MS));
}

#[test]
fn a_list_replaced_twice_gives_each_node_its_own_five_minutes() {
    let mut client = host();
    taken(&mut client, without(N0), T);
    granted_at(&mut client, N2, ground(), T);
    // Two minutes later there is only the node on slot 2.
    let later = T + 2 * MINUTE;
    assert_eq!(taken(&mut client, vec![challenge(N2).0], later), []);
    assert_eq!(client.hosting(), super::hosting(ground(), true), "the district has no second node");
    assert_eq!(client.next_deadline_ms(), Some(T + WORLD_GRACE_MS));
    let outputs = ticked(&mut client, T + WORLD_GRACE_MS);
    assert_eq!(outputs, [&[release_sent(N0)][..], &removed(N0)].concat());
    assert_eq!(client.next_deadline_ms(), Some(later + WORLD_GRACE_MS));
    let outputs = ticked(&mut client, later + WORLD_GRACE_MS);
    assert_eq!(outputs, [&[release_sent(N1)][..], &removed(N1)].concat());
    assert_eq!(client.hosting(), super::hosting(ground(), true));
}

#[test]
fn a_change_of_the_box_goes_to_the_present_two_and_the_old_node_is_released_once_it_is_live() {
    let mut client = host();
    taken(&mut client, without(N0), T);
    granted_at(&mut client, N2, ground(), T);
    client.claim(wider(), 16, T);
    assert_eq!(drain(&mut client), [claim_sent(N2, wider())]);
    assert_eq!(granted_at(&mut client, N2, wider(), T), [claim_sent(N1, wider())]);
    // It would go on telling of the old box.
    assert_eq!(granted_at(&mut client, N1, wider(), T), [live(wider()), release_sent(N0)]);

    // One that is refused leaves everything as it was.
    let mut client = host();
    taken(&mut client, without(N0), T);
    granted_at(&mut client, N2, ground(), T);
    client.claim(wider(), 16, T);
    drain(&mut client);
    client.node_received(N2, NodeToClient::ClaimRefused { bounds: wider(), reason: ClaimRefusal::Taken }, T);
    assert_eq!(drain(&mut client), [refused(wider(), ClaimRefusal::Taken)]);
    assert_eq!(client.hosting(), hosting(ground(), true));
    assert_eq!(client.next_deadline_ms(), Some(T + WORLD_GRACE_MS), "the old node still holds it");
}

#[test]
fn a_change_that_the_old_node_has_yet_to_answer_when_the_list_changes_settles_at_the_present_two() {
    let mut client = host();
    client.claim(wider(), 16, T);
    grant(&mut client, N1, wider());
    assert_eq!(drain(&mut client), [claim_sent(N1, wider()), claim_sent(N0, wider())]);
    assert_eq!(taken(&mut client, without(N0), T + 100), [claim_sent(N2, wider())]);
    // What it says does not count, but if it grants the change it holds that.
    let mut other = host();
    other.claim(wider(), 16, T);
    grant(&mut other, N1, wider());
    taken(&mut other, without(N0), T + 100);
    other.node_received(N0, NodeToClient::ClaimRefused { bounds: wider(), reason: ClaimRefusal::Taken }, T + 200);
    assert!(drain(&mut other).is_empty());
    assert_eq!(granted_at(&mut other, N2, wider(), T + 300), [live(wider()), release_sent(N0)]);

    assert_eq!(granted_at(&mut client, N0, wider(), T + 200), []);
    assert_eq!(granted_at(&mut client, N2, wider(), T + 300), [live(wider())]);
    assert_eq!(client.next_deadline_ms(), Some(T + 100 + WORLD_GRACE_MS));
}

#[test]
fn a_move_that_is_refused_after_the_list_has_changed_leaves_the_block_to_the_present_two_of_its_own_district() {
    // A district that has another first node by the longer list, and one that keeps both of its nodes.
    const N3: NodeSlot = NodeSlot(3);
    let longer = [world_of_three(), vec![challenge(N3).0]].concat();
    let by_both = |first: NodeSlot, second: NodeSlot| {
        let nodes = [(N0, N1, world_of_three()), (first, second, longer.clone())].map(|(first, second, list)| {
            (Some(DistrictNodes { first: challenge(first).0, second: Some(challenge(second).0) }), list)
        });
        let district = |x: &i32| mv_proto::District { x: *x, z: 0 };
        let x = (0..).find(|x| nodes.iter().all(|(nodes, list)| district_nodes(district(x), list) == *nodes));
        bounds([x.expect("there is such a district") * 256 + 12, 12], [10, 10])
    };
    let (home, other) = (by_both(N3, N0), by_both(N0, N1));
    let mut client = client_at(world_of_three(), &[N0, N1, N2, N3]);
    client.claim(home, 16, T);
    grant(&mut client, N1, home);
    grant(&mut client, N0, home);
    client.claim(other, 16, T);
    grant(&mut client, N1, other);
    drain(&mut client);
    assert_eq!(taken(&mut client, longer, T + 100), [], "the district that is wanted has the same two nodes");

    client.node_received(N0, NodeToClient::ClaimRefused { bounds: other, reason: ClaimRefusal::Taken }, T + 200);
    let outputs = drain(&mut client);
    // The new first node is asked. The one that would go on telling of the other district has no say over this one.
    assert_eq!(outputs, [refused(other, ClaimRefusal::Taken), release_sent(N1), claim_sent(N3, home)]);
    assert_eq!(client.hosting(), Some(Hosting { first: false, ..hosting(home, true).unwrap() }));
    assert_eq!(granted_at(&mut client, N3, home, T + 300), []);
    assert_eq!(client.hosting(), hosting(home, true));
}

#[test]
fn a_release_while_a_node_is_leaving_gives_the_block_up_everywhere() {
    let visitor = device(3);
    let mut client = host();
    tell_of_visitor(&mut client, N0, &visitor, T);
    taken(&mut client, without(N0), T);
    granted_at(&mut client, N2, ground(), T);
    client.release(T + 100);
    let left = event(ClientEvent::VisitorLeft { peer: visitor.key.public() });
    assert_eq!(drain(&mut client), [release_sent(N2), release_sent(N1), release_sent(N0), left]);
    assert_eq!(client.hosting(), None);
    // Moving to a district of other nodes does the same.
    let mut client = host();
    taken(&mut client, without(N0), T);
    granted_at(&mut client, N2, ground(), T);
    let elsewhere = bounds_between(N2, N1, 0);
    client.claim(elsewhere, 16, T + 100);
    let outputs = drain(&mut client);
    assert_eq!(outputs, [release_sent(N2), release_sent(N1), release_sent(N0), claim_sent(N1, elsewhere)]);
}

#[test]
fn a_claim_that_is_settling_settles_by_the_new_list() {
    // The node that is first and then off the list has been asked and has not answered.
    let settling = || {
        let mut client = client_at(world_of_three(), &[N0, N1]);
        client.claim(ground(), 16, T);
        grant(&mut client, N1, ground());
        drain(&mut client);
        // The client is not signed in to the new one yet, which has ten seconds from now to come.
        assert_eq!(taken(&mut client, without(N0), T + 4_000), []);
        assert_eq!(client.next_deadline_ms(), Some(T + 4_000 + CLAIM_AWAY_MS));
        client
    };
    // Its refusal means nothing any more.
    let mut client = settling();
    assert_eq!(refused_at(&mut client, N0, ClaimRefusal::Taken, T + 4_100), []);
    sign_in_with(&mut client, N2, QUIET, T + 5_000);
    assert!(drain(&mut client).contains(&claim_sent(N2, ground())));
    assert_eq!(granted_at(&mut client, N2, ground(), T + 5_100), [live(ground())]);
    assert_eq!(client.hosting(), hosting(ground(), true));

    // One by a node of the present two ends the claim, also where it is held already.
    let mut client = settling();
    assert_eq!(granted_at(&mut client, N0, ground(), T + 4_100), []);
    assert_eq!(client.hosting(), hosting(ground(), false), "the new one may still be had");
    sign_in_with(&mut client, N2, QUIET, T + 5_000);
    drain(&mut client);
    let outputs = refused_at(&mut client, N2, ClaimRefusal::Taken, T + 5_100);
    assert_eq!(outputs, [release_sent(N1), release_sent(N0), refused(ground(), ClaimRefusal::Taken)]);

    // Without the new one it is live after those ten seconds.
    let mut client = settling();
    assert_eq!(ticked(&mut client, T + 4_000 + CLAIM_AWAY_MS), [live(ground())]);
}

#[test]
fn a_claim_every_node_said_was_not_its_own_can_be_made_again_with_another_list() {
    let mut client = client_at(world_of_three(), &[N0, N1, N2]);
    client.claim(ground(), 16, T);
    refused_at(&mut client, N1, ClaimRefusal::NotOwner, T);
    let outputs = refused_at(&mut client, N0, ClaimRefusal::NotOwner, T);
    assert_eq!(outputs, [refused(ground(), ClaimRefusal::NotOwner)]);
    assert_eq!(taken(&mut client, without(N0), T + 100), [], "the client does not do so by itself");
    client.claim(ground(), 16, T + 200);
    assert_eq!(drain(&mut client), [claim_sent(N2, ground())]);
}

#[test]
fn when_somebody_else_has_the_ground_at_the_new_first_node_the_block_goes_after_thirty_seconds_everywhere() {
    let mut client = client_at(without(N0), &[N0, N1, N2]);
    client.claim(ground(), 16, T);
    grant(&mut client, N2, ground());
    grant(&mut client, N1, ground());
    drain(&mut client);
    assert_eq!(taken(&mut client, world_of_three(), T), [claim_sent(N0, ground())]);
    let mut now = T;
    while now < T + CLAIM_CONTESTED_MS {
        assert_eq!(refused_at(&mut client, N0, ClaimRefusal::Taken, now), []);
        now += CLAIM_RETRY_MS;
        assert_eq!(ticked(&mut client, now), [claim_sent(N0, ground())]);
    }
    let outputs = refused_at(&mut client, N0, ClaimRefusal::Taken, now);
    assert_eq!(outputs, [release_sent(N1), release_sent(N2), refused(ground(), ClaimRefusal::Taken)]);
}

#[test]
fn what_a_node_refused_as_the_second_does_not_count_against_the_block_when_it_becomes_the_first() {
    let mut client = client_at(world_of_three(), &[N0, N1, N2]);
    client.claim(ground(), 16, T);
    client.tick(T + CLAIM_UNANSWERED_MS);
    assert!(granted_at(&mut client, N0, ground(), T + CLAIM_UNANSWERED_MS).contains(&live(ground())));
    // The second has refused it for a minute.
    for round in 1..=12 {
        refused_at(&mut client, N1, ClaimRefusal::Taken, T + round * 5_000);
        ticked(&mut client, T + (round + 1) * 5_000);
    }
    refused_at(&mut client, N1, ClaimRefusal::Taken, T + 65_000);
    let outputs = taken(&mut client, without(N0), T + 66_000);
    assert_eq!(outputs, [claim_sent(N2, ground()), claim_sent(N1, ground())]);
    assert_eq!(refused_at(&mut client, N1, ClaimRefusal::Taken, T + 66_100), []);
    assert!(client.hosting().is_some_and(|hosting| hosting.live));
}

// ---------------------------------------------------------------------------------------------
// The connection to a node that is off the list
// ---------------------------------------------------------------------------------------------

#[test]
fn a_node_that_is_off_the_list_is_gone_after_five_minutes_if_nothing_needs_it() {
    let mut client = client_at(world_of_three(), &[N0, N1, N2]);
    let peer = device(3);
    for slot in [N0, N1] {
        introduce(&mut client, slot, &peer, false, false, T);
    }
    join(&mut client, &peer, T);
    drain(&mut client);
    assert_eq!(taken(&mut client, without(N0), T), []);
    assert_eq!(client.next_deadline_ms(), Some(T + WORLD_GRACE_MS));
    assert_eq!(ticked(&mut client, T + WORLD_GRACE_MS), removed(N0), "and the peer stays");
    assert_eq!(client.next_deadline_ms(), None);
}

#[test]
fn an_empty_list_and_the_same_one_in_another_order_take_nobody_off_it() {
    let mut client = host();
    let mut again = world_of_three();
    again.reverse();
    again.push(challenge(N1).0);
    for world in [again, vec![]] {
        client.set_world(World::plain(world));
        ticked(&mut client, T);
        assert_eq!(client.next_deadline_ms(), None);
        assert_eq!(ticked(&mut client, T + 60 * MINUTE), []);
        assert_eq!(client.hosting(), hosting(ground(), true));
    }
}

/// Two clients introduced by the nodes on slots 0 and 1. The first sends the request for a relay.
fn pair() -> (Client, Client) {
    let mut numbers = [1, 2];
    numbers.sort_by_key(|n| device(*n).key.public());
    let [mut a, mut b] = numbers.map(client);
    for (client, other) in [(&mut a, &device(numbers[1])), (&mut b, &device(numbers[0]))] {
        client.set_world(World::plain(world()));
        for slot in [N0, N1] {
            sign_in_with(client, slot, QUIET, T);
            introduce(client, slot, other, true, true, T);
        }
        drain(client);
    }
    (a, b)
}

/// Carries signals both ways until neither has any left.
fn carry(a: &mut Client, b: &mut Client, now: u64) {
    loop {
        let (from_a, from_b) = (sent_signals(&drain(a)), sent_signals(&drain(b)));
        if from_a.is_empty() && from_b.is_empty() {
            return;
        }
        for (slot, _, signal) in from_a {
            deliver_signal(b, slot, &a.identity, signal, now);
        }
        for (slot, _, signal) in from_b {
            deliver_signal(a, slot, &b.identity, signal, now);
        }
    }
}

#[test]
fn a_relay_that_is_open_over_a_node_that_is_off_the_list_goes_on_for_up_to_fifteen_minutes() {
    let open = || {
        let (mut a, mut b) = pair();
        assert!(a.start_relay(b.key(), N0, T) && b.start_relay(a.key(), N0, T));
        carry(&mut a, &mut b, T);
        assert_eq!(a.poll_relay(), Some(RelayEvent::Opened(b.key())));
        join(&mut a, &b.identity, T);
        taken(&mut a, vec![challenge(N1).0], T + MINUTE);
        (a, b)
    };
    let off = T + MINUTE;
    let (mut a, b) = open();
    assert_eq!(a.next_deadline_ms(), Some(off + WORLD_LEAVING_MS));
    assert_eq!(ticked(&mut a, off + WORLD_GRACE_MS), []);
    assert!(a.send_relay_at(b.key(), mv_proto::RelayClass::Control, b"hello", off + WORLD_GRACE_MS));
    drain(&mut a);
    let outputs = ticked(&mut a, off + WORLD_LEAVING_MS);
    assert!(outputs.starts_with(&removed(N0)), "{outputs:?}");
    assert_eq!(a.poll_relay(), Some(RelayEvent::Closed(b.key())));
    // The link is opened again at once, since the other node still introduces the two.
    a.link_closed(b.key(), off + WORLD_LEAVING_MS);
    assert!(drain(&mut a).iter().any(|output| matches!(output, ClientOutput::OpenLink { .. })));

    // One that closes before lets the node go.
    let (mut a, b) = open();
    ticked(&mut a, off + 10 * MINUTE);
    a.close_relay(b.key());
    drain(&mut a);
    assert!(a.next_deadline_ms().is_some_and(|at_ms| at_ms <= off + 10 * MINUTE));
    assert_eq!(ticked(&mut a, off + 10 * MINUTE), removed(N0));
}

#[test]
fn a_peers_request_at_a_node_that_is_off_the_list_makes_it_a_route_until_the_request_runs_out() {
    let (mut a, mut b) = pair();
    let all = a.relay_routes(b.key());
    b.set_world(World::plain(vec![challenge(N1).0]));
    assert!(a.start_relay(b.key(), N0, T));
    carry(&mut a, &mut b, T);
    assert_eq!(b.requested_relay(a.key()), Some(N0));
    assert_eq!(b.relay_routes(a.key()), all);
    b.tick(T + 5_000);
    assert_eq!(b.relay_routes(a.key()), [N1]);
}

#[test]
fn no_relay_is_begun_at_a_node_that_is_off_the_list_unless_the_peer_begins_one() {
    let (mut a, mut b) = pair();
    let all = a.relay_routes(b.key());
    assert_eq!(all.len(), 2);
    b.set_world(World::plain(vec![challenge(N1).0]));
    assert_eq!(b.relay_routes(a.key()), [N1]);
    // The other end has the old list, and its request comes by way of the node that this one is leaving.
    assert!(a.start_relay(b.key(), N0, T));
    assert!(b.start_relay(a.key(), N1, T));
    carry(&mut a, &mut b, T);
    assert_eq!(b.poll_relay(), Some(RelayEvent::Opened(a.key())));
    assert_eq!(b.relay_node(a.key()), Some(N0));
    // Back on the list it is like any other.
    b.set_world(World::plain(world()));
    assert_eq!(b.relay_routes(a.key()), all);
}

// ---------------------------------------------------------------------------------------------
// Other people's blocks
// ---------------------------------------------------------------------------------------------

/// A client standing in the block of `host`, which these nodes list, signed in to all three.
fn visitor(host: &DeviceIdentity, listed_by: &[NodeSlot]) -> Client {
    let mut client = client_at(world_of_three(), &[N0, N1, N2]);
    client.set_pose(standing_by(ground(), 5.0), T);
    for slot in listed_by {
        list_blocks(&mut client, *slot, vec![block(host, ground())], vec![]);
    }
    client
}

#[test]
fn a_block_and_a_visit_both_nodes_have_go_on_by_the_new_list_without_a_word() {
    let host = device(2);
    let mut client = visitor(&host, &[N0, N1]);
    admit(&mut client, N0, &host, T);
    admit(&mut client, N1, &host, T);
    drain(&mut client);
    // The visit is left at the node that is off the list. The new one is asked when the host has
    // claimed there.
    assert_eq!(taken(&mut client, without(N0), T + MINUTE), [leave_sent(N0, &host)]);
    list_blocks_at(&mut client, N2, vec![block(&host, ground())], vec![], T + 2 * MINUTE);
    assert_eq!(about_visits(&mut client), [visit_sent(N2, &host)]);
    admit(&mut client, N2, &host, T + 2 * MINUTE);
    // The host gives the block up where it is no longer to be.
    list_blocks_at(&mut client, N0, vec![], vec![host.key.public()], T + 5 * MINUTE);
    client.node_received(N0, NodeToClient::VisitEnded { host: host.key.public() }, T + 5 * MINUTE);
    assert_eq!(drain(&mut client), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Visiting));
}

#[test]
fn a_visit_only_the_old_node_has_granted_goes_on_until_another_grants_it() {
    let host = device(2);
    let mut client = visitor(&host, &[N0, N1]);
    admit(&mut client, N0, &host, T);
    turn_away(&mut client, N1, &host, VisitRefusal::Full, T);
    drain(&mut client);
    assert_eq!(taken(&mut client, without(N0), T + 100), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Visiting));
    // The other is asked again as ever, and its refusals are not told.
    assert_eq!(ticked(&mut client, T + 5_000), [visit_sent(N1, &host)]);
    turn_away(&mut client, N1, &host, VisitRefusal::Full, T + 5_100);
    assert_eq!(drain(&mut client), []);
    assert_eq!(ticked(&mut client, T + 10_100), [visit_sent(N1, &host)]);
    admit(&mut client, N1, &host, T + 10_200);
    assert_eq!(drain(&mut client), [leave_sent(N0, &host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Visiting));
}

#[test]
fn a_visit_held_only_at_a_node_that_is_off_the_list_ends_with_the_block_or_the_node() {
    let host = device(2);
    let held_by_the_old = || {
        let mut client = visitor(&host, &[N0, N1]);
        admit(&mut client, N0, &host, T);
        turn_away(&mut client, N1, &host, VisitRefusal::Full, T);
        taken(&mut client, without(N0), T + 100);
        drain(&mut client);
        client
    };
    // No node that counts lists the block any more.
    let mut client = held_by_the_old();
    list_blocks_at(&mut client, N1, vec![], vec![host.key.public()], T + 200);
    assert_eq!(drain(&mut client), [block_gone(&host), leave_sent(N0, &host), visit_over(&host)]);

    // The connection ends.
    let mut client = held_by_the_old();
    client.node_disconnected(N0, T + 200);
    assert_eq!(drain(&mut client), [lost(N0, NodeLostReason::Disconnected), visit_over(&host)]);

    // The avatar walks away.
    let mut client = held_by_the_old();
    client.set_pose(standing_by(ground(), -30.0), T + 200);
    assert_eq!(about_visits(&mut client), [leave_sent(N0, &host), visit_over(&host)]);
}

#[test]
fn a_visit_the_old_node_has_yet_to_answer_is_asked_of_the_others_alone() {
    let host = device(2);
    let mut client = visitor(&host, &[N0]);
    drain(&mut client);
    list_blocks(&mut client, N1, vec![block(&host, ground())], vec![]);
    assert_eq!(about_visits(&mut client), [visit_sent(N1, &host)]);
    assert_eq!(taken(&mut client, without(N0), T + 100), [leave_sent(N0, &host)]);
    admit(&mut client, N0, &host, T + 200);
    assert_eq!(drain(&mut client), [], "left before it was granted");
    admit(&mut client, N1, &host, T + 200);
    assert_eq!(drain(&mut client), [visit_started(&host)]);
}

#[test]
fn a_block_only_a_node_that_is_off_the_list_tells_of_is_gone_and_back_with_the_list() {
    let host = device(2);
    let mut client = visitor(&host, &[N0]);
    admit(&mut client, N0, &host, T);
    drain(&mut client);
    let outputs = taken(&mut client, without(N0), T + 100);
    assert_eq!(outputs, [block_gone(&host), leave_sent(N0, &host), visit_over(&host)]);
    let outputs = taken(&mut client, world_of_three(), T + 10_000);
    assert_eq!(outputs, [seen(block(&host, ground())), visit_sent(N0, &host)]);
}
