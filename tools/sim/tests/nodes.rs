//! Nodes that go down, come back, vanish, are of an older version, or are added to and taken off the
//! world's list, under a world that goes on. The question is always the same: what does anybody
//! see of it who was not restarted?

use std::collections::{BTreeMap, BTreeSet};

use mv_client_core::{CLAIM_AWAY_MS, ClientConfig, NodeLostReason, WORLD_GRACE_MS};
use mv_proto::{
    BlockBounds, CELL_SIZE_M, Cell, ClaimRefusal, DISTRICT_SIZE_M, District, NODE_ALIVE_MS, NODE_SILENT_MS,
    NODE_VERSION, NODE_VERSION_OLDEST, RejectReason, Vec3,
};
use mv_sim::{Action, ClientId, ClientSpec, Logged, Movement, NodeHandle, Report, Rng, Sim, SimConfig, What};

/// How many blocks there are along each side of a [`Town`], one in every other cell.
const BLOCKS_A_SIDE: i32 = 6;
const TOWN_M: f32 = (2 * BLOCKS_A_SIDE * CELL_SIZE_M) as f32;

/// A world of 36 blocks, each with three guests standing in it, and a hundred people walking
/// about between them. Every other host's avatar stands in its block and the rest are far away.
struct Town {
    sim: Sim,
    nodes: Vec<NodeHandle>,
    blocks: BTreeMap<ClientId, BlockBounds>,
    /// When each client that is started again is.
    restarted: BTreeMap<ClientId, u64>,
    /// How many entries of the event list have been looked at.
    seen: usize,
}

impl Town {
    fn new(seed: u64, nodes: usize) -> Town {
        let mut config = SimConfig { seed, transcript: false, ..SimConfig::default() };
        // Nobody is left out for want of a place, so a link that closes closes for another reason.
        config.node.interest.max_selected = 100;
        config.node.interest.max_observers = 200;
        config.node.interest.max_links = usize::MAX;
        config.truth.sample_ms = 500;
        let mut sim = Sim::new(config);
        let nodes = (0..nodes).map(|_| sim.add_node()).collect();
        let mut blocks = BTreeMap::new();
        for n in 0..BLOCKS_A_SIDE * BLOCKS_A_SIDE {
            let corner = [n % BLOCKS_A_SIDE, n / BLOCKS_A_SIDE].map(|along| 2 * along * CELL_SIZE_M + 20);
            let plot = BlockBounds { min: corner, size: [24, 24], height: 8 };
            let middle = [corner[0] as f32 + 12.0, 0.0, corner[1] as f32 + 12.0];
            let at = if n % 2 == 0 { middle } else { [-2_000.0 - 400.0 * n as f32, 0.0, -2_000.0] };
            blocks.insert(sim.add_client(ClientSpec::at(at).hosting(plot)), plot);
            for side in [-6.0, 6.0, 10.0] {
                sim.add_client(ClientSpec::at([middle[0] + side, 0.0, middle[2] - side]));
            }
        }
        let mut rng = Rng::new(seed, 500);
        for _ in 0..100 {
            let at = [rng.range_f32(0.0, TOWN_M), 0.0, rng.range_f32(0.0, TOWN_M)];
            let walk = Movement::RandomWalk { min: [0.0, 0.0], size: TOWN_M, speed: 3.0 };
            sim.add_client(ClientSpec::at(at).moving(walk));
        }
        let mut town = Town { sim, nodes, blocks, restarted: BTreeMap::new(), seen: 0 };
        town.sim.run_until(30_000);
        assert_eq!(town.sim.report().violations(), 0, "{}", town.sim.report());
        assert!(town.blocks.keys().all(|host| town.sim.client(*host).hosting().unwrap().live));
        town.seen = town.sim.events().len();
        town
    }

