//! The people out to the view distance: who is in a crowd, and when one is sent.

use super::*;
use mv_proto::{Crowd, Rooms as Said};

/// A node that introduces nobody to anybody, so that everybody on the street is in a crowd.
fn lonely() -> Node {
    let interest = InterestConfig { max_selected: 0, max_observers: 0, ..interest_config() };
    Node::new(NodeConfig { interest, ..config() }, [7; 32])
}

/// Another device of another person for each `n`, for more people than [`device`] has.
fn person(n: u16) -> DeviceIdentity {
    let mut seed = [0xa5; 32];
    seed[..2].copy_from_slice(&n.to_le_bytes());
    let mut device = [0x5a; 32];
    device[..2].copy_from_slice(&n.to_le_bytes());
    RootKey::from_seed(&seed).device(&device, u64::MAX)
}

/// Signs `device` in on `conn` and has it stand at `x`, `z`.
fn stand(node: &mut Node, device: &DeviceIdentity, conn: u64, x: f32, z: f32, now: u64) {
    sign_in(node, device, conn, now);
    announce(node, conn, [x, 0.0, z], now);
}

fn watch(node: &mut Node, conn: u64, radius: u16, now: u64) {
    node.received(ConnId(conn), ClientToNode::WatchCrowd(radius), now);
}

fn rooms(node: &mut Node, conn: u64, street: bool, block: Option<&DeviceIdentity>, now: u64) {
    node.received(ConnId(conn), ClientToNode::Rooms(Said { street, block: block.map(key) }), now);
}

/// The crowds the node sent `conn` since it was last drained.
fn crowds(node: &mut Node, conn: u64) -> Vec<Crowd> {
    drain(node)
        .into_iter()
        .filter_map(|output| match output {
            NodeOutput::Send { conn: to, message: NodeToClient::Crowd(crowd) } if to == ConnId(conn) => Some(crowd),
            _ => None,
        })
        .collect()
}

/// Ticks the node at `now` and returns the one crowd it sent `conn`.
fn crowd_at(node: &mut Node, conn: u64, now: u64) -> Crowd {
    node.tick(now);
    match &crowds(node, conn)[..] {
        [crowd] => crowd.clone(),
        other => panic!("one crowd at {}, got {other:?}", now - T0),
    }
}

/// The node's number for the session of `device`.
fn id(node: &Node, device: &DeviceIdentity) -> u32 {
    node.sessions[&key(device)].id.0 as u32
}

fn ids(crowd: &Crowd) -> Vec<u32> {
    crowd.people.iter().map(|person| person.id).collect()
}

/// The numbers of these devices, in this order.
fn of(node: &Node, devices: &[&DeviceIdentity]) -> Vec<u32> {
    devices.iter().map(|device| id(node, device)).collect()
}

#[test]
fn somebody_comes_in_within_the_view_distance_and_goes_beyond_the_margin() {
    let mut node = lonely();
    let (viewer, a, b) = (device(1), device(2), device(3));
    stand(&mut node, &viewer, 1, 0.0, 0.0, T0);
    stand(&mut node, &a, 2, 90.0, 0.0, T0);
    stand(&mut node, &b, 3, 0.0, 110.0, T0);
    watch(&mut node, 1, 100, T0);
    let first = crowd_at(&mut node, 1, T0);
    assert!(first.whole, "the first is whole");
    assert_eq!(first.anchor, [0, 0]);
    assert_eq!(ids(&first), of(&node, &[&a]));

    // Who is in a whole crowd at `at`, after the one between.
    let whole = |node: &mut Node, at: u64| {
        crowd_at(node, 1, T0 + at - 500);
        let crowd = crowd_at(node, 1, T0 + at);
        assert!(crowd.whole);
        ids(&crowd)
    };

    // Out to the margin it stays, though nobody new comes in so far out.
    announce(&mut node, 2, [0.0, 0.0, -100.0 - f32::from(Crowd::MARGIN_M) + 0.5], T0 + 100);
    assert_eq!(whole(&mut node, 1_000), of(&node, &[&a]));
    // Beyond it it goes, and coming back to the edge is not enough.
    announce(&mut node, 2, [0.0, 0.0, -100.0 - f32::from(Crowd::MARGIN_M) - 0.5], T0 + 1_100);
    assert_eq!(whole(&mut node, 2_000), []);
    announce(&mut node, 2, [0.0, 0.0, -105.0], T0 + 2_100);
    announce(&mut node, 3, [0.0, 0.0, 99.5], T0 + 2_100);
    assert_eq!(whole(&mut node, 3_000), of(&node, &[&b]));
}

