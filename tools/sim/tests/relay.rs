//! Each client starts on a different preferred node. They must share an
//! introduction before either can relay. Slots are local to each client.

use std::collections::BTreeMap;

use mv_client_core::{Client, ClientConfig, ClientEvent, ClientOutput, NodeSlot, RelayEvent};
use mv_identity::Bytes32;
use mv_node_core::{ConnId, Node, NodeConfig, NodeOutput};
use mv_proto::{
    BlockBounds, ClientToNode, Message, NodeId, NodeToClient, PeerDatagram, PeerKey, PeerReliable, Pose, RelayClass,
    Transform, World,
};

const T: u64 = 1_800_000_000_000;
const A: NodeSlot = NodeSlot(0);
const B: NodeSlot = NodeSlot(1);

struct Route {
    node: Node,
    slots: [NodeSlot; 2],
}

impl Route {
    fn new(n: u8, slots: [NodeSlot; 2]) -> Self {
        let mut config = NodeConfig::new(NodeId(Bytes32([n; 32])));
        config.world = World::plain(vec![NodeId(Bytes32([1; 32])), NodeId(Bytes32([2; 32]))]);
        if n == 1 {
            config.relay.total_blob = 0;
        }
        Self { node: Node::new(config, [n; 32]), slots }
    }

    fn join(&mut self, clients: &mut [Client; 2], i: usize) {
        let now = T + 250 * self.node.stats().sessions as u64;
        clients[i].node_connected(self.slots[i], self.node.config().id, now);
        self.node.connected(ConnId(i as u64), now);
        self.pump(clients, now);
        self.pump(clients, now + 250);
    }

    fn pump(&mut self, clients: &mut [Client; 2], now: u64) {
        loop {
            for (i, c) in clients.iter_mut().enumerate() {
                while let Some(out) = c.poll_output() {
                    match out {
                        ClientOutput::SendNode { node, message } => {
                            assert_eq!(node, self.slots[i]);
                            self.node.received(ConnId(i as u64), ClientToNode::decode(&message.encode()).unwrap(), now);
                        }
                        ClientOutput::Event(_) | ClientOutput::OpenLink { .. } => {}
                        other => panic!("unexpected {other:?}"),
                    }
                }
            }
            self.node.tick(now);
            let mut sent = false;
            while let Some(output) = self.node.poll_output() {
                let NodeOutput::Send { conn, message } = output else { panic!("lost node") };
                let i = conn.0 as usize;
                clients[i].node_received(self.slots[i], NodeToClient::decode(&message.encode()).unwrap(), now);
                sent = true;
            }
            if !sent {
                return;
            }
        }
    }

    fn open(&mut self, clients: &mut [Client; 2], now: u64) {
        for i in 0..2 {
            let peer = clients[i ^ 1].key();
            let slot = clients[i].relay_routes(peer)[0];
            assert_eq!(slot, self.slots[i]);
            assert!(clients[i].start_relay(peer, slot, now));
        }
        self.pump(clients, now);
        for i in 0..2 {
            assert_eq!(clients[i].poll_relay(), Some(RelayEvent::Opened(clients[i ^ 1].key())));
        }
    }
}

#[test]
fn different_home_nodes_common_introduction_busy_then_reopen_elsewhere() {
    let mut clients = [1, 2].map(|i| {
        let mut c = Client::new(ClientConfig::default(), mv_sim::device_identity(777, i, 0));
        c.set_pose(
            Pose {
                position: [0.; 3],
                velocity: [0.; 3],
                head: Transform::at([0.; 3]),
                left_hand: None,
                right_hand: None,
            },
            T,
        );
        c
    });
    let (a, b) = (clients[0].key(), clients[1].key());
    let mut one = Route::new(1, [A, B]);
    let mut two = Route::new(2, [B, A]);
    one.join(&mut clients, 0);
    two.join(&mut clients, 1);
    assert!(clients[0].relay_routes(b).is_empty());
    assert!(!clients[1].start_relay(a, A, T));
    one.join(&mut clients, 1);
    two.join(&mut clients, 0);
    assert_eq!(clients[0].relay_routes(b), [A, B]);
    assert_eq!(clients[1].relay_routes(a), [B, A]);
    one.open(&mut clients, T + 800);
    assert!(clients[0].send_relay(b, RelayClass::Blob, b"chunk"));
    one.pump(&mut clients, T + 801);
    assert_eq!(clients[0].poll_relay(), Some(RelayEvent::Closed(b)));
    assert_eq!(clients[1].poll_relay(), Some(RelayEvent::Closed(a)));
    // Losing the busy node leaves both peers introduced through the other.
    clients[0].node_disconnected(A, T + 802);
    clients[1].node_disconnected(B, T + 802);
    assert_eq!(clients[1].poll_relay(), None);
    two.open(&mut clients, T + 803);
    assert!(clients[0].send_relay(b, RelayClass::Blob, b"chunk"));
    two.pump(&mut clients, T + 803);
    assert_eq!(clients[1].poll_relay(), Some(RelayEvent::Message(a, RelayClass::Blob, b"chunk".to_vec())));
}

