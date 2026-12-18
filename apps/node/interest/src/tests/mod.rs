//! Tests. The first five cover discovery, hysteresis and the limit on selection; the rest cover the observer cap, the change reports and a random comparison against a brute-force model.

use std::fmt::Debug;

use super::*;

/// The default without a limit on links.
fn unlimited() -> InterestConfig {
    InterestConfig { max_selected: 32, max_observers: 64, max_links: usize::MAX, ..InterestConfig::default() }
}

fn default_world<K: Copy + Ord + core::hash::Hash>() -> Interest<K> {
    Interest::new(InterestConfig::default())
}

/// What everybody speaks where versions are not what is tested.
const SAME: Versions = Versions { newest: 1, oldest: 1 };

fn changed<K: Copy>(changes: &[Change<K>]) -> Vec<K> {
    changes.iter().map(|change| change.member).collect()
}

/// Checks the private bookkeeping: the cell index, the back-links and the caps.
fn assert_linked<K: Copy + Ord + core::hash::Hash + Debug>(interest: &Interest<K>) {
    let bits = |position: Vec3| position.map(f32::to_bits);
    let mut listed = 0;
    for (cell, entries) in &interest.cells {
        assert!(!entries.is_empty(), "an empty cell is dropped");
        for (key, position, standing) in entries {
            let member = &interest.members[key];
            assert_eq!((member.cell, bits(member.position)), (*cell, bits(*position)));
            assert_eq!(member.standing, *standing);
            assert_eq!(interest.cell(member.position), *cell);
            listed += 1;
        }
    }
    assert_eq!(listed, interest.len(), "every member is in exactly one cell");
    for (key, member) in &interest.members {
        let InterestConfig { max_selected, max_links, .. } = interest.config;
        assert!(member.want.len() <= max_selected || max_links != usize::MAX && member.want.len() <= max_links);
        assert!(member.observers.len() <= interest.config.max_observers);
        assert!(!member.want.contains(key), "nobody wants itself");
        assert!(member.selected.is_subset(&member.want));
        assert!(member.observers.is_subset(&member.wanters));
        assert!(member.want.iter().all(|target| interest.members[target].wanters.contains(key)));
        assert!(member.wanters.iter().all(|wanter| interest.members[wanter].want.contains(key)));
        assert!(member.selected.iter().all(|target| interest.members[target].observers.contains(key)));
        assert!(member.observers.iter().all(|observer| interest.members[observer].selected.contains(key)));
    }
}

/// [`assert_linked`], and nothing is left to do.
fn assert_settled<K: Copy + Ord + core::hash::Hash + Debug>(interest: &Interest<K>) {
    assert_linked(interest);
    for member in interest.members.values() {
        assert!(member.want.iter().all(|target| interest.members[target].standing.meets(member.standing)));
        assert!(member.selected.union(&member.observers).count() <= interest.config.max_links);
    }
    assert!(interest.stale_want.is_empty() && interest.stale_grant.is_empty() && interest.baselines.is_empty());
}

// ---- Discovery, hysteresis and selection ----

#[test]
fn an_approaching_target_is_discovered_at_both_ends() {
    let mut interest = default_world();
    interest.upsert("observer", [0.0, 0.0, 0.0], SAME);
    interest.upsert("target", [130.0, 0.0, 0.0], SAME);
    assert_eq!(interest.flush(), []);
    assert_eq!(interest.selected("observer"), [""; 0]);
    interest.upsert("target", [127.0, 0.0, 0.0], SAME);
    assert_eq!(changed(&interest.flush()), ["observer", "target"]);
    assert_eq!(interest.observers("target"), ["observer"]);
    interest.upsert("observer", [-20.0, 0.0, 0.0], SAME);
    interest.flush();
    assert_eq!(interest.selected("observer"), [""; 0]);
    interest.upsert("observer", [-1.0, 0.0, 0.0], SAME);
    interest.flush();
    assert_eq!(interest.selected("observer"), ["target"]);
    assert_settled(&interest);
}

#[test]
fn distance_is_measured_in_3d_and_the_enter_and_leave_boundaries_are_distinct_and_inclusive() {
    let mut interest = default_world();
    let enter = interest.config().enter_distance;
    interest.upsert("observer", [0.0, 0.0, 0.0], SAME);
    interest.upsert("edge", [-enter, 0.0, 0.0], SAME);
    interest.upsert("diagonal", [100.0, 0.0, 100.0], SAME);
    interest.upsert("above", [0.0, 129.0, 0.0], SAME);
    interest.flush();
    assert_eq!(interest.selected("observer"), ["edge"]);
    for x in [-130.0, -144.0, -129.0, -144.001] {
        interest.upsert("edge", [x, 0.0, 0.0], SAME);
        interest.flush();
        assert_eq!(interest.selected("observer").contains(&"edge"), x >= -144.0, "at {x}");
    }
    interest.upsert("edge", [-140.0, 0.0, 0.0], SAME);
    interest.flush();
    assert!(!interest.selected("observer").contains(&"edge"), "once left, 128 m is needed to enter again");
    interest.upsert("above", [0.0, 128.0, 0.0], SAME);
    interest.flush();
    assert!(interest.selected("observer").contains(&"above"));
    assert_settled(&interest);
}

#[test]
fn a_teleport_is_reconciled_at_both_ends_and_a_removed_target_is_forgotten() {
    let mut interest = default_world();
    interest.upsert("a", [0.0, 0.0, 0.0], SAME);
    interest.upsert("b", [0.0, 0.0, 1.0], SAME);
    interest.upsert("c", [1000.0, 0.0, 0.0], SAME);
    interest.flush();
    assert_eq!(interest.selected("a"), ["b"]);
    interest.upsert("b", [1000.0, 0.0, 1.0], SAME);
    let changes = interest.flush();
    assert_eq!(changed(&changes), ["a", "b", "c"]);
    assert_eq!((&changes[1].selected_removed, &changes[1].selected_added), (&vec!["a"], &vec!["c"]));
    assert_eq!(interest.selected("a"), [""; 0]);
    assert_eq!(interest.selected("c"), ["b"]);
    assert_eq!(interest.observers("b"), ["c"]);
    interest.remove("b");
    let changes = interest.flush();
    assert_eq!(
        changes,
        [Change {
            member: "c",
            selected_added: vec![],
            selected_removed: vec!["b"],
            observers_added: vec![],
            observers_removed: vec!["b"],
        }]
    );
    assert_eq!(interest.selected("c"), [""; 0]);
    assert_eq!(interest.observers("c"), [""; 0]);
    assert_eq!(interest.observers("b"), [""; 0]);
    assert_settled(&interest);
}

