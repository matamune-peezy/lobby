//! How often peers send their poses to each other.

use crate::Vec3;

/// The 3D distance between two positions in metres, as every rule about distance measures it.
///
/// Uses only multiplication, addition and a square root, which give the same bits on every platform, so a
/// node and a browser agree on it.
pub fn distance(a: Vec3, b: Vec3) -> f32 {
    let (x, y, z) = (a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    (x * x + y * y + z * z).sqrt()
}

/// The slowest pose interval, which [`pose_interval_ms`] gives for a far receiver.
pub const POSE_INTERVAL_SLOWEST_MS: u32 = 1000;
/// The pose interval for a receiver at medium distance.
const POSE_INTERVAL_MEDIUM_MS: u32 = 250;
/// The pose interval for a near receiver.
const POSE_INTERVAL_FASTEST_MS: u32 = 125;
/// A pair moves to the fastest interval at this distance or less, and leaves it beyond the second.
const POSE_FASTEST_WITHIN: (f32, f32) = (32.0, 40.0);
/// A pair moves to the medium interval at this distance or less, and leaves it beyond the second.
const POSE_MEDIUM_WITHIN: (f32, f32) = (80.0, 88.0);

/// How often, in milliseconds, a sender should send its pose to a receiver `distance` metres away.
/// `previous` is the interval currently in use for that pair, for hysteresis. Returns 125, 250 or 1000.
///
/// The answer is 125 within 32 m, or within 40 m if the pair is already at 125; 250 within
/// 80 m, or within 88 m if the pair is already at 250 or faster; otherwise 1000. A pair speeds up as soon as
/// it is near enough and slows down only 8 m further out, so the rate does not flicker at a boundary. All
/// limits are inclusive.
///
/// It is independent of whom a node introduces to whom. Use [`distance`] to measure, and pass `None` for a
/// new pair.
pub fn pose_interval_ms(distance: f32, previous: Option<u32>) -> u32 {
    let fastest =
        if previous == Some(POSE_INTERVAL_FASTEST_MS) { POSE_FASTEST_WITHIN.1 } else { POSE_FASTEST_WITHIN.0 };
    if distance <= fastest {
        return POSE_INTERVAL_FASTEST_MS;
    }
    let at_medium_or_faster = previous.is_some_and(|interval| interval <= POSE_INTERVAL_MEDIUM_MS);
    let medium = if at_medium_or_faster { POSE_MEDIUM_WITHIN.1 } else { POSE_MEDIUM_WITHIN.0 };
    if distance <= medium {
        return POSE_INTERVAL_MEDIUM_MS;
    }
    POSE_INTERVAL_SLOWEST_MS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pose_interval_tiers_are_stable_at_their_boundaries_and_count_vertical_distance() {
        let apart = |y: f32| distance([0.0, 0.0, 0.0], [0.0, y, 0.0]);
        assert_eq!(pose_interval_ms(apart(32.0), None), 125);
        assert_eq!(pose_interval_ms(apart(39.0), Some(125)), 125);
        assert_eq!(pose_interval_ms(apart(41.0), Some(125)), 250);
        assert_eq!(pose_interval_ms(apart(33.0), Some(250)), 250);
        assert_eq!(pose_interval_ms(apart(88.0), Some(250)), 250);
        assert_eq!(pose_interval_ms(apart(89.0), Some(250)), 1000);
        assert_eq!(pose_interval_ms(apart(80.0), Some(1000)), 250);
    }

    #[test]
    fn pose_interval_speeds_up_at_once_and_slows_down_only_past_the_margin() {
        // A new pair, or one coming from a slower tier, uses the near limits.
        for previous in [None, Some(250), Some(1000)] {
            assert_eq!(pose_interval_ms(0.0, previous), 125);
            assert_eq!(pose_interval_ms(32.0, previous), 125);
            assert_eq!(pose_interval_ms(32.5, previous), 250);
        }
        for previous in [None, Some(1000)] {
            assert_eq!(pose_interval_ms(80.0, previous), 250);
            assert_eq!(pose_interval_ms(80.5, previous), 1000);
        }
        // A pair already at a tier keeps it for 8 m more, inclusive.
        assert_eq!(pose_interval_ms(40.0, Some(125)), 125);
        assert_eq!(pose_interval_ms(40.5, Some(125)), 250);
        assert_eq!(pose_interval_ms(88.0, Some(125)), 250);
        assert_eq!(pose_interval_ms(88.0, Some(250)), 250);
        assert_eq!(pose_interval_ms(88.5, Some(250)), 1000);
        // Anything unmeasurable is far.
        assert_eq!(pose_interval_ms(f32::NAN, Some(125)), POSE_INTERVAL_SLOWEST_MS);
        assert_eq!(pose_interval_ms(f32::INFINITY, None), POSE_INTERVAL_SLOWEST_MS);
        assert_eq!(POSE_INTERVAL_SLOWEST_MS, 1000);
    }
}