#[test]
fn one_mebibyte_is_paced_without_losing_the_link() {
    let mut clients = [1, 2].map(|i| {
        let mut c = Client::new(ClientConfig::default(), mv_sim::device_identity(778, i, 0));
        c.set_pose(
            Pose {
                position: [0.; 3],
                velocity: [0.; 3],
                head: Transform::at([0.; 3]),
                left_hand: None,
                right_hand: None,
            },
            T,
        );
        c
    });
    let mut r = Route::new(2, [A, A]);
    r.join(&mut clients, 0);
    r.join(&mut clients, 1);
    r.open(&mut clients, T + 800);
    let b = clients[1].key();
    let mut received = 0;
    let mut sent = 0;
    for i in 0..400 {
        let now = T + 1000 + i * 20;
        if sent < 64 && clients[0].relay_queued(b) < 65536 {
            assert!(clients[0].send_relay_at(b, RelayClass::Blob, &[1; 16384], now));
            sent += 1;
        }
        for c in &mut clients {
            c.tick(now);
        }
        r.pump(&mut clients, now);
        assert_eq!(clients[0].poll_relay(), None);
        while let Some(e) = clients[1].poll_relay() {
            let RelayEvent::Message(_, RelayClass::Blob, bytes) = e else { panic!() };
            received += bytes.len();
        }
    }
    assert_eq!(received, 1024 * 1024);
}

/// A host far from its block and three visitors standing in it, as whole clients, with no link
/// between any two of them but the node's relay: what a transport does when every direct path
/// is blocked.
struct Relayed {
    node: Node,
    clients: Vec<Client>,
    keys: Vec<PeerKey>,
    /// For each receiver and sender, how many poses came and how many sections.
    heard: BTreeMap<(usize, usize), (u32, u32)>,
}

impl Relayed {
    fn new() -> Self {
        let id = NodeId(Bytes32([1; 32]));
        let mut node = Node::new(NodeConfig::new(id), [1; 32]);
        let mut clients: Vec<Client> =
            (0..4).map(|i| Client::new(ClientConfig::default(), mv_sim::device_identity(779, i, 0))).collect();
        for (i, client) in clients.iter_mut().enumerate() {
            let at = if i == 0 { [-900., 0., -900.] } else { [205. + i as f32, 0., 210.] };
            let hand = Some(Transform::at(at));
            let pose =
                Pose { position: at, velocity: [0.; 3], head: Transform::at(at), left_hand: hand, right_hand: hand };
            client.set_world(World::plain(vec![id]));
            client.set_pose(pose, T);
            client.node_connected(A, id, T);
            node.connected(ConnId(i as u64), T);
        }
        clients[0].claim(BlockBounds { min: [200, 200], size: [20, 20], height: 8 }, 8, T);
        let keys = clients.iter().map(Client::key).collect();
        Self { node, clients, keys, heard: BTreeMap::new() }
    }

    /// Carries everything there is at `now`, until nobody has anything left.
    fn step(&mut self, now: u64) {
        for client in &mut self.clients {
            client.tick(now);
        }
        loop {
            let mut idle = true;
            for i in 0..self.clients.len() {
                while let Some(output) = self.clients[i].poll_output() {
                    idle = false;
                    self.carry_out(i, output, now);
                }
            }
            self.node.tick(now);
            while let Some(output) = self.node.poll_output() {
                idle = false;
                let NodeOutput::Send { conn, message } = output else { panic!("the node closed a session") };
                let i = conn.0 as usize;
                self.clients[i].node_received(A, NodeToClient::decode(&message.encode()).unwrap(), now);
                self.hear(i, now);
            }
            if idle {
                return;
            }
        }
    }

    /// What the transport and the engine beside client `i` do with an output.
    fn carry_out(&mut self, i: usize, output: ClientOutput, now: u64) {
        let client = &mut self.clients[i];
        match output {
            ClientOutput::SendNode { message, .. } => {
                self.node.received(ConnId(i as u64), ClientToNode::decode(&message.encode()).unwrap(), now);
            }
            ClientOutput::OpenLink { peer, .. } => assert!(client.start_relay(peer, A, now)),
            ClientOutput::SendReliable { peer, message } => {
                assert!(client.send_relay_at(peer, RelayClass::Control, &message.encode(), now));
            }
            ClientOutput::SendDatagram { peer, message } => {
                assert!(client.send_relay_at(peer, RelayClass::Pose, &message.encode(), now));
            }
            ClientOutput::Event(ClientEvent::PeerPose { peer, .. }) => self.count(i, peer).0 += 1,
            ClientOutput::Event(ClientEvent::PeerSection { peer, bytes }) => {
                let from = self.keys.iter().position(|key| *key == peer).unwrap();
                assert_eq!(bytes, vec![from as u8; section_len(from)]);
                self.count(i, peer).1 += 1;
            }
            ClientOutput::Event(ClientEvent::PeerLeft { peer }) => panic!("{i} lost its link to {peer:?}"),
            ClientOutput::Event(_) => {}
            other => panic!("unexpected {other:?}"),
        }
    }

