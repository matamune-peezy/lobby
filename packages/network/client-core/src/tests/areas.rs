//! A world with areas: which nodes the client wants, that it announces to each alike, and the rules of an
//! area's ground.
//!
//! The world here has four test nodes. Those on slots 2 and 3 are given the area "east", districts 2 to 5
//! along x and -2 to 3 along z, with rules of their own. Those on slots 0 and 1 arbitrate the open ground.
use std::collections::BTreeSet;

use mv_proto::{Area, District, GroundRules};

use super::*;

const N3: NodeSlot = NodeSlot(3);

/// The rules of "east": blocks keep 20 m from the avenues and 30 m from each other, and are at most 100 m long.
const EAST_RULES: GroundRules = GroundRules { margin: 20, gap: 30, max_side: 100 };

/// Session rules as a node gives them by default: the heartbeat is 1 600 ms, and a session ends after 10 s.
const DEFAULT: SessionParams =
    SessionParams { announce_min_interval_ms: 500, announce_max_interval_ms: 2_000, session_ttl_ms: 10_000 };

fn id(slot: NodeSlot) -> NodeId {
    challenge(slot).0
}

fn ids(slots: &[NodeSlot]) -> BTreeSet<NodeId> {
    slots.iter().map(|slot| id(*slot)).collect()
}

fn all_four() -> Vec<NodeId> {
    [N0, N1, N2, N3].map(id).to_vec()
}

fn east() -> Area {
    let (first, last) = (District { x: 2, z: -2 }, District { x: 5, z: 3 });
    Area { name: "east".into(), first, last, nodes: vec![id(N2), id(N3)], rules: EAST_RULES }
}

fn area_world() -> World {
    World::new(all_four(), vec![east()]).expect("the area keeps every rule")
}

/// Somebody standing still at `x`, `z`.
fn at(x: f32, z: f32) -> Pose {
    Pose { position: [x, 0.0, z], velocity: [0.0; 3], ..pose_at(x) }
}

/// The same, walking along x.
fn walking(x: f32, z: f32) -> Pose {
    Pose { velocity: [1.4, 0.0, 0.0], ..at(x, z) }
}

/// The middle of district (3, 0), in the middle of "east".
const MIDDLE_OF_EAST: (f32, f32) = (3.0 * 256.0 + 128.0, 128.0);
/// Just inside the west edge of "east", in district (2, 0): open ground is 20 m away.
const EAST_EDGE: (f32, f32) = (2.0 * 256.0 + 20.0, 128.0);
/// The middle of a district of open ground far west of "east".
const FAR_WEST: (f32, f32) = (-20.0 * 256.0 + 128.0, 128.0);

/// A client in `world` that stands at `place` and is signed in to all four nodes under `params`, with no
/// outputs pending.
fn client_in(world: World, place: (f32, f32), params: SessionParams) -> Client {
    let mut client = client(1);
    client.set_world(world);
    client.set_pose(at(place.0, place.1), T);
    for slot in [N0, N1, N2, N3] {
        sign_in_with(&mut client, slot, params, T);
    }
    drain(&mut client);
    client
}

fn slot_of(node: NodeId) -> NodeSlot {
    [N0, N1, N2, N3].into_iter().find(|slot| id(*slot) == node).expect("one of the four")
}

/// The slots announced to among these outputs, in order.
fn announced_to(outputs: &[ClientOutput]) -> Vec<NodeSlot> {
    announces(outputs).into_iter().map(|(slot, _)| slot).collect()
}

#[test]
fn in_a_world_with_no_areas_every_node_is_wanted_and_announced_to_as_always() {
    let mut client = client_in(World::plain(all_four()), FAR_WEST, DEFAULT);
    assert_eq!(client.wanted_nodes(), ids(&[N0, N1, N2, N3]));
    client.set_pose(at(MIDDLE_OF_EAST.0, MIDDLE_OF_EAST.1), T + 1);
    client.watch_skyline(32);
    assert_eq!(client.wanted_nodes(), ids(&[N0, N1, N2, N3]), "wherever it stands");
    drain(&mut client);

    // A pose that moves goes to every node at the least interval, and one that stands still at the heartbeat.
    client.set_pose(walking(MIDDLE_OF_EAST.0 + 1.0, MIDDLE_OF_EAST.1), T + 500);
    assert_eq!(announced_to(&drain(&mut client)), [N0, N1, N2, N3]);
    assert_eq!(client.next_deadline_ms().map(|at| at > T + 500), Some(true));
    client.tick(T + 500 + 1_600);
    assert_eq!(announced_to(&drain(&mut client)), [N0, N1, N2, N3]);
}

#[test]
fn with_no_list_every_connected_node_is_wanted_and_none_other() {
    let mut client = client(1);
    assert_eq!(client.wanted_nodes(), BTreeSet::new());
    sign_in(&mut client, N1, T);
    sign_in(&mut client, N3, T);
    assert_eq!(client.wanted_nodes(), ids(&[N1, N3]));
}

