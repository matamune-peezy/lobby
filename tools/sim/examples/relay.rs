//! Linux CPU and bandwidth measurement for the relay path alone.
//! cargo run --release -p mv-sim --example relay
//! Simulate 500 independent pairs on a node. Use the real protocol, signed
//! handshakes, Noise, codec and scheduler. No sockets, timers or sleeping.
//! Authentication and interest setup are outside the measurement window.

use mv_client_core::{Client, ClientConfig, ClientOutput, NodeSlot, RelayEvent};
use mv_identity::Bytes32;
use mv_node_core::{ConnId, Node, NodeConfig, NodeOutput};
use mv_proto::{
    ClientToNode, Message, NodeId, NodeToClient, PeerBlob, PeerDatagram, PeerKey, Pose, Posed, RelayClass, Rooms,
    Transform,
};

const PAIRS: usize = 500;
const SLOT: NodeSlot = NodeSlot(0);
const START: u64 = 1_800_000_000_000;
const SECONDS: usize = 120;
/// The longest sections a block's program can make, for the workloads with sections: the first
/// of each pair is the host half, which moves all 32 things of a block, the other a visitor
/// that holds six of them.
const SECTIONS: [usize; 2] = [881, 243];

fn cpu_ns() -> u64 {
    // The delivery test also runs on systems without Linux CPU accounting.
    if cfg!(test) {
        return 0;
    }
    std::fs::read_to_string("/proc/thread-self/schedstat")
        .expect("Linux thread CPU accounting")
        .split_whitespace()
        .next()
        .unwrap()
        .parse()
        .unwrap()
}

/// A walking avatar, its head turned. With `hands` it is in a headset and its hands are tracked, and
/// without them it is on a desktop.
/// The pairs stand side by side in a town square, each in a room of its own so that the node introduces
/// nobody else to them.
fn pose(i: usize, tick: usize, hands: bool) -> Pose {
    let x = 96.5 + (i / 2 % 32) as f32 * 2.0 + (i % 2) as f32 + tick as f32 * 0.17;
    let z = 37.25 + (i / 64) as f32 * 2.0 + (i % 7) as f32 * 0.31;
    let turned = |turn: f32| [0., (turn / 2.).sin(), 0., (turn / 2.).cos()];
    let hand = |side: f32| Transform { position: [x + side * 0.21, 1.31, z - 0.12], rotation: turned(side * 0.3) };
    Pose {
        position: [x, 0., z],
        velocity: [1.36, 0., 0.],
        head: Transform { position: [x, 1.68, z + 0.03], rotation: turned(0.4 + tick as f32 * 0.01) },
        left_hand: hands.then(|| hand(-1.)),
        right_hand: hands.then(|| hand(1.)),
    }
}

#[derive(Default)]
struct Sample {
    node_ns: u64,
    incoming: u64,
    outgoing: u64,
    frames: usize,
}
impl Sample {
    fn report(&self, label: &str, elapsed: u64, seconds: usize) {
        let count = (PAIRS * seconds) as f64;
        let frames = self.frames as f64;
        println!(
            "{label} ({} frames): per pair {}in {:.1} B, out {:.1} B, node {:.2} us, endpoints combined {:.2} us; \
             per frame in {:.1} B, out {:.1} B, node {:.2} us",
            self.frames,
            if seconds == 1 { "" } else { "per second " },
            self.incoming as f64 / count,
            self.outgoing as f64 / count,
            self.node_ns as f64 / count / 1000.,
            (elapsed - self.node_ns) as f64 / count / 1000.,
            self.incoming as f64 / frames,
            self.outgoing as f64 / frames,
            self.node_ns as f64 / frames / 1000.,
        );
    }
}

struct World {
    clients: Vec<Client>,
    keys: Vec<PeerKey>,
    node: Node,
}

impl World {
    fn new(pairs: usize) -> Self {
        let id = NodeId(Bytes32([8; 32]));
        let mut config = NodeConfig::new(id);
        // Isolate forwarding from heartbeat and interest recomputation costs.
        config.session.session_ttl_ms = u32::MAX;
        let mut node = Node::new(config, [9; 32]);
        let mut clients = Vec::new();
        for i in 0..pairs * 2 {
            let mut c = Client::new(ClientConfig::default(), mv_sim::device_identity(5, i as u32, 0));
            c.set_pose(pose(i, 0, true), START);
            c.node_connected(SLOT, id, START);
            node.connected(ConnId(i as u64), START);
            clients.push(c);
        }
        let keys: Vec<PeerKey> = clients.iter().map(Client::key).collect();
        let mut world = Self { clients, keys, node };
        for now in [START, START, START] {
            world.pass(now, &mut Sample::default());
        }
        assert_eq!(world.node.stats().sessions, pairs * 2);
        for i in 0..pairs * 2 {
            let rooms = Rooms { street: false, block: Some(world.keys[i & !1]) };
            world.node.received(ConnId(i as u64), ClientToNode::Rooms(rooms), START);
        }
        world.pass(START + 250, &mut Sample::default());
        assert_eq!(world.node.stats().placed, pairs * 2);
        world
    }

