use super::*;
use std::collections::BTreeSet;

fn node(byte: u8) -> NodeId {
    NodeId(Bytes32([byte; 32]))
}

fn area(name: &str, first: (i32, i32), last: (i32, i32), nodes: &[u8], rules: GroundRules) -> Area {
    Area {
        name: name.into(),
        first: District { x: first.0, z: first.1 },
        last: District { x: last.0, z: last.1 },
        nodes: nodes.iter().map(|byte| node(*byte)).collect(),
        rules,
    }
}

fn bounds(x: i32, z: i32, side: u16) -> BlockBounds {
    BlockBounds { min: [x, z], size: [side, side], height: 10 }
}

const WIDE: GroundRules = GroundRules { margin: 20, gap: 30, max_side: 216 };

fn harbour() -> World {
    let nodes = (1..=6).map(node).collect();
    World::new(
        nodes,
        vec![
            area("harbour", (2, 0), (5, 3), &[1, 2, 3], WIDE),
            area("hills", (-6, 2), (-3, 5), &[4, 5], GroundRules::OPEN),
        ],
    )
    .unwrap()
}

#[test]
fn a_world_with_no_areas_is_the_world_as_it_was() {
    let nodes: Vec<NodeId> = (1..=4).map(node).collect();
    let world = World::plain(nodes.clone());
    for x in -5..5 {
        for z in -5..5 {
            let district = District { x, z };
            assert_eq!(world.district_nodes(district), district_nodes(district, &nodes));
            assert_eq!(world.rules_at(district), GroundRules::OPEN);
        }
    }
    for b in [bounds(12, 12, 60), bounds(12, 12, 61), bounds(268, 12, 232), bounds(11, 12, 5), bounds(268, 12, 233)] {
        assert_eq!(world.check(&b), b.check());
    }
    assert_eq!(world.nodes_near([0.0, 0.0], 10.0), nodes.into_iter().collect());
}

#[test]
fn an_area_is_arbitrated_by_its_own_nodes_and_open_ground_by_the_others() {
    let world = harbour();
    for x in -10..10 {
        for z in -10..10 {
            let district = District { x, z };
            let both = world.district_nodes(district).unwrap();
            let allowed: Vec<u8> = match world.area_of(district).map(|area| area.name.as_str()) {
                Some("harbour") => vec![1, 2, 3],
                Some("hills") => vec![4, 5],
                _ => vec![6],
            };
            assert!(allowed.contains(&both.first.0.0[0]), "{district:?}");
            assert!(both.second.is_none_or(|second| allowed.contains(&second.0.0[0])));
        }
    }
    // Open ground has one node of its own here, so nobody stands in for it.
    assert_eq!(world.district_nodes(District { x: 0, z: 0 }).unwrap().second, None);
}

#[test]
fn a_block_keeps_the_rules_of_its_area() {
    let world = harbour();
    // In the harbour the margin is 20, the gap 30 and the longest side 216.
    assert_eq!(world.check(&bounds(512 + 20, 20, 216)), Ok(District { x: 2, z: 0 }));
    assert_eq!(world.check(&bounds(512 + 19, 20, 10)), Err(BoundsError::OutsideDistrict));
    assert_eq!(world.check(&bounds(512 + 20, 20, 217)), Err(BoundsError::OutsideDistrict));
    let narrow = World::new(
        vec![node(1), node(2)],
        vec![area("narrow", (2, 0), (2, 0), &[1], GroundRules { margin: 4, gap: 4, max_side: 100 })],
    )
    .unwrap();
    assert_eq!(narrow.check(&bounds(512 + 4, 4, 100)), Ok(District { x: 2, z: 0 }));
    assert_eq!(narrow.check(&bounds(512 + 4, 4, 101)), Err(BoundsError::TooWide));
    // The same box on open ground keeps the open rules.
    assert_eq!(narrow.check(&bounds(256 + 4, 4, 10)), Err(BoundsError::OutsideDistrict));
    // Blocks of one district keep its gap; blocks of two districts are always clear of each other.
    let a = bounds(512 + 20, 20, 50);
    assert!(!world.clear(&a, &bounds(512 + 99, 20, 10)));
    assert!(world.clear(&a, &bounds(512 + 100, 20, 10)));
    assert!(world.clear(&bounds(256 + 12, 12, 232), &bounds(512 + 20, 20, 10)));
}

#[test]
fn areas_that_break_a_rule_are_refused_with_what_is_wrong() {
    let nodes: Vec<NodeId> = (1..=4).map(node).collect();
    let refused = |areas: Vec<Area>| World::new(nodes.clone(), areas).unwrap_err();
    let open = GroundRules::OPEN;
    assert_eq!(refused(vec![area("Big", (2, 0), (3, 1), &[1], open)]), WorldError::Name);
    assert_eq!(refused(vec![area("a", (3, 0), (2, 1), &[1], open)]), WorldError::Corners("a".into()));
    assert_eq!(refused(vec![area("a", (2, 0), (66, 1), &[1], open)]), WorldError::TooLarge("a".into()));
    assert_eq!(refused(vec![area("a", (-1, 0), (3, 1), &[1], open)]), WorldError::Central("a".into()));
    assert_eq!(
        refused(vec![area("a", (2, 0), (3, 1), &[1], open), area("b", (3, 1), (4, 4), &[2], open)]),
        WorldError::Overlap("a".into(), "b".into())
    );
    assert_eq!(
        refused(vec![area("a", (2, 0), (3, 1), &[1], open), area("a", (5, 0), (6, 1), &[2], open)]),
        WorldError::SameName("a".into())
    );
    assert_eq!(refused(vec![area("a", (2, 0), (3, 1), &[], open)]), WorldError::NodeCount("a".into()));
    assert_eq!(refused(vec![area("a", (2, 0), (3, 1), &[9], open)]), WorldError::Unlisted("a".into()));
    assert_eq!(refused(vec![area("a", (2, 0), (3, 1), &[1, 1], open)]), WorldError::Unlisted("a".into()));
    assert_eq!(
        refused(vec![area("a", (2, 0), (3, 1), &[1], open), area("b", (5, 0), (6, 1), &[1], open)]),
        WorldError::TwoAreas("b".into())
    );
    let rules = |margin, gap, max_side| vec![area("a", (2, 0), (3, 1), &[1], GroundRules { margin, gap, max_side })];
    assert_eq!(refused(rules(3, 10, 10)), WorldError::Margin(3));
    assert_eq!(refused(rules(12, 65, 10)), WorldError::Gap(65));
    assert_eq!(refused(rules(12, 10, 233)), WorldError::MaxSide { max_side: 233, room: 232 });
    assert_eq!(refused(rules(12, 10, 0)), WorldError::MaxSide { max_side: 0, room: 232 });
}

