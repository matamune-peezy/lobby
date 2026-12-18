//! Previews from afar, by tiles over HTTP: which tiles the client asks which nodes for, when, how often, and
//! what of the answers counts.
//!
//! The world has four test nodes. Those on slots 2 and 3 are given the area "east", districts 2 to 5 along x and
//! -2 to 3 along z. Those on slots 0 and 1 arbitrate the open ground. The client stands on open ground west of
//! east, signed in to the open nodes, and watches previews 2 km around: east's districts fall in four tiles,
//! (0, -1), (0, 0), (1, -1) and (1, 0), each asked of the first nodes of its districts. Each of east's nodes is
//! the first of a district in three of them, and the node on slot 3 of every district in tile (1, -1).
use std::collections::BTreeSet;

use mv_proto::{Area, District, Facade, FacadeDelta, GroundRules, SkylineTile};

use super::*;

const N3: NodeSlot = NodeSlot(3);
const SOLID: [u8; 6] = [0, 128, 255, 63, 0, 255];
/// Where the client stands: district (-3, 0), 1 112 m west of east.
const WEST: (f32, f32) = (-600.0, 128.0);
/// The middle of district (3, 0), in east.
const IN_EAST: (f32, f32) = (3.0 * 256.0 + 128.0, 128.0);

fn id(slot: NodeSlot) -> NodeId {
    challenge(slot).0
}

fn east_world() -> World {
    let (first, last) = (District { x: 2, z: -2 }, District { x: 5, z: 3 });
    let east = Area { name: "east".into(), first, last, nodes: vec![id(N2), id(N3)], rules: GroundRules::OPEN };
    World::new([N0, N1, N2, N3].map(id).to_vec(), vec![east]).unwrap()
}

fn at(x: f32, z: f32) -> Pose {
    Pose { position: [x, 0.0, z], velocity: [0.0; 3], ..pose_at(x) }
}

/// The client: in `world`, standing at `place`, signed in to the nodes on `slots`, watching 32 cells.
fn watcher(world: World, place: (f32, f32), slots: &[NodeSlot]) -> Client {
    let mut client = client(1);
    client.set_world(world);
    client.set_pose(at(place.0, place.1), T);
    for slot in slots {
        sign_in(&mut client, *slot, T);
    }
    client.watch_skyline(32);
    drain(&mut client);
    client
}

/// The fetches among these outputs.
fn fetches(outputs: &[ClientOutput]) -> Vec<(NodeId, SkylineTile, Option<String>)> {
    let fetch = |output: &ClientOutput| match output {
        ClientOutput::FetchSkyline { node, tile, etag } => Some((*node, *tile, etag.clone())),
        _ => None,
    };
    outputs.iter().filter_map(fetch).collect()
}

/// Ticks at `now` and returns the fetches asked for.
fn fetched_at(client: &mut Client, now: u64) -> Vec<(NodeId, SkylineTile, Option<String>)> {
    client.tick(now);
    fetches(&drain(client))
}

/// The previews among these outputs, as their boxes and the number of solids in each.
fn previews(outputs: &[ClientOutput]) -> Vec<(BlockBounds, usize)> {
    let preview = |output: &ClientOutput| match output {
        ClientOutput::Event(ClientEvent::Facade { facade, .. }) => Some((facade.bounds, facade.parts.len() / 6)),
        _ => None,
    };
    outputs.iter().filter_map(preview).collect()
}

/// A tile's body with these previews, each of `solids` solids.
fn body(previews: &[(BlockBounds, usize)]) -> Vec<u8> {
    let mut bytes = Vec::new();
    for (bounds, solids) in previews {
        let parts = SOLID.repeat(*solids);
        let far = parts.len().min(Facade::FAR_BYTES);
        bytes.extend(FacadeDelta::Set(Facade { bounds: *bounds, parts: parts[..far].to_vec() }).encode());
        if parts.len() > far {
            bytes.extend(FacadeDelta::Extend(bounds.min, parts[far..].to_vec()).encode());
        }
    }
    bytes
}

