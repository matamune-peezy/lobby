//! The claim of the client's own block at the two nodes of its district, and its visitors at both.
//!
//! In these tests the node on slot 0 is the first of the district and the node on slot 1 the second.
use super::*;

const SUSPENDED: ClientOutput = ClientOutput::Event(ClientEvent::BlockSuspended);

fn ground() -> BlockBounds {
    bounds_owned_by(N0, 0)
}

/// The same block, grown.
fn wider() -> BlockBounds {
    BlockBounds { size: [30, 10], ..ground() }
}

/// What the client did about its block, leaving out everything else.
fn about_block(client: &mut Client) -> Vec<ClientOutput> {
    let wanted = |output: &ClientOutput| {
        matches!(
            output,
            ClientOutput::SendNode { message: ClientToNode::Claim { .. } | ClientToNode::Release, .. }
                | ClientOutput::Event(
                    ClientEvent::BlockLive { .. } | ClientEvent::BlockRefused { .. } | ClientEvent::BlockSuspended
                )
        )
    };
    drain(client).into_iter().filter(wanted).collect()
}

fn granted_at(client: &mut Client, slot: NodeSlot, bounds: BlockBounds, now: u64) -> Vec<ClientOutput> {
    client.node_received(slot, NodeToClient::Claimed { bounds }, now);
    about_block(client)
}

fn refused_at(client: &mut Client, slot: NodeSlot, bounds: BlockBounds, now: u64) -> Vec<ClientOutput> {
    refused_for(client, slot, bounds, ClaimRefusal::Taken, now)
}

fn refused_for(
    client: &mut Client,
    slot: NodeSlot,
    bounds: BlockBounds,
    reason: ClaimRefusal,
    now: u64,
) -> Vec<ClientOutput> {
    client.node_received(slot, NodeToClient::ClaimRefused { bounds, reason }, now);
    about_block(client)
}

fn ticked(client: &mut Client, now: u64) -> Vec<ClientOutput> {
    client.tick(now);
    about_block(client)
}

fn signed_in(client: &mut Client, slot: NodeSlot, now: u64) -> Vec<ClientOutput> {
    sign_in(client, slot, now);
    about_block(client)
}

fn cut(client: &mut Client, slot: NodeSlot, now: u64) -> Vec<ClientOutput> {
    client.node_disconnected(slot, now);
    about_block(client)
}

/// A client in the world of two nodes, signed in to these.
fn host_at(slots: &[NodeSlot]) -> Client {
    let mut client = client(1);
    client.set_world(World::plain(world()));
    for slot in slots {
        sign_in(&mut client, *slot, T);
    }
    drain(&mut client);
    client
}

/// A client whose block is live and held by both nodes.
fn held_by_both() -> Client {
    let mut client = host_at(&[N0, N1]);
    client.claim(ground(), 16, T);
    grant(&mut client, N1, ground());
    grant(&mut client, N0, ground());
    assert_eq!(about_block(&mut client), [claim_sent(N1, ground()), claim_sent(N0, ground()), live(ground())]);
    client
}

/// What [`Client::hosting`] says in a world of two nodes: that both hold the live block, or that it is not
/// live.
pub(super) fn hosting(bounds: BlockBounds, live: bool) -> Option<Hosting> {
    Some(Hosting { bounds, max_visitors: 16, live, first: live, second: Some(live) })
}

/// What it says of a live block that the first node alone holds.
pub(super) fn by_the_first(bounds: BlockBounds) -> Option<Hosting> {
    Some(Hosting { bounds, max_visitors: 16, live: true, first: true, second: Some(false) })
}

/// What it says of one that the second alone holds.
fn by_the_second(bounds: BlockBounds) -> Option<Hosting> {
    Some(Hosting { bounds, max_visitors: 16, live: true, first: false, second: Some(true) })
}

// ---------------------------------------------------------------------------------------------
// Until it is live
// ---------------------------------------------------------------------------------------------

#[test]
fn the_second_node_is_asked_first_and_the_block_is_live_once_the_first_has_granted_it_too() {
    let mut client = host_at(&[N0, N1]);
    client.claim(ground(), 16, T);
    assert_eq!(about_block(&mut client), [claim_sent(N1, ground())]);
    assert_eq!(granted_at(&mut client, N1, ground(), T + 10), [claim_sent(N0, ground())]);
    assert_eq!(client.hosting(), hosting(ground(), false), "one node of two is not enough while the other can be had");
    assert_eq!(granted_at(&mut client, N0, ground(), T + 20), [live(ground())]);
    assert_eq!(client.hosting(), hosting(ground(), true));
    assert_eq!(client.next_deadline_ms(), None, "nothing is left to do");
}