#[test]
fn a_dense_crowd_is_capped_and_a_newcomer_takes_a_place_only_when_clearly_closer() {
    const OBSERVER: u32 = 100;
    const NEWCOMER: u32 = 200;
    let mut interest = Interest::new(unlimited());
    let cap = interest.config().max_selected as u32;
    interest.upsert(OBSERVER, [0.0, 0.0, 0.0], SAME);
    for i in 0..cap {
        interest.upsert(i, [50.0 + i as f32 / 10.0, 0.0, 0.0], SAME);
    }
    interest.flush();
    let original = interest.selected(OBSERVER);
    assert_eq!(original, (0..cap).collect::<Vec<_>>());
    interest.upsert(NEWCOMER, [52.0, 0.0, 0.0], SAME);
    interest.flush();
    for x in [51.0, 50.0, 51.0, 49.0] {
        interest.upsert(NEWCOMER, [x, 0.0, 0.0], SAME);
        interest.flush();
        assert_eq!(interest.selected(OBSERVER), original, "the farthest keeps its place within 8 m, at {x}");
    }
    interest.upsert(NEWCOMER, [40.0, 0.0, 0.0], SAME);
    interest.flush();
    assert_eq!(interest.selected(OBSERVER).len(), 32);
    assert!(interest.selected(OBSERVER).contains(&NEWCOMER));
    assert!(!interest.selected(OBSERVER).contains(&31), "the farthest made way");
    interest.remove(0);
    interest.flush();
    assert!(interest.selected(OBSERVER).contains(&31), "the free place is refilled");
    assert_eq!(interest.selected(OBSERVER).len(), 32);
    for target in interest.selected(OBSERVER) {
        assert!(interest.observers(target).contains(&OBSERVER));
    }
    assert!(!interest.selected(OBSERVER).contains(&OBSERVER));
    assert_settled(&interest);
}

#[test]
fn a_flush_reports_nothing_when_no_set_changes() {
    let mut interest = default_world();
    interest.upsert("a", [0.0, 0.0, 0.0], SAME);
    interest.upsert("b", [1.0, 0.0, 0.0], SAME);
    assert_eq!(changed(&interest.flush()), ["a", "b"]);
    interest.upsert("b", [2.0, 0.0, 0.0], SAME);
    assert_eq!(interest.flush(), []);
    assert_eq!(interest.selected("a"), ["b"]);
    assert_eq!(interest.flush(), []);
    assert_settled(&interest);
}

#[test]
fn random_calls_match_a_brute_force_model_with_rooms() {
    let config = InterestConfig { max_selected: 4, max_observers: 3, ..unlimited() };
    let seen = run(&Scenario {
        config,
        seed: 0x5EED_0007,
        steps: 5000,
        keys: 60,
        crowd: 0,
        arena: 120,
        lattice: true,
        rooms: true,
    });
    assert!(seen.changes > 1000 && seen.full_wants > 1000 && seen.refusals > 1000 && seen.returns > 10, "{seen:?}");
}

#[test]
fn random_calls_match_a_brute_force_model_with_few_links() {
    for (seed, rooms) in [(0x5EED_0008, false), (0x5EED_0009, true)] {
        let config = InterestConfig { max_selected: 4, max_observers: 8, max_links: 10, ..InterestConfig::default() };
        let seen = run(&Scenario { config, seed, steps: 5000, keys: 60, crowd: 0, arena: 150, lattice: true, rooms });
        assert!(seen.changes > 1000 && seen.full_wants > 1000 && seen.refusals > 1000 && seen.returns > 10, "{seen:?}");
        // Both ways of choosing came up: everybody in reach, and the nearest of too many.
        assert!(seen.whole_wants > 100, "{seen:?}");
    }
}

// ---- Observer cap, change reports and the model ----

#[test]
fn the_default_config_has_the_distances_of_the_reference_and_at_most_32_links() {
    let config = InterestConfig::default();
    assert_eq!(
        config,
        InterestConfig {
            cell_size: 64.0,
            enter_distance: 128.0,
            leave_distance: 144.0,
            max_selected: 24,
            switch_margin: 8.0,
            max_observers: 32,
            max_links: 32,
        }
    );
    assert_eq!(default_world::<u32>().config(), &config);
}

#[test]
fn upsert_adds_a_member_then_moves_it_and_remove_forgets_it() {
    let mut interest = default_world();
    assert!(interest.is_empty());
    assert_eq!(interest.position("a"), None);
    interest.upsert("a", [1.0, 2.0, 3.0], SAME);
    assert!(interest.contains("a") && !interest.is_empty());
    assert_eq!((interest.len(), interest.position("a")), (1, Some([1.0, 2.0, 3.0])));
    interest.upsert("a", [-500.0, 2.0, 3.0], SAME);
    assert_eq!((interest.len(), interest.position("a")), (1, Some([-500.0, 2.0, 3.0])));
    assert_linked(&interest);
    interest.remove("a");
    interest.remove("a");
    interest.remove("never there");
    assert!(interest.is_empty() && !interest.contains("a"));
    assert_eq!(interest.flush(), []);
    assert_settled(&interest);
    assert!(interest.cells.is_empty());
}