#[test]
fn a_smaller_view_distance_is_kept_to_at_once_and_none_beyond_the_largest_is_told() {
    let mut node = lonely();
    let (viewer, a, b) = (device(1), device(2), device(3));
    stand(&mut node, &viewer, 1, 0.0, 0.0, T0);
    stand(&mut node, &a, 2, 405.0, 0.0, T0);
    stand(&mut node, &b, 3, -999.0, 0.0, T0);
    stand(&mut node, &device(4), 4, 0.0, 1_001.0, T0);
    // More than the most is the most.
    watch(&mut node, 1, 5_000, T0);
    assert_eq!(ids(&crowd_at(&mut node, 1, T0)), of(&node, &[&a, &b]));

    // Smaller: the next crowd is whole, and has no margin, though `a` was told of and is within it.
    watch(&mut node, 1, 400, T0 + 100);
    let next = crowd_at(&mut node, 1, T0 + 500);
    assert!(next.whole);
    assert_eq!(ids(&next), []);
    assert!(!crowd_at(&mut node, 1, T0 + 1_000).whole, "then they alternate again");

    // Larger again, or the same: nothing changes of when crowds come.
    watch(&mut node, 1, 1_000, T0 + 1_100);
    watch(&mut node, 1, 1_000, T0 + 1_200);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 1_500));
    let again = crowd_at(&mut node, 1, T0 + 1_500);
    assert!(again.whole);
    assert_eq!(ids(&again), of(&node, &[&a, &b]));
}

#[test]
fn of_more_than_the_most_the_nearest_are_told_and_those_already_told_count_as_nearer() {
    let mut node = lonely();
    let viewer = device(1);
    stand(&mut node, &viewer, 1, 0.0, 0.0, T0);
    // One a metre farther than the one before, from 100 m out, ten more than the most.
    let people: Vec<DeviceIdentity> = (0..Crowd::MOST as u16 + 10).map(person).collect();
    for (n, someone) in people.iter().enumerate() {
        stand(&mut node, someone, 10 + n as u64, 100.0 + n as f32, 0.0, T0);
    }
    watch(&mut node, 1, 1_000, T0);
    let first = crowd_at(&mut node, 1, T0);
    let nearest: Vec<&DeviceIdentity> = people.iter().take(Crowd::MOST).collect();
    assert_eq!(ids(&first), of(&node, &nearest), "the nearest first");
    assert!(first.is_valid());

    // A newcomer less than `KEEP_M` nearer than the farthest told of takes no place.
    let newcomer = person(1_000);
    let farthest = 100.0 + (Crowd::MOST - 1) as f32;
    stand(&mut node, &newcomer, 5, 0.0, farthest - Crowd::KEEP_M + 1.0, T0 + 100);
    crowd_at(&mut node, 1, T0 + 500);
    assert_eq!(ids(&crowd_at(&mut node, 1, T0 + 1_000)), of(&node, &nearest));

    // More than that nearer, it takes the place of the farthest.
    announce(&mut node, 5, [0.0, 0.0, farthest - Crowd::KEEP_M - 1.0], T0 + 1_100);
    crowd_at(&mut node, 1, T0 + 1_500);
    let then = crowd_at(&mut node, 1, T0 + 2_000);
    let mut expected: Vec<u32> = of(&node, &nearest[..Crowd::MOST - 1]);
    // Nearest first: the newcomer is nearer than the last eight or so.
    let at = expected.len() - Crowd::KEEP_M as usize;
    expected.insert(at, id(&node, &newcomer));
    assert_eq!(ids(&then), expected);
}