fn tile(x: i32, z: i32) -> SkylineTile {
    SkylineTile { x, z }
}

/// The districts of east.
fn east_districts() -> impl Iterator<Item = District> {
    (2..=5).flat_map(|x| (-2..=3).map(move |z| District { x, z }))
}

/// Every tile of east, of the first nodes of its districts.
fn east_tiles() -> BTreeSet<(NodeId, SkylineTile)> {
    let world = east_world();
    east_districts().map(|d| (world.district_nodes(d).unwrap().first, SkylineTile::of(d))).collect()
}

/// Answers every fetch that is asked for with an empty tile tagged "e", until none is left.
fn answer_all_empty(client: &mut Client, now: u64) -> BTreeSet<(NodeId, SkylineTile)> {
    let mut asked = BTreeSet::new();
    loop {
        let wanted = fetched_at(client, now);
        if wanted.is_empty() {
            return asked;
        }
        for (node, tile, _) in wanted {
            assert!(asked.insert((node, tile)), "asked for once");
            client.skyline_fetched(node, tile, 200, Some("\"e\"".into()), &[], now);
        }
    }
}

/// Steps the clock `step_ms` at a time from `from` until `pair` is asked for, answering every other fetch as
/// unchanged, or as an empty tile if it has no tag yet. Returns when it was asked for, and with which tag.
fn until_asked(client: &mut Client, from: u64, step_ms: u64, pair: (NodeId, SkylineTile)) -> (u64, Option<String>) {
    for at in (1..=1_000).map(|n| from + n * step_ms) {
        client.tick(at);
        for (node, tile, etag) in fetches(&drain(client)) {
            if (node, tile) == pair {
                return (at, etag);
            }
            match etag {
                Some(_) => client.skyline_fetched(node, tile, 304, None, &[], at),
                None => client.skyline_fetched(node, tile, 200, Some("\"e\"".into()), &[], at),
            }
        }
        drain(client);
    }
    panic!("{pair:?} was never asked for");
}

/// A box in district (2, 0) of east, `n` of 40 m apart along x.
fn box_in_east(n: i32) -> BlockBounds {
    bounds([2 * 256 + 12 + n * 40, 20], [20, 20])
}

#[test]
fn in_a_world_with_no_areas_no_tile_is_ever_asked_for() {
    let world = World::plain([N0, N1, N2, N3].map(id).to_vec());
    let mut client = watcher(world, WEST, &[N0, N1, N2, N3]);
    for step in 0..100 {
        assert_eq!(fetched_at(&mut client, T + step * 1_000), []);
    }
    // Nor before the client is connected, when every node is wanted all the same.
    let mut client = watcher(World::plain([N0, N1, N2, N3].map(id).to_vec()), WEST, &[]);
    assert_eq!(fetched_at(&mut client, T), []);
    assert!(client.skyline_fetching().is_empty());
}

#[test]
fn nothing_is_asked_for_before_the_client_watches_previews_and_has_a_pose() {
    let mut client = client(1);
    client.set_world(east_world());
    client.watch_skyline(32);
    assert_eq!(fetched_at(&mut client, T), [], "no pose");
    let mut client = client_with_world_and_pose();
    assert_eq!(fetched_at(&mut client, T), [], "not watching");
    client.watch_skyline(32);
    assert_eq!(client.next_deadline_ms(), Some(0), "due at once");
    assert_eq!(fetched_at(&mut client, T).len(), TILE_FETCHES);
}

fn client_with_world_and_pose() -> Client {
    let mut client = client(1);
    client.set_world(east_world());
    client.set_pose(at(WEST.0, WEST.1), T);
    sign_in(&mut client, N0, T);
    sign_in(&mut client, N1, T);
    drain(&mut client);
    client
}