#[test]
fn equally_distant_candidates_are_chosen_by_lowest_key_and_then_keep_their_place() {
    let config = InterestConfig { max_selected: 2, max_observers: 2, ..unlimited() };
    let mut interest = Interest::new(config);
    // Four members 10 m from the centre, added in descending order to show that order does not matter.
    interest.upsert(4, [0.0, 10.0, 0.0], SAME);
    interest.upsert(3, [0.0, 0.0, 10.0], SAME);
    interest.upsert(2, [-10.0, 0.0, 0.0], SAME);
    interest.upsert(1, [10.0, 0.0, 0.0], SAME);
    interest.upsert(9, [0.0, 0.0, 0.0], SAME);
    interest.flush();
    assert_eq!(interest.selected(9), [1, 2], "the centre wants the two lowest keys");
    assert_eq!(interest.observers(9), [1, 2], "and grants the two lowest keys of the four that want it");
    assert_eq!(interest.selected(3), [1], "3 wants the centre and 1, and only 1 has a place for it");
    // A lower key at the same distance does not displace anyone: those already chosen count as nearer.
    interest.upsert(0, [0.0, -10.0, 0.0], SAME);
    interest.flush();
    assert_eq!(interest.selected(9), [1, 2]);
    assert_eq!(interest.observers(9), [1, 2]);
    assert_settled(&interest);
}

#[test]
fn a_target_wanted_by_a_hundred_members_grants_exactly_its_nearest_max_observers() {
    // Everyone wants everyone, so only the observer cap limits anything.
    let mut interest = Interest::new(InterestConfig { max_selected: 128, ..unlimited() });
    let cap = interest.config().max_observers as u32;
    assert_eq!(cap, 64);
    for key in (0..=100).rev() {
        interest.upsert(key, [key as f32, 0.0, 0.0], SAME);
    }
    interest.flush();
    assert_eq!(interest.members[&0].wanters.len(), 100);
    assert_eq!(interest.observers(0), (1..=cap).collect::<Vec<_>>());
    assert!(interest.selected(cap).contains(&0) && !interest.selected(cap + 1).contains(&0));
    assert_eq!(interest.observers(50), (18..=82).filter(|key| *key != 50).collect::<Vec<_>>());
    for a in 0..=100 {
        assert!(interest.observers(a).len() <= cap as usize);
        for b in 0..=100 {
            assert_eq!(interest.selected(a).contains(&b), interest.observers(b).contains(&a), "{a} and {b}");
        }
    }
    // The farthest member comes close: it takes the place of the farthest granted one.
    interest.upsert(100, [0.0, 0.5, 0.0], SAME);
    let changes = interest.flush();
    let target = changes.iter().find(|change| change.member == 0).unwrap();
    assert_eq!((&target.observers_added, &target.observers_removed), (&vec![100], &vec![cap]));
    let refused = changes.iter().find(|change| change.member == cap).unwrap();
    assert!(refused.selected_removed.contains(&0));
    assert!(interest.members[&cap].want.contains(&0), "it still wants the target and is not given another");
    assert_settled(&interest);
}

#[test]
fn a_granted_observer_keeps_its_place_until_another_is_clearly_closer() {
    let mut interest = Interest::new(InterestConfig { max_selected: 8, max_observers: 2, ..unlimited() });
    interest.upsert("target", [0.0, 0.0, 0.0], SAME);
    interest.upsert("a", [50.0, 0.0, 0.0], SAME);
    interest.upsert("b", [0.0, 0.0, 60.0], SAME);
    interest.flush();
    assert_eq!(interest.observers("target"), ["a", "b"]);
    // Closer than b, but by less than the 8 m switch margin.
    for z in [-55.0, -53.0, -52.0] {
        interest.upsert("c", [0.0, 0.0, z], SAME);
        interest.flush();
        assert_eq!(interest.observers("target"), ["a", "b"], "at {z}");
        assert!(!interest.selected("c").contains(&"target"));
    }
    interest.upsert("c", [0.0, 0.0, -51.0], SAME);
    interest.flush();
    assert_eq!(interest.observers("target"), ["a", "c"]);
    assert!(interest.selected("c").contains(&"target") && !interest.selected("b").contains(&"target"));
    // Now c holds the place: it counts as 43 m away and a as 42 m.
    interest.upsert("b", [0.0, 0.0, 45.0], SAME);
    interest.flush();
    assert_eq!(interest.observers("target"), ["a", "c"]);
    interest.upsert("b", [0.0, 0.0, 42.5], SAME);
    interest.flush();
    assert_eq!(interest.observers("target"), ["a", "b"], "b is closer than c counts, so c makes way");
    assert_settled(&interest);
}

#[test]
fn a_refused_member_gets_no_replacement_and_is_granted_when_a_place_opens() {
    let mut interest = Interest::new(InterestConfig { max_selected: 1, max_observers: 1, ..unlimited() });
    interest.upsert("near", [10.0, 0.0, 0.0], SAME);
    interest.upsert("far", [-20.0, 0.0, 0.0], SAME);
    interest.upsert("target", [0.0, 0.0, 0.0], SAME);
    interest.flush();
    // Both want the target, which has one place and gives it to the nearer.
    assert_eq!(interest.selected("near"), ["target"]);
    assert_eq!(interest.observers("target"), ["near"]);
    assert_eq!(interest.selected("far"), [""; 0], "refused, and it does not select the other one instead");
    assert_eq!(interest.selected("target"), ["near"]);
    interest.remove("near");
    let changes = interest.flush();
    assert_eq!(
        changes,
        [
            Change {
                member: "far",
                selected_added: vec!["target"],
                selected_removed: vec![],
                observers_added: vec!["target"],
                observers_removed: vec![],
            },
            Change {
                member: "target",
                selected_added: vec!["far"],
                selected_removed: vec!["near"],
                observers_added: vec!["far"],
                observers_removed: vec!["near"],
            },
        ]
    );
    assert_settled(&interest);
}