    /// Runs on, and returns everything that somebody saw end in that time for no reason in the
    /// world itself: a block in view gone, a visit over that nobody walked away from, a link
    /// closed between two who are near each other or in one block, a block that lost its claim.
    /// What has to do with somebody who was started again less than half a minute ago is left out, and so
    /// are two who met less than a second ago: each node introduces them at a flush of its own, and if the
    /// one that did so first goes down before the other has, they are introduced anew.
    fn lost_until(&mut self, until_ms: u64) -> Vec<Logged> {
        let mut lost = Vec::new();
        while self.sim.now_ms() < until_ms {
            self.sim.run_until((self.sim.now_ms() + 100).min(until_ms));
            for event in &self.sim.events()[self.seen..] {
                let fresh = |client: ClientId| {
                    self.restarted.get(&client).is_some_and(|at| event.at_ms >= *at && event.at_ms - at < 30_000)
                };
                let (me, at) = (event.client, self.sim.client(event.client).position());
                let in_reach = |host: ClientId, guest: Vec3| self.blocks[&host].distance_to(guest) < 8.0;
                let unexplained = match event.what {
                    What::BlockGone(host) => !fresh(host) && in_view(at, self.blocks[&host]),
                    What::VisitOver(host) => !fresh(host) && in_reach(host, at),
                    What::VisitorLeft(guest) => !fresh(guest) && in_reach(me, self.sim.client(guest).position()),
                    What::Left(other) => {
                        let there = self.sim.client(other).position();
                        let visit = |host: ClientId, guest| self.blocks.contains_key(&host) && in_reach(host, guest);
                        // A fresh node introduces two who are no farther apart than this.
                        let near = self.sim.distance(me, other) < 126.0;
                        let met = |e: &Logged| {
                            e.client == me && matches!(e.what, What::OpenLink { peer, .. } if peer == other)
                        };
                        let mut lately = self.sim.events().iter().rev().take_while(|e| e.at_ms + 1_000 > event.at_ms);
                        let just_met = lately.any(met);
                        !fresh(other) && !just_met && (near || visit(me, there) || visit(other, at))
                    }
                    What::BlockSuspended | What::BlockRefused(..) => true,
                    _ => false,
                };
                if unexplained && !fresh(me) {
                    lost.push(*event);
                }
            }
            self.seen = self.sim.events().len();
        }
        lost
    }

    fn assert_nothing_is_lost_until(&mut self, until_ms: u64) {
        let lost = self.lost_until(until_ms);
        assert!(lost.is_empty(), "{} things were lost, first {:?}", lost.len(), &lost[..lost.len().min(8)]);
        assert_town_clean(&self.sim.report(), false);
    }

    /// Plans that a node goes down, and that a fresh one is up in its place `down_ms` later.
    fn restart_node(&mut self, node: NodeHandle, at_ms: u64, down_ms: u64) {
        self.sim.schedule(at_ms, Action::KillNode(node));
        self.sim.schedule(at_ms + down_ms, Action::StartNode(node));
    }

    fn restart_client(&mut self, client: ClientId, at_ms: u64) {
        self.sim.schedule(at_ms, Action::Restart(client));
        self.restarted.insert(client, at_ms);
    }

    /// Fails unless each node that is up holds every block in the districts it arbitrates by the list as
    /// it now stands, and no other.
    fn assert_every_block_is_at_both_of_its_nodes(&self) {
        for node in &self.nodes {
            let Some(stats) = self.sim.node_stats(*node) else { continue };
            let due = self.blocks.values().filter(|plot| self.sim.arbiters(plot.district()).contains(node)).count();
            assert_eq!(stats.blocks, due, "{node:?}");
        }
    }
}

/// Whether somebody here is told of a block there, with some metres to spare for how late a node knows
/// where they are.
fn in_view(at: Vec3, plot: BlockBounds) -> bool {
    let (first, last) = plot.cells();
    let off = |here: i32, first: i32, last: i32| here.abs_diff(here.clamp(first, last));
    [[-4.0, -4.0], [-4.0, 4.0], [4.0, -4.0], [4.0, 4.0]].into_iter().all(|[x, z]| {
        let here = Cell::at([at[0] + x, at[1], at[2] + z]);
        off(here.x, first.x, last.x) <= 2 && off(here.z, first.z, last.z) <= 2
    })
}

/// Fails if the run disagrees with the truth about blocks or visits, sampled twice a second, or
/// about anything else but for two counts. Two who come near each other just as a node goes down are
/// joined late if their first signals went through it (`missing_joins`), and a device that was
/// started again is joined late to those who knew it before (`visits_unlinked` as well). Both
/// are pinned in `findings.rs`.
fn assert_town_clean(report: &Report, restarts: bool) {
    let truth = &report.truth;
    let late = truth.missing_joins + if restarts { truth.visits_unlinked } else { 0 };
    assert_eq!(truth.total(), late, "{report}");
    let anomalies = &report.anomalies;
    let bad = anomalies.decode_errors
        + anomalies.protocol_errors
        + anomalies.sessions_expired
        + anomalies.rejected
        + anomalies.busy_loops
        + anomalies.announces_too_soon
        + anomalies.announces_too_late;
    assert_eq!(bad, 0, "{report}");
}