#[test]
fn a_refusal_by_either_node_before_the_block_is_live_ends_the_claim_at_both() {
    let refusals = [ClaimRefusal::Taken, ClaimRefusal::IdentityHosting, ClaimRefusal::OutOfBounds];
    for reason in refusals {
        // The first is not even asked, so nobody who is signed in there is shown the block.
        let mut client = host_at(&[N0, N1]);
        client.claim(ground(), 16, T);
        drain(&mut client);
        assert_eq!(refused_for(&mut client, N1, ground(), reason, T), [refused(ground(), reason)]);
        assert_eq!((client.hosting(), client.next_deadline_ms()), (None, None));

        let mut client = host_at(&[N0, N1]);
        client.claim(ground(), 16, T);
        grant(&mut client, N1, ground());
        drain(&mut client);
        let outputs = refused_for(&mut client, N0, ground(), reason, T);
        assert_eq!(outputs, [release_sent(N1), refused(ground(), reason)]);
        assert_eq!((client.hosting(), client.next_deadline_ms()), (None, None));
    }
}

#[test]
fn with_the_first_node_down_the_block_is_live_at_the_second_after_ten_seconds() {
    let mut client = host_at(&[N1]);
    client.claim(ground(), 16, T);
    assert_eq!(about_block(&mut client), [claim_sent(N1, ground())]);
    assert_eq!(granted_at(&mut client, N1, ground(), T + 10), []);
    assert_eq!(client.next_deadline_ms(), Some(T + CLAIM_AWAY_MS));
    assert_eq!(ticked(&mut client, T + CLAIM_AWAY_MS - 1), []);
    assert_eq!(ticked(&mut client, T + CLAIM_AWAY_MS), [live(ground())]);
    assert_eq!(client.hosting(), by_the_second(ground()));
    assert_eq!(client.next_deadline_ms(), None);

    // The first is asked as soon as it is back, and the application hears nothing of it.
    assert_eq!(signed_in(&mut client, N0, T + 60_000), [claim_sent(N0, ground())]);
    assert_eq!(granted_at(&mut client, N0, ground(), T + 60_010), []);
    assert_eq!(client.hosting(), hosting(ground(), true));
}

#[test]
fn with_the_second_node_down_the_first_is_asked_after_ten_seconds() {
    let mut client = host_at(&[N0]);
    client.claim(ground(), 16, T);
    assert_eq!(about_block(&mut client), []);
    assert_eq!(client.next_deadline_ms(), Some(T + CLAIM_AWAY_MS));
    assert_eq!(ticked(&mut client, T + CLAIM_AWAY_MS), [claim_sent(N0, ground())]);
    assert_eq!(granted_at(&mut client, N0, ground(), T + 10_010), [live(ground())]);
    assert_eq!(client.hosting(), by_the_first(ground()));
    assert_eq!(signed_in(&mut client, N1, T + 60_000), [claim_sent(N1, ground())]);
    assert_eq!(granted_at(&mut client, N1, ground(), T + 60_010), []);
    assert_eq!(client.hosting(), hosting(ground(), true));
}

#[test]
fn a_node_counts_as_away_only_from_when_the_client_was_signed_in_to_any() {
    // A minute without a network says nothing about either node.
    let mut client = host_at(&[]);
    client.claim(ground(), 16, T);
    assert_eq!((about_block(&mut client), client.next_deadline_ms()), (vec![], None));
    assert_eq!(signed_in(&mut client, N0, T + 60_000), []);
    assert_eq!(client.next_deadline_ms(), Some(T + 70_000));
    assert_eq!(ticked(&mut client, T + 69_999), []);
    // The second comes just in time.
    assert_eq!(signed_in(&mut client, N1, T + 69_999), [claim_sent(N1, ground())]);

    // A node that does not arbitrate the district shows that there is a network too.
    let mut client = client_in(world_of_three());
    let b = bounds_between(N0, N1, 0);
    client.claim(b, 16, T);
    assert_eq!(signed_in(&mut client, N2, T + 60_000), []);
    assert_eq!(client.next_deadline_ms(), Some(T + 70_000));
    assert_eq!(ticked(&mut client, T + 70_000), []);
    assert_eq!(client.next_deadline_ms(), None, "there is nothing to do but wait for one of the two");
    // Both have been away for long enough, so one of them will do.
    assert_eq!(signed_in(&mut client, N1, T + 90_000), [claim_sent(N1, b)]);
    assert_eq!(granted_at(&mut client, N1, b, T + 90_010), [live(b)]);
}