#[test]
fn neither_the_viewer_nor_anybody_it_is_introduced_to_is_in_its_crowd() {
    let mut node = node();
    let (viewer, linked, far) = (device(1), device(2), device(3));
    stand(&mut node, &viewer, 1, 0.0, 0.0, T0);
    stand(&mut node, &linked, 2, 5.0, 0.0, T0);
    stand(&mut node, &far, 3, 70.0, 0.0, T0);
    node.tick(T0 + 250);
    assert!(node.sessions[&key(&viewer)].introduced.contains_key(&key(&linked)));
    drain(&mut node);
    watch(&mut node, 1, 100, T0 + 300);
    assert_eq!(ids(&crowd_at(&mut node, 1, T0 + 300)), of(&node, &[&far]));
    // Nor in a near one.
    announce(&mut node, 3, [60.0, 0.0, 30.0], T0 + 400);
    let near = crowd_at(&mut node, 1, T0 + 800);
    assert!(!near.whole);
    assert_eq!(ids(&near), of(&node, &[&far]));
}

#[test]
fn nobody_inside_a_block_is_in_a_crowd_and_a_viewer_inside_hears_of_nobody() {
    let mut node = lonely();
    let (viewer, out, inside, nowhere, door, host) = (device(1), device(2), device(3), device(4), device(5), device(9));
    stand(&mut node, &viewer, 1, 0.0, 0.0, T0);
    stand(&mut node, &out, 2, 100.0, 0.0, T0);
    stand(&mut node, &inside, 3, 120.0, 0.0, T0);
    rooms(&mut node, 3, false, Some(&host), T0);
    stand(&mut node, &nowhere, 4, 130.0, 0.0, T0);
    rooms(&mut node, 4, false, None, T0);
    // At the door one is on the street still.
    stand(&mut node, &door, 5, 140.0, 0.0, T0);
    rooms(&mut node, 5, true, Some(&host), T0);
    watch(&mut node, 1, 500, T0);
    assert_eq!(ids(&crowd_at(&mut node, 1, T0)), of(&node, &[&out, &door]));

    // Inside the viewer is told once that there is nobody, and then nothing.
    rooms(&mut node, 1, false, Some(&host), T0 + 100);
    let empty = crowd_at(&mut node, 1, T0 + 500);
    assert!(empty.whole && empty.people.is_empty());
    for at in [T0 + 1_000, T0 + 1_500] {
        node.tick(at);
        assert_eq!(crowds(&mut node, 1), []);
    }
    // Back on the street the next is whole.
    rooms(&mut node, 1, true, None, T0 + 1_600);
    let back = crowd_at(&mut node, 1, T0 + 2_000);
    assert!(back.whole);
    assert_eq!(ids(&back), of(&node, &[&out, &door]));
}