#[test]
fn every_tile_in_the_radius_is_asked_of_the_first_nodes_of_its_districts_a_few_at_a_time_nearest_first() {
    let mut client = watcher(east_world(), WEST, &[N0, N1]);
    assert_eq!(client.wanted_nodes(), [N0, N1].map(id).into_iter().collect(), "east wants no session");
    let first = fetched_at(&mut client, T);
    assert_eq!(first.len(), TILE_FETCHES);
    assert!(first.iter().all(|(_, tile, etag)| tile.x == 0 && etag.is_none()), "the nearer tiles first: {first:?}");
    assert_eq!(fetched_at(&mut client, T + 1_000), [], "no more than four at once");
    assert_eq!(client.skyline_fetching().len(), TILE_FETCHES);

    // Each answer makes room for one more.
    let (node, tile, _) = first[0].clone();
    client.skyline_fetched(node, tile, 200, Some("\"a\"".into()), &[], T + 1_000);
    let next = fetched_at(&mut client, T + 1_000);
    assert_eq!(next.len(), 1);
    for (node, tile, _) in first[1..].iter().chain(&next) {
        client.skyline_fetched(*node, *tile, 200, Some("\"a\"".into()), &[], T + 1_000);
    }
    let mut asked: BTreeSet<_> = first.iter().chain(&next).map(|(node, tile, _)| (*node, *tile)).collect();
    asked.extend(answer_all_empty(&mut client, T + 1_000));
    assert_eq!(asked, east_tiles(), "and none of the open nodes, with which it has a session");
    assert_eq!(asked.len(), 7, "tile (1, -1) of its first node alone");
    assert!(!asked.contains(&(id(N2), self::tile(1, -1))));
}

#[test]
fn the_second_node_is_asked_only_while_the_first_fails() {
    // Every district of east in tile (1, -1) has the node on slot 3 first and the one on slot 2 second.
    let world = east_world();
    let far = tile(1, -1);
    for district in east_districts().filter(|d| SkylineTile::of(*d) == far) {
        let both = world.district_nodes(district).unwrap();
        assert_eq!((both.first, both.second), (id(N3), Some(id(N2))), "{district:?}");
    }
    let (first, second) = ((id(N3), far), (id(N2), far));
    let mut client = watcher(world, WEST, &[N0, N1]);
    let now = T;
    // Everything is answered as empty but the first's fetch of the far tile, which fails.
    let mut failed = false;
    loop {
        let asked = fetched_at(&mut client, now);
        assert!(!asked.is_empty(), "the second is asked for");
        if asked.iter().any(|(node, tile, _)| (*node, *tile) == second) {
            // At once.
            assert!(failed, "not before the first failed");
            break;
        }
        for (node, tile, _) in asked {
            match (node, tile) == first {
                true => client.skyline_fetch_failed(node, tile, now),
                false => client.skyline_fetched(node, tile, 200, Some("\"e\"".into()), &[], now),
            }
            failed |= (node, tile) == first;
        }
    }
    // Its word counts while the first says nothing.
    let its = bounds([4 * 256 + 12, -256 + 20], [20, 20]);
    client.skyline_fetched(second.0, far, 200, Some("\"s\"".into()), &body(&[(its, 6)]), now);
    assert_eq!(previews(&drain(&mut client)), [(its, 6)]);

    // The first answers again, 5 s later, with nothing there: the second's word goes, and it is asked no more.
    let (again, _) = until_asked(&mut client, now, 500, first);
    assert_eq!(again - now, 5_000);
    client.skyline_fetched(first.0, far, 200, Some("\"f\"".into()), &[], again);
    client.tick(again);
    assert_eq!(previews(&drain(&mut client)), [(its, 0)]);
    assert_eq!(client.previews_held(), 0);
    for at in (1..=400).map(|s| again + s * 1_000) {
        for (node, tile, _) in fetched_at(&mut client, at) {
            assert_ne!((node, tile), second, "the first answers");
            client.skyline_fetched(node, tile, 304, None, &[], at);
        }
    }
}