/// When `client`'s log first has `what` at or after `from_ms`.
fn at(sim: &Sim, client: ClientId, from_ms: u64, what: What) -> Option<u64> {
    let found = |event: &&Logged| event.client == client && event.at_ms >= from_ms && event.what == what;
    sim.events().iter().find(found).map(|event| event.at_ms)
}

#[test]
#[cfg_attr(debug_assertions, ignore = "too slow in a debug build")]
fn a_node_that_is_down_for_a_minute_costs_nobody_a_block_a_visit_or_a_link() {
    for (seed, nodes) in [(1, 2), (2, 4), (3, 2), (4, 4)] {
        let mut town = Town::new(seed, nodes);
        let down = town.nodes[seed as usize % nodes];
        town.restart_node(down, 30_000, 60_000);
        town.assert_nothing_is_lost_until(130_000);
        town.assert_every_block_is_at_both_of_its_nodes();
    }
}

#[test]
#[cfg_attr(debug_assertions, ignore = "too slow in a debug build")]
fn every_node_restarted_one_after_the_other_costs_nobody_a_block_a_visit_or_a_link() {
    for (seed, nodes) in [(5, 2), (6, 4), (7, 2), (8, 4)] {
        let mut town = Town::new(seed, nodes);
        for (n, node) in town.nodes.clone().into_iter().enumerate() {
            town.restart_node(node, 30_000 + 20_000 * n as u64, 2_000);
        }
        town.assert_nothing_is_lost_until(60_000 + 20_000 * nodes as u64);
        town.assert_every_block_is_at_both_of_its_nodes();
    }
}

#[test]
#[cfg_attr(debug_assertions, ignore = "too slow in a debug build")]
fn a_node_whose_machine_vanishes_is_given_up_in_fifteen_seconds_and_nothing_is_lost() {
    for (seed, nodes) in [(9, 2), (10, 4)] {
        let mut town = Town::new(seed, nodes);
        let gone = town.nodes[0];
        town.sim.schedule(30_000, Action::VanishNode(gone));
        town.sim.schedule(80_000, Action::StartNode(gone));
        town.assert_nothing_is_lost_until(120_000);
        // Everybody last heard it some time in the five seconds before it went, or while what it
        // had sent was still on its way.
        let noticed: Vec<u64> = town
            .sim
            .client_ids()
            .map(|client| at(&town.sim, client, 0, What::NodeLost(gone, NodeLostReason::Silent)).expect("it noticed"))
            .collect();
        let (first, last) = (noticed.iter().min().unwrap() - 30_000, noticed.iter().max().unwrap() - 30_000);
        println!("{nodes} nodes: a silent one was given up {first} to {last} ms after it vanished");
        let silent = u64::from(NODE_SILENT_MS);
        assert!(first >= silent - u64::from(NODE_ALIVE_MS) - 100 && last <= silent + 100, "{first} to {last} ms");
        town.assert_every_block_is_at_both_of_its_nodes();
    }
}

#[test]
#[cfg_attr(debug_assertions, ignore = "too slow in a debug build")]
fn a_node_of_an_older_version_is_refused_and_nothing_is_lost_at_the_other() {
    let mut town = Town::new(11, 2);
    // Clients exhaust the supported versions at this node and go on at the other.
    let old = town.nodes[0];
    let from = town.sim.now_ms();
    town.sim.set_node_version(old, NODE_VERSION_OLDEST - 1);
    town.restart_node(old, from, 2_000);
    let lost = town.lost_until(from + 30_000);
    assert!(lost.is_empty(), "{} things were lost, first {:?}", lost.len(), &lost[..lost.len().min(8)]);
    let refused = What::NodeLost(old, NodeLostReason::Rejected(RejectReason::UnsupportedVersion));
    for client in town.sim.client_ids() {
        assert!(at(&town.sim, client, from, refused).is_some(), "{client:?}");
        assert!(!town.sim.client(client).is_signed_in_to(old), "{client:?}");
    }
    // Every block is live all the while, at the node that speaks this version.
    assert!(town.blocks.keys().all(|host| town.sim.client(*host).hosting().is_some_and(|hosting| hosting.live)));
    assert_eq!(town.sim.node_stats(town.nodes[1]).unwrap().blocks, town.blocks.len());
}

