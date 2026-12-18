//! Claims in a world with areas: who arbitrates them and the rules they keep.

use super::*;
use mv_proto::{Area, GroundRules};

/// Node `n`, other than the node of these tests.
fn other(n: u8) -> NodeId {
    NodeId(Bytes32([n; 32]))
}

/// The harbour, districts (2, 0) to (5, 3), handed to `nodes`: a margin of 10 m, a gap of 40 m and sides of
/// at most 200 m, where open ground has 12, 10 and 232.
fn harbour(nodes: Vec<NodeId>) -> Area {
    Area {
        name: "harbour".into(),
        first: District { x: 2, z: 0 },
        last: District { x: 5, z: 3 },
        nodes,
        rules: GroundRules { margin: 10, gap: 40, max_side: 200 },
    }
}

/// A world of the node of these tests and nodes 8, 7 and 6, with the harbour handed to `area_nodes`.
fn world_with_harbour(area_nodes: Vec<NodeId>) -> World {
    let nodes = vec![node_id(), other(8), other(7), other(6)];
    World::new(nodes, vec![harbour(area_nodes)]).expect("a world that keeps the rules")
}

/// A node that goes by `world`, with peers 1 and 2 signed in.
fn node_in(world: World) -> Node {
    let mut node = Node::new(NodeConfig { world, ..config() }, [7; 32]);
    sign_in(&mut node, &device(1), 1, T0);
    sign_in(&mut node, &device(2), 2, T0);
    node
}

/// A box of 10 by 10 that starts `x` and `z` metres into the district.
fn in_district(district: District, [x, z]: [i32; 2]) -> BlockBounds {
    bounds([district.x * 256 + x, district.z * 256 + z], [10, 10])
}

const HARBOUR: District = District { x: 3, z: 1 };
const OPEN: District = District { x: -4, z: 2 };
const START: District = District { x: 0, z: 0 };

#[test]
fn a_claim_in_an_area_is_granted_by_its_nodes_alone() {
    // The node is one of the harbour's two nodes, so it arbitrates every district of it and nothing else.
    let mut node = node_in(world_with_harbour(vec![node_id(), other(8)]));
    let there = in_district(HARBOUR, [20, 20]);
    claim(&mut node, 1, there, T0);
    assert_eq!(drain(&mut node), [claimed(1, there)]);
    for district in [OPEN, START, District { x: 6, z: 1 }, District { x: 3, z: -1 }] {
        let elsewhere = in_district(district, [20, 20]);
        claim(&mut node, 2, elsewhere, T0);
        assert_eq!(drain(&mut node), [refused(2, elsewhere, ClaimRefusal::NotOwner)], "{district:?}");
    }

    // A node in no area arbitrates open ground with the others in none, and not the harbour.
    let mut node = node_in(world_with_harbour(vec![other(8), other(7)]));
    let (open, start) = (in_district(OPEN, [20, 20]), in_district(START, [20, 20]));
    claim(&mut node, 1, open, T0);
    claim(&mut node, 2, there, T0);
    assert_eq!(drain(&mut node), [claimed(1, open), refused(2, there, ClaimRefusal::NotOwner)]);
    claim(&mut node, 2, start, T0);
    assert_eq!(drain(&mut node), [claimed(2, start)]);
}

#[test]
fn a_block_in_an_area_keeps_the_areas_margin_and_longest_side() {
    let mut node = node_in(world_with_harbour(vec![node_id(), other(8)]));
    let origin = [HARBOUR.x * 256, HARBOUR.z * 256];
    let at = |x: i32, z: i32, size: [u16; 2]| bounds([origin[0] + x, origin[1] + z], size);
    // Closer to the avenue than the margin of 10 m, or past it on the far side, or longer than 200 m.
    for bad in
        [at(9, 20, [10, 10]), at(20, 9, [10, 10]), at(237, 20, [10, 10]), at(20, 20, [201, 10]), at(20, 20, [10, 201])]
    {
        claim(&mut node, 1, bad, T0);
        assert_eq!(drain(&mut node), [refused(1, bad, ClaimRefusal::OutOfBounds)], "{bad:?}");
    }
    // At the margin, which open ground would refuse, and as long as the area allows.
    for good in [at(10, 10, [10, 10]), at(236, 236, [10, 10]), at(10, 10, [200, 200]), at(36, 36, [200, 200])] {
        claim(&mut node, 1, good, T0);
        assert_eq!(drain(&mut node), [claimed(1, good)], "{good:?}");
    }
    assert_eq!(node.stats().blocks, 1);
}

