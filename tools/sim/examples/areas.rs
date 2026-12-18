//! What areas save the nodes: the same people on the same walks, in a world where every client connects to
//! every node, and in worlds whose ground is handed out in areas to groups of nodes.
//! `cargo run --release -p mv-sim --example areas -- [setup ...] [--skyline CELLS] [--people N] [--seconds S]`
//!
//! Setups: `plain6` (6 nodes, no areas), `b3x2` (3 areas of 4 by 4 districts with 2 nodes each), `c2x3` (2 areas
//! of 6 by 6 districts with 3 nodes each), `crowd-plain6`, `crowd-b3x2`, `crowd-c2x3` (the same with a crowd at
//! one spot), `d-plain12` and `d6x2` (twice the people on twice the ground, with 12 nodes, in no areas and in 6
//! areas of 4 by 4 with 2 nodes each). A world with areas keeps nodes for open ground, so every setup with areas
//! has 2 more nodes in no area: b3x2 and c2x3 have 8, d6x2 has 14. Prints one block of markdown per setup.
//!
//! Every host publishes a preview of 36 solids (216 bytes). Clients that watch the skyline (`--skyline CELLS`)
//! fetch the previews of districts whose nodes they keep no session with by tiles over HTTP: the simulator asks
//! the node's state machine for the tile and counts the requests, the `304`s and the bodies.
//!
//! Bytes are those of the encoded messages, without WebSocket framing, TLS or TCP; of HTTP, the bodies are exact
//! and the heads an estimate. A node's time is that of its state machine and of decoding and encoding its
//! messages, on the machine that runs this, without sockets and encryption.

use std::collections::BTreeSet;

use mv_proto::{BlockBounds, DISTRICT_SIZE_M};
use mv_sim::{AreaSpec, ClientSpec, Movement, NodeHandle, Report, Rng, Sim, SimConfig};

const D: f32 = DISTRICT_SIZE_M as f32;

/// Where people live: x from 2 to 14 districts (3 km) and z from 0 to `rows` × 4 districts (1 km a row),
/// which no area at the start of the world touches.
fn region(rows: i32) -> ([f32; 2], [f32; 2]) {
    ([2.0 * D, 0.0], [14.0 * D, rows as f32 * 4.0 * D])
}

struct Setup {
    name: String,
    nodes: usize,
    /// Each area's districts, first and last, and how many nodes it has; nodes are handed out in order.
    areas: Vec<([i32; 2], [i32; 2], usize)>,
    rows: i32,
    /// People per row.
    people: u32,
    /// How many stand together in the middle of the second area (or at the same place), if any.
    crowd: u32,
}

fn setup(name: &str, people: u32) -> Setup {
    let strip = |rows: i32, per_area: usize| {
        let mut areas = Vec::new();
        for row in 0..rows {
            for column in 0..3 {
                let x = 2 + 4 * column;
                areas.push(([x, 4 * row], [x + 3, 4 * row + 3], per_area));
            }
        }
        areas
    };
    let (base, crowd) = match name.strip_prefix("crowd-") {
        Some(base) => (base, people / 3),
        None => (name, 0),
    };
    let (nodes, areas, rows) = match base {
        "plain6" => (6, Vec::new(), 1),
        "b3x2" => (8, strip(1, 2), 1),
        "c2x3" => (8, vec![([2, 0], [7, 5], 3), ([8, 0], [13, 5], 3)], 1),
        "d-plain12" => (12, Vec::new(), 2),
        "d6x2" => (14, strip(2, 2), 2),
        _ => panic!("no setup {name}"),
    };
    Setup { name: name.to_owned(), nodes, areas, rows, people, crowd }
}

struct Run {
    report: Report,
    /// Nodes in the area of each node, by index; `usize::MAX` for none.
    group: Vec<usize>,
    /// Over snapshots: clients signed in to nodes of more than one area, and clients in all.
    spanning: (u64, u64),
    /// Over snapshots: clients signed in to a node of more than one area among those within 192 m of a
    /// border between two areas, and those clients.
    near_border: (u64, u64),
    people: usize,
    /// The wall time of the events that are a node's (its ticks and what it receives) in the window, in
    /// milliseconds: a check on the nodes' own time, which counts only their state machines and coding.
    node_events_ms: f64,
}

/// The wall time of the node's events so far.
fn node_events_ms(report: &Report) -> f64 {
    report.wall.profile.iter().filter(|(name, ..)| name.starts_with("node")).map(|entry| entry.1).sum()
}