    fn connect(&mut self, sample: &mut Sample) {
        for (i, c) in self.clients.iter_mut().enumerate() {
            assert_eq!(c.relay_routes(self.keys[i ^ 1]), [SLOT]);
            assert!(c.start_relay(self.keys[i ^ 1], SLOT, START + 250));
        }
        for _ in 0..4 {
            self.pass(START + 250, sample);
        }
        for (i, c) in self.clients.iter_mut().enumerate() {
            assert_eq!(c.poll_relay(), Some(RelayEvent::Opened(self.keys[i ^ 1])));
        }
    }

    fn pass(&mut self, now: u64, sample: &mut Sample) {
        let mut inputs = Vec::with_capacity(self.clients.len());
        for (i, c) in self.clients.iter_mut().enumerate() {
            while let Some(out) = c.poll_output() {
                match out {
                    ClientOutput::SendNode { node: SLOT, message } => inputs.push((ConnId(i as u64), message.encode())),
                    ClientOutput::Event(_) | ClientOutput::OpenLink { .. } => {}
                    _ => panic!("unexpected client output"),
                }
            }
        }
        let t = cpu_ns();
        let mut outputs = Vec::with_capacity(inputs.len());
        for (conn, bytes) in inputs {
            sample.incoming += bytes.len() as u64;
            self.node.received(conn, ClientToNode::decode(&bytes).unwrap(), now);
        }
        self.node.tick(now);
        while let Some(out) = self.node.poll_output() {
            let NodeOutput::Send { conn, message } = out else { panic!("lost session") };
            let bytes = message.encode();
            sample.frames += 1;
            sample.outgoing += bytes.len() as u64;
            outputs.push((conn, bytes));
        }
        sample.node_ns += cpu_ns() - t;
        for (conn, bytes) in outputs {
            self.clients[conn.0 as usize].node_received(SLOT, NodeToClient::decode(&bytes).unwrap(), now);
        }
    }

    fn run(&mut self, seconds: usize, hands: bool, sections: bool, downloads: bool) -> Sample {
        let mut sample = Sample::default();
        let mut expected = 0;
        let mut delivered = 0;
        let mut acks = 0;
        // The extra tick delivers the last acknowledgements.
        for tick in 0..=seconds * 8 {
            let now = START + 1000 + tick as u64 * 125;

            for (i, c) in self.clients.iter_mut().enumerate() {
                if tick == seconds * 8 {
                    break;
                }
                let (sequence, time_ms, interval_ms, pose) = (tick as u16, now, 125, pose(i, tick, hands));
                let program = sections.then(|| vec![tick as u8; SECTIONS[i % 2]]);
                let message = PeerDatagram::of_pose(Posed { sequence, time_ms, interval_ms, pose, program });
                assert!(c.send_relay(self.keys[i ^ 1], RelayClass::Pose, &message.encode()));
                expected += 1;
                // Spread one 16 KiB chunk per pair per two seconds across ticks.
                if downloads && i % 2 == 0 && (i / 2) % 16 == tick % 16 {
                    let chunk = PeerBlob::Chunk { id: 1, index: (tick / 16) as u32, data: vec![42; 16384] };
                    let bytes = chunk.encode();
                    assert_eq!(c.relay_queued(self.keys[i ^ 1]), 0);
                    assert!(c.send_relay_at(self.keys[i ^ 1], RelayClass::Blob, &bytes, now));
                    expected += 1;
                }
            }
            self.pass(now, &mut sample);
            for (i, c) in self.clients.iter_mut().enumerate() {
                while let Some(event) = c.poll_relay() {
                    let RelayEvent::Message(from, class, data) = event else { panic!("relay interrupted") };
                    assert_eq!(from, self.keys[i ^ 1]);
                    match class {
                        RelayClass::Pose => {
                            let posed = PeerDatagram::decode(&data).unwrap().posed(now);
                            assert_eq!(posed.time_ms, now);
                            assert_eq!(posed.program, sections.then(|| vec![tick as u8; SECTIONS[(i ^ 1) % 2]]));
                        }
                        RelayClass::Blob => {
                            PeerBlob::decode(&data).unwrap();
                            acks += 1;
                        }
                        RelayClass::Control => panic!("internal acknowledgement reached application"),
                    }
                    delivered += 1;
                }
            }
        }
        for (i, c) in self.clients.iter().enumerate() {
            assert_eq!(c.relay_queued(self.keys[i ^ 1]), 0);
        }
        assert_eq!(expected, delivered);
        assert_eq!(expected + acks, sample.frames);
        sample
    }
}

fn main() {
    for (label, hands, sections, downloads) in [
        ("desktop poses", false, false, false),
        ("poses", true, false, false),
        ("poses + downloads", true, false, true),
        ("poses and sections", true, true, false),
        ("poses and sections + downloads", true, true, true),
    ] {
        let mut world = World::new(PAIRS);
        let mut setup = Sample::default();
        let start = cpu_ns();
        world.connect(&mut setup);
        setup.report("handshake", cpu_ns() - start, 1);
        let start = cpu_ns();
        let sample = world.run(SECONDS, hands, sections, downloads);
        sample.report(label, cpu_ns() - start, SECONDS);
    }
}

#[test]
fn every_encrypted_frame_reaches_the_right_recipient() {
    for sections in [false, true] {
        let mut world = World::new(10);
        let mut setup = Sample::default();
        world.connect(&mut setup);
        assert_eq!(setup.frames, 40);
        let sample = world.run(2, true, sections, true);
        assert_eq!(sample.frames, 340);
        assert_eq!(sample.incoming, sample.outgoing);
    }
}
