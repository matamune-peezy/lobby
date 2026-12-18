use super::*;
use mv_identity::DeviceKey;

fn frame(class: RelayClass, sequence: u64, len: usize) -> RelayFrame {
    RelayFrame { class, sequence, ciphertext: vec![0xa5; len] }
}

#[test]
fn routes_and_frames_on_them_keep_their_indices() {
    let peer = DeviceKey::from_seed(&[3; 32]).public();
    // The variants are appended: the index of each, then what it carries.
    let route = ClientToNode::Route { route: 5, peer };
    assert_eq!((route.encode()[..2].to_vec(), route.encode().len()), (vec![15, 5], 2 + 33));
    assert_eq!(ClientToNode::decode(&route.encode()), Ok(route));
    let on = ClientToNode::RelayOn { route: 5, frame: frame(RelayClass::Pose, 7, 17) };
    // The index, the route, the nonce 7 << 2 | 1, the length and the ciphertext.
    assert_eq!(on.encode()[..4], [16, 5, 29, 17]);
    assert_eq!(on.encode().len(), 4 + 17);
    assert_eq!(ClientToNode::decode(&on.encode()), Ok(on));
    let on = NodeToClient::RelayOn { route: 200, frame: frame(RelayClass::Blob, 0, 17) };
    assert_eq!(on.encode()[..5], [22, 200, 1, 2, 17]);
    assert_eq!(NodeToClient::decode(&on.encode()), Ok(on));
    assert_eq!(ClientToNode::decode(&[17]), Err(DecodeError::Malformed));
    assert_eq!(NodeToClient::decode(&[23]), Err(DecodeError::Malformed));
}

#[test]
fn a_frame_on_a_route_is_a_relayed_frame_less_the_key() {
    let peer = DeviceKey::from_seed(&[3; 32]).public();
    // The key takes 33 bytes and a route below 128 one. The nonce takes as many as the sequence and the
    // class did, or one fewer.
    for (class, sequence, len, fewer) in
        [(RelayClass::Pose, 115_200, 45, 33), (RelayClass::Control, 3, 17, 33), (RelayClass::Blob, 1 << 40, 16_400, 32)]
    {
        let long = ClientToNode::Relay { to: peer, frame: frame(class, sequence, len) }.encode().len();
        let short = ClientToNode::RelayOn { route: 3, frame: frame(class, sequence, len) }.encode().len();
        assert_eq!(long - short, fewer, "{class:?} {sequence}");
        let long = NodeToClient::Relay { from: peer, frame: frame(class, sequence, len) }.encode().len();
        let short = NodeToClient::RelayOn { route: MAX_ROUTES - 1, frame: frame(class, sequence, len) }.encode().len();
        assert_eq!(long - short, fewer - 1, "{class:?} {sequence}");
    }
}

#[test]
fn a_frame_on_a_route_keeps_its_class_and_sequence_and_class_3_does_not_decode() {
    for class in [RelayClass::Control, RelayClass::Pose, RelayClass::Blob] {
        for sequence in [0, 1, 127, 1 << 20, (1 << 62) - 1] {
            let message = NodeToClient::RelayOn { route: 0, frame: frame(class, sequence, 40) };
            assert_eq!(NodeToClient::decode(&message.encode()), Ok(message));
        }
    }
    let mut bytes = ClientToNode::RelayOn { route: 0, frame: frame(RelayClass::Blob, 0, 17) }.encode();
    assert_eq!(bytes[2], 2);
    bytes[2] = 3;
    assert_eq!(ClientToNode::decode(&bytes), Err(DecodeError::Malformed));
    // The longest frame there is still fits a message, written short as written long.
    let longest = RelayFrame {
        class: RelayClass::Control,
        sequence: (1 << 62) - 1,
        ciphertext: vec![0; MAX_NODE_MESSAGE_LEN - 128 + 16],
    };
    assert!(longest.valid());
    let encoded = NodeToClient::RelayOn { route: u16::MAX, frame: longest.clone() }.encode();
    assert!(encoded.len() <= MAX_NODE_MESSAGE_LEN);
    assert!(
        NodeToClient::Relay { from: DeviceKey::from_seed(&[3; 32]).public(), frame: longest }.encode().len()
            <= MAX_NODE_MESSAGE_LEN
    );
}