#[test]
#[cfg_attr(debug_assertions, ignore = "too slow in a debug build")]
fn a_node_of_an_older_supported_version_is_rejoined_without_losing_visits() {
    let mut town = Town::new(11, 2);
    let old = town.nodes[0];
    let from = town.sim.now_ms();
    town.sim.set_node_version(old, NODE_VERSION - 1);
    town.restart_node(old, from, 2_000);
    assert!(town.lost_until(from + 30_000).is_empty());
    for client in town.sim.client_ids() {
        assert!(at(&town.sim, client, from, What::NodeLost(old, NodeLostReason::Older)).is_some());
        assert!(town.sim.client(client).is_signed_in_to(old));
    }
    town.assert_every_block_is_at_both_of_its_nodes();
}

#[test]
#[cfg_attr(debug_assertions, ignore = "too slow in a debug build")]
fn a_block_whose_two_nodes_were_both_down_is_back_soon_after_either_is() {
    for one_comes_back in [false, true] {
        let mut town = Town::new(12, 3);
        let (first, second, third) = (town.nodes[0], town.nodes[1], town.nodes[2]);
        for node in [first, second] {
            town.sim.schedule(30_000, Action::KillNode(node));
        }
        town.sim.schedule(90_000, Action::StartNode(first));
        if !one_comes_back {
            town.sim.schedule(90_000, Action::StartNode(second));
        }
        // The blocks that had those two are down, and no others.
        town.lost_until(60_000);
        let down = |town: &Town, plot: &BlockBounds| !town.sim.arbiters(plot.district()).contains(&third);
        let hosts: Vec<(ClientId, BlockBounds)> = town.blocks.iter().map(|(host, plot)| (*host, *plot)).collect();
        for (host, plot) in &hosts {
            let live = town.sim.client(*host).hosting().is_some_and(|hosting| hosting.live);
            assert_eq!(live, !down(&town, plot), "{host:?}");
        }
        assert!(hosts.iter().any(|(_, plot)| down(&town, plot)));

        town.lost_until(150_000);
        assert_town_clean(&town.sim.report(), false);
        let mut waits = Vec::new();
        for (host, plot) in hosts.iter().filter(|(_, plot)| down(&town, plot)) {
            let live = at(&town.sim, *host, 90_000, What::BlockLive(*plot)).expect("the block is live again");
            // One of the three guests, standing in the block all the while.
            let guest = ClientId(host.0 + 1);
            let seen = at(&town.sim, guest, 90_000, What::BlockSeen(*host)).expect("it is seen again");
            let visited = at(&town.sim, guest, 90_000, What::VisitStarted(*host)).expect("it is visited again");
            assert!(town.sim.client(guest).is_joined_to(*host));
            waits.push([live, seen, visited].map(|at| at - 90_000));
        }
        let worst = |n: usize| waits.iter().map(|wait| wait[n]).max().unwrap();
        let least = |n: usize| waits.iter().map(|wait| wait[n]).min().unwrap();
        println!(
            "{}: live {} to {} ms, seen {} to {} ms, visited {} to {} ms after the nodes were up, {} blocks",
            if one_comes_back { "one of the two back" } else { "both back" },
            least(0),
            worst(0),
            least(1),
            worst(1),
            least(2),
            worst(2),
            waits.len()
        );
        // Sixteen seconds at most until the host tries the node again. With one node it then waits for
        // the other no longer: it has been signed in to the third node all along.
        let reconnect = u64::from(SimConfig::default().reconnect.max_delay_ms);
        let retry = u64::from(ClientConfig::default().visit_retry_ms);
        let limit = reconnect + CLAIM_AWAY_MS + 1_000;
        assert!(worst(0) < limit && worst(1) < reconnect + limit && worst(2) < reconnect + limit + retry);
    }
}

