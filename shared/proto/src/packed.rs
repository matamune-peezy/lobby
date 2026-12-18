//! Poses in fewer bytes, for [`PeerDatagram::Packed`] and [`PeerDatagram::PackedWith`].

use serde::{Deserialize, Serialize};

use crate::{PeerDatagram, Pose, Transform};

/// A [`Pose`] in whole numbers, as [`PeerDatagram::Packed`] carries it.
///
/// Every number but a rotation is a signed integer, which the encoding writes in as few bytes as its size
/// needs: one from -64 to 63, two to ±8 191, three to ±1 048 575 and so on. So a coordinate within a
/// kilometre of the origin takes three bytes, a head about 1.7 m above the feet two, a velocity below
/// 0.64 m/s one. [`PackedPose::pack`] makes one from a pose and [`PackedPose::unpack`] the pose again,
/// with these errors:
///
/// * a position, a head's or a hand's at most half a millimetre, beyond what an `f32` holds of it;
/// * a velocity at most half a centimetre a second;
/// * a rotation at most a quarter of a degree ([`PackedRotation`]).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct PackedPose {
    /// [`Pose::position`] in millimetres.
    pub position: [i32; 3],
    /// [`Pose::velocity`] in centimetres a second.
    pub velocity: [i32; 3],
    /// [`Pose::head`].
    pub head: PackedTransform,
    /// [`Pose::left_hand`].
    pub left_hand: Option<PackedTransform>,
    /// [`Pose::right_hand`].
    pub right_hand: Option<PackedTransform>,
}

/// A [`Transform`] of a [`PackedPose`]: where it is from the pose's position, and how it is turned.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct PackedTransform {
    /// How far it is from [`PackedPose::position`] in millimetres: its own position in millimetres, less that.
    pub offset: [i32; 3],
    /// [`Transform::rotation`].
    pub rotation: PackedRotation,
}

/// A unit quaternion in 32 bits, always four bytes on the wire, little-endian: the smallest three of its
/// components.
///
/// Of `[x, y, z, w]` the one of the largest magnitude is left out and the other three, in their order, are
/// kept, with all four negated first if the left-out one is negative (a quaternion and its negation are
/// one rotation). Each of the three lies within ±1/√2, and is kept as the nearest of 1 023 even steps
/// from -1/√2 (0) to 1/√2 (1 022), so that 0 (511) is one of them: a rotation about one axis comes back
/// about that axis alone, and no rotation as none at all. The top two bits say which component was left
/// out (0 for `x` to 3 for `w`), and the three steps follow in ten bits each, the first highest. A step of
/// 1 023 is taken as 1 022. The left-out component is the root of what the other three leave of 1, and
/// the four are then divided by their length, so a receiver always has a unit quaternion, whatever the
/// bits are. The rotation it stands for is within a
/// quarter of a degree of the one that was packed, a few millimetres at the end of an arm.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct PackedRotation(pub u32);

/// 1/√2, the most any of the smallest three components of a unit quaternion can be.
const SMALL: f64 = std::f64::consts::FRAC_1_SQRT_2;
/// The highest step of a component of a [`PackedRotation`]. An even number, so that 0 is a step.
const STEPS: f64 = 1022.0;

impl PackedRotation {
    /// Packs a rotation. `None` where a component is not finite or all four are zero. A quaternion that is not of
    /// unit length is made so first.
    pub fn pack(rotation: [f32; 4]) -> Option<Self> {
        let q = rotation.map(f64::from);
        let length = q.iter().map(|c| c * c).sum::<f64>().sqrt();
        if !length.is_finite() || length == 0.0 {
            return None;
        }
        let largest = (0..4).max_by(|&a, &b| q[a].abs().total_cmp(&q[b].abs()))?;
        let sign = if q[largest] < 0.0 { -1.0 } else { 1.0 } / length;
        let mut bits = (largest as u32) << 30;
        for (shift, i) in [20, 10, 0].into_iter().zip((0..4).filter(|&i| i != largest)) {
            let step = ((q[i] * sign + SMALL) / (2.0 * SMALL) * STEPS).round().clamp(0.0, STEPS);
            bits |= (step as u32) << shift;
        }
        Some(Self(bits))
    }