#[test]
fn a_removed_member_is_dropped_from_every_answer_at_once_and_reported_in_the_next_flush() {
    let mut interest = default_world();
    interest.upsert("a", [0.0, 0.0, 0.0], SAME);
    interest.upsert("b", [5.0, 0.0, 0.0], SAME);
    interest.upsert("c", [0.0, 0.0, 5.0], SAME);
    interest.flush();
    interest.remove("b");
    assert_eq!(interest.selected("b"), [""; 0]);
    assert_eq!(interest.selected("a"), ["c"]);
    assert_eq!(interest.observers("c"), ["a"]);
    assert_linked(&interest);
    let changes = interest.flush();
    assert_eq!(changed(&changes), ["a", "c"], "the removed member gets no change of its own");
    for change in &changes {
        assert_eq!((&change.selected_removed, &change.observers_removed), (&vec!["b"], &vec!["b"]));
        assert!(change.selected_added.is_empty() && change.observers_added.is_empty());
    }
    assert_eq!(interest.flush(), []);
    assert_settled(&interest);
}

#[test]
fn a_member_removed_and_added_again_before_a_flush_is_reported_as_gone_and_as_new() {
    let mut interest = default_world();
    interest.upsert("a", [0.0, 0.0, 0.0], SAME);
    interest.upsert("x", [10.0, 0.0, 0.0], SAME);
    interest.flush();
    interest.remove("x");
    interest.upsert("x", [10.0, 0.0, 0.0], SAME);
    assert_eq!(interest.selected("a"), [""; 0], "the new member is not selected before the flush");
    let changes = interest.flush();
    assert_eq!(
        changes,
        [
            Change {
                member: "a",
                selected_added: vec!["x"],
                selected_removed: vec!["x"],
                observers_added: vec!["x"],
                observers_removed: vec!["x"],
            },
            Change {
                member: "x",
                selected_added: vec!["a"],
                selected_removed: vec![],
                observers_added: vec!["a"],
                observers_removed: vec![],
            },
        ]
    );
    assert_eq!(interest.selected("a"), ["x"]);
    assert_settled(&interest);
}

#[test]
fn a_member_that_returns_after_removal_has_no_leave_margin() {
    let mut interest = default_world();
    interest.upsert("a", [0.0, 0.0, 0.0], SAME);
    interest.upsert("x", [100.0, 0.0, 0.0], SAME);
    interest.flush();
    interest.upsert("x", [140.0, 0.0, 0.0], SAME);
    interest.flush();
    assert_eq!(interest.selected("a"), ["x"], "kept up to 144 m");
    interest.remove("x");
    interest.upsert("x", [140.0, 0.0, 0.0], SAME);
    interest.flush();
    assert_eq!(interest.selected("a"), [""; 0], "a new member must come within 128 m");
    assert_settled(&interest);
}

#[test]
fn rounding_at_a_cell_boundary_never_hides_a_member_the_distance_test_accepts() {
    // The target ends a hair on the far side of the cell boundary at x = 0. In f32 its distance to the
    // observer is exactly 144 m, so it is kept, though 144 m back from the observer is cell 0 and not -1.
    let mut interest = default_world();
    interest.upsert("observer", [144.0, 0.0, 0.0], SAME);
    interest.upsert("target", [44.0, 0.0, 0.0], SAME);
    interest.flush();
    assert_eq!(interest.selected("observer"), ["target"]);
    let hair = [-1e-10, 0.0, 0.0];
    assert_eq!((distance([144.0, 0.0, 0.0], hair), interest.cell(hair)), (144.0, (-1, 0)));
    interest.upsert("target", hair, SAME);
    assert_eq!(interest.flush(), []);
    assert_eq!(interest.selected("observer"), ["target"]);
    assert_eq!(interest.selected("target"), ["observer"]);
    // The same with the observer arriving, and with no gap between entering and leaving.
    let config = InterestConfig { enter_distance: 144.0, ..InterestConfig::default() };
    let mut interest = Interest::new(config);
    interest.upsert("target", hair, SAME);
    interest.upsert("observer", [500.0, 0.0, 0.0], SAME);
    interest.flush();
    interest.upsert("observer", [144.0, 0.0, 0.0], SAME);
    assert_eq!(changed(&interest.flush()), ["observer", "target"]);
    assert_settled(&interest);
}

#[test]
fn positions_that_are_not_finite_are_in_range_of_nobody() {
    let mut interest = default_world();
    interest.upsert(0, [0.0, 0.0, 0.0], SAME);
    let odd = [
        [f32::NAN, 0.0, 0.0],
        [0.0, f32::NAN, 0.0],
        [f32::INFINITY, 0.0, f32::NEG_INFINITY],
        [f32::MAX, 0.0, f32::MIN],
        [f32::NAN, f32::NAN, f32::NAN],
    ];
    for (key, position) in (1..).zip(odd) {
        interest.upsert(key, position, SAME);
        interest.upsert(key, position, SAME);
    }
    assert_eq!(interest.flush(), []);
    assert_linked(&interest);
    // They can come back.
    for key in 1..=odd.len() as u32 {
        interest.upsert(key, [key as f32, 0.0, 0.0], SAME);
    }
    interest.flush();
    assert_eq!(interest.selected(0), [1, 2, 3, 4, 5]);
    interest.upsert(1, odd[0], SAME);
    interest.upsert(2, odd[3], SAME);
    interest.remove(3);
    interest.flush();
    assert_eq!(interest.selected(0), [4, 5]);
    assert_eq!(interest.observers(1), [0; 0]);
    assert_settled(&interest);
}

#[test]
fn two_members_are_compatible_if_there_is_a_version_both_speak() {
    let speaks = |oldest, newest| Versions { newest, oldest };
    for (one, other, expected) in [
        (speaks(6, 6), speaks(6, 6), true),
        (speaks(6, 8), speaks(7, 7), true),
        (speaks(6, 7), speaks(7, 9), true),
        (speaks(6, 6), speaks(7, 7), false),
        (speaks(6, 7), speaks(8, 9), false),
    ] {
        assert_eq!((one.compatible(other), other.compatible(one)), (expected, expected), "{one:?} and {other:?}");
    }
}

