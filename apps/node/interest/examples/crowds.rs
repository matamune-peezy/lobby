//! What the limits do to a crowd: how many links each of its people holds, and how many people each sees.
//! `cargo run --release -p mv-interest --example crowds`
use std::collections::BTreeSet;
use std::time::Instant;

use mv_interest::{Interest, InterestConfig, Versions};

struct Dice(u64);
impl Dice {
    fn roll(&mut self) -> f32 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((z ^ (z >> 31)) >> 40) as f32 / (1u64 << 24) as f32
    }
}

const NEW: usize = 6;

fn main() {
    println!(
        "crowd side_m | links mean max | crowd sees min mean | newcomers 30 m off see of it min mean | ms per flush"
    );
    for (people, side) in
        [(20, 25.0), (27, 25.0), (33, 25.0), (64, 25.0), (128, 25.0), (256, 60.0), (500, 60.0), (1000, 200.0)]
    {
        for (max_selected, max_links) in [(32, usize::MAX), (28, 32), (24, 32), (20, 32)] {
            let config = InterestConfig { max_selected, max_links, max_observers: 64, ..InterestConfig::default() };
            let mut dice = Dice(7);
            let mut interest = Interest::new(config);
            let versions = Versions { newest: 1, oldest: 1 };
            let mut at: Vec<[f32; 3]> = (0..people).map(|_| [dice.roll() * side, 0.0, dice.roll() * side]).collect();
            // Newcomers come up from all sides, some way from each other.
            at.extend((0..NEW).map(|key| {
                let (sin, cos) = (key as f32 / NEW as f32 * std::f32::consts::TAU).sin_cos();
                let far = side * 0.7 + 30.0;
                [side / 2.0 + cos * far, 0.0, side / 2.0 + sin * far]
            }));
            for (key, position) in at.iter().enumerate() {
                interest.upsert(key, *position, versions);
            }
            interest.flush();
            let rounds = 40;
            let begun = Instant::now();
            for _ in 0..rounds {
                for (key, position) in at.iter_mut().enumerate() {
                    position[0] += dice.roll() - 0.5;
                    position[2] += dice.roll() - 0.5;
                    interest.upsert(key, *position, versions);
                }
                interest.flush();
            }
            let ms = begun.elapsed().as_secs_f64() * 1000.0 / f64::from(rounds);
            let links: Vec<usize> = (0..at.len())
                .map(|key| {
                    interest.selected(key).into_iter().chain(interest.observers(key)).collect::<BTreeSet<_>>().len()
                })
                .collect();
            let sees: Vec<usize> = (0..at.len())
                .map(|key| interest.selected(key).iter().filter(|other| **other < people).count())
                .collect();
            let mean = |all: &[usize]| all.iter().sum::<usize>() as f64 / all.len() as f64;
            let (crowd, new) = sees.split_at(people);
            println!(
                "{:>6} {people:5} {side:6} | {:5.1} {:3} | {:3} {:5.1} | {:3} {:5.1} | {ms:.2}",
                if max_links == usize::MAX { "before".into() } else { format!("{max_selected}/{max_links}") },
                mean(&links),
                links.iter().max().unwrap(),
                crowd.iter().min().unwrap(),
                mean(crowd),
                new.iter().min().unwrap(),
                mean(new),
            );
        }
    }
}