#[test]
fn every_other_crowd_has_only_those_near_that_were_in_the_whole_one_before() {
    let mut node = lonely();
    let (viewer, a, b, c, d) = (device(1), device(2), device(3), device(4), device(5));
    stand(&mut node, &viewer, 1, 10.4, -20.6, T0);
    sign_in(&mut node, &a, 2, T0);
    node.received(ConnId(2), ClientToNode::Announce { position: [60.4, 3.0, -20.6], velocity: [1.0, 0.5, -2.0] }, T0);
    stand(&mut node, &b, 3, 10.4 + 85.0, -20.6, T0);
    stand(&mut node, &c, 4, 10.4, 300.0, T0);
    watch(&mut node, 1, 500, T0);
    let crowd = |node: &mut Node, at: u64, whole: bool| {
        let crowd = crowd_at(node, 1, T0 + at);
        assert_eq!(crowd.whole, whole, "at {at}");
        crowd
    };
    let first = crowd(&mut node, 0, true);
    assert_eq!(first.anchor, [10, -21]);
    assert_eq!(ids(&first), of(&node, &[&a, &b, &c]));
    let (position, velocity) = first.place(&first.people[0]);
    assert!((position[0] - 60.4).abs() < Crowd::STEP_M && (position[2] + 20.6).abs() < Crowd::STEP_M);
    assert_eq!((position[1], velocity), (3.0, [1.0, 0.5, -2.0]));

    assert_eq!(ids(&crowd(&mut node, 500, false)), of(&node, &[&a]));
    announce(&mut node, 3, [10.4 + 79.0, 0.0, -20.6], T0 + 600);
    crowd(&mut node, 1_000, true);
    assert_eq!(ids(&crowd(&mut node, 1_500, false)), of(&node, &[&a, &b]));
    // Who was near goes out of it a little farther on.
    announce(&mut node, 3, [10.4 + 86.0, 0.0, -20.6], T0 + 1_600);
    crowd(&mut node, 2_000, true);
    assert_eq!(ids(&crowd(&mut node, 2_500, false)), of(&node, &[&a, &b]));
    announce(&mut node, 3, [10.4 + 89.0, 0.0, -20.6], T0 + 2_600);
    crowd(&mut node, 3_000, true);
    // A newcomer, however near, waits for the next whole one.
    stand(&mut node, &d, 5, 12.0, -20.6, T0 + 3_100);
    assert_eq!(ids(&crowd(&mut node, 3_500, false)), of(&node, &[&a]));
    assert_eq!(ids(&crowd(&mut node, 4_000, true)), of(&node, &[&d, &a, &b, &c]));
}

#[test]
fn a_person_keeps_a_number_for_the_session_and_the_colours_of_their_identity() {
    let mut node = lonely();
    let (viewer, a, b) = (device(1), device(2), device(3));
    stand(&mut node, &viewer, 1, 0.0, 0.0, T0);
    stand(&mut node, &a, 2, 10.0, 0.0, T0);
    stand(&mut node, &b, 3, 20.0, 0.0, T0);
    watch(&mut node, 1, 100, T0);
    let first = crowd_at(&mut node, 1, T0);
    for at in [500, 1_000, 1_500] {
        assert_eq!(ids(&crowd_at(&mut node, 1, T0 + at)), ids(&first));
    }
    let hue = |device: &DeviceIdentity| [device.id().0.0[0], device.id().0.0[2]];
    assert_eq!(first.people.iter().map(|person| person.hue).collect::<Vec<_>>(), [hue(&a), hue(&b)]);
    assert_ne!(hue(&a), hue(&b));

    // Signed in again, the same person has another number.
    let before = id(&node, &a);
    node.disconnected(ConnId(2), T0 + 1_600);
    stand(&mut node, &a, 4, 10.0, 0.0, T0 + 1_600);
    assert_ne!(id(&node, &a), before);
    assert_eq!(ids(&crowd_at(&mut node, 1, T0 + 2_000)), of(&node, &[&a, &b]));
}

#[test]
fn watchers_are_due_at_their_own_times_until_they_stop_or_go() {
    let mut node = lonely();
    for (n, conn) in [(1, 1), (2, 2), (3, 3)] {
        stand(&mut node, &device(n), conn, f32::from(n), 0.0, T0);
    }
    watch(&mut node, 1, 100, T0 + 10);
    watch(&mut node, 2, 100, T0 + 120);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 50));
    node.tick(T0 + 50);
    assert_eq!(by_conn(drain(&mut node)).len(), 1);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 150));
    node.tick(T0 + 150);
    assert_eq!(crowds(&mut node, 2).len(), 1);

    // A late tick skips what it missed and keeps the step.
    node.tick(T0 + 1_100);
    assert_eq!(drain(&mut node).len(), 2);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 1_150));

    // With 0 one stops; the other goes with its session.
    watch(&mut node, 1, 0, T0 + 1_120);
    node.disconnected(ConnId(2), T0 + 1_120);
    drain(&mut node);
    node.tick(T0 + 1_120);
    node.tick(T0 + 1_150);
    node.tick(T0 + 1_550);
    assert_eq!(crowds(&mut node, 1), []);
    assert!(node.crowds.due_ms().is_none());
}