#[test]
fn in_the_middle_of_an_area_its_nodes_are_wanted_and_near_its_edge_those_on_both_sides() {
    let mut client = client(1);
    client.set_world(area_world());
    assert_eq!(client.wanted_nodes(), BTreeSet::new(), "before a pose nothing is near");

    client.set_pose(at(MIDDLE_OF_EAST.0, MIDDLE_OF_EAST.1), T);
    assert_eq!(client.wanted_nodes(), ids(&[N2, N3]));
    client.set_pose(at(FAR_WEST.0, FAR_WEST.1), T);
    assert_eq!(client.wanted_nodes(), ids(&[N0, N1]));
    client.set_pose(at(EAST_EDGE.0, EAST_EDGE.1), T);
    assert_eq!(client.wanted_nodes(), ids(&[N0, N1, N2, N3]));

    // PRESENCE_M reaches into the district next door, and no farther.
    let edge_x = 2.0 * 256.0;
    client.set_pose(at(edge_x - PRESENCE_M + 1.0, 128.0), T);
    assert_eq!(client.wanted_nodes(), ids(&[N0, N1, N2, N3]));
    client.set_pose(at(edge_x - PRESENCE_M - 1.0, 128.0), T);
    assert_eq!(client.wanted_nodes(), ids(&[N0, N1]));

    // The previews it watches reach farther, but come by tiles and want no node.
    client.set_pose(at(MIDDLE_OF_EAST.0, MIDDLE_OF_EAST.1), T);
    client.watch_skyline(32);
    assert_eq!(client.wanted_nodes(), ids(&[N2, N3]));
}

#[test]
fn the_nodes_of_the_own_claim_are_wanted_wherever_the_avatar_is() {
    let mut client = client(1);
    client.set_world(area_world());
    client.set_pose(at(FAR_WEST.0, FAR_WEST.1), T);
    client.claim(bounds([3 * 256 + 20, 20], [10, 10]), 16, T);
    assert_eq!(drain(&mut client), [], "it waits for its nodes, and asks nothing of the others");
    assert_eq!(client.wanted_nodes(), ids(&[N0, N1, N2, N3]));

    client.set_pose(at(MIDDLE_OF_EAST.0, MIDDLE_OF_EAST.1), T);
    client.claim(bounds([-5 * 256 + 20, 20], [10, 10]), 16, T);
    assert_eq!(client.wanted_nodes(), ids(&[N0, N1, N2, N3]), "the open nodes, for the claim in the west");
    client.release(T);
    assert_eq!(client.wanted_nodes(), ids(&[N2, N3]));
}

#[test]
fn every_node_the_client_is_connected_to_hears_its_pose_at_the_same_rate() {
    let mut client = client_in(area_world(), MIDDLE_OF_EAST, DEFAULT);
    client.watch_skyline(32);
    assert_eq!(client.wanted_nodes(), ids(&[N2, N3]), "the open nodes are on their way out");
    drain(&mut client);

    // Walking in the middle of east for ten seconds, a pose every 100 ms.
    let mut times: BTreeMap<NodeSlot, Vec<u64>> = BTreeMap::new();
    for step in 1..=100u64 {
        let now = T + step * 100;
        client.set_pose(walking(MIDDLE_OF_EAST.0 + step as f32 * 0.14, MIDDLE_OF_EAST.1), now);
        client.tick(now);
        for slot in announced_to(&drain(&mut client)) {
            times.entry(slot).or_default().push(now - T);
        }
    }
    let every_500: Vec<u64> = (1..=20).map(|n| n * 500).collect();
    for slot in [N0, N1, N2, N3] {
        assert_eq!(times[&slot], every_500, "{slot:?} hears it at the least interval");
    }
}

#[test]
fn a_claim_in_an_area_goes_to_its_nodes_and_keeps_its_rules() {
    let world = area_world();
    let mut client = client_in(world.clone(), MIDDLE_OF_EAST, DEFAULT);

    // East keeps 20 m from the avenues: a box 12 m from them keeps the open rules and not east's.
    let near_the_avenue = bounds([3 * 256 + 12, 12], [10, 10]);
    client.claim(near_the_avenue, 16, T);
    let refused = ClientEvent::BlockRefused { bounds: near_the_avenue, reason: ClaimRefusal::OutOfBounds };
    assert_eq!(drain(&mut client), [event(refused)], "refused before anything is sent");
    // And its sides are 100 m at most.
    let long = bounds([3 * 256 + 20, 20], [120, 10]);
    client.claim(long, 16, T);
    assert_eq!(
        drain(&mut client),
        [event(ClientEvent::BlockRefused { bounds: long, reason: ClaimRefusal::OutOfBounds })]
    );
    assert_eq!(client.hosting(), None);

    let ground = bounds([3 * 256 + 20, 20], [10, 10]);
    let nodes = world.district_nodes(ground.district()).expect("east has nodes");
    assert_eq!(BTreeSet::from([nodes.first, nodes.second.expect("two")]), ids(&[N2, N3]));
    client.claim(ground, 16, T);
    let second = slot_of(nodes.second.expect("two"));
    assert_eq!(drain(&mut client), [claim_sent(second, ground)], "the second of east's nodes first");

    // The same long box is a block in open ground.
    client.release(T);
    drain(&mut client);
    let west = bounds([-5 * 256 + 20, 20], [120, 10]);
    client.claim(west, 16, T);
    let open = world.district_nodes(west.district()).expect("open nodes");
    assert_eq!(drain(&mut client), [claim_sent(slot_of(open.second.expect("two")), west)]);
}