/// Two hosts that want overlapping ground at nearly the same moment, over slow and uneven ways to
/// the nodes. Returns how long both said they were live at once, in milliseconds, and how many
/// are in the end.
fn race(seed: u64, trouble: Trouble) -> (u64, usize) {
    let mut config = SimConfig { seed, transcript: false, ..SimConfig::default() };
    config.node_link.latency_ms = (5, 400);
    config.node_link.jitter_ms = 200;
    config.peer_link.loss = 0.1;
    let mut sim = Sim::new(config);
    let nodes = [sim.add_node(), sim.add_node(), sim.add_node()];
    let plot = BlockBounds { min: [20, 20], size: [24, 24], height: 8 };
    let beside = BlockBounds { min: [30, 30], size: [20, 20], height: 8 };
    let arbiters = sim.arbiters(plot.district());
    assert!(nodes.contains(&arbiters[0]) && arbiters.len() == 2);
    let mut rng = Rng::new(seed, 900);
    let hosts =
        [(plot, -900.0), (beside, 900.0)].map(|(plot, x)| (sim.add_client(ClientSpec::at([x, 0.0, -900.0])), plot));
    sim.add_client(ClientSpec::at([30.0, 0.0, 30.0]));
    let claim_at = 5_000;
    for (host, plot) in hosts {
        sim.schedule(claim_at + rng.between(0, 600), Action::Claim(host, plot));
    }
    let moment = claim_at + rng.between(0, 2_500);
    match trouble {
        Trouble::None => {}
        Trouble::DownBefore(which) => sim.schedule(1, Action::KillNode(arbiters[which])),
        Trouble::DownDuring(which) => sim.schedule(moment, Action::KillNode(arbiters[which])),
        Trouble::BackDuring(which) => {
            sim.schedule(1, Action::KillNode(arbiters[which]));
            // Both have to find it again, at moments of their own, about when they stop waiting for it.
            sim.schedule(claim_at + rng.between(0, 12_000), Action::StartNode(arbiters[which]));
        }
        Trouble::Flapping => {
            for n in 0..6 {
                let (node, from) = (arbiters[rng.between(0, 1) as usize], 3_000 + 5_000 * n);
                sim.schedule(from + rng.between(0, 2_000), Action::KillNode(node));
                sim.schedule(from + rng.between(2_001, 4_900), Action::StartNode(node));
            }
        }
    }
    let live = |sim: &Sim| {
        hosts.iter().filter(|(host, _)| sim.client(*host).hosting().is_some_and(|hosting| hosting.live)).count()
    };
    let mut both_ms = 0;
    while sim.now_ms() < 120_000 {
        sim.run_for(20);
        both_ms += if live(&sim) == 2 { 20 } else { 0 };
    }
    let truth = sim.report().truth;
    assert_eq!((truth.block_overlaps, truth.blocks_unseen, truth.block_ghosts), (0, 0, 0), "{}", sim.report());
    // Whoever lost was told why.
    for (host, plot) in hosts {
        if sim.client(host).hosting().is_none() {
            let taken = What::BlockRefused(plot, ClaimRefusal::Taken);
            assert!(at(&sim, host, 0, taken).is_some(), "{:?}", sim.client(host).hosting());
        }
    }
    (both_ms, live(&sim))
}

#[derive(Clone, Copy, Debug)]
enum Trouble {
    None,
    /// The district's first node (0) or its second (1) is down before anybody claims, and stays so.
    DownBefore(usize),
    /// It goes down while the two claim, and stays so.
    DownDuring(usize),
    /// It is down before, and comes back while the two wait for it or have just stopped to.
    BackDuring(usize),
    /// Both go down and come back, several times, at random.
    Flapping,
}

#[test]
fn of_two_newcomers_that_want_the_same_ground_exactly_one_has_it_whatever_the_nodes_do() {
    use Trouble::{BackDuring, DownBefore, DownDuring, Flapping};
    for trouble in [
        Trouble::None,
        DownBefore(0),
        DownBefore(1),
        DownDuring(0),
        DownDuring(1),
        BackDuring(0),
        BackDuring(1),
        Flapping,
    ] {
        let runs: Vec<(u64, usize)> = (0..40).map(|seed| race(seed, trouble)).collect();
        let overlapped = runs.iter().filter(|(both_ms, _)| *both_ms > 0).count();
        let longest = runs.iter().map(|(both_ms, _)| *both_ms).max().unwrap();
        println!("{trouble:?}: both live for a while in {overlapped} of {} runs, {longest} ms at most", runs.len());
        assert!(runs.iter().all(|(_, live)| *live == 1), "{trouble:?}: {runs:?}");
        assert!(longest <= 45_000, "{trouble:?}: {longest} ms");
    }
}