#[test]
fn a_tile_is_asked_for_again_about_every_minute_with_its_tag_an_empty_one_every_three() {
    let mut client = watcher(east_world(), WEST, &[N0, N1]);
    answer_all_empty(&mut client, T);
    let first = client.world_nodes_of(District { x: 2, z: 0 }).first;

    // The refreshes of the seven empty tiles come between 157.5 and 202.5 s later, not all at once.
    let mut times = BTreeSet::new();
    let mut asked = BTreeSet::new();
    for at in (1..=210).map(|s| T + s * 1_000) {
        for (node, tile, etag) in fetched_at(&mut client, at) {
            assert_eq!(etag.as_deref(), Some("\"e\""), "with the tag of what it holds");
            times.insert(at - T);
            assert!(asked.insert((node, tile)), "once");
            client.skyline_fetched(node, tile, 304, None, &[], at);
        }
    }
    assert_eq!(asked, east_tiles());
    assert!(times.iter().all(|t| (157_000..=203_000).contains(t)) && times.len() > 2, "{times:?}");

    // A tile that changed: its previews count, it is asked for again about every minute, and what it holds is
    // kept through a 304.
    let pair = (first, tile(0, 0));
    let (now, etag) = until_asked(&mut client, T + 210_000, 1_000, pair);
    assert_eq!(etag.as_deref(), Some("\"e\""));
    client.skyline_fetched(first, tile(0, 0), 200, Some("\"f\"".into()), &body(&[(box_in_east(0), 36)]), now);
    let told = previews(&drain(&mut client));
    assert_eq!(told, [(box_in_east(0), 36)]);
    let (again, etag) = until_asked(&mut client, now, 1_000, pair);
    assert!((52_000..=68_000).contains(&(again - now)), "{}", again - now);
    assert_eq!(etag.as_deref(), Some("\"f\""), "asked again with the new tag");
    client.skyline_fetched(first, tile(0, 0), 304, None, &[], again);
    assert_eq!(previews(&drain(&mut client)), []);
    assert_eq!(client.previews_held(), 1);
    let (next, _) = until_asked(&mut client, again, 1_000, pair);
    assert!((52_000..=68_000).contains(&(next - again)), "still about a minute: {}", next - again);
}

#[test]
fn the_first_node_is_believed_where_the_two_differ() {
    let mut client = watcher(east_world(), WEST, &[N0, N1]);
    let both = client.world_nodes_of(District { x: 2, z: 0 });
    let (first, second) = (both.first, both.second.unwrap());
    // Each is the first of a district in tile (0, 0), so both are asked for it. Their answers are held.
    let now = T + 1_000;
    for at in (1..=10).map(|s| T + s * 100) {
        client.tick(at);
        drain(&mut client);
        for (node, tile) in client.skyline_fetching() {
            if tile != self::tile(0, 0) {
                client.skyline_fetched(node, tile, 200, Some("\"e\"".into()), &[], at);
            }
        }
    }
    assert!(client.skyline_fetching().contains(&(first, tile(0, 0))));
    assert!(client.skyline_fetching().contains(&(second, tile(0, 0))));

    // The second says there is a block where the first has another in its way: the first's counts alone.
    let in_the_way = bounds([2 * 256 + 12 + 5, 20], [20, 20]);
    client.skyline_fetched(second, tile(0, 0), 200, Some("\"s\"".into()), &body(&[(box_in_east(0), 6)]), now);
    assert_eq!(previews(&drain(&mut client)), [(box_in_east(0), 6)]);
    client.skyline_fetched(first, tile(0, 0), 200, Some("\"f\"".into()), &body(&[(in_the_way, 6)]), now);
    let told = previews(&drain(&mut client));
    assert!(told.contains(&(in_the_way, 6)) && told.contains(&(box_in_east(0), 0)), "{told:?}");
    assert_eq!(client.previews_held(), 1);
}