#[test]
fn blocks_in_an_area_keep_its_gap_within_their_district_only() {
    let mut node = node_in(world_with_harbour(vec![node_id(), other(8)]));
    let held = in_district(HARBOUR, [20, 20]);
    claim(&mut node, 1, held, T0);
    assert_eq!(drain(&mut node), [claimed(1, held)]);
    // The held box ends 30 m into the district. Ten metres would do on open ground, and 40 are needed here.
    for x in [40, 50, 69] {
        let near = in_district(HARBOUR, [x, 20]);
        claim(&mut node, 2, near, T0);
        assert_eq!(drain(&mut node), [refused(2, near, ClaimRefusal::Taken)], "{x}");
    }
    let clear = in_district(HARBOUR, [70, 20]);
    claim(&mut node, 2, clear, T0);
    assert_eq!(drain(&mut node), [claimed(2, clear)]);

    // Two blocks at the avenue between two districts of the harbour are 20 m apart, less than its gap: each
    // keeps to its own district, and that is all.
    let east = District { x: HARBOUR.x + 1, z: HARBOUR.z };
    let (west_edge, east_edge) = (in_district(HARBOUR, [236, 20]), in_district(east, [10, 20]));
    claim(&mut node, 1, west_edge, T0);
    claim(&mut node, 2, east_edge, T0);
    assert_eq!(drain(&mut node), [claimed(1, west_edge), claimed(2, east_edge)]);
    assert_eq!(node.stats().blocks, 2);
}

#[test]
fn open_ground_keeps_the_open_rules_in_a_world_with_areas() {
    let mut node = node_in(world_with_harbour(vec![other(8), other(7)]));
    let origin = [OPEN.x * 256, OPEN.z * 256];
    let at = |x: i32, size: [u16; 2]| bounds([origin[0] + x, origin[1] + 12], size);
    // The harbour's margin of 10 m is not open ground's.
    claim(&mut node, 1, at(10, [10, 10]), T0);
    assert_eq!(drain(&mut node), [refused(1, at(10, [10, 10]), ClaimRefusal::OutOfBounds)]);
    claim(&mut node, 1, at(12, [10, 10]), T0);
    assert_eq!(drain(&mut node), [claimed(1, at(12, [10, 10]))]);
    // And its gap of 40 m is not either.
    claim(&mut node, 2, at(31, [10, 10]), T0);
    claim(&mut node, 2, at(32, [10, 10]), T0);
    assert_eq!(drain(&mut node), [refused(2, at(31, [10, 10]), ClaimRefusal::Taken), claimed(2, at(32, [10, 10]))]);
    claim(&mut node, 2, at(12, [232, 10]), T0);
    assert_eq!(drain(&mut node), [refused(2, at(12, [232, 10]), ClaimRefusal::Taken)], "as long as open ground allows");
}

#[test]
fn a_world_with_no_areas_judges_claims_as_a_plain_list_does() {
    let nodes = vec![node_id(), other(8)];
    let mut node = node_in(World::new(nodes.clone(), Vec::new()).unwrap());
    assert_eq!(node.config().world, World::plain(nodes));
    let held = in_district(HARBOUR, [12, 12]);
    for (conn, bounds, answer) in [
        (1, in_district(HARBOUR, [11, 12]), Err(ClaimRefusal::OutOfBounds)),
        (1, bounds([HARBOUR.x * 256 + 12, HARBOUR.z * 256 + 12], [233, 10]), Err(ClaimRefusal::OutOfBounds)),
        (1, held, Ok(())),
        (2, in_district(HARBOUR, [31, 12]), Err(ClaimRefusal::Taken)),
        (2, in_district(HARBOUR, [32, 12]), Ok(())),
    ] {
        claim(&mut node, conn, bounds, T0);
        let expected = answer.map_or_else(|reason| refused(conn, bounds, reason), |()| claimed(conn, bounds));
        assert_eq!(drain(&mut node), [expected], "{bounds:?}");
    }
}

#[test]
fn a_block_that_stands_keeps_its_box_when_an_area_with_other_rules_is_drawn_around_it() {
    let mut node = node_in(World::plain(vec![node_id(), other(8)]));
    // Granted at open ground's margin of 12 m, with 10 m between the two.
    let (a, b) = (in_district(HARBOUR, [12, 12]), in_district(HARBOUR, [32, 12]));
    claim(&mut node, 1, a, T0);
    claim(&mut node, 2, b, T0);
    assert_eq!(drain(&mut node), [claimed(1, a), claimed(2, b)]);

    let mut rules = harbour(vec![node_id(), other(8)]);
    rules.rules = GroundRules { margin: 20, gap: 40, max_side: 200 };
    node.set_world(World::new(vec![node_id(), other(8), other(7), other(6)], vec![rules]).unwrap());
    // Each may claim the box it holds again, which keeps neither the margin nor the gap of now; any other is
    // judged by the area's rules.
    claim(&mut node, 1, a, T0 + 10);
    claim(&mut node, 2, b, T0 + 10);
    assert_eq!(drain(&mut node), [claimed(1, a), claimed(2, b)]);
    let moved = in_district(HARBOUR, [12, 40]);
    claim(&mut node, 1, moved, T0 + 20);
    assert_eq!(drain(&mut node), [refused(1, moved, ClaimRefusal::OutOfBounds)]);
    assert_eq!(node.stats().blocks, 2);
}