/// Changes a town's list from its first `before` nodes to its first `after`, which is one more or
/// one fewer, by starting everybody again: the nodes one after the other at the times in
/// `nodes_at`, and the hosts and visitors in any order during `clients_at`. A node that is added runs
/// before anybody else has its name, and one that is taken off goes when nobody has. Returns the
/// town once all is settled, and what was lost.
fn change_list(
    seed: u64,
    before: usize,
    after: usize,
    nodes_at: impl Fn(u64) -> u64,
    clients_at: (u64, u64),
) -> (Town, Vec<Logged>) {
    let mut town = Town::new(seed, before);
    let mut rng = Rng::new(seed, 901);
    if after > before {
        let added = town.sim.add_node();
        town.nodes.push(added);
    }
    let list: Vec<NodeHandle> = town.nodes[..after].to_vec();
    town.sim.publish_list(&list);
    let running: Vec<NodeHandle> = town.nodes[..before.min(after)].to_vec();
    for (n, node) in (0..).zip(&running) {
        town.restart_node(*node, nodes_at(n), 2_000);
    }
    for client in town.sim.client_ids() {
        town.restart_client(client, rng.between(clients_at.0, clients_at.1));
    }
    let settled = clients_at.1.max(nodes_at(running.len() as u64 - 1)) + 30_000;
    let mut lost = town.lost_until(settled);
    if after < before {
        let removed = town.nodes.pop().unwrap();
        town.sim.schedule(settled, Action::KillNode(removed));
    }
    lost.extend(town.lost_until(settled + 30_000));
    (town, lost)
}

/// A node arbitrates more districts by the shorter of two lists that differ by one node than by the
/// longer, and by the shorter it grants every claim that anybody with either list makes there. So
/// the nodes must have the shorter for as long as anybody else may have either: when a node is
/// added, hosts and visitors are started again first, and the nodes last; when one is taken off,
/// the nodes first.
#[test]
#[cfg_attr(debug_assertions, ignore = "too slow in a debug build")]
fn a_node_added_to_the_list_last_at_the_nodes_costs_nobody_a_block_or_a_visit() {
    for seed in [13, 14] {
        let (town, lost) = change_list(seed, 2, 3, |n| 190_000 + 20_000 * n, (40_000, 160_000));
        assert!(lost.is_empty(), "{} things, first {:?}", lost.len(), &lost[..lost.len().min(8)]);
        assert_town_clean(&town.sim.report(), true);
        town.assert_every_block_is_at_both_of_its_nodes();
    }
}

#[test]
#[cfg_attr(debug_assertions, ignore = "too slow in a debug build")]
fn a_node_taken_off_the_list_first_at_the_nodes_costs_nobody_a_block_or_a_visit() {
    for seed in [15, 16] {
        let (town, lost) = change_list(seed, 3, 2, |n| 40_000 + 20_000 * n, (80_000, 200_000));
        assert!(lost.is_empty(), "{} things, first {:?}", lost.len(), &lost[..lost.len().min(8)]);
        assert_town_clean(&town.sim.report(), true);
        town.assert_every_block_is_at_both_of_its_nodes();
    }
}

/// A weakness, pinned here: in any other order a block may be held, for a while, at the only one of
/// its nodes that a host or a visitor can make use of, and is gone for them while that one is
/// down to be started again. Nothing is lost at any other moment, so it is the restarts of the nodes
/// that have to wait for the right time, and nobody else's.
#[test]
#[cfg_attr(debug_assertions, ignore = "too slow in a debug build")]
fn nodes_that_take_a_changed_list_at_any_time_cost_somebody_a_block_only_while_one_of_them_is_down() {
    for (seed, before, after) in [(17, 2, 3), (18, 3, 2)] {
        let nodes_at = |n| 80_000 + 40_000 * n;
        let (town, lost) = change_list(seed, before, after, nodes_at, (40_000, 160_000));
        let mut by_restart: BTreeMap<u64, usize> = BTreeMap::new();
        for event in &lost {
            let after_ms = (0..2).map(|n| event.at_ms.saturating_sub(nodes_at(n))).filter(|ms| *ms > 0).min();
            // The connections close a latency after the node is gone.
            assert!(after_ms.is_some_and(|ms| ms < 2_500), "{event:?}");
            *by_restart.entry(nodes_at(0).max(event.at_ms / 40_000 * 40_000)).or_default() += 1;
        }
        println!("{before} to {after} nodes in any order: {} things lost, by node restart {by_restart:?}", lost.len());
        assert!(!lost.is_empty());
        town.assert_every_block_is_at_both_of_its_nodes();
    }
}

/// When a list is published in [`change_running`], and the last moment at which anybody takes it.
const PUBLISHED_MS: u64 = 40_000;
const TAKEN_MS: u64 = PUBLISHED_MS + 150_000;