#[test]
fn what_is_not_a_tile_or_not_in_it_does_not_count() {
    let mut client = watcher(east_world(), WEST, &[N0, N1]);
    let asked = fetched_at(&mut client, T);
    let (node, tile, _) = asked.iter().find(|(_, tile, _)| *tile == self::tile(0, 0)).cloned().unwrap();
    // A preview of a box in another tile, and one in this one.
    let elsewhere = bounds([4 * 256 + 12, 20], [20, 20]);
    let good = body(&[(elsewhere, 6), (box_in_east(1), 6)]);
    client.skyline_fetched(node, tile, 200, Some("\"a\"".into()), &good, T);
    assert_eq!(previews(&drain(&mut client)), [(box_in_east(1), 6)]);

    // Bytes that are no tile are a failure, and the previews held stay.
    let asked = fetched_at(&mut client, T + 1);
    let (other, other_tile, _) = asked[0].clone();
    let mut bad = good.clone();
    bad.extend(FacadeDelta::Arrival(100).encode());
    client.skyline_fetched(other, other_tile, 200, Some("\"b\"".into()), &bad, T + 1);
    assert_eq!(previews(&drain(&mut client)), []);
    // An answer nobody asked for is ignored.
    client.skyline_fetched(node, tile, 200, Some("\"c\"".into()), &body(&[]), T + 2);
    assert_eq!(previews(&drain(&mut client)), []);
}