#[test]
fn the_ten_seconds_begin_afresh_when_the_client_has_been_signed_in_to_no_node_at_all() {
    let mut client = host_at(&[N0]);
    client.claim(ground(), 16, T);
    assert_eq!(cut(&mut client, N0, T + 1_000), []);
    assert_eq!(client.next_deadline_ms(), None);
    // Its network was gone for a minute, and the second node takes a moment longer than the first.
    assert_eq!(signed_in(&mut client, N0, T + 60_000), []);
    assert_eq!(client.next_deadline_ms(), Some(T + 60_000 + CLAIM_AWAY_MS));
    assert_eq!(signed_in(&mut client, N1, T + 60_500), [claim_sent(N1, ground())]);
    assert_eq!(refused_at(&mut client, N1, ground(), T + 60_600), [refused(ground(), ClaimRefusal::Taken)]);

    // While it is signed in to one of them they go on counting, whatever the other does.
    let mut client = host_at(&[N0]);
    client.claim(ground(), 16, T);
    signed_in(&mut client, N2, T + 1_000);
    assert_eq!(cut(&mut client, N0, T + 2_000), []);
    assert_eq!(signed_in(&mut client, N0, T + 3_000), []);
    assert_eq!(client.next_deadline_ms(), Some(T + CLAIM_AWAY_MS));
}

#[test]
fn a_clock_that_is_set_back_puts_off_nothing_that_is_due_about_the_claim() {
    // Everything happens an hour ahead, and then the clock is put right.
    const AHEAD: u64 = T + 3_600_000;
    let put_right = |client: &mut Client| {
        assert_eq!(ticked(client, T), []);
        client.next_deadline_ms().expect("something is due") - T
    };
    // A node is away.
    let mut client = host_at(&[N0]);
    client.claim(ground(), 16, AHEAD);
    assert_eq!(put_right(&mut client), CLAIM_AWAY_MS);
    assert_eq!(ticked(&mut client, T + CLAIM_AWAY_MS), [claim_sent(N0, ground())]);

    // A node does not answer.
    let mut client = host_at(&[N0, N1]);
    client.claim(ground(), 16, AHEAD);
    drain(&mut client);
    assert_eq!(put_right(&mut client), CLAIM_UNANSWERED_MS);
    assert_eq!(ticked(&mut client, T + CLAIM_UNANSWERED_MS), [claim_sent(N0, ground())]);

    // A node refuses a live block, and is asked again.
    let waits = [(ClaimRefusal::Taken, CLAIM_RETRY_MS), (ClaimRefusal::NotOwner, CLAIM_NOT_OWNER_RETRY_MS)];
    for (reason, wait_ms) in waits {
        let mut client = held_by_both();
        cut(&mut client, N0, AHEAD);
        signed_in(&mut client, N0, AHEAD);
        assert_eq!(refused_for(&mut client, N0, ground(), reason, AHEAD), []);
        // The wait that was worked out before is an hour too long, and the caller is told so at any call.
        client.claim(ground(), 16, T);
        assert_eq!(about_block(&mut client), []);
        assert!(client.next_deadline_ms().is_some_and(|at_ms| at_ms <= T + wait_ms));
        assert_eq!(put_right(&mut client), wait_ms);
        assert_eq!(ticked(&mut client, T + wait_ms), [claim_sent(N0, ground())]);
        if reason == ClaimRefusal::NotOwner {
            continue;
        }
        // The thirty seconds after which the block goes count from when the clock was put right.
        for round in 1..6 {
            assert_eq!(refused_at(&mut client, N0, ground(), T + round * CLAIM_RETRY_MS), []);
            assert_eq!(ticked(&mut client, T + (round + 1) * CLAIM_RETRY_MS), [claim_sent(N0, ground())]);
        }
        let outputs = refused_at(&mut client, N0, ground(), T + CLAIM_CONTESTED_MS);
        assert_eq!(outputs, [release_sent(N1), refused(ground(), reason)]);
    }
}

fn client_in(world: Vec<NodeId>) -> Client {
    let mut client = client(1);
    client.set_world(World::plain(world));
    client
}