/// Publishes the first `after` of a town's nodes, of which its list had the first `before`: one more or
/// one fewer. Everybody takes the list as they run, at a moment of their own before [`TAKEN_MS`].
fn change_running(seed: u64, before: usize, after: usize) -> Town {
    let mut town = Town::new(seed, before);
    let mut rng = Rng::new(seed, 903);
    town.assert_nothing_is_lost_until(PUBLISHED_MS);
    if after > before {
        let added = town.sim.add_node();
        town.nodes.push(added);
    }
    let list: Vec<NodeHandle> = town.nodes[..after].to_vec();
    town.sim.publish_list(&list);
    for node in &town.nodes {
        town.sim.schedule(rng.between(PUBLISHED_MS, TAKEN_MS), Action::NodeTakesList(*node));
    }
    for client in town.sim.client_ids() {
        town.sim.schedule(rng.between(PUBLISHED_MS, TAKEN_MS), Action::TakeList(client));
    }
    town
}

/// When the last of those who took a list by [`TAKEN_MS`] has left the nodes it does without.
const LEFT_MS: u64 = TAKEN_MS + WORLD_GRACE_MS + 30_000;

#[test]
#[cfg_attr(debug_assertions, ignore = "too slow in a debug build")]
fn a_node_added_to_the_list_of_a_running_world_costs_nobody_anything() {
    for (seed, nodes) in [(19, 2), (21, 3)] {
        let mut town = change_running(seed, nodes, nodes + 1);
        town.assert_nothing_is_lost_until(LEFT_MS);
        town.assert_every_block_is_at_both_of_its_nodes();
    }
}

#[test]
#[cfg_attr(debug_assertions, ignore = "too slow in a debug build")]
fn a_node_taken_off_the_list_of_a_running_world_costs_nobody_anything_and_can_be_switched_off() {
    for (seed, nodes) in [(22, 3), (24, 4)] {
        let mut town = change_running(seed, nodes, nodes - 1);
        town.assert_nothing_is_lost_until(LEFT_MS);
        let removed = town.nodes.pop().unwrap();
        for client in town.sim.client_ids() {
            assert!(!town.sim.client(client).is_signed_in_to(removed), "{client:?}");
            let left = at(&town.sim, client, PUBLISHED_MS, What::NodeLost(removed, NodeLostReason::Removed));
            assert!(left.is_some_and(|at_ms| at_ms >= PUBLISHED_MS + WORLD_GRACE_MS), "{client:?}: {left:?}");
        }
        town.assert_every_block_is_at_both_of_its_nodes();
        town.sim.schedule(LEFT_MS, Action::KillNode(removed));
        town.assert_nothing_is_lost_until(LEFT_MS + 60_000);
    }
}

/// A weakness, pinned here: while a list is being taken, one who has it and one who does not have only one
/// of a district's nodes in common. If that one crashes, a block goes on at a node that its host's list
/// has and a visitor's may not, and such a visitor does without it until the node is back. No host loses
/// its block.
#[test]
#[cfg_attr(debug_assertions, ignore = "too slow in a debug build")]
fn a_node_that_crashes_while_a_list_is_taken_hides_blocks_from_some_until_it_is_back() {
    for (seed, before, after) in [(25, 2, 3), (28, 3, 2)] {
        let mut town = change_running(seed, before, after);
        let (down_at, back_at) = (115_000, 145_000);
        town.restart_node(town.nodes[0], down_at, back_at - down_at);
        let lost = town.lost_until(TAKEN_MS + 60_000);
        let hosts = lost.iter().filter(|event| matches!(event.what, What::BlockSuspended | What::BlockRefused(..)));
        assert_eq!(hosts.count(), 0);
        // Whoever tries a node again waits sixteen seconds at most, and hears of everything soon after.
        let again = back_at + u64::from(SimConfig::default().reconnect.max_delay_ms) + 2_000;
        assert!(lost.iter().all(|event| event.at_ms >= down_at && event.at_ms < again), "{lost:?}");
        let gone = |event: &Logged| match event.what {
            What::BlockGone(host) => Some((event.client, host, event.at_ms)),
            _ => None,
        };
        let missed: Vec<(ClientId, ClientId, u64)> = lost.iter().filter_map(gone).collect();
        // The hosts and guests were added first, and stand where they are.
        let stands = |client: ClientId| client.0 < 4 * town.blocks.len() as u32;
        let waits = missed.iter().filter(|(client, ..)| stands(*client)).map(|(client, host, from_ms)| {
            let seen = at(&town.sim, *client, *from_ms, What::BlockSeen(*host));
            seen.expect("it is seen again") - from_ms
        });
        println!(
            "{before} to {after} nodes, one down for 30 s: {} of {} people did without one or more of {} of {} blocks, \
             those who stand still for {} ms at most, and {} visits ended",
            missed.iter().map(|(client, ..)| client).collect::<BTreeSet<_>>().len(),
            town.sim.client_ids().count(),
            missed.iter().map(|(_, host, _)| host).collect::<BTreeSet<_>>().len(),
            town.blocks.len(),
            waits.max().unwrap_or(0),
            lost.iter().filter(|event| matches!(event.what, What::VisitOver(_))).count(),
        );
        assert!(!lost.is_empty());
        let truth = town.sim.report().truth;
        assert_eq!(truth.total(), truth.blocks_unseen + truth.missing_joins, "{}", town.sim.report());
        assert!(town.blocks.keys().all(|host| town.sim.client(*host).hosting().unwrap().live));
    }
}

