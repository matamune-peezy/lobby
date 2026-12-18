//! A crowd at four blocks, over real sockets, for measuring the nodes it is signed in to.
//! `rooms <people in each block> <on the street> <at the doors> <blocks far off> <seconds to settle>
//! <seconds to measure> <node> ...`, each node written as for `mv-bot --node`.
//!
//! Prints `measure` and `done` at either end of the time to measure, for whoever reads the nodes' use of the
//! machine then, and what the people had in between.

use std::time::Duration;

use mv_bot::{BotConfig, BotStats, HostPlan, Movement, NodeAddr, Swarm};

fn main() {
    let words: Vec<String> = std::env::args().skip(1).collect();
    let number = |index: usize| words[index].parse::<u32>().expect("a number");
    let (inside, street, doors, far) = (number(0), number(1), number(2), number(3));
    let (settle, measure) = (number(4), number(5));
    let nodes: Vec<NodeAddr> = words[6..].iter().map(|node| NodeAddr::parse(node).expect("id@url")).collect();

    let mut bots = Vec::new();
    let mut add = |movement: Movement, side: Option<u16>| {
        let mut config = BotConfig::new(nodes.clone(), 9, bots.len() as u32);
        config.movement = movement;
        config.skyline = far > 0;
        config.rooms = true;
        config.hosting = side.map(|side| HostPlan { side: [side; 2], max_visitors: 100, ..HostPlan::default() });
        bots.push(config);
    };
    // Around the point where four districts meet, with avenues of 24 m between them.
    let middles = [[26.0, 26.0], [-26.0, 26.0], [26.0, -26.0], [-26.0, -26.0]];
    for at in middles {
        add(Movement::Stand { at }, Some(28));
    }
    for n in 0..far as i32 {
        // Sixteen to a district, 64 m apart, from 256 m on.
        let at = [(n % 20 - 10) as f32 * 64.0 + 32.0, (n / 20 + 4) as f32 * 64.0 + 32.0];
        add(Movement::Stand { at }, Some(40));
    }
    let hosts = 4 + far as usize;
    for n in 0..inside * 4 {
        add(Movement::RandomWalk { center: middles[n as usize % 4], size: 24.0, speed: 1.5 }, None);
    }
    for n in 0..street {
        let along = (n / 2 % 8) as f32 * 10.0 - 35.0;
        let center = if n % 2 == 0 { [along, 0.0] } else { [0.0, along] };
        add(Movement::RandomWalk { center, size: 9.0, speed: 1.5 }, None);
    }
    for n in 0..doors {
        // Half of the square is inside a block and half on the street.
        let center = [[12.0, 26.0], [-12.0, 26.0], [12.0, -26.0], [-12.0, -26.0]][n as usize % 4];
        add(Movement::RandomWalk { center, size: 12.0, speed: 3.0 }, None);
    }

    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("a runtime starts");
    runtime.block_on(async {
        let swarm = Swarm::spawn(bots).await.expect("the bots start");
        tokio::time::sleep(Duration::from_secs(settle.into())).await;
        println!("measure");
        let before = swarm.stats();
        tokio::time::sleep(Duration::from_secs(measure.into())).await;
        println!("done");
        let after = swarm.stats();
        let people = after.len() - hosts;
        let rate = |of: fn(&BotStats) -> u64| {
            let sum = |stats: &[BotStats]| stats[hosts..].iter().map(of).sum::<u64>();
            (sum(&after) - sum(&before)) as f64 / f64::from(measure) / people as f64
        };
        let links: Vec<u64> = after[hosts..].iter().map(|bot| bot.joined_now).collect();
        println!(
            "people {people} links {:.1} most {} up {:.0} down {:.0} poses {:.0} opens {:.2} failed {:.3} \
             to-node {:.0} from-node {:.0} visiting {} seen {}",
            links.iter().sum::<u64>() as f64 / people as f64,
            links.iter().max().expect("somebody is there"),
            rate(|bot| bot.datagram_bytes_sent),
            rate(|bot| bot.datagram_bytes_received),
            rate(|bot| bot.poses_sent),
            rate(|bot| bot.link_opens),
            rate(|bot| bot.link_failures),
            rate(|bot| bot.node_bytes_sent),
            rate(|bot| bot.node_bytes_received),
            after[hosts..].iter().map(|bot| bot.visiting_now).sum::<u64>(),
            after[hosts..].iter().map(|bot| bot.blocks_seen_now).max().expect("somebody is there"),
        );
        swarm.stop().await;
    });
    runtime.shutdown_timeout(Duration::from_secs(1));
}