#[test]
fn a_node_that_leaves_the_claim_unanswered_is_passed_over_after_five_seconds() {
    let mut client = host_at(&[N0, N1]);
    client.claim(ground(), 16, T);
    drain(&mut client);
    assert_eq!(client.next_deadline_ms(), Some(T + CLAIM_UNANSWERED_MS));
    assert_eq!(ticked(&mut client, T + CLAIM_UNANSWERED_MS), [claim_sent(N0, ground())]);
    assert_eq!(granted_at(&mut client, N0, ground(), T + 5_010), [live(ground())]);
    assert_eq!(client.next_deadline_ms(), None, "what it was asked stands, and is not asked again");

    // Its answer comes after all. A refusal is too late to end the block.
    assert_eq!(refused_at(&mut client, N1, ground(), T + 8_000), []);
    assert_eq!(client.hosting(), by_the_first(ground()));
    assert_eq!(client.next_deadline_ms(), Some(T + 8_000 + CLAIM_RETRY_MS));

    // The other way round: the second has granted it, and the first does not answer.
    let mut client = host_at(&[N0, N1]);
    client.claim(ground(), 16, T);
    grant(&mut client, N1, ground());
    drain(&mut client);
    assert_eq!(ticked(&mut client, T + CLAIM_UNANSWERED_MS), [live(ground())]);
    assert_eq!(client.hosting(), by_the_second(ground()));
    assert_eq!(granted_at(&mut client, N0, ground(), T + 8_000), []);
    assert_eq!(client.hosting(), hosting(ground(), true));
}

#[test]
fn a_claim_neither_node_answers_waits_and_is_live_with_the_first_answer() {
    let mut client = host_at(&[N0, N1]);
    client.claim(ground(), 16, T);
    assert_eq!(ticked(&mut client, T + 5_000), [claim_sent(N1, ground()), claim_sent(N0, ground())]);
    assert_eq!(client.next_deadline_ms(), Some(T + 10_000));
    assert_eq!(ticked(&mut client, T + 10_000), []);
    assert_eq!(client.next_deadline_ms(), None);
    assert_eq!(granted_at(&mut client, N1, ground(), T + 12_000), [live(ground())]);
}

// ---------------------------------------------------------------------------------------------
// While it is live
// ---------------------------------------------------------------------------------------------

#[test]
fn losing_one_of_the_two_nodes_is_no_news_and_it_is_claimed_at_again_when_it_is_back() {
    for slot in [N0, N1] {
        let mut client = held_by_both();
        assert_eq!(cut(&mut client, slot, T + 100), []);
        assert_eq!(client.hosting(), if slot == N1 { by_the_first(ground()) } else { by_the_second(ground()) });
        assert_eq!(client.next_deadline_ms(), None);
        assert_eq!(signed_in(&mut client, slot, T + 200), [claim_sent(slot, ground())]);
        assert_eq!(granted_at(&mut client, slot, ground(), T + 300), []);
        assert_eq!(client.hosting(), hosting(ground(), true));
    }
}

#[test]
fn losing_both_nodes_suspends_the_block_once_and_everything_begins_again() {
    let mut client = held_by_both();
    assert_eq!(cut(&mut client, N0, T + 100), []);
    assert_eq!(cut(&mut client, N1, T + 200), [SUSPENDED]);
    assert_eq!(client.hosting(), hosting(ground(), false));
    assert_eq!(client.next_deadline_ms(), None);

    // The first is back before the second, which somebody may have claimed at: it waits for it.
    assert_eq!(signed_in(&mut client, N0, T + 30_000), []);
    assert_eq!(signed_in(&mut client, N1, T + 31_000), [claim_sent(N1, ground())]);
    assert_eq!(granted_at(&mut client, N1, ground(), T + 31_100), [claim_sent(N0, ground())]);
    assert_eq!(granted_at(&mut client, N0, ground(), T + 31_200), [live(ground())]);

    // Gone again, and somebody else was quicker this time.
    cut(&mut client, N1, T + 40_000);
    assert_eq!(cut(&mut client, N0, T + 40_000), [SUSPENDED]);
    assert_eq!(signed_in(&mut client, N1, T + 41_000), [claim_sent(N1, ground())]);
    assert_eq!(refused_at(&mut client, N1, ground(), T + 41_100), [refused(ground(), ClaimRefusal::Taken)]);
    assert_eq!(client.hosting(), None);
}

#[test]
fn a_session_that_was_replaced_leaves_the_block_at_the_other_node() {
    // Somebody signs in with the same key elsewhere, at one node and then at the other.
    let mut client = held_by_both();
    client.node_received(N0, NodeToClient::Bye(ByeReason::Replaced), T + 100);
    assert_eq!(about_block(&mut client), []);
    assert_eq!(client.hosting(), by_the_second(ground()));
    client.node_received(N1, NodeToClient::Bye(ByeReason::Replaced), T + 200);
    assert_eq!(about_block(&mut client), [SUSPENDED]);
}

