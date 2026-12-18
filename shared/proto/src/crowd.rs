//! People out to the view distance: [`Crowd`].
//!
//! A peer sees the people it is linked with, the nearest 32 within 128 m (`mv_interest`). Everybody else on the
//! street within its view distance it is told of by one node, as a dot: where they are, how they move and two
//! bytes of colour, under a number of the node's that is no key. The rule is the reference's for building
//! previews and for whom a player is sent (blockspace-engine's `ServerInterest`): the viewer says how far it
//! sees, nobody comes and goes at one edge, and the nearer somebody is the more often they are told of.

use serde::{Deserialize, Serialize};

use crate::Vec3;

/// One person in a [`Crowd`]. Every number is fixed point, so that a person costs about twelve bytes.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct CrowdPerson {
    /// The node's number for them, the same for as long as their session at that node lasts. It is no key and
    /// names them at no other node.
    pub id: u32,
    /// Where they are on the ground from [`Crowd::anchor`], in [`Crowd::STEP_M`].
    pub at: [i16; 2],
    /// How high their feet are, in half metres, at most [`Crowd::HIGHEST_M`].
    pub height: u8,
    /// Their velocity in quarter metres a second along x, y and z, at most [`Crowd::FASTEST_M_S`] each way.
    pub velocity: [i8; 3],
    /// The first and the third byte of their identity: what the colours of an avatar are taken from.
    pub hue: [u8; 2],
}

/// The people on the street within the view distance of a peer that asked ([`crate::ClientToNode::WatchCrowd`]),
/// but for those the node introduced to it and the peer itself.
///
/// The node sends it twice a second. Every other time it is `whole`: it has everybody, the nearest first and
/// at most [`Crowd::MOST`] of them, and whoever is not in it is gone. In between it has only those within
/// [`Crowd::NEAR_M`], and who is not in it stays as last told. Somebody comes in within the view distance and
/// goes beyond [`Crowd::MARGIN_M`] more; of more than `MOST` those already told count as [`Crowd::KEEP_M`]
/// nearer. The view distance is the one that was asked for, of at most [`Crowd::RADIUS_M`]: a smaller one is
/// kept to at once, with no margin.
///
/// Nobody is in it for a peer that is not on the street, and nobody who is not on the street is in it
/// ([`crate::Rooms`]). A peer is told by one node only, the one it asked.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct Crowd {
    /// Where on the ground, in whole metres, every [`CrowdPerson::at`] is from: about where the viewer is.
    pub anchor: [i32; 2],
    /// Whether this is everybody, and whoever is not in it is gone.
    pub whole: bool,
    /// The people.
    pub people: Vec<CrowdPerson>,
}

impl Crowd {
    /// The farthest a peer may ask to be told of people, in metres.
    pub const RADIUS_M: u16 = 1000;
    /// How much farther somebody goes than they came in, in metres.
    pub const MARGIN_M: u16 = 16;
    /// The most people in one crowd.
    pub const MOST: usize = 256;
    /// How much nearer somebody already told of counts, in metres, where there are more than `MOST`.
    pub const KEEP_M: f32 = 8.0;
    /// Within this many metres people are told of in every crowd, and farther only in a whole one.
    pub const NEAR_M: f32 = 80.0;
    /// The same, for somebody who was within it: they go out of it this much farther.
    pub const NEAR_LEAVE_M: f32 = 88.0;
    /// How often a node sends a crowd, in milliseconds. A whole one is every other one.
    pub const EVERY_MS: u64 = 500;
    /// A step of [`CrowdPerson::at`], in metres: 1/32 m, so that 1024 m either way fit.
    pub const STEP_M: f32 = 1.0 / 32.0;
    /// The highest [`CrowdPerson::height`] tells, in metres.
    pub const HIGHEST_M: f32 = 127.5;
    /// The fastest [`CrowdPerson::velocity`] tells, in metres a second.
    pub const FASTEST_M_S: f32 = 127.0 / 4.0;

    /// A person at `position` with `velocity`, both in the world, as a crowd anchored at `anchor` tells them;
    /// `None` if they are too far from it to be told.
    pub fn person(anchor: [i32; 2], id: u32, position: Vec3, velocity: Vec3, hue: [u8; 2]) -> Option<CrowdPerson> {
        let along = |value: f32, from: i32| {
            let step = ((f64::from(value) - f64::from(from)) / f64::from(Self::STEP_M)).round();
            (step.is_finite() && (f64::from(i16::MIN)..=f64::from(i16::MAX)).contains(&step)).then_some(step as i16)
        };
        let speed = |value: f32| (value.clamp(-Self::FASTEST_M_S, Self::FASTEST_M_S) * 4.0).round() as i8;
        let height = (position[1].clamp(0.0, Self::HIGHEST_M) * 2.0).round() as u8;
        Some(CrowdPerson {
            id,
            at: [along(position[0], anchor[0])?, along(position[2], anchor[1])?],
            height,
            velocity: [speed(velocity[0]), speed(velocity[1]), speed(velocity[2])],
            hue,
        })
    }

    /// Where `person` is in the world, and their velocity.
    pub fn place(&self, person: &CrowdPerson) -> (Vec3, Vec3) {
        let along = |step: i16, from: i32| (f64::from(from) + f64::from(step) * f64::from(Self::STEP_M)) as f32;
        let position =
            [along(person.at[0], self.anchor[0]), f32::from(person.height) / 2.0, along(person.at[1], self.anchor[1])];
        (position, person.velocity.map(|value| f32::from(value) / 4.0))
    }

    /// Whether it keeps the rules a receiver holds it to: at most [`Crowd::MOST`] people, each once. A receiver
    /// takes none of one that does not.
    pub fn is_valid(&self) -> bool {
        let mut ids: Vec<u32> = self.people.iter().map(|person| person.id).collect();
        ids.sort_unstable();
        self.people.len() <= Self::MOST && ids.windows(2).all(|pair| pair[0] != pair[1])
    }
}