fn run(setup: &Setup, skyline: Option<u8>, seconds: u64, inset: f32) -> Run {
    let config = SimConfig { seed: 11, transcript: false, log_events: false, profile: true, ..SimConfig::default() };
    let mut sim = Sim::new(config);
    let nodes: Vec<NodeHandle> = (0..setup.nodes).map(|_| sim.add_node()).collect();
    let mut group = vec![usize::MAX; setup.nodes];
    let mut specs = Vec::new();
    let mut next = 0;
    for (index, (first, last, count)) in setup.areas.iter().enumerate() {
        let handed = &nodes[next..next + count];
        for node in handed {
            group[node.0 as usize] = index;
        }
        specs.push(AreaSpec::new(&format!("area-{index}"), *first, *last, handed));
        next += count;
    }
    if !specs.is_empty() {
        sim.set_areas(&specs);
    }

    // The same people in every setup with as many rows: a place and a walk each, from one seed.
    let mut rng = Rng::new(7, 9);
    let (ground_min, ground_max) = region(setup.rows);
    // With an inset, nobody comes nearer the ground's outer edge than that: within `PRESENCE_M` of it, a
    // client wants the nodes of the open ground beyond.
    let (min, max) = (ground_min.map(|value| value + inset), ground_max.map(|value| value - inset));
    let with = |spec: ClientSpec| match skyline {
        Some(cells) => spec.watching_skyline(cells),
        None => spec,
    };
    let mut people = Vec::new();
    for _ in 0..setup.people * setup.rows as u32 {
        let at = [rng.range_f32(min[0], max[0]), rng.range_f32(min[1], max[1])];
        // Most walk about a square of 400 m around where they start; a fifth stand still.
        let still = rng.chance(0.2);
        let side = 400.0;
        let corner = [0, 1].map(|axis| (at[axis] - side / 2.0).clamp(min[axis], max[axis] - side));
        let movement =
            if still { Movement::Still } else { Movement::RandomWalk { min: corner, size: side, speed: 1.4 } };
        people.push(sim.add_client(with(ClientSpec::at([at[0], 0.0, at[1]]).moving(movement).at_a_desk())));
    }
    // A host in the middle of every other district, standing in its block.
    for x in (ground_min[0] / D) as i32..(ground_max[0] / D) as i32 {
        for z in (ground_min[1] / D) as i32..(ground_max[1] / D) as i32 {
            let corner = [x * DISTRICT_SIZE_M + 100, z * DISTRICT_SIZE_M + 100];
            let bounds = BlockBounds { min: corner, size: [40, 40], height: 20 };
            let middle = [corner[0] as f32 + 20.0, 0.0, corner[1] as f32 + 20.0];
            let inside = (0..2).all(|axis| (min[axis]..max[axis]).contains(&middle[axis * 2]));
            if (x + z) % 2 == 0 || !inside {
                continue;
            }
            let preview = [0, 128, 255, 63, 0, 255].repeat(36);
            sim.add_client(with(ClientSpec::at(middle).hosting(bounds).publishing(preview).at_a_desk()));
        }
    }
    // A crowd that mills about one spot of 40 m, in the middle of the second area along x (and at the same
    // place with no areas).
    let middle = setup.areas.get(1).map_or(8.0 * D, |(first, last, _)| (first[0] + last[0] + 1) as f32 * D / 2.0);
    let spot = [middle - 20.0, 2.0 * D - 20.0];
    for _ in 0..setup.crowd {
        let at = [spot[0] + rng.range_f32(0.0, 40.0), spot[1] + rng.range_f32(0.0, 40.0)];
        let walk = Movement::RandomWalk { min: spot, size: 40.0, speed: 1.0 };
        people.push(sim.add_client(with(ClientSpec::at([at[0], 0.0, at[1]]).moving(walk).at_a_desk())));
    }

    let warmup = 40_000;
    sim.run_until(warmup);
    let before = node_events_ms(&sim.report());
    sim.reset_measurements();
    let mut spanning = (0, 0);
    let mut near_border = (0, 0);
    let borders: Vec<f32> = setup.areas.iter().map(|(first, ..)| first[0] as f32 * D).collect();
    let row_borders: Vec<f32> = setup.areas.iter().map(|(first, ..)| first[1] as f32 * D).collect();
    let end = warmup + seconds * 1000;
    let mut at = warmup;
    while at < end {
        at += 10_000;
        sim.run_until(at.min(end));
        for &client in &people {
            let groups: BTreeSet<usize> = nodes
                .iter()
                .filter(|node| sim.client(client).is_signed_in_to(**node))
                .map(|node| group[node.0 as usize])
                .collect();
            let spans = groups.len() > 1;
            spanning.0 += u64::from(spans);
            spanning.1 += 1;
            let [x, _, z] = sim.client(client).position();
            let inner = |lines: &[f32], value: f32, low: f32| {
                lines.iter().any(|line| *line > low + 1.0 && (value - line).abs() <= 192.0)
            };
            if !setup.areas.is_empty() && (inner(&borders, x, min[0]) || inner(&row_borders, z, min[1])) {
                near_border.0 += u64::from(spans);
                near_border.1 += 1;
            }
        }
    }
    let report = sim.report();
    let node_events_ms = node_events_ms(&report) - before;
    Run { report, group, spanning, near_border, people: people.len(), node_events_ms }
}