#[test]
fn when_the_first_node_is_back_with_somebody_elses_block_there_this_one_goes_after_thirty_seconds() {
    for reason in [ClaimRefusal::Taken, ClaimRefusal::IdentityHosting] {
        let mut client = held_by_both();
        cut(&mut client, N0, T + 100);
        assert_eq!(signed_in(&mut client, N0, T + 1_000), [claim_sent(N0, ground())]);
        let mut now = T + 1_000;
        assert_eq!(refused_for(&mut client, N0, ground(), reason, now), []);
        while now < T + 1_000 + CLAIM_CONTESTED_MS {
            assert_eq!(client.hosting(), by_the_second(ground()));
            assert_eq!(client.next_deadline_ms(), Some(now + CLAIM_RETRY_MS));
            assert_eq!(ticked(&mut client, now + CLAIM_RETRY_MS - 1), []);
            now += CLAIM_RETRY_MS;
            assert_eq!(ticked(&mut client, now), [claim_sent(N0, ground())]);
            assert_eq!(client.next_deadline_ms(), None, "asked, and not answered yet");
            if now < T + 1_000 + CLAIM_CONTESTED_MS {
                assert_eq!(refused_for(&mut client, N0, ground(), reason, now), []);
            }
        }
        let outputs = refused_for(&mut client, N0, ground(), reason, now);
        assert_eq!(outputs, [release_sent(N1), refused(ground(), reason)]);
        assert_eq!((client.hosting(), client.next_deadline_ms()), (None, None));
    }
}

#[test]
fn a_claim_the_first_node_grants_again_in_time_stays_and_the_thirty_seconds_begin_afresh() {
    let refused_until = |client: &mut Client, from: u64, to: u64| {
        let mut now = from;
        assert_eq!(refused_at(client, N0, ground(), now), []);
        while now < to {
            now += CLAIM_RETRY_MS;
            assert_eq!(ticked(client, now), [claim_sent(N0, ground())]);
            assert_eq!(refused_at(client, N0, ground(), now), []);
        }
    };
    let mut client = held_by_both();
    cut(&mut client, N0, T);
    signed_in(&mut client, N0, T);
    refused_until(&mut client, T, T + 25_000);
    // The other one left, so the ground is free.
    ticked(&mut client, T + 30_000);
    assert_eq!(granted_at(&mut client, N0, ground(), T + 30_000), []);
    assert_eq!(client.hosting(), hosting(ground(), true));

    // Refused again after the node was lost once more: what came before does not count.
    cut(&mut client, N0, T + 40_000);
    signed_in(&mut client, N0, T + 40_000);
    refused_until(&mut client, T + 40_000, T + 65_000);
    // Nor does what came before the session.
    cut(&mut client, N0, T + 66_000);
    signed_in(&mut client, N0, T + 66_000);
    refused_until(&mut client, T + 66_000, T + 91_000);
    assert_eq!(client.hosting(), by_the_second(ground()));
}

#[test]
fn what_the_second_node_refuses_never_ends_a_live_block() {
    let mut client = held_by_both();
    cut(&mut client, N1, T);
    assert_eq!(signed_in(&mut client, N1, T), [claim_sent(N1, ground())]);
    for round in 0..60 {
        let now = T + round * CLAIM_RETRY_MS;
        assert_eq!(refused_at(&mut client, N1, ground(), now), []);
        assert_eq!(ticked(&mut client, now + CLAIM_RETRY_MS), [claim_sent(N1, ground())]);
        assert_eq!(client.hosting(), by_the_first(ground()));
    }
    // With the first gone nothing holds it any more.
    assert_eq!(cut(&mut client, N0, T + 300_000), [SUSPENDED]);
}

// ---------------------------------------------------------------------------------------------
// Nodes that say the district is not theirs
// ---------------------------------------------------------------------------------------------