#[test]
fn a_world_with_areas_keeps_a_node_for_open_ground() {
    let open = GroundRules::OPEN;
    let one = |byte| area("a", (2, 0), (3, 1), &[byte], open);
    assert_eq!(World::new(vec![node(1)], vec![one(1)]), Err(WorldError::NoOpenNode));
    let two = vec![area("a", (2, 0), (3, 1), &[1], open), area("b", (5, 0), (6, 1), &[2], open)];
    assert_eq!(World::new(vec![node(1), node(2)], two.clone()), Err(WorldError::NoOpenNode));
    // One node in no area is enough, and it alone arbitrates open ground.
    let world = World::new(vec![node(1), node(2), node(3)], two).unwrap();
    assert_eq!(world.district_nodes(District { x: 0, z: 0 }), Some(DistrictNodes { first: node(3), second: None }));
    // A world with no areas needs none, and one with an empty list of areas is such a world.
    assert_eq!(World::new(vec![node(1)], Vec::new()), Ok(World::plain(vec![node(1)])));
    assert_eq!(World::new(Vec::new(), Vec::new()), Ok(World::default()));
    assert!(WorldError::NoOpenNode.to_string().contains("no area"));
}

#[test]
fn the_districts_near_a_point_are_those_the_circle_reaches() {
    let near: Vec<District> = districts_near([128.0, 128.0], 100.0).collect();
    assert_eq!(near, [District { x: 0, z: 0 }]);
    // Within 10 m of a corner of four districts are those four.
    assert_eq!(districts_near([256.0, 256.0], 10.0).count(), 4);
    // A circle that reaches the edges of the districts on each side but not their corners.
    let cross: BTreeSet<District> = districts_near([128.0, 128.0], 140.0).collect();
    assert_eq!(cross.len(), 5);
    assert!(!cross.contains(&District { x: 1, z: 1 }));
    assert_eq!(districts_near([f32::NAN, 0.0], 100.0).count(), 0);
    assert_eq!(districts_near([0.5, 0.5], 0.0).count(), 1);
}

#[test]
fn the_nodes_near_a_point_are_the_arbiters_of_its_districts() {
    // Areas of one, two, three and eight nodes, and open ground of three.
    let nodes: Vec<NodeId> = (1..=17).map(node).collect();
    let open = GroundRules::OPEN;
    let world = World::new(
        nodes,
        vec![
            area("one", (2, 0), (3, 3), &[1], open),
            area("two", (4, 0), (5, 3), &[2, 3], open),
            area("three", (6, 0), (9, 3), &[4, 5, 6], open),
            area("eight", (10, 0), (13, 3), &[7, 8, 9, 10, 11, 12, 13, 14], open),
        ],
    )
    .unwrap();
    for step in 0..200 {
        let center = [step as f32 * 19.3 - 300.0, (step % 13) as f32 * 97.0 - 200.0];
        for radius in [0.0, 50.0, 192.0, 700.0] {
            let mut every = BTreeSet::new();
            for district in districts_near(center, radius) {
                let both = world.district_nodes(district).unwrap();
                every.insert(both.first);
                every.extend(both.second);
            }
            assert_eq!(world.nodes_near(center, radius), every, "{center:?} {radius}");
        }
    }
}

#[test]
fn a_peer_is_connected_to_the_nodes_of_the_ground_around_it() {
    let world = harbour();
    // In the middle of the harbour, 600 m from any other ground.
    let middle = [4.0 * 256.0, 2.0 * 256.0];
    assert_eq!(world.nodes_near(middle, 200.0), [1, 2, 3].map(node).into_iter().collect());
    // At its edge with open ground: the harbour's nodes and the open one.
    let edge = [2.0 * 256.0 + 5.0, 300.0];
    assert_eq!(world.nodes_near(edge, 50.0), [1, 2, 3, 6].map(node).into_iter().collect());
    // A circle that only touches the corner of a district counts it, one that misses it does not.
    let corner = [2.0 * 256.0 - 30.0, -30.0];
    assert!(
        world.nodes_near(corner, 43.0).contains(&node(1))
            || world.nodes_near(corner, 43.0).contains(&node(2))
            || world.nodes_near(corner, 43.0).contains(&node(3))
    );
    assert!(!world.nodes_near(corner, 42.0).iter().any(|n| [1, 2, 3].map(node).contains(n)));
    // A place that is not a number is everywhere.
    assert_eq!(world.nodes_near([f32::NAN, 0.0], 10.0).len(), 6);
}