fn print(setup: &Setup, skyline: Option<u8>, inset: f32, run: &Run) {
    let report = &run.report;
    let seconds = report.window_ms as f64 / 1000.0;
    let per_s = |count: u64| count as f64 / seconds;
    let sky = skyline.map_or("none".to_owned(), |cells| format!("{cells} cells ({} m)", u32::from(cells) * 64));
    println!(
        "\n### {} — skyline {sky}{}\n\n{} clients ({} walking or standing, the rest hosts), {} nodes, {} areas, measured {:.0} s\n",
        setup.name,
        if inset > 0.0 { format!(", people kept {inset:.0} m inside the outer edge") } else { String::new() },
        report.clients,
        run.people,
        report.nodes.len(),
        setup.areas.len(),
        seconds
    );
    println!(
        "| node | area | sessions | announces/s | msgs in/s | msgs out/s | Peers/s | Signal/s | kB/s in | kB/s out | core ms per s | tiles/s | tile kB/s | 304 |"
    );
    println!("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
    let mut cpu = Vec::new();
    for node in &report.nodes {
        let group = run.group[node.index as usize];
        let area = if group == usize::MAX { "-".to_owned() } else { group.to_string() };
        let core = node.cpu_ms.0 / seconds;
        cpu.push(core);
        let unchanged = match node.tile_requests {
            0 => "-".to_owned(),
            requests => format!("{:.0}%", node.tiles_unchanged as f64 * 100.0 / requests as f64),
        };
        println!(
            "| {} | {area} | {:.0} | {:.0} | {:.0} | {:.0} | {:.0} | {:.0} | {:.1} | {:.1} | {:.1} | {:.2} | {:.2} | {unchanged} |",
            node.index,
            node.sessions_mean,
            per_s(node.announces_rx),
            per_s(node.messages_rx),
            per_s(node.messages_tx),
            per_s(node.peers_messages),
            per_s(node.signals_passed),
            node.rx_bps / 1000.0,
            node.tx_bps / 1000.0,
            core,
            per_s(node.tile_requests),
            per_s(node.tile_bytes) / 1000.0,
        );
    }
    let traffic = &report.traffic;
    let connections = &report.node_connections;
    let minutes = seconds / 60.0;
    println!(
        "\nPer client: nodes signed in to {:.2} (p95 {:.0}, max {:.0}); to nodes {:.0} B/s mean, {:.0} p95; from nodes {:.0} B/s mean, {:.0} p95.",
        connections.per_client.mean,
        connections.per_client.p95,
        connections.per_client.max,
        traffic.node_tx.mean,
        traffic.node_tx.p95,
        traffic.node_rx.mean,
        traffic.node_rx.p95
    );
    println!(
        "Per client over HTTP: {:.3} tiles/s mean ({:.3} p95), up {:.0} B/s, down {:.0} B/s mean ({:.0} p95), heads estimated.",
        traffic.tile_fetches.mean,
        traffic.tile_fetches.p95,
        traffic.http_tx.mean,
        traffic.http_rx.mean,
        traffic.http_rx.p95
    );
    let share = |(spans, all): (u64, u64)| if all == 0 { 0.0 } else { spans as f64 * 100.0 / all as f64 };
    println!(
        "Signed in to nodes of more than one area: {:.0}% of people; {:.0}% of those within 192 m of an inner border ({} of {} samples). Connections opened as wanted {} and closed as unwanted {} in the window: {:.2} changes per person per minute.",
        share(run.spanning),
        share(run.near_border),
        run.near_border.1,
        run.spanning.1,
        connections.connects,
        connections.closes,
        (connections.connects + connections.closes) as f64 / run.people as f64 / minutes,
    );
    let a = &report.anomalies;
    println!(
        "Violations {}; announces too soon {}, too late {}; node connections lost {} (expired {}). Peers joined per client {:.1} mean.",
        report.violations(),
        a.announces_too_soon,
        a.announces_too_late,
        a.node_losses,
        a.sessions_expired,
        report.peers.joined.mean,
    );
    for example in report.examples.iter().take(3) {
        println!("    ! {example}");
    }
    let cpu: f64 = report.nodes.iter().map(|node| node.cpu_ms.0).sum();
    println!(
        "Nodes' own time in all {:.0} ms of {:.0} s; the wall time of the nodes' events {:.0} ms.",
        cpu, seconds, run.node_events_ms
    );
}

/// How long `World::nodes_near` takes in each setup's world, at the presence radius and at the radii of the
/// skyline, from the middle of the people's ground: the most of what `Client::wanted_nodes` costs.
/// How many nodes a client wants in the middle of a large world tiled with areas of `side` by `side`
/// districts with `per_area` nodes each, 8 by 8 of them (the most a world holds is 64), at the presence
/// radius and at the radii of the skyline, with 2 more nodes for the open ground around them. Worked out from
/// the world's rules alone; nothing is simulated.
fn large_world(side: i32, per_area: usize) {
    let mut sim = Sim::new(SimConfig::default());
    let nodes: Vec<NodeHandle> = (0..64 * per_area + 2).map(|_| sim.add_node()).collect();
    let mut specs = Vec::new();
    for row in 0..8 {
        for column in 0..8 {
            let first = [2 + column * side, 2 + row * side];
            let index = (row * 8 + column) as usize;
            let handed = &nodes[index * per_area..(index + 1) * per_area];
            specs.push(AreaSpec::new(
                &format!("area-{index}"),
                first,
                [first[0] + side - 1, first[1] + side - 1],
                handed,
            ));
        }
    }
    sim.set_areas(&specs);
    let world = sim.current_world();
    let middle = (2 + 4 * side) as f32 * D;
    for radius in [mv_client_core::PRESENCE_M, 768.0, 2048.0] {
        let (mut most, mut sum) = (0, 0);
        let points = 400;
        for point in 0..points {
            // Over one whole area, so that some points are near its edges and some are not.
            let at = [
                middle + (point % 20) as f32 * side as f32 * D / 20.0,
                middle + (point / 20) as f32 * side as f32 * D / 20.0,
            ];
            let near = world.nodes_near(at, radius).len();
            most = most.max(near);
            sum += near;
        }
        println!(
            "areas of {side} by {side} districts with {per_area} nodes, 64 of them: within {radius:.0} m a client wants {:.1} nodes on average, {most} at most",
            sum as f64 / f64::from(points)
        );
    }
}

fn bench_nodes_near(names: &[String]) {
    for name in names {
        let setup = setup(name, 0);
        let mut sim = Sim::new(SimConfig::default());
        let nodes: Vec<NodeHandle> = (0..setup.nodes).map(|_| sim.add_node()).collect();
        let mut next = 0;
        let specs: Vec<AreaSpec> = (setup.areas.iter().enumerate())
            .map(|(index, (first, last, count))| {
                next += count;
                AreaSpec::new(&format!("area-{index}"), *first, *last, &nodes[next - count..next])
            })
            .collect();
        if !specs.is_empty() {
            sim.set_areas(&specs);
        }
        let world = sim.current_world();
        let (min, max) = region(setup.rows);
        let at = [(min[0] + max[0]) / 2.0 + 3.0, (min[1] + max[1]) / 2.0 + 5.0];
        for radius in [mv_client_core::PRESENCE_M, 768.0, 2048.0] {
            let calls: u32 = 2_000;
            let started = std::time::Instant::now();
            let mut found = 0;
            for call in 0..calls {
                found += world.nodes_near([at[0] + call as f32 * 0.01, at[1]], radius).len() as u32;
            }
            let each = started.elapsed().as_secs_f64() * 1e6 / f64::from(calls);
            println!("{name}: nodes_near within {radius:.0} m: {each:.1} us a call, {} nodes", found / calls);
        }
    }
}

fn main() {
    let mut names = Vec::new();
    let (mut skyline, mut people, mut seconds, mut inset) = (None, 300, 120, 0.0);
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = || args.next().expect("a value").parse::<u64>().expect("a number");
        match arg.as_str() {
            "--skyline" => skyline = Some(value() as u8),
            "--people" => people = value() as u32,
            "--seconds" => seconds = value(),
            "--inset" => inset = value() as f32,
            "--bench" => {
                bench_nodes_near(&["plain6".to_owned(), "b3x2".to_owned(), "c2x3".to_owned(), "d6x2".to_owned()]);
                large_world(4, 2);
                large_world(6, 3);
                return;
            }
            name => names.push(name.to_owned()),
        }
    }
    for name in names {
        let setup = setup(&name, people);
        let started = std::time::Instant::now();
        let run = run(&setup, skyline, seconds, inset);
        print(&setup, skyline, inset, &run);
        eprintln!("{name}: {:.1} s of wall time", started.elapsed().as_secs_f64());
    }
}