#[test]
fn a_node_that_does_not_arbitrate_the_district_by_its_own_list_is_passed_over_and_asked_again_every_thirty_seconds() {
    for (stranger, other) in [(N1, N0), (N0, N1)] {
        let mut client = host_at(&[N0, N1]);
        client.claim(ground(), 16, T);
        if stranger == N0 {
            grant(&mut client, N1, ground());
        }
        drain(&mut client);
        let outputs = refused_for(&mut client, stranger, ground(), ClaimRefusal::NotOwner, T + 10);
        if other == N0 {
            assert_eq!(outputs, [claim_sent(N0, ground())], "with no wait");
            assert_eq!(granted_at(&mut client, N0, ground(), T + 20), [live(ground())]);
        } else {
            assert_eq!(outputs, [live(ground())], "with no wait");
        }
        // It may take the client's list of nodes while it runs.
        for round in 1..=3 {
            let now = T + 10 + round * CLAIM_NOT_OWNER_RETRY_MS;
            assert_eq!(client.next_deadline_ms(), Some(now));
            assert_eq!(ticked(&mut client, now - 1), []);
            assert_eq!(ticked(&mut client, now), [claim_sent(stranger, ground())]);
            assert_eq!(client.next_deadline_ms(), None, "asked, and not answered yet");
            assert_eq!(refused_for(&mut client, stranger, ground(), ClaimRefusal::NotOwner, now), []);
        }

        // Or when it is started again, so it is asked as soon as it is back.
        cut(&mut client, stranger, T + 100_000);
        assert_eq!(signed_in(&mut client, stranger, T + 101_000), [claim_sent(stranger, ground())]);
        assert_eq!(refused_for(&mut client, stranger, ground(), ClaimRefusal::NotOwner, T + 101_000), []);
        assert_eq!(ticked(&mut client, T + 131_000), [claim_sent(stranger, ground())]);
        assert_eq!(granted_at(&mut client, stranger, ground(), T + 131_010), []);
        assert_eq!((client.hosting(), client.next_deadline_ms()), (hosting(ground(), true), None));
    }
}

#[test]
fn a_claim_is_refused_as_nobodys_once_every_node_has_said_so() {
    let mut client = host_at(&[N0, N1]);
    client.claim(ground(), 16, T);
    drain(&mut client);
    refused_for(&mut client, N1, ground(), ClaimRefusal::NotOwner, T);
    let outputs = refused_for(&mut client, N0, ground(), ClaimRefusal::NotOwner, T);
    assert_eq!(outputs, [refused(ground(), ClaimRefusal::NotOwner)]);
    assert_eq!(client.hosting(), None);

    // In a world of one node that one is every node.
    let mut client = host_client();
    client.claim(ground(), 16, T);
    drain(&mut client);
    let outputs = refused_for(&mut client, N0, ground(), ClaimRefusal::NotOwner, T);
    assert_eq!(outputs, [refused(ground(), ClaimRefusal::NotOwner)]);

    // While the other is away it may still say otherwise.
    let mut client = host_at(&[N1]);
    client.claim(ground(), 16, T);
    drain(&mut client);
    assert_eq!(refused_for(&mut client, N1, ground(), ClaimRefusal::NotOwner, T), []);
    assert_eq!(ticked(&mut client, T + CLAIM_AWAY_MS), []);
    assert_eq!(client.hosting(), hosting(ground(), false));
    // So may the one that has said so.
    assert_eq!(client.next_deadline_ms(), Some(T + CLAIM_NOT_OWNER_RETRY_MS));
    assert_eq!(ticked(&mut client, T + CLAIM_NOT_OWNER_RETRY_MS), [claim_sent(N1, ground())]);
    assert_eq!(refused_for(&mut client, N1, ground(), ClaimRefusal::NotOwner, T + 30_010), []);
    assert_eq!(signed_in(&mut client, N0, T + 50_000), [claim_sent(N0, ground())]);
    assert_eq!(granted_at(&mut client, N0, ground(), T + 50_010), [live(ground())]);
}

// ---------------------------------------------------------------------------------------------
// Changing the box
// ---------------------------------------------------------------------------------------------

#[test]
fn a_change_of_the_box_goes_to_the_second_node_and_then_to_the_first() {
    let mut client = held_by_both();
    client.claim(wider(), 16, T);
    assert_eq!(about_block(&mut client), [claim_sent(N1, wider())]);
    assert_eq!(granted_at(&mut client, N1, wider(), T), [claim_sent(N0, wider())]);
    assert_eq!(client.hosting(), hosting(wider(), false));
    assert_eq!(granted_at(&mut client, N0, wider(), T), [live(wider())]);
    assert_eq!(client.hosting(), hosting(wider(), true));
}

#[test]
fn a_change_that_either_node_refuses_leaves_the_block_as_it_was_at_both() {
    let mut client = held_by_both();
    client.claim(wider(), 16, T);
    drain(&mut client);
    assert_eq!(refused_at(&mut client, N1, wider(), T), [refused(wider(), ClaimRefusal::Taken)]);
    assert_eq!(client.hosting(), hosting(ground(), true));
    assert_eq!(client.next_deadline_ms(), None);

    // The second has granted the change when the first refuses it, so it is asked for the old one.
    client.claim(wider(), 16, T);
    grant(&mut client, N1, wider());
    drain(&mut client);
    let outputs = refused_at(&mut client, N0, wider(), T);
    assert_eq!(outputs, [refused(wider(), ClaimRefusal::Taken), claim_sent(N1, ground())]);
    assert_eq!(client.hosting(), by_the_first(ground()), "the second has yet to answer");
    assert_eq!(granted_at(&mut client, N1, ground(), T), []);
    assert_eq!(client.hosting(), hosting(ground(), true));
    assert_eq!(client.next_deadline_ms(), None);
    // So the block outlives the first.
    assert_eq!(cut(&mut client, N0, T + 1), []);
    assert_eq!(client.hosting(), by_the_second(ground()));
}