#[test]
fn incompatible_members_select_nobody_of_each_other_and_take_no_place() {
    const OLD: Versions = Versions { newest: 6, oldest: 6 };
    const NEW: Versions = Versions { newest: 7, oldest: 7 };
    const BOTH: Versions = Versions { newest: 7, oldest: 6 };
    let mut interest = Interest::new(InterestConfig { max_selected: 2, ..unlimited() });
    interest.upsert("old", [0.0, 0.0, 0.0], OLD);
    // Nearer than everybody else, and enough of them to fill every place.
    interest.upsert("new 1", [1.0, 0.0, 0.0], NEW);
    interest.upsert("new 2", [2.0, 0.0, 0.0], NEW);
    interest.upsert("both", [50.0, 0.0, 0.0], BOTH);
    interest.upsert("old 2", [60.0, 0.0, 0.0], OLD);
    interest.flush();
    assert_eq!(interest.selected("old"), ["both", "old 2"]);
    assert_eq!(interest.observers("old"), ["old 2"], "the other has two that are nearer");
    assert_eq!(interest.selected("new 1"), ["both", "new 2"]);
    assert_settled(&interest);

    // Versions that change where a member stands still are taken at the next flush.
    interest.upsert("old", [0.0, 0.0, 0.0], BOTH);
    interest.flush();
    assert_eq!(interest.selected("old"), ["new 1", "new 2"]);
    interest.upsert("old", [0.0, 0.0, 0.0], OLD);
    interest.flush();
    assert_eq!(interest.selected("old"), ["both", "old 2"]);
    assert!(!interest.selected("new 1").contains(&"old") && !interest.observers("new 1").contains(&"old"));
    assert_settled(&interest);
}

#[test]
fn results_do_not_depend_on_the_order_of_calls_between_flushes() {
    let mut rng = Rng(7);
    let config = InterestConfig { max_selected: 6, max_observers: 4, ..unlimited() };
    let placed: Vec<(u32, Vec3)> = (0..80).map(|key| (key, rng.position(300, true))).collect();
    let moved: Vec<(u32, Vec3)> = (0..80).step_by(3).map(|key| (key, rng.position(300, true))).collect();
    let (mut forward, mut backward) = (Interest::new(config), Interest::new(config));
    for &(key, position) in &placed {
        forward.upsert(key, position, SAME);
    }
    for &(key, position) in placed.iter().rev() {
        backward.upsert(key, position, SAME);
    }
    assert_eq!(forward.flush(), backward.flush());
    for &(key, position) in &moved {
        forward.upsert(key, position, SAME);
    }
    forward.remove(1);
    backward.remove(1);
    for &(key, position) in moved.iter().rev() {
        backward.upsert(key, position, SAME);
    }
    let changes = forward.flush();
    assert!(!changes.is_empty());
    assert_eq!(changes, backward.flush());
    for key in 0..80 {
        assert_eq!(forward.selected(key), backward.selected(key));
        assert_eq!(forward.observers(key), backward.observers(key));
    }
}

#[test]
#[should_panic(expected = "cell_size")]
fn a_cell_size_of_zero_is_refused() {
    Interest::<u32>::new(InterestConfig { cell_size: 0.0, ..InterestConfig::default() });
}

#[test]
#[should_panic(expected = "leave_distance")]
fn a_leave_distance_below_the_enter_distance_is_refused() {
    Interest::<u32>::new(InterestConfig { leave_distance: 100.0, ..InterestConfig::default() });
}

#[test]
#[should_panic(expected = "switch_margin")]
fn a_negative_switch_margin_is_refused() {
    Interest::<u32>::new(InterestConfig { switch_margin: -1.0, ..InterestConfig::default() });
}

// ---- Random comparison against a brute-force model ----

/// xorshift64*, seeded, so every run is the same.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn below(&mut self, bound: u64) -> u64 {
        (self.next() >> 32) % bound
    }

    /// Inclusive at both ends.
    fn between(&mut self, low: i32, high: i32) -> i32 {
        low + self.below((high - low + 1) as u64) as i32
    }

    /// A length between `low` and `high` half-metres. On the lattice it is a whole number of half-metres,
    /// which makes exact ties and exact boundary distances common. Off it, an arbitrary fraction is added.
    fn length(&mut self, low: i32, high: i32, lattice: bool) -> f32 {
        let fraction = if lattice { 0.0 } else { self.below(4099) as f32 / 4099.0 * 0.37 };
        self.between(low, high) as f32 * 0.5 + fraction
    }

    /// A position within `arena` metres of the origin on x and z, and up to 10 m high.
    fn position(&mut self, arena: i32, lattice: bool) -> Vec3 {
        let reach = 2 * arena;
        [self.length(-reach, reach, lattice), self.length(0, 20, lattice), self.length(-reach, reach, lattice)]
    }
}

/// What member `key` of a random comparison speaks: a third each the old version alone, the new one alone and
/// both.
fn speaks(key: u32) -> Versions {
    let (oldest, newest) = [(6, 6), (7, 7), (6, 7)][key as usize % 3];
    Versions { newest, oldest }
}

/// The rule applied the slow, obvious way: every flush recomputes every member against every other member,
/// from the positions and the previous flush's `want` and `observers`. No grid, no stale sets.
struct Model {
    config: InterestConfig,
    positions: BTreeMap<u32, Vec3>,
    rooms: BTreeMap<u32, Rooms>,
    want: BTreeMap<u32, BTreeSet<u32>>,
    observers: BTreeMap<u32, BTreeSet<u32>>,
}

impl Model {
    fn new(config: InterestConfig) -> Self {
        Self {
            config,
            positions: BTreeMap::new(),
            rooms: BTreeMap::new(),
            want: BTreeMap::new(),
            observers: BTreeMap::new(),
        }
    }

    fn upsert(&mut self, key: u32, position: Vec3, rooms: Rooms) {
        self.positions.insert(key, position);
        self.rooms.insert(key, rooms);
        self.want.entry(key).or_default();
        self.observers.entry(key).or_default();
    }

    fn remove(&mut self, key: u32) {
        self.positions.remove(&key);
        self.rooms.remove(&key);
        self.want.remove(&key);
        self.observers.remove(&key);
        for set in self.want.values_mut().chain(self.observers.values_mut()) {
            set.remove(&key);
        }
    }