#[test]
fn a_block_counts_by_the_rules_of_its_area_also_after_the_world_changes() {
    let world = area_world();
    let mut client = client_in(world.clone(), MIDDLE_OF_EAST, DEFAULT);
    let near_the_avenue = block(&device(7), bounds([3 * 256 + 12, 12], [10, 10]));
    let first = slot_of(world.district_nodes(near_the_avenue.bounds.district()).expect("east").first);
    list_blocks(&mut client, first, vec![near_the_avenue], vec![]);
    assert_eq!(drain(&mut client), [], "east's margin is 20 m");

    // Without the area it is open ground, whose margin is 12 m: the same listing counts. Its first node is
    // another now, which has listed it too.
    client.set_world(World::plain(all_four()));
    let plain_first = slot_of(district_nodes(near_the_avenue.bounds.district(), &all_four()).expect("four").first);
    list_blocks(&mut client, plain_first, vec![near_the_avenue], vec![]);
    assert_eq!(drain(&mut client), [seen(near_the_avenue)]);
    client.set_world(world);
    assert_eq!(drain(&mut client), [event(ClientEvent::BlockGone { host: near_the_avenue.host })]);
}

#[test]
fn the_second_node_of_an_area_is_overruled_by_its_gap() {
    let world = area_world();
    let mut client = client_in(world.clone(), MIDDLE_OF_EAST, DEFAULT);
    let a = block(&device(7), bounds([3 * 256 + 20, 20], [10, 10]));
    // 20 m from `a`: clear by the open rules' lane of 10 m, not by east's of 30 m.
    let b = block(&device(8), bounds([3 * 256 + 50, 20], [10, 10]));
    let nodes = world.district_nodes(a.bounds.district()).expect("east");
    let (first, second) = (slot_of(nodes.first), slot_of(nodes.second.expect("two")));
    list_blocks(&mut client, second, vec![b], vec![]);
    assert_eq!(drain(&mut client), [seen(b)]);
    list_blocks(&mut client, first, vec![a], vec![]);
    assert_eq!(drain(&mut client), [seen(a), event(ClientEvent::BlockGone { host: b.host })]);
}

#[test]
fn a_node_closed_because_it_is_no_longer_wanted_is_lost_like_any_other() {
    let world = area_world();
    let mut client = client_in(world.clone(), EAST_EDGE, DEFAULT);
    assert_eq!(client.wanted_nodes(), ids(&[N0, N1, N2, N3]));
    // A block on the open side of the edge, listed by both its nodes.
    let west = block(&device(7), bounds([256 + 200, 100], [10, 10]));
    for slot in [N0, N1] {
        list_blocks(&mut client, slot, vec![west], vec![]);
    }
    assert_eq!(drain(&mut client), [seen(west)]);

    client.set_pose(at(MIDDLE_OF_EAST.0, MIDDLE_OF_EAST.1), T + 100);
    assert_eq!(client.wanted_nodes(), ids(&[N2, N3]));
    drain(&mut client);
    // The caller closes the two that are not wanted, and says so.
    client.node_disconnected(N0, T + 30_100);
    assert_eq!(drain(&mut client), [event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Disconnected })]);
    client.node_disconnected(N1, T + 30_100);
    assert_eq!(
        drain(&mut client),
        [
            event(ClientEvent::NodeLost { node: N1, reason: NodeLostReason::Disconnected }),
            event(ClientEvent::BlockGone { host: west.host }),
        ]
    );
    // What was on its way from them is dropped, and nothing more is said to them.
    list_blocks(&mut client, N0, vec![west], vec![]);
    client.tick(T + 40_000);
    let outputs = drain(&mut client);
    assert!(
        outputs
            .iter()
            .all(|output| matches!(output, ClientOutput::SendNode { node, .. } if *node == N2 || *node == N3))
    );
    assert_eq!(client.wanted_nodes(), ids(&[N2, N3]));
}