    /// The unit quaternion `[x, y, z, w]` these bits stand for.
    pub fn unpack(self) -> [f32; 4] {
        let largest = (self.0 >> 30) as usize;
        let mut q = [0.0f64; 4];
        let mut left = 1.0;
        for (shift, i) in [20, 10, 0].into_iter().zip((0..4).filter(|&i| i != largest)) {
            let component = f64::from((self.0 >> shift) & 1023).min(STEPS) / STEPS * (2.0 * SMALL) - SMALL;
            q[i] = component;
            left -= component * component;
        }
        q[largest] = left.max(0.0).sqrt();
        let length = q.iter().map(|c| c * c).sum::<f64>().sqrt();
        q.map(|c| (c / length) as f32)
    }
}

impl Serialize for PackedRotation {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.0.to_le_bytes().serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for PackedRotation {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        <[u8; 4]>::deserialize(deserializer).map(|bytes| Self(u32::from_le_bytes(bytes)))
    }
}

/// `value` times `scale`, rounded, if that is a finite number an `i32` holds.
fn whole(value: f32, scale: f64) -> Option<i64> {
    let scaled = (f64::from(value) * scale).round();
    (scaled.is_finite() && scaled.abs() <= f64::from(i32::MAX)).then_some(scaled as i64)
}

impl PackedPose {
    /// Packs a pose. `None` where a number is not finite, a position is more than 2 147 km from the origin,
    /// a head or hand that far from the position, or a rotation all zeros: a sender then sends the pose as
    /// it is ([`PeerDatagram::Pose`]).
    pub fn pack(pose: &Pose) -> Option<Self> {
        let millimetres = |at: [f32; 3]| -> Option<[i64; 3]> {
            Some([whole(at[0], 1000.0)?, whole(at[1], 1000.0)?, whole(at[2], 1000.0)?])
        };
        let position = millimetres(pose.position)?;
        let transform = |transform: &Transform| -> Option<PackedTransform> {
            let at = millimetres(transform.position)?;
            let offset = |i: usize| i32::try_from(at[i] - position[i]).ok();
            Some(PackedTransform {
                offset: [offset(0)?, offset(1)?, offset(2)?],
                rotation: PackedRotation::pack(transform.rotation)?,
            })
        };
        let hand = |hand: &Option<Transform>| match hand {
            Some(hand) => transform(hand).map(Some),
            None => Some(None),
        };
        let velocity = pose.velocity;
        Some(Self {
            position: position.map(|c| c as i32),
            velocity: [whole(velocity[0], 100.0)?, whole(velocity[1], 100.0)?, whole(velocity[2], 100.0)?]
                .map(|c| c as i32),
            head: transform(&pose.head)?,
            left_hand: hand(&pose.left_hand)?,
            right_hand: hand(&pose.right_hand)?,
        })
    }

    /// The pose again.
    pub fn unpack(&self) -> Pose {
        let metres = |millimetres: [i64; 3]| millimetres.map(|c| (c as f64 / 1000.0) as f32);
        let position = self.position.map(i64::from);
        let transform = |packed: &PackedTransform| Transform {
            position: metres([0, 1, 2].map(|i| position[i] + i64::from(packed.offset[i]))),
            rotation: packed.rotation.unpack(),
        };
        Pose {
            position: metres(position),
            velocity: self.velocity.map(|c| (f64::from(c) / 100.0) as f32),
            head: transform(&self.head),
            left_hand: self.left_hand.as_ref().map(transform),
            right_hand: self.right_hand.as_ref().map(transform),
        }
    }
}

/// How many of the low bits of a pose's time [`PeerDatagram::Packed`] carries.
pub const PACKED_TIME_BITS: u32 = 24;