    fn apart(a: Vec3, b: Vec3) -> f32 {
        let (x, y, z) = (a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        (x * x + y * y + z * z).sqrt()
    }

    fn lowest(mut ranked: Vec<(f32, u32)>, limit: usize) -> BTreeSet<u32> {
        ranked.sort_by(|a, b| a.partial_cmp(b).expect("distances are numbers"));
        ranked.into_iter().take(limit).map(|(_, key)| key).collect()
    }

    /// Whether two members can have to do with each other, spelled out.
    fn meet(&self, a: u32, b: u32) -> bool {
        let together = match (self.rooms[&a], self.rooms[&b]) {
            (Rooms::Every, Rooms::Every) => true,
            (Rooms::Every, Rooms::In { street, block }) | (Rooms::In { street, block }, Rooms::Every) => {
                street || block.is_some()
            }
            (Rooms::In { street: a, block: x }, Rooms::In { street: b, block: y }) => {
                (a && b) || (x.is_some() && x == y)
            }
        };
        together && speaks(a).compatible(speaks(b))
    }

    fn flush(&mut self) {
        let config = self.config;
        let mut want = BTreeMap::new();
        for (&a, &a_position) in &self.positions {
            let wanted = &self.want[&a];
            let mut ranked = Vec::new();
            let others = self.positions.iter().filter(|(b, _)| **b != a && self.meet(a, **b));
            for (&b, &b_position) in others {
                let distance = Self::apart(a_position, b_position);
                if wanted.contains(&b) {
                    if distance <= config.leave_distance {
                        ranked.push((distance - config.switch_margin, b));
                    }
                } else if distance <= config.enter_distance {
                    ranked.push((distance, b));
                }
            }
            let limited = config.max_links != usize::MAX;
            let whole = wanted.len() > config.max_selected;
            let near = |b: &u32| {
                *b != a && self.meet(a, *b) && Self::apart(a_position, self.positions[b]) <= config.leave_distance
            };
            let count = if whole { ranked.len() } else { self.positions.keys().filter(|b| near(b)).count() + REGROUP };
            let fits = limited && count <= config.max_links;
            want.insert(a, Self::lowest(ranked, if fits { config.max_links } else { config.max_selected }));
        }
        let mut wanters: BTreeMap<u32, Vec<u32>> = BTreeMap::new();
        for (&a, targets) in &want {
            for &b in targets {
                wanters.entry(b).or_default().push(a);
            }
        }
        let mut observers = BTreeMap::new();
        for (&b, &b_position) in &self.positions {
            let granted = &self.observers[&b];
            let (mut mutual, mut ranked) = (Vec::new(), Vec::new());
            for &a in wanters.get(&b).map_or(&[][..], Vec::as_slice) {
                let margin = if granted.contains(&a) { config.switch_margin } else { 0.0 };
                let list = if want[&b].contains(&a) { &mut mutual } else { &mut ranked };
                list.push((Self::apart(self.positions[&a], b_position) - margin, a));
            }
            let others = Self::lowest(ranked.clone(), config.max_links - want[&b].len());
            mutual.extend(ranked.into_iter().filter(|(_, a)| others.contains(a)));
            observers.insert(b, Self::lowest(mutual, config.max_observers));
        }
        self.want = want;
        self.observers = observers;
    }

    fn selected(&self, a: u32) -> Vec<u32> {
        self.want[&a].iter().copied().filter(|b| self.observers[b].contains(&a)).collect()
    }
}

/// What a consumer that only reads [`Change`]s believes: `selected` and `observers` per member.
type Shadow = BTreeMap<u32, (BTreeSet<u32>, BTreeSet<u32>)>;

fn apply(shadow: &mut Shadow, changes: &[Change<u32>], interest: &Interest<u32>) {
    let ascending = |keys: &[u32]| keys.windows(2).all(|pair| pair[0] < pair[1]);
    assert!(changes.windows(2).all(|pair| pair[0].member < pair[1].member), "changes are sorted by member");
    for change in changes {
        assert!(interest.contains(change.member), "no change for a removed member");
        assert!(!change.is_empty(), "no empty change");
        assert!(ascending(&change.selected_added) && ascending(&change.selected_removed));
        assert!(ascending(&change.observers_added) && ascending(&change.observers_removed));
        let (selected, observers) = shadow.entry(change.member).or_default();
        // Removals first; each must name something that was there, each addition something that was not.
        assert!(change.selected_removed.iter().all(|key| selected.remove(key)));
        assert!(change.selected_added.iter().all(|key| selected.insert(*key)));
        assert!(change.observers_removed.iter().all(|key| observers.remove(key)));
        assert!(change.observers_added.iter().all(|key| observers.insert(*key)));
    }
}

/// How often the interesting cases came up in a run, to prove a scenario exercises them.
#[derive(Debug, Default)]
struct Seen {
    flushes: u32,
    changes: u32,
    /// A member had `max_selected` wants.
    full_wants: u32,
    /// A member wanted more than `max_selected`, because all it could want fitted.
    whole_wants: u32,
    /// A member wanted another that did not grant it.
    refusals: u32,
    /// A survivor saw the same key removed and added in one flush.
    returns: u32,
}

struct Scenario {
    config: InterestConfig,
    seed: u64,
    steps: u32,
    /// Keys are drawn from `0..keys`.
    keys: u64,
    /// The first calls add the members `0..crowd`, so the run starts with a crowd in place.
    crowd: u32,
    /// Positions are drawn within this many metres of the origin on x and z.
    arena: i32,
    /// Whether positions are whole half-metres, see [`Rng::length`].
    lattice: bool,
    /// Whether the members are in rooms, and go from one to another. Without, each is in every room.
    rooms: bool,
}

/// The rooms the members of a random comparison go through, most of them on the street or inside block 1.
const ROOMS: [Rooms; 8] = [
    Rooms::STREET,
    Rooms::In { street: false, block: Some(1) },
    Rooms::In { street: true, block: Some(1) },
    Rooms::STREET,
    Rooms::In { street: false, block: Some(2) },
    Rooms::In { street: false, block: Some(1) },
    Rooms::Every,
    Rooms::In { street: false, block: None },
];

fn run(scenario: &Scenario) -> Seen {
    let Scenario { config, seed, steps, keys, crowd, arena, lattice, rooms } = *scenario;
    let mut rng = Rng(seed);
    let mut interest = Interest::new(config);
    let mut model = Model::new(config);
    let mut shadow = Shadow::new();
    let mut seen = Seen::default();
    for step in 0..steps {
        let key = rng.below(keys) as u32;
        let present: Vec<u32> = model.positions.keys().copied().collect();
        let someone = (!present.is_empty()).then(|| present[rng.below(present.len() as u64) as usize]);
        // Now and then somebody who moves has gone to another room.
        let turn = u64::from(step) / 97;
        let place = |interest: &mut Interest<u32>, model: &mut Model, key: u32, position: Vec3| {
            let rooms = if rooms { ROOMS[(u64::from(key) + turn) as usize % ROOMS.len()] } else { Rooms::Every };
            interest.upsert(key, position, Standing { versions: speaks(key), rooms });
            model.upsert(key, position, rooms);
            assert_eq!(interest.position(key), Some(position));
        };
        match (rng.below(100), someone) {
            _ if step < crowd => place(&mut interest, &mut model, step, rng.position(arena, lattice)),
            // A member walks up to 4 m on each axis.
            (0..=49, Some(walker)) => {
                let from = model.positions[&walker];
                let y = (from[1] + rng.length(-1, 1, lattice)).max(0.0);
                let to = [from[0] + rng.length(-8, 8, lattice), y, from[2] + rng.length(-8, 8, lattice)];
                place(&mut interest, &mut model, walker, to);
            }
            // Someone joins, or teleports within the arena.
            (0..=69, _) => place(&mut interest, &mut model, key, rng.position(arena, lattice)),
            // Someone joins or teleports far away, out of everyone's cells.
            (70..=73, _) => {
                let position = rng.position(arena, lattice);
                place(&mut interest, &mut model, key, [position[0] + 5000.0, position[1], position[2] - 9000.0]);
            }
            // A member is told to move to where it is.
            (74..=76, Some(still)) => {
                let position = model.positions[&still];
                place(&mut interest, &mut model, still, position);
            }
            // A member leaves and comes straight back, as a new member.
            (77..=81, Some(back)) => {
                let position = model.positions[&back];
                interest.remove(back);
                model.remove(back);
                shadow.remove(&back);
                place(&mut interest, &mut model, back, position);
            }
            // Someone leaves, or a key that is not a member is removed.
            _ => {
                interest.remove(key);
                model.remove(key);
                shadow.remove(&key);
                assert!(!interest.contains(key) && interest.selected(key).is_empty());
            }
        }
        assert_linked(&interest);
        // Usually flush after every call, sometimes let several pile up.
        if rng.below(3) == 0 && step + 1 != steps {
            continue;
        }
        let changes = interest.flush();
        model.flush();
        apply(&mut shadow, &changes, &interest);
        assert_settled(&interest);
        assert_eq!(interest.len(), model.positions.len());
        seen.flushes += 1;
        seen.changes += changes.len() as u32;
        for change in &changes {
            seen.returns +=
                change.selected_added.iter().filter(|key| change.selected_removed.contains(key)).count() as u32;
        }
        let nobody = (BTreeSet::new(), BTreeSet::new());
        for &member in model.positions.keys() {
            assert_eq!(interest.members[&member].want, model.want[&member], "want of {member} at step {step}");
            assert_eq!(interest.selected(member), model.selected(member), "selected of {member} at step {step}");
            let observers: Vec<u32> = model.observers[&member].iter().copied().collect();
            assert_eq!(interest.observers(member), observers, "observers of {member} at step {step}");
            let (selected, observers) = shadow.get(&member).unwrap_or(&nobody);
            assert_eq!(interest.selected(member), selected.iter().copied().collect::<Vec<_>>(), "step {step}");
            assert_eq!(interest.observers(member), observers.iter().copied().collect::<Vec<_>>(), "step {step}");
            seen.full_wants += u32::from(model.want[&member].len() == config.max_selected);
            seen.whole_wants += u32::from(model.want[&member].len() > config.max_selected);
            seen.refusals += (model.want[&member].len() - model.selected(member).len()) as u32;
        }
        assert!(shadow.keys().all(|member| interest.contains(*member)));
        if rng.below(8) == 0 {
            assert_eq!(interest.flush(), [], "a second flush has nothing to do");
        }
    }
    seen
}

#[test]
fn random_calls_match_a_brute_force_model_when_both_caps_are_tight() {
    let config = InterestConfig { max_selected: 4, max_observers: 3, ..unlimited() };
    let seen = run(&Scenario {
        config,
        seed: 0x5EED_0001,
        steps: 5000,
        keys: 60,
        crowd: 0,
        arena: 200,
        lattice: true,
        rooms: false,
    });
    assert!(seen.changes > 1000 && seen.full_wants > 1000 && seen.refusals > 1000 && seen.returns > 10, "{seen:?}");
}

#[test]
fn random_calls_match_a_brute_force_model_at_arbitrary_positions() {
    let config = InterestConfig { max_selected: 4, max_observers: 3, ..unlimited() };
    let seen = run(&Scenario {
        config,
        seed: 0x5EED_0006,
        steps: 5000,
        keys: 60,
        crowd: 0,
        arena: 200,
        lattice: false,
        rooms: false,
    });
    assert!(seen.changes > 1000 && seen.full_wants > 1000 && seen.refusals > 1000 && seen.returns > 10, "{seen:?}");
}

#[test]
fn random_calls_match_a_brute_force_model_with_the_default_config_in_a_crowd() {
    let seen = run(&Scenario {
        config: InterestConfig::default(),
        seed: 0x5EED_0002,
        steps: 300,
        keys: 140,
        crowd: 100,
        arena: 40,
        lattice: true,
        rooms: false,
    });
    assert!(seen.changes > 1000 && seen.full_wants > 1000 && seen.refusals > 100 && seen.returns > 10, "{seen:?}");
}

#[test]
fn random_calls_match_a_brute_force_model_with_odd_distances_and_cells() {
    let config = InterestConfig {
        cell_size: 50.0,
        enter_distance: 30.0,
        leave_distance: 45.0,
        max_selected: 6,
        switch_margin: 3.0,
        max_observers: 2,
        max_links: usize::MAX,
    };
    let seen = run(&Scenario {
        config,
        seed: 0x5EED_0003,
        steps: 5000,
        keys: 50,
        crowd: 0,
        arena: 60,
        lattice: true,
        rooms: false,
    });
    assert!(seen.changes > 1000 && seen.full_wants > 100 && seen.refusals > 1000 && seen.returns > 10, "{seen:?}");
}

#[test]
fn random_calls_match_a_brute_force_model_without_hysteresis_or_margin() {
    let config = InterestConfig {
        cell_size: 64.0,
        enter_distance: 100.0,
        leave_distance: 100.0,
        max_selected: 3,
        switch_margin: 0.0,
        max_observers: 3,
        max_links: usize::MAX,
    };
    let seen = run(&Scenario {
        config,
        seed: 0x5EED_0004,
        steps: 4000,
        keys: 40,
        crowd: 0,
        arena: 150,
        lattice: true,
        rooms: false,
    });
    assert!(seen.changes > 1000 && seen.full_wants > 1000 && seen.refusals > 100, "{seen:?}");
}

#[test]
fn random_calls_match_a_brute_force_model_without_an_observer_cap() {
    // With no observer cap everything wanted is selected.
    let config = InterestConfig { max_selected: 5, max_observers: usize::MAX, ..unlimited() };
    let seen = run(&Scenario {
        config,
        seed: 0x5EED_0005,
        steps: 4000,
        keys: 60,
        crowd: 0,
        arena: 200,
        lattice: true,
        rooms: false,
    });
    assert!(seen.changes > 1000 && seen.full_wants > 1000, "{seen:?}");
    assert_eq!(seen.refusals, 0);
}

/// The street, the inside of a block, and both.
const INSIDE: Rooms = Rooms::In { street: false, block: Some(7) };
const DOOR: Rooms = Rooms::In { street: true, block: Some(7) };

fn at(rooms: Rooms) -> Standing {
    Standing { versions: SAME, rooms }
}

#[test]
fn a_wall_keeps_those_inside_and_those_outside_from_each_other_and_at_the_door_one_has_both() {
    let mut interest = default_world();
    interest.upsert("street", [0.0, 0.0, 0.0], at(Rooms::STREET));
    interest.upsert("inside", [1.0, 0.0, 0.0], at(INSIDE));
    interest.upsert("next door", [2.0, 0.0, 0.0], at(Rooms::In { street: false, block: Some(8) }));
    interest.upsert("host", [3.0, 0.0, 0.0], at(Rooms::In { street: false, block: None }));
    interest.upsert("walker", [4.0, 0.0, 0.0], at(Rooms::STREET));
    assert_eq!(changed(&interest.flush()), ["street", "walker"]);
    interest.upsert("walker", [4.0, 0.0, 0.0], at(DOOR));
    interest.flush();
    assert_eq!(interest.selected("walker"), ["inside", "street"]);
    interest.upsert("walker", [4.0, 0.0, 0.0], at(INSIDE));
    interest.flush();
    assert_eq!(interest.selected("walker"), ["inside"]);
    assert_eq!(interest.selected("street"), [""; 0]);
    // Whoever says nothing of rooms is in all of them, but not where there is nobody.
    interest.upsert("old", [5.0, 0.0, 0.0], SAME);
    interest.flush();
    assert_eq!(interest.selected("old"), ["inside", "next door", "street", "walker"]);
    assert!(interest.selected("host").is_empty());
}

#[test]
fn whoever_moves_inside_gives_those_on_the_street_no_work() {
    let mut interest = default_world();
    interest.upsert("street", [0.0, 0.0, 0.0], at(Rooms::STREET));
    interest.upsert("inside", [1.0, 0.0, 0.0], at(INSIDE));
    interest.upsert("walker", [4.0, 0.0, 0.0], at(INSIDE));
    interest.flush();
    interest.upsert("walker", [5.0, 0.0, 0.0], at(INSIDE));
    assert_eq!(interest.stale_want, BTreeSet::from(["inside", "walker"]));
}

#[test]
fn a_party_that_fits_is_seen_whole_and_one_more_does_not_flip_it_back_and_forth() {
    let mut interest = default_world();
    let place = |key: u32| [(key % 6) as f32, 0.0, (key / 6) as f32];
    for key in 0..28 {
        interest.upsert(key, place(key), SAME);
    }
    interest.flush();
    assert!((0..28).all(|key| interest.selected(key).len() == 27));
    for key in 28..33 {
        interest.upsert(key, place(key), SAME);
        interest.flush();
    }
    assert!((0..33).all(|key| interest.members[&key].want.len() >= 24 && interest.selected(key).len() >= 24));
    assert_eq!(interest.selected(0).len(), 32);
    interest.upsert(33, place(33), SAME);
    interest.flush();
    assert_settled(&interest);
    assert!((0..34).all(|key| interest.members[&key].want.len() == 24));
    interest.remove(33);
    interest.flush();
    assert!((0..33).all(|key| interest.members[&key].want.len() == 24), "33 are still too many");
    for key in 29..33 {
        interest.remove(key);
    }
    interest.flush();
    assert!((0..29).all(|key| interest.selected(key).len() == 28));
}

#[test]
fn whoever_comes_up_to_a_crowd_sees_some_of_it_although_all_in_it_have_somebody_nearer() {
    let mut interest = default_world();
    for key in 0..100 {
        interest.upsert(key, [(key % 10) as f32, 0.0, (key / 10) as f32], SAME);
    }
    interest.upsert(100, [60.0, 0.0, 5.0], SAME);
    interest.flush();
    assert_settled(&interest);
    assert!(interest.selected(100).len() >= 12, "{}", interest.selected(100).len());
}
