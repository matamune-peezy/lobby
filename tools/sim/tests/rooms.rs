//! People in rooms: on the street, inside blocks and on their way between the two, against the ground truth.

use mv_proto::BlockBounds;
use mv_sim::{ClientSpec, Movement, SceneSpec, Sees, Sim, SimConfig, What};

const BLOCK: BlockBounds = BlockBounds { min: [12, 12], size: [20, 20], height: 8 };

#[test]
fn people_who_go_in_and_out_meet_those_they_see_and_nobody_else() {
    for seed in [1, 2] {
        let mut sim = Sim::new(SimConfig { seed, ..SimConfig::default() });
        sim.add_node();
        sim.add_node();
        let host =
            sim.add_client(ClientSpec::at([22.0, 0.0, 22.0]).hosting(BLOCK).max_visitors(50).seeing(Sees::OwnBlock));
        let mut people = |from: [f32; 3], to: [f32; 3]| {
            let walk = Movement::Patrol { a: from, b: to, speed: 1.5 };
            sim.add_client(ClientSpec::at(from).moving(walk).seeing(Sees::Insides))
        };
        let inside: Vec<_> =
            (0..5).map(|n| people([18.0, 0.0, 16.0 + n as f32], [26.0, 0.0, 16.0 + n as f32])).collect();
        let street: Vec<_> = (0..5).map(|n| people([-10.0, 0.0, n as f32 - 8.0], [0.0, 0.0, n as f32 - 8.0])).collect();
        for n in 0..4 {
            people([-8.0, 0.0, 18.0 + n as f32], [22.0, 0.0, 18.0 + n as f32]);
        }
        sim.run_until(120_000);
        let report = sim.report();
        assert_eq!(report.violations(), 0, "seed {seed}: {report}");
        for one in &inside {
            assert!(inside.iter().all(|other| other == one || sim.client(*one).is_joined_to(*other)), "seed {seed}");
            assert!(street.iter().all(|other| !sim.client(*one).is_joined_to(*other)), "seed {seed}");
            assert!(sim.client(*one).is_joined_to(host));
        }
        for one in &street {
            assert!(!sim.client(*one).is_joined_to(host), "a host is never on the street");
            let told = sim.events().iter().rev().find_map(|event| match event.what {
                What::PeopleInside(of, people) if event.client == *one && of == host => Some(people),
                _ => None,
            });
            assert!(told.is_some_and(|people| (5..=9).contains(&people)), "seed {seed}: told of {told:?}");
        }
    }
}

/// A host is not on the street: it is linked to whoever visits it, and no sooner. So what is in the block begins to
/// arrive later than it did from a host that was introduced from 128 m on, by about the time a link takes to open.
#[test]
fn a_block_begins_to_load_within_a_second_of_the_visit() {
    let load = |host_sees: Sees, speed: f32| {
        let mut sim = Sim::new(SimConfig { seed: 3, ..SimConfig::default() });
        sim.add_node();
        sim.add_node();
        let scene = SceneSpec::of(4, 200_000);
        let host = sim.add_client(ClientSpec::at([22.0, 0.0, 22.0]).hosting(BLOCK).serving(scene).seeing(host_sees));
        let (from, to) = ([-54.0, 0.0, 22.0], [22.0, 0.0, 22.0]);
        let visitor = sim.add_client(
            ClientSpec::at(from)
                .moving(Movement::Patrol { a: from, b: to, speed })
                .seeing(Sees::Insides)
                .joining_at(5_000),
        );
        sim.run_until(60_000);
        let when = |what: What| {
            let event = sim.events().iter().find(|event| event.client == visitor && event.what == what);
            event.unwrap_or_else(|| panic!("no {what:?}")).at_ms
        };
        let visit = when(What::VisitStarted(host));
        (when(What::SceneKnown(host)) - visit, when(What::SceneComplete(host)) - visit)
    };
    for speed in [1.5, 6.0] {
        let (before, now) = (load(Sees::Street, speed), load(Sees::OwnBlock, speed));
        println!("at {speed} m/s, ms from the visit to the manifest and to the whole scene: {before:?}, now {now:?}");
        assert!(now.0 <= 1_000, "{now:?}");
    }
}