#[test]
fn a_node_that_was_away_during_a_change_is_asked_for_the_new_box_when_it_is_back() {
    let mut client = held_by_both();
    cut(&mut client, N0, T);
    client.claim(wider(), 16, T);
    assert_eq!(about_block(&mut client), [claim_sent(N1, wider())]);
    assert_eq!(granted_at(&mut client, N1, wider(), T), []);
    assert_eq!(ticked(&mut client, T + CLAIM_AWAY_MS), [live(wider())]);
    assert_eq!(client.hosting(), by_the_second(wider()));
    assert_eq!(signed_in(&mut client, N0, T + 20_000), [claim_sent(N0, wider())]);
}

#[test]
fn a_node_that_will_not_have_the_new_box_of_a_live_block_does_not_go_on_telling_of_the_old_one() {
    let mut client = held_by_both();
    let visitor = device(3);
    tell_of_visitor(&mut client, N1, &visitor, T);
    client.claim(wider(), 16, T);
    ticked(&mut client, T + CLAIM_UNANSWERED_MS);
    assert_eq!(granted_at(&mut client, N0, wider(), T + 5_010), [live(wider())]);

    client.node_received(N1, NodeToClient::ClaimRefused { bounds: wider(), reason: ClaimRefusal::Taken }, T + 6_000);
    let left = event(ClientEvent::VisitorLeft { peer: visitor.key.public() });
    assert_eq!(drain(&mut client), [release_sent(N1), left]);
    assert_eq!(ticked(&mut client, T + 11_000), [claim_sent(N1, wider())]);
}

#[test]
fn losing_the_last_node_that_held_the_block_during_a_change_suspends_it_and_the_change_is_what_is_wanted() {
    let mut client = held_by_both();
    client.claim(wider(), 16, T);
    grant(&mut client, N1, wider());
    drain(&mut client);
    assert_eq!(cut(&mut client, N1, T + 1), [], "the other still holds the block as it was");
    assert_eq!(cut(&mut client, N0, T + 2), [SUSPENDED]);
    assert_eq!(client.hosting(), hosting(wider(), false));
    assert_eq!(signed_in(&mut client, N1, T + 3), [claim_sent(N1, wider())]);
    let outputs = refused_at(&mut client, N1, wider(), T + 4);
    assert_eq!(outputs, [refused(wider(), ClaimRefusal::Taken)]);
    assert_eq!(client.hosting(), None);
}

/// A client that claimed one box and then another before the first had settled. Both nodes have granted
/// the first, and the second node has been asked for the other.
fn replaced_before_it_settled(client: &mut Client) {
    client.claim(ground(), 16, T);
    grant(client, N1, ground());
    client.claim(wider(), 16, T);
    grant(client, N0, ground());
    assert_eq!(about_block(client), [claim_sent(N1, ground()), claim_sent(N0, ground()), claim_sent(N1, wider())]);
}

#[test]
fn a_block_that_was_never_reported_live_is_reported_when_it_is_claimed_again() {
    let mut client = host_at(&[N0, N1]);
    replaced_before_it_settled(&mut client);
    assert_eq!(refused_at(&mut client, N1, wider(), T), [refused(wider(), ClaimRefusal::Taken)]);
    assert_eq!(client.hosting(), hosting(ground(), true), "the one before stands");
    client.claim(ground(), 16, T);
    assert_eq!(about_block(&mut client), [live(ground())]);
    client.claim(ground(), 16, T);
    assert_eq!(about_block(&mut client), [], "once is enough");
    cut(&mut client, N0, T + 100);
    assert_eq!(cut(&mut client, N1, T + 200), [SUSPENDED]);

    // It is reported only once a node holds it: here the one that is left holds the change.
    let mut client = host_at(&[N0, N1]);
    replaced_before_it_settled(&mut client);
    assert_eq!(granted_at(&mut client, N1, wider(), T), [claim_sent(N0, wider())]);
    let outputs = refused_at(&mut client, N0, wider(), T);
    assert_eq!(outputs, [refused(wider(), ClaimRefusal::Taken), claim_sent(N1, ground())]);
    assert_eq!(cut(&mut client, N0, T + 100), []);
    client.claim(ground(), 16, T + 200);
    assert_eq!(about_block(&mut client), []);
    assert_eq!(granted_at(&mut client, N1, ground(), T + 300), [live(ground())]);
}