/// The time with the low [`PACKED_TIME_BITS`] bits `low` that is nearest to `near`, both in milliseconds:
/// the time of a [`PeerDatagram::Packed`], as its receiver takes it. Never below 0.
pub fn unpack_time(low: u32, near: u64) -> u64 {
    let span = 1u64 << PACKED_TIME_BITS;
    let low = u64::from(low) & (span - 1);
    let base = (near & !(span - 1)) | low;
    [base.checked_sub(span), Some(base), base.checked_add(span)]
        .into_iter()
        .flatten()
        .min_by_key(|time| time.abs_diff(near))
        .unwrap_or(base)
}

/// What a datagram says of a pose, however it was packed. See [`PeerDatagram::posed`].
#[derive(Clone, PartialEq, Debug)]
pub struct Posed {
    /// [`PeerDatagram::Pose::sequence`].
    pub sequence: u16,
    /// [`PeerDatagram::Pose::time_ms`], or what [`unpack_time`] makes of a packed time.
    pub time_ms: u64,
    /// [`PeerDatagram::Pose::interval_ms`].
    pub interval_ms: u16,
    /// The pose.
    pub pose: Pose,
    /// The section behind it, if there is one ([`PeerDatagram::PoseWith`]).
    pub program: Option<Vec<u8>>,
}

impl PeerDatagram {
    /// The datagram that tells a peer of a pose: packed where [`PackedPose::pack`] packs it, and as it is
    /// otherwise. With a section behind it if `program` has one.
    pub fn of_pose(posed: Posed) -> Self {
        let Posed { sequence, time_ms, interval_ms, pose, program } = posed;
        let packed = PackedPose::pack(&pose);
        let time = (time_ms & ((1 << PACKED_TIME_BITS) - 1)) as u32;
        match (packed, program) {
            (Some(pose), None) => Self::Packed { sequence, time, interval_ms, pose },
            (Some(pose), Some(program)) => Self::PackedWith { sequence, time, interval_ms, pose, program },
            (None, None) => Self::Pose { sequence, time_ms, interval_ms, pose },
            (None, Some(program)) => Self::PoseWith { sequence, time_ms, interval_ms, pose, program },
        }
    }

    /// What the datagram says, with the time of a packed one nearest to `near` ([`unpack_time`]).
    pub fn posed(self, near: u64) -> Posed {
        match self {
            Self::Pose { sequence, time_ms, interval_ms, pose } => {
                Posed { sequence, time_ms, interval_ms, pose, program: None }
            }
            Self::PoseWith { sequence, time_ms, interval_ms, pose, program } => {
                Posed { sequence, time_ms, interval_ms, pose, program: Some(program) }
            }
            Self::Packed { sequence, time, interval_ms, pose } => {
                Posed { sequence, time_ms: unpack_time(time, near), interval_ms, pose: pose.unpack(), program: None }
            }
            Self::PackedWith { sequence, time, interval_ms, pose, program } => Posed {
                sequence,
                time_ms: unpack_time(time, near),
                interval_ms,
                pose: pose.unpack(),
                program: Some(program),
            },
        }
    }
}

/// `#[serde(with = ...)]`: a `u16` as two bytes, little-endian, where a counter that runs through every value
/// would mostly take three.
pub(crate) mod fixed_u16 {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub(crate) fn serialize<S: Serializer>(value: &u16, serializer: S) -> Result<S::Ok, S::Error> {
        value.to_le_bytes().serialize(serializer)
    }

    pub(crate) fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u16, D::Error> {
        <[u8; 2]>::deserialize(deserializer).map(u16::from_le_bytes)
    }
}

/// `#[serde(with = ...)]`: the low 24 bits of a `u32` as three bytes, little-endian.
pub(crate) mod fixed_u24 {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub(crate) fn serialize<S: Serializer>(value: &u32, serializer: S) -> Result<S::Ok, S::Error> {
        let [a, b, c, _] = value.to_le_bytes();
        [a, b, c].serialize(serializer)
    }

    pub(crate) fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
        <[u8; 3]>::deserialize(deserializer).map(|[a, b, c]| u32::from_le_bytes([a, b, c, 0]))
    }
}
