//! What rooms and the limit on links save: the same people on the same walks, once as it was before and once
//! as it is. `cargo run --release -p mv-sim --example rooms`
//!
//! Bytes are of the encoded messages, with 95 a datagram added for the headers around it. A
//! node's share of a core is that of its state machine and of decoding and encoding what it is sent and says,
//! without sockets, encryption and relayed traffic.

use mv_interest::InterestConfig;
use mv_proto::BlockBounds;
use mv_sim::{ClientSpec, Movement, Report, Sees, Sim, SimConfig};

const HEADERS: f64 = 95.0;

struct Scene {
    name: &'static str,
    blocks: i32,
    /// In each block.
    inside: u32,
    street: u32,
    /// Who goes in and out all the time, through the wall of the first block.
    doors: u32,
}

fn run(scene: &Scene, rooms: bool, limit: bool) -> Report {
    let mut config = SimConfig { seed: 5, profile: true, transcript: false, log_events: false, ..SimConfig::default() };
    if !limit {
        config.node.interest =
            InterestConfig { max_selected: 32, max_observers: 64, max_links: usize::MAX, ..InterestConfig::default() };
    }
    let mut sim = Sim::new(config);
    sim.add_node();
    sim.add_node();
    let (person, host) = if rooms { (Sees::Insides, Sees::OwnBlock) } else { (Sees::Street, Sees::Street) };
    let walk = |min: [f32; 2], size: f32| Movement::RandomWalk { min, size, speed: 1.5 };
    for block in 0..scene.blocks {
        // Around the point where four districts meet, with avenues of 24 m between them.
        let corner = [[12, 12], [-40, 12], [12, -40], [-40, -40]][block as usize];
        let bounds = BlockBounds { min: corner, size: [28, 28], height: 8 };
        let middle = [corner[0] as f32 + 14.0, 0.0, corner[1] as f32 + 14.0];
        sim.add_client(ClientSpec::at(middle).hosting(bounds).max_visitors(100).seeing(host).at_a_desk());
        for _ in 0..scene.inside {
            let within = walk([corner[0] as f32 + 2.0, corner[1] as f32 + 2.0], 24.0);
            sim.add_client(ClientSpec::at(middle).moving(within).seeing(person).at_a_desk());
        }
    }
    for n in 0..scene.street {
        // Half of them in each of the two streets that cross at the origin.
        let side = (n / 2) as f32 * 2.0 - scene.street as f32 / 2.0;
        let (a, b) =
            if n % 2 == 0 { ([side, 0.0, 0.0], [-side, 0.0, 2.0]) } else { ([0.0, 0.0, side], [2.0, 0.0, -side]) };
        sim.add_client(ClientSpec::at(a).moving(Movement::Patrol { a, b, speed: 1.5 }).seeing(person).at_a_desk());
    }
    for n in 0..scene.doors {
        let (a, b) = ([-2.0, 0.0, 18.0 + n as f32 % 16.0], [20.0, 0.0, 18.0 + n as f32 % 16.0]);
        sim.add_client(ClientSpec::at(a).moving(Movement::Patrol { a, b, speed: 1.5 }).seeing(person).at_a_desk());
    }
    sim.run_until(30_000);
    sim.reset_measurements();
    sim.run_until(90_000);
    sim.report()
}

fn main() {
    println!(
        "{:34} {:7} | {:^11} | {:^17} | {:^15} | {:^20} | wrong",
        "", "", "links", "peers kB/s", "node B/s each", "a node"
    );
    println!(
        "{:34} {:7} | {:>5} {:>5} | {:>8} {:>8} | {:>7} {:>7} | {:>6} {:>6} {:>6} |",
        "", "", "mean", "most", "up", "down", "up", "down", "core %", "kB/s", "signal"
    );
    let scenes = [
        Scene { name: "16 inside, 16 on the street", blocks: 1, inside: 16, street: 16, doors: 0 },
        Scene { name: "4 blocks of 24, 64 on the street", blocks: 4, inside: 24, street: 64, doors: 0 },
        Scene { name: "the same, 32 through a door", blocks: 4, inside: 24, street: 64, doors: 32 },
        Scene { name: "4 empty blocks, 24 on the street", blocks: 4, inside: 0, street: 24, doors: 0 },
        Scene { name: "4 empty blocks, 128 on the street", blocks: 4, inside: 0, street: 128, doors: 0 },
        Scene { name: "4 blocks of 80, 128 on the street", blocks: 4, inside: 80, street: 128, doors: 0 },
    ];
    for scene in &scenes {
        for (name, rooms, limit) in [("before", false, false), ("limit", false, true), ("both", true, true)] {
            let report = run(scene, rooms, limit);
            let traffic = &report.traffic;
            let wire = |bytes: f64, count: f64| (bytes + HEADERS * count) / 1000.0;
            let node = &report.nodes[0];
            let spent: f64 =
                (report.wall.profile.iter().filter(|(name, ..)| name.starts_with("node")).map(|p| p.1)).sum();
            println!(
                "{:34} {name:7} | {:5.1} {:5} | {:8.1} {:8.1} | {:7.0} {:7.0} | {:6.2} {:6.1} {:6.1} | {}",
                scene.name,
                report.peers.joined.mean,
                report.peers.max_joined,
                wire(traffic.peer_datagram_tx.mean, traffic.datagrams_tx.mean),
                wire(traffic.peer_datagram_rx.mean, traffic.datagrams_rx.mean),
                node.per_client_rx_bps.mean,
                node.per_client_tx_bps.mean,
                // Of two nodes, over the whole run, signing in included.
                spent / 2.0 / report.sim_ms as f64 * 100.0,
                (node.rx_bps + node.tx_bps) / 1000.0,
                node.signals_passed as f64 * 1000.0 / report.window_ms as f64,
                report.violations(),
            );
            for example in report.examples.iter().take(2) {
                println!("    {example}");
            }
        }
    }
}
