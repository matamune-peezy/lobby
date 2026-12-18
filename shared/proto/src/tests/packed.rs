use super::*;

/// A few thousand numbers from 0 to 1, the same on every run.
fn numbers() -> impl Iterator<Item = f64> {
    let mut state = 0x2545_f491_4f6c_dd1du64;
    std::iter::repeat_with(move || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state >> 11) as f64 / (1u64 << 53) as f64
    })
}

/// The angle between two rotations, in degrees.
fn degrees_between(a: [f32; 4], b: [f32; 4]) -> f64 {
    let dot: f64 = a.iter().zip(b).map(|(a, b)| f64::from(*a) * f64::from(b)).sum();
    let length = |q: [f32; 4]| q.iter().map(|c| f64::from(*c).powi(2)).sum::<f64>().sqrt();
    2.0 * (dot.abs() / length(a) / length(b)).min(1.0).acos().to_degrees()
}

fn walking(hands: bool) -> Pose {
    let turned = |turn: f32| [0.0, (turn / 2.0).sin(), 0.0, (turn / 2.0).cos()];
    let hand = |side: f32| Transform { position: [312.4 + side * 0.21, 1.31, -87.2], rotation: turned(side) };
    Pose {
        position: [312.43, 0.0, -87.31],
        velocity: [1.36, 0.0, -0.4],
        head: Transform { position: [312.44, 1.68, -87.28], rotation: turned(2.1) },
        left_hand: hands.then(|| hand(-1.0)),
        right_hand: hands.then(|| hand(1.0)),
    }
}

fn packed(pose: Pose, program: Option<Vec<u8>>) -> PeerDatagram {
    let posed = Posed { sequence: 40_000, time_ms: 1_800_000_123_456, interval_ms: 125, pose, program };
    PeerDatagram::of_pose(posed)
}

#[test]
fn a_rotation_comes_back_within_a_quarter_of_a_degree() {
    let mut numbers = numbers();
    let mut worst = 0.0f64;
    for _ in 0..200_000 {
        // Even over the sphere of unit quaternions, from four normal numbers.
        let mut normal = || {
            let (u, v) = (numbers.next().unwrap().max(1e-12), numbers.next().unwrap());
            ((-2.0 * u.ln()).sqrt() * (std::f64::consts::TAU * v).cos()) as f32
        };
        let q = [normal(), normal(), normal(), normal()];
        let back = PackedRotation::pack(q).unwrap().unpack();
        assert!((back.iter().map(|c| c * c).sum::<f32>() - 1.0).abs() < 1e-5);
        worst = worst.max(degrees_between(q, back));
    }
    assert!(worst < 0.25, "a rotation came back {worst} degrees off");
    // Where the smallest three are at their limits, or one component is all there is.
    let half = std::f32::consts::FRAC_1_SQRT_2;
    for q in [[half, half, 0.0, 0.0], [0.5, -0.5, 0.5, -0.5], [0.0, 0.0, 0.0, -1.0], [0.0, 3.0, 0.0, 0.0]] {
        let back = PackedRotation::pack(q).unwrap().unpack();
        assert!(degrees_between(q, back) < 0.25, "{q:?} came back as {back:?}");
    }
}

#[test]
fn no_rotation_and_one_about_a_single_axis_come_back_so() {
    assert_eq!(PackedRotation::pack([0.0, 0.0, 0.0, 1.0]).unwrap().unpack(), [0.0, 0.0, 0.0, 1.0]);
    assert_eq!(PackedRotation::pack([0.0, 0.0, 0.0, -1.0]).unwrap().unpack(), [0.0, 0.0, 0.0, 1.0]);
    for turn in [0.3f32, -2.0, 3.1] {
        let yaw = [0.0, (turn / 2.0).sin(), 0.0, (turn / 2.0).cos()];
        let back = PackedRotation::pack(yaw).unwrap().unpack();
        assert_eq!((back[0], back[2]), (0.0, 0.0), "{turn}");
        assert!(degrees_between(yaw, back) < 0.25);
    }
}