    fn count(&mut self, to: usize, from: PeerKey) -> &mut (u32, u32) {
        let from = self.keys.iter().position(|key| *key == from).unwrap();
        self.heard.entry((to, from)).or_default()
    }

    /// Hands client `i` what arrived through the relay, as its transport would.
    fn hear(&mut self, i: usize, now: u64) {
        let client = &mut self.clients[i];
        while let Some(event) = client.poll_relay() {
            match event {
                RelayEvent::Opened(peer) => client.link_opened(peer, now),
                RelayEvent::Closed(peer) => panic!("the relay between {i} and {peer:?} closed"),
                RelayEvent::Message(peer, RelayClass::Control, bytes) => {
                    client.link_reliable(peer, PeerReliable::decode(&bytes).unwrap(), now);
                }
                RelayEvent::Message(peer, RelayClass::Pose, bytes) => {
                    client.link_datagram(peer, PeerDatagram::decode(&bytes).unwrap(), now);
                }
                RelayEvent::Message(_, RelayClass::Blob, _) => panic!("nobody sends blobs"),
            }
        }
    }
}

/// The longest section the program of a block can make: at its host, and at a visitor.
fn section_len(who: usize) -> usize {
    if who == 0 { 881 } else { 243 }
}

#[test]
fn with_every_pair_relayed_poses_and_sections_still_arrive_eight_times_a_second() {
    let mut world = Relayed::new();
    let mut now = T;
    let mut run = |world: &mut Relayed, ms: u64| {
        let end = now + ms;
        while now < end {
            now += 5;
            world.step(now);
        }
    };
    run(&mut world, 5_000);
    for i in 1..4 {
        assert!(world.clients[i].is_visiting(world.keys[0]) && world.clients[0].is_visitor(world.keys[i]));
    }
    // Without a section the host, whose avatar is far away, sends its visitors the slow trickle.
    world.heard.clear();
    run(&mut world, 10_000);
    for i in 1..4 {
        assert!((9..=11).contains(&world.heard[&(i, 0)].0), "{:?}", world.heard);
    }

    // Everybody has the longest section there is for everybody else.
    for i in 0..4 {
        let to: Vec<PeerKey> = world.keys.iter().copied().filter(|key| *key != world.keys[i]).collect();
        assert!(world.clients[i].set_section(vec![i as u8; section_len(i)], &to, false, T + 15_000));
    }
    run(&mut world, 1_000);
    world.heard.clear();
    run(&mut world, 30_000);
    assert_eq!(world.heard.len(), 12, "all twelve ways");
    for (pair, (poses, sections)) in &world.heard {
        assert!((238..=242).contains(poses) && sections == poses, "{pair:?}: {poses} poses, {sections} sections");
    }
}

#[test]
fn standalone_visits_have_no_relay_route_at_either_end() {
    let id = NodeId(Bytes32([1; 32]));
    let mut route = Route { node: Node::new(NodeConfig::new(id), [1; 32]), slots: [A, A] };
    let mut clients = [0, 1].map(|i| {
        let config = ClientConfig { direct_host: i == 0, ..ClientConfig::default() };
        let mut client = Client::new(config, mv_sim::device_identity(780, i, 0));
        client.set_world(World::plain(vec![id]));
        let at = [205., 0., 210.];
        client.set_pose(
            Pose { position: at, velocity: [0.; 3], head: Transform::at(at), left_hand: None, right_hand: None },
            T,
        );
        client
    });
    clients[0].claim(BlockBounds { min: [200, 200], size: [20, 20], height: 8 }, 8, T);
    route.join(&mut clients, 0);
    route.join(&mut clients, 1);
    for client in &mut clients {
        client.tick(T + 1000);
    }
    route.pump(&mut clients, T + 1000);
    route.pump(&mut clients, T + 1250);
    assert!(clients[1].is_visiting(clients[0].key()));
    for i in 0..2 {
        let other = clients[i ^ 1].key();
        assert!(clients[i].direct_only(other));
        assert!(clients[i].relay_routes(other).is_empty());
        assert!(!clients[i].start_relay(other, A, T + 1250));
    }
}