#[test]
fn a_block_is_suspended_only_if_one_was_reported_live() {
    let mut client = host_at(&[N0, N1]);
    replaced_before_it_settled(&mut client);
    refused_at(&mut client, N1, wider(), T);
    cut(&mut client, N0, T + 100);
    assert_eq!(cut(&mut client, N1, T + 200), []);
    // It is claimed again all the same, and then it is reported.
    assert_eq!(signed_in(&mut client, N1, T + 300), [claim_sent(N1, ground())]);
    assert_eq!(granted_at(&mut client, N1, ground(), T + 400), []);
    assert_eq!(ticked(&mut client, T + 300 + CLAIM_AWAY_MS), [live(ground())]);
    assert_eq!(cut(&mut client, N1, T + 20_000), [SUSPENDED]);

    // The application knows of a block, if not of the box it has now.
    let mut client = held_by_both();
    let cap = |max_visitors| ClientToNode::Claim { bounds: ground(), max_visitors };
    client.claim(ground(), 5, T);
    grant(&mut client, N1, ground());
    client.claim(wider(), 16, T);
    grant(&mut client, N0, ground());
    let sent = [(N1, cap(5)), (N0, cap(5))].map(|(node, message)| ClientOutput::SendNode { node, message });
    assert_eq!(about_block(&mut client), [&sent[..], &[claim_sent(N1, wider())]].concat());
    refused_at(&mut client, N1, wider(), T);
    assert_eq!(client.hosting().map(|hosting| (hosting.max_visitors, hosting.live)), Some((5, true)));
    cut(&mut client, N0, T + 100);
    assert_eq!(cut(&mut client, N1, T + 200), [SUSPENDED]);
}

// ---------------------------------------------------------------------------------------------
// Visitors at both nodes
// ---------------------------------------------------------------------------------------------

#[test]
fn a_visitor_is_one_while_either_node_says_so_and_is_reported_once() {
    let visitor = device(3);
    let key = visitor.key.public();
    let joined = event(ClientEvent::VisitorJoined { peer: key });
    let left = event(ClientEvent::VisitorLeft { peer: key });

    let mut client = held_by_both();
    tell_of_visitor(&mut client, N1, &visitor, T);
    assert_eq!(drain(&mut client), [joined]);
    tell_of_visitor(&mut client, N0, &visitor, T);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.visitors(), [key]);

    // It leaves at one node, and at the other.
    tell_visitor_left(&mut client, N1, &visitor, T);
    assert_eq!(drain(&mut client), []);
    assert!(client.is_visitor(key));
    tell_visitor_left(&mut client, N0, &visitor, T);
    assert_eq!(drain(&mut client), std::slice::from_ref(&left));
    assert_eq!(client.visitors(), []);

    // A node goes that had told of it, and comes back and tells of it again.
    tell_of_visitor(&mut client, N0, &visitor, T);
    tell_of_visitor(&mut client, N1, &visitor, T);
    drain(&mut client);
    client.node_disconnected(N0, T);
    assert_eq!(drain(&mut client), [event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Disconnected })]);
    signed_in(&mut client, N0, T);
    grant(&mut client, N0, ground());
    tell_of_visitor(&mut client, N0, &visitor, T);
    assert_eq!(drain(&mut client), []);

    // A release ends it at both.
    client.release(T);
    assert_eq!(drain(&mut client), [release_sent(N1), release_sent(N0), left]);
}

#[test]
fn the_cap_on_visitors_is_for_each_node() {
    let mut client = host_at(&[N0, N1]);
    client.claim(ground(), 2, T);
    grant(&mut client, N1, ground());
    grant(&mut client, N0, ground());
    for (slot, visitor) in [(N0, 10), (N0, 11), (N1, 12), (N1, 13)] {
        tell_of_visitor(&mut client, slot, &device(visitor), T);
    }
    drain(&mut client);
    assert_eq!(client.visitors().len(), 4, "each node admitted two");

    // One more at one node breaks the protocol there. The other goes on.
    tell_of_visitor(&mut client, N1, &device(14), T);
    let outputs = drain(&mut client);
    assert!(outputs.contains(&ClientOutput::DisconnectNode { node: N1 }), "{outputs:?}");
    assert!(!outputs.contains(&SUSPENDED));
    assert_eq!(client.visitors().len(), 2);
}