/// Two newcomers want the same ground, one with a list of two nodes and one with a third on it.
/// Returns how many of them are live after a minute, or two if the node that both lists have for the
/// district is down for the first, and how many once the new list has reached everybody: the one with the old
/// list is started again, or all take it as they run.
fn race_over_a_changed_list(seed: u64, district: District, shared_down: bool, restart: bool) -> (usize, usize) {
    let mut sim = Sim::new(SimConfig { seed, transcript: false, ..SimConfig::default() });
    let old = [sim.add_node(), sim.add_node()];
    let mut rng = Rng::new(seed, 902);
    let corner = [district.x, district.z].map(|number| number * DISTRICT_SIZE_M + 20);
    let plot = BlockBounds { min: corner, size: [24, 24], height: 8 };
    let early = sim.add_client(ClientSpec::at([-900.0, 0.0, -900.0]));
    let by_old = sim.arbiters(district);
    sim.run_until(1_000);
    sim.add_node();
    let late = sim.add_client(ClientSpec::at([-900.0, 0.0, 900.0]));
    let by_new = sim.arbiters(district);
    let shared = *by_old.iter().find(|node| by_new.contains(node)).expect("the lists differ by one node");
    assert!(old.contains(&shared));
    if shared_down {
        sim.schedule(2_000, Action::KillNode(shared));
    }
    for host in [early, late] {
        sim.schedule(5_000 + rng.between(0, 300), Action::Claim(host, plot));
    }
    let live = |sim: &Sim| {
        let live = |host: &ClientId| sim.client(*host).hosting().is_some_and(|hosting| hosting.live);
        [early, late].iter().filter(|host| live(host)).count()
    };
    sim.run_until(60_000);
    if shared_down {
        sim.schedule(60_000, Action::StartNode(shared));
        sim.run_until(120_000);
    }
    let before = live(&sim);
    if restart {
        sim.schedule(120_000, Action::Restart(early));
    } else {
        sim.schedule(120_000 + rng.between(0, 30_000), Action::TakeList(early));
        for node in old {
            sim.schedule(120_000 + rng.between(0, 30_000), Action::NodeTakesList(node));
        }
    }
    sim.run_until(240_000);
    (before, live(&sim))
}

#[test]
fn of_two_newcomers_with_lists_that_differ_by_a_node_one_has_the_ground() {
    for seed in 0..30 {
        let district = District { x: seed as i32 % 6, z: seed as i32 / 6 };
        assert_eq!(race_over_a_changed_list(seed, district, false, false), (1, 1), "{district:?}");
    }
}

/// A weakness, pinned here: while the one node that both lists have for the district is down, each of the
/// two newcomers goes live at the node the other does not ask. When it is back both have the
/// ground for as long as their lists differ. It ends when the older of the two lists does.
#[test]
fn of_two_newcomers_whose_one_common_node_is_down_both_have_the_ground_until_their_lists_agree() {
    for restart in [true, false] {
        let mut both = 0;
        for seed in 0..30 {
            let district = District { x: seed as i32 % 6, z: seed as i32 / 6 };
            let (before, after) = race_over_a_changed_list(seed, district, true, restart);
            both += usize::from(before == 2);
            assert_eq!(after, 1, "{district:?}");
        }
        println!("both had the ground in {both} of 30 districts");
        assert!(both > 0);
    }
}