#[test]
fn whatever_the_bits_a_rotation_unpacks_to_a_unit_quaternion() {
    for bits in [0, u32::MAX, 0x3fff_ffff, 0x8000_0000, 0x5555_5555, 0xffc0_0000] {
        let q = PackedRotation(bits).unpack();
        assert!(q.iter().all(|c| c.is_finite()), "{bits:#x}");
        assert!((q.iter().map(|c| c * c).sum::<f32>() - 1.0).abs() < 1e-5, "{bits:#x}");
    }
    assert_eq!(PackedRotation::pack([0.0; 4]), None);
    assert_eq!(PackedRotation::pack([f32::NAN, 0.0, 0.0, 1.0]), None);
    assert_eq!(PackedRotation::pack([f32::INFINITY, 0.0, 0.0, 1.0]), None);
}

#[test]
fn a_pose_comes_back_within_half_a_millimetre() {
    let mut numbers = numbers();
    let mut far = || ((numbers.next().unwrap() - 0.5) * 4000.0) as f32;
    for _ in 0..20_000 {
        let at = [far(), far() / 100.0, far()];
        let near = |by: [f32; 3]| [at[0] + by[0], at[1] + by[1], at[2] + by[2]];
        let pose = Pose {
            position: at,
            velocity: [far() / 300.0, far() / 1000.0, far() / 300.0],
            head: Transform { position: near([0.01, 1.7, -0.02]), rotation: [0.1, 0.2, 0.3, 0.9] },
            left_hand: Some(Transform { position: near([-0.3, 1.2, 0.4]), rotation: [0.0, 0.0, 0.0, 1.0] }),
            right_hand: None,
        };
        let back = PackedPose::pack(&pose).unwrap().unpack();
        // Half a millimetre, and what an f32 holds of a number of this size.
        let close = |a: [f32; 3], b: [f32; 3], within: f32| {
            a.iter().zip(b).all(|(a, b)| (a - b).abs() <= within + a.abs() * f32::EPSILON)
        };
        assert!(close(pose.position, back.position, 0.0005), "{pose:?} {back:?}");
        assert!(close(pose.velocity, back.velocity, 0.005), "{pose:?} {back:?}");
        assert!(close(pose.head.position, back.head.position, 0.0005), "{pose:?} {back:?}");
        let (hand, back_hand) = (pose.left_hand.unwrap(), back.left_hand.unwrap());
        assert!(close(hand.position, back_hand.position, 0.0005), "{pose:?} {back:?}");
        assert!(degrees_between(pose.head.rotation, back.head.rotation) < 0.25);
        assert_eq!(back.right_hand, None);
    }
}

#[test]
fn what_no_whole_number_holds_goes_as_it_is() {
    let pose = walking(true);
    let far = 2_147_484.0;
    let unpackable = [
        Pose { position: [far, 0.0, 0.0], ..pose },
        Pose { velocity: [f32::NAN, 0.0, 0.0], ..pose },
        Pose { head: Transform { position: [0.0, f32::INFINITY, 0.0], ..pose.head }, ..pose },
        Pose { head: Transform { rotation: [0.0; 4], ..pose.head }, ..pose },
        Pose { right_hand: Some(Transform { position: [-far, 0.0, 0.0], ..pose.head }), ..pose },
        // Each is within reach of the origin, but the hand is not within reach of the feet.
        Pose { position: [2_000_000.0, 0.0, 0.0], left_hand: Some(Transform::at([-2_000_000.0, 0.0, 0.0])), ..pose },
    ];
    for pose in unpackable {
        assert_eq!(PackedPose::pack(&pose), None, "{pose:?}");
        assert!(matches!(packed(pose, None), PeerDatagram::Pose { .. }));
        assert!(matches!(packed(pose, Some(vec![1])), PeerDatagram::PoseWith { .. }));
    }
    assert!(PackedPose::pack(&Pose { position: [2_147_483.0, 0.0, -2_147_483.0], ..pose }).is_some());
}

#[test]
fn a_packed_pose_is_well_under_half_of_one_as_it_is() {
    for (hands, most) in [(false, 30), (true, 52)] {
        let pose = walking(hands);
        let plain = PeerDatagram::Pose { sequence: 40_000, time_ms: 1_800_000_123_456, interval_ms: 125, pose };
        let small = packed(pose, None).encode();
        assert!(small.len() <= most, "{} bytes with hands {hands}", small.len());
        assert!(small.len() * 2 < plain.encode().len(), "{} of {}", small.len(), plain.encode().len());
    }
    // Standing still, the velocity takes three bytes.
    let still = Pose { velocity: [0.0; 3], ..walking(false) };
    assert!(packed(still, None).encode().len() <= 27);
}