#[test]
fn a_failed_fetch_is_tried_again_after_five_seconds_doubling_up_to_a_minute() {
    let mut client = watcher(east_world(), WEST, &[N0, N1]);
    let asked = fetched_at(&mut client, T);
    let pair = (asked[0].0, asked[0].1);
    let mut now = T;
    let mut waits = Vec::new();
    for failure in 0..7 {
        // The first is a 404 (a node that serves no tiles), then failures the caller reports, then time-outs.
        match failure {
            0 => client.skyline_fetched(pair.0, pair.1, 404, None, b"no", now),
            1..=3 => client.skyline_fetch_failed(pair.0, pair.1, now),
            _ => {
                // Unanswered: it counts as failed once the time is up, and only then.
                let until = now + TILE_FETCH_TIMEOUT_MS - 500;
                for (node, tile) in client.skyline_fetching() {
                    if (node, tile) != pair {
                        client.skyline_fetched(node, tile, 200, Some("\"e\"".into()), &[], now);
                    }
                }
                let (asked_at, _) = until_asked_or(&mut client, now, until, pair);
                assert_eq!(asked_at, None, "not before the time-out");
                now += TILE_FETCH_TIMEOUT_MS;
                client.tick(now);
                for (node, tile, _) in fetches(&drain(&mut client)) {
                    assert_ne!((node, tile), pair);
                    client.skyline_fetched(node, tile, 200, Some("\"e\"".into()), &[], now);
                }
            }
        }
        let failed_at = now;
        let (at, _) = until_asked(&mut client, failed_at, 500, pair);
        waits.push(at - failed_at);
        now = at;
    }
    assert_eq!(waits, [5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
    // A success ends the count.
    client.skyline_fetched(pair.0, pair.1, 200, Some("\"e\"".into()), &[], now);
    let (at, _) = until_asked(&mut client, now, 500, pair);
    assert!((157_000..=203_000).contains(&(at - now)), "an empty tile: {}", at - now);
}

/// [`until_asked`], but only until `until`.
fn until_asked_or(client: &mut Client, from: u64, until: u64, pair: (NodeId, SkylineTile)) -> (Option<u64>, ()) {
    let mut at = from;
    while at + 500 <= until {
        at += 500;
        client.tick(at);
        for (node, tile, etag) in fetches(&drain(client)) {
            if (node, tile) == pair {
                return (Some(at), ());
            }
            let status = if etag.is_some() { 304 } else { 200 };
            client.skyline_fetched(node, tile, status, Some("\"e\"".into()), &[], at);
        }
    }
    (None, ())
}

#[test]
fn the_tiles_of_a_node_with_a_session_are_not_asked_for_and_their_previews_go_after_a_while() {
    let mut client = watcher(east_world(), WEST, &[N0, N1]);
    let asked = answer_all_empty(&mut client, T);
    assert_eq!(asked, east_tiles());
    let both = client.world_nodes_of(District { x: 2, z: 0 });
    for (node, tile) in client.skyline_fetching() {
        client.skyline_fetch_failed(node, tile, T);
    }
    // The first node of district (2, 0) says there is a block there.
    for at in (1..=210).map(|s| T + s * 1_000) {
        for (node, tile, _) in fetched_at(&mut client, at) {
            let previews =
                if (node, tile) == (both.first, self::tile(0, 0)) { vec![(box_in_east(2), 6)] } else { vec![] };
            client.skyline_fetched(node, tile, 200, Some("\"g\"".into()), &body(&previews), at);
        }
    }
    let now = T + 211_000;
    assert_eq!(client.previews_held(), 1);

    // The client walks into east: its nodes are wanted, and the caller connects to them.
    client.set_pose(at(IN_EAST.0, IN_EAST.1), now);
    assert!(client.wanted_nodes().contains(&id(N2)) && client.wanted_nodes().contains(&id(N3)));
    sign_in(&mut client, N2, now);
    sign_in(&mut client, N3, now);
    drain(&mut client);
    for step in 0..(TILE_HANDOVER_MS / 1_000) {
        let at = now + step * 1_000;
        let fetched: Vec<_> =
            fetched_at(&mut client, at).into_iter().filter(|(n, ..)| *n == id(N2) || *n == id(N3)).collect();
        assert_eq!(fetched, [], "no tile of a node with a session");
    }
    assert_eq!(client.previews_held(), 1, "kept while the session gets going");
    // After the handover what the tile said is forgotten: the session sends what is near.
    client.tick(now + TILE_HANDOVER_MS);
    assert_eq!(previews(&drain(&mut client)), [(box_in_east(2), 0)]);
}

#[test]
fn a_tile_that_leaves_the_radius_is_kept_until_it_is_a_tile_beyond_it() {
    let mut client = watcher(east_world(), WEST, &[N0, N1]);
    answer_all_empty(&mut client, T);
    for (node, tile) in client.skyline_fetching() {
        client.skyline_fetch_failed(node, tile, T);
    }
    let both = client.world_nodes_of(District { x: 4, z: 0 });
    let mut held = false;
    for at in (1..=210).map(|s| T + s * 1_000) {
        for (node, tile, _) in fetched_at(&mut client, at) {
            let previews = match (node, tile) == (both.first, self::tile(1, 0)) {
                true => vec![(bounds([4 * 256 + 12, 20], [20, 20]), 6)],
                false => vec![],
            };
            held |= !previews.is_empty();
            client.skyline_fetched(node, tile, 200, Some("\"g\"".into()), &body(&previews), at);
        }
    }
    assert!(held);
    assert_eq!(client.previews_held(), 1);
    // 600 m farther west, tile (1, 0) is out of the 2 048 m radius by less than a tile: kept, not asked for.
    let now = T + 211_000;
    client.set_pose(at(WEST.0 - 600.0, WEST.1), now);
    for at in (0..=70).map(|s| now + s * 1_000) {
        assert!(fetched_at(&mut client, at).iter().all(|(_, tile, _)| tile.x == 0), "only the nearer tiles");
    }
    assert_eq!(client.previews_held(), 1);
    // 1 600 m farther still it is gone, and so is its preview.
    client.set_pose(at(WEST.0 - 2_200.0, WEST.1), now + 71_000);
    client.tick(now + 71_000);
    assert_eq!(previews(&drain(&mut client)), [(bounds([4 * 256 + 12, 20], [20, 20]), 0)]);
    assert_eq!(client.previews_held(), 0);
}

#[test]
fn leaving_forgets_every_tile() {
    let mut client = watcher(east_world(), WEST, &[N0, N1]);
    let asked = fetched_at(&mut client, T);
    let (node, tile, _) = asked.iter().find(|(_, tile, _)| *tile == self::tile(0, 0)).cloned().unwrap();
    let mine = box_in_east(0);
    client.skyline_fetched(node, tile, 200, Some("\"a\"".into()), &body(&[(mine, 6)]), T);
    drain(&mut client);
    client.leave(T + 1);
    assert!(previews(&drain(&mut client)).contains(&(mine, 0)));
    assert!(client.skyline_fetching().is_empty());
}

impl Client {
    fn world_nodes_of(&self, district: District) -> mv_proto::DistrictNodes {
        self.world.district_nodes(district).unwrap()
    }

    fn previews_held(&self) -> usize {
        self.previews.len()
    }
}