#[test]
fn the_longest_packed_pose_and_section_fit_one_datagram() {
    let pose = PackedPose {
        position: [i32::MIN; 3],
        velocity: [i32::MIN; 3],
        head: PackedTransform { offset: [i32::MIN; 3], rotation: PackedRotation(u32::MAX) },
        left_hand: Some(PackedTransform { offset: [i32::MIN; 3], rotation: PackedRotation(u32::MAX) }),
        right_hand: Some(PackedTransform { offset: [i32::MIN; 3], rotation: PackedRotation(u32::MAX) }),
    };
    let program = vec![0xff; MAX_SECTION_LEN];
    let datagram =
        PeerDatagram::PackedWith { sequence: u16::MAX, time: (1 << 24) - 1, interval_ms: u16::MAX, pose, program };
    let encoded = datagram.encode();
    assert!(encoded.len() <= PeerDatagram::MAX_LEN, "{}", encoded.len());
    assert_eq!(PeerDatagram::decode(&encoded), Ok(datagram));
    let plain = PeerDatagram::Packed { sequence: u16::MAX, time: (1 << 24) - 1, interval_ms: u16::MAX, pose };
    assert_eq!(PeerDatagram::decode(&plain.encode()), Ok(plain));
}

#[test]
fn a_packed_pose_reads_back_as_the_pose_with_the_same_time_and_section() {
    for program in [None, Some(vec![9; 3])] {
        let datagram = packed(walking(true), program.clone());
        let bytes = datagram.encode();
        assert_eq!(bytes[0], if program.is_some() { 3 } else { 2 }, "the variants are appended");
        let posed = PeerDatagram::decode(&bytes).unwrap().posed(1_800_000_000_000);
        assert_eq!((posed.sequence, posed.time_ms, posed.interval_ms), (40_000, 1_800_000_123_456, 125));
        assert_eq!(posed.program, program);
        assert!((posed.pose.position[0] - 312.43).abs() < 0.001);
        assert_eq!(posed.pose.velocity, [1.36, 0.0, -0.4]);
        // The sequence and the time are always two and three bytes.
        assert_eq!(bytes[1..3], 40_000u16.to_le_bytes());
        assert_eq!(bytes[3..6], (1_800_000_123_456u64 as u32).to_le_bytes()[..3]);
    }
    // A section of no bytes, or of more than there may be, does not decode.
    for program in [vec![], vec![0; MAX_SECTION_LEN + 1]] {
        let PeerDatagram::Packed { sequence, time, interval_ms, pose } = packed(walking(false), None) else { panic!() };
        let bytes = PeerDatagram::PackedWith { sequence, time, interval_ms, pose, program }.encode();
        assert_eq!(PeerDatagram::decode(&bytes), Err(DecodeError::Malformed));
    }
}

#[test]
fn a_packed_time_is_the_one_nearest_to_what_the_receiver_expects() {
    let span = 1u64 << PACKED_TIME_BITS;
    let low = |time: u64| (time % span) as u32;
    let sent = 1_800_000_123_456u64;
    // Nearest to the last pose kept, however far that is from the sender's clock, up to half the span.
    for last in [sent - 1, sent - 1_000, sent - span / 2 + 1, sent + 5_000, sent + span / 2 - 1] {
        assert_eq!(unpack_time(low(sent), last), sent, "{last}");
    }
    // The first pose of a link, nearest to the receiver's clock: the sender's time or that and a multiple of
    // the span, which then stays the same for the poses after it.
    let first = unpack_time(low(sent), 1_234_567_890_123);
    assert_eq!(first % span, sent % span);
    assert!(first.abs_diff(1_234_567_890_123) <= span / 2);
    assert_eq!(unpack_time(low(sent + 125), first), first + 125);
    assert_eq!(unpack_time(low(sent + 60_000), first + 125), first + 60_000);
    // Across the wrap of the low bits, and near the beginning of time.
    assert_eq!(unpack_time(5, span - 10), span + 5);
    assert_eq!(unpack_time((span - 10) as u32, span + 5), span - 10);
    assert_eq!(unpack_time((span - 10) as u32, 3), span - 10);
    assert_eq!(unpack_time(3, 0), 3);
    assert_eq!(unpack_time(u32::MAX, u64::MAX), u64::MAX);
}
