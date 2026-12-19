//! Several hosts and a few nodes in every order of events: claims at two nodes that do not talk to each
//! other, so that what holds is up to the clients.
//!
//! The nodes are small models that keep the rules on [`ClientToNode::Claim`] and nothing else. The
//! clients are real.
use super::hosting::hosting;
use super::*;

/// How long everything has been quiet when a schedule is judged, in milliseconds.
const QUIET_MS: u64 = 60_000;
/// Within which time after a list is published everybody has taken it, in milliseconds.
const TAKEN_MS: u64 = 3 * 60_000;
/// How long after that nobody is left at a node of the old list, in milliseconds.
const LEFT_MS: u64 = WORLD_LEAVING_MS + 60_000;

/// What a node keeps of one session.
struct Session {
    /// Which connection it is of.
    connection: u64,
    /// Whether the peer has said anything in it.
    spoken: bool,
    sent_at_ms: u64,
}

/// A node that only grants claims.
struct ModelNode {
    id: NodeId,
    list: Vec<NodeId>,
    up: bool,
    sessions: BTreeMap<usize, Session>,
    /// What each host holds here.
    claims: BTreeMap<usize, BlockBounds>,
}

impl ModelNode {
    /// Whether it decides the claims in the district of this box.
    fn arbitrates(&self, bounds: &BlockBounds) -> bool {
        district_nodes(bounds.district(), &self.list).expect("the list is not empty").includes(self.id)
    }

    fn end(&mut self, host: usize, connection: u64) {
        if self.sessions.get(&host).is_some_and(|session| session.connection == connection) {
            self.sessions.remove(&host);
            self.claims.remove(&host);
        }
    }
}

/// One way of the connection between a host and a node.
struct Wire<M> {
    in_flight: VecDeque<(u64, M)>,
}

impl<M> Wire<M> {
    fn new() -> Self {
        Self { in_flight: VecDeque::new() }
    }

    /// Sends it so that it arrives `after_ms` from now, and not before what was sent earlier.
    fn send(&mut self, message: M, now: u64, after_ms: u64) {
        let last = self.in_flight.back().map_or(0, |(at_ms, _)| *at_ms);
        self.in_flight.push_back((last.max(now + after_ms), message));
    }

    fn due(&self) -> Option<u64> {
        self.in_flight.front().map(|(at_ms, _)| *at_ms)
    }
}

/// The connection of a host to a node, as the host's driver has it.
struct Line {
    /// `None` while there is none.
    connection: Option<u64>,
    /// When the driver connects again, or gives a connection up that the node has not welcomed.
    retry_at_ms: u64,
    to_node: Wire<ClientToNode>,
    to_host: Wire<NodeToClient>,
}

struct Host {
    client: Client,
    list: Vec<NodeId>,
    /// By the number of the node.
    lines: Vec<Line>,
    /// The boxes the application picks from.
    boxes: Vec<BlockBounds>,
    /// Whether nobody else ever wants that ground.
    alone: bool,
    /// Until when it is not called, as a page in the background.
    asleep_until_ms: u64,
    /// The bounds of the last `BlockLive`, unless it was suspended or refused since.
    told_live: Option<BlockBounds>,
    /// The block that still stood by the client's own account after the last refusal, unless one was
    /// reported since. It need not have been reported itself.
    stands: Option<BlockBounds>,
    /// How long after a refusal that leaves it nothing the application claims again, at the least and at
    /// the most. `None` if it does not.
    again_ms: Option<(u64, u64)>,
    /// When it claims again for that.
    again_at_ms: Option<u64>,
    refusals: Vec<ClaimRefusal>,
    /// How often `BlockSuspended` was reported.
    suspended: usize,
}

/// Who takes a list of nodes while they run.
#[derive(Clone, Copy)]
enum Taker {
    Node(usize),
    Host(usize),
}

struct Schedule {
    now: u64,
    dice: Dice,
    nodes: Vec<ModelNode>,
    hosts: Vec<Host>,
    connections: u64,
    /// When a node hears that a connection has ended, if it has not been told otherwise before.
    endings: Vec<(u64, usize, usize, u64)>,
    /// Who takes which list, and when.
    takes: Vec<(u64, Taker, Vec<NodeId>)>,
    /// Nothing goes wrong any more.
    quiet: bool,
}

impl Schedule {
    fn latency(&mut self) -> u64 {
        match self.quiet {
            false if self.dice.one_in(60) => self.dice.roll(8_000) as u64,
            _ => 5 + self.dice.roll(150) as u64,
        }
    }

    /// The caller of host `h` acts on everything its client says.
    fn pump(&mut self, h: usize) {
        while let Some(output) = self.hosts[h].client.poll_output() {
            match output {
                ClientOutput::SendNode { node, message } => {
                    let after_ms = self.latency();
                    self.hosts[h].lines[usize::from(node.0)].to_node.send(message, self.now, after_ms);
                }
                ClientOutput::DisconnectNode { node } => self.hang_up(h, usize::from(node.0), 1_000),
                ClientOutput::Event(ClientEvent::NodeLost { node, reason }) => {
                    let wait_ms = match reason {
                        NodeLostReason::Older => 0,
                        _ => 200 + self.dice.roll(2_800) as u64,
                    };
                    self.hosts[h].lines[usize::from(node.0)].retry_at_ms = self.now + wait_ms;
                }
                ClientOutput::Event(ClientEvent::BlockLive { bounds }) => {
                    (self.hosts[h].told_live, self.hosts[h].stands) = (Some(bounds), None);
                }
                ClientOutput::Event(ClientEvent::BlockSuspended) => {
                    assert!(self.hosts[h].told_live.take().is_some(), "a block is suspended that was not live");
                    self.hosts[h].suspended += 1;
                }
                ClientOutput::Event(ClientEvent::BlockRefused { reason, .. }) => {
                    let again_ms =
                        self.hosts[h].again_ms.map(|(least, most)| least + self.dice.roll(most - least) as u64);
                    let host = &mut self.hosts[h];
                    host.refusals.push(reason);
                    let hosting = host.client.hosting();
                    host.stands = hosting.map(|hosting| hosting.bounds);
                    if hosting.is_none() {
                        host.told_live = None;
                        host.again_at_ms = again_ms.map(|again_ms| self.now + again_ms);
                    }
                }
                _ => {}
            }
        }
        let host = &self.hosts[h];
        let live = host.client.hosting().filter(|hosting| hosting.live).map(|hosting| hosting.bounds);
        assert!(live.is_none() || live == host.told_live || live == host.stands, "{live:?} was not reported");
    }

    /// The host closes its connection. The node hears of it within `within_ms`.
    fn hang_up(&mut self, h: usize, n: usize, within_ms: u64) {
        let line = &mut self.hosts[h].lines[n];
        let Some(connection) = line.connection.take() else { return };
        (line.to_node, line.to_host) = (Wire::new(), Wire::new());
        self.endings.push((self.now + self.dice.roll(within_ms) as u64, n, h, connection));
    }

    /// The connection breaks, and the host is told.
    fn cut(&mut self, h: usize, n: usize) {
        if self.hosts[h].lines[n].connection.is_some() {
            self.hang_up(h, n, 10_000);
            self.hosts[h].client.node_disconnected(NodeSlot(n as u16), self.now);
            self.pump(h);
        }
    }

    /// The node goes down. Either every connection breaks, or it vanishes and nobody is told.
    fn down(&mut self, n: usize) {
        let vanishes = self.dice.one_in(2);
        self.nodes[n].up = false;
        self.nodes[n].sessions.clear();
        self.nodes[n].claims.clear();
        for h in 0..self.hosts.len() {
            if !vanishes {
                self.cut(h, n);
            }
        }
    }

    fn connect(&mut self, h: usize, n: usize) {
        if !self.hosts[h].list.contains(&self.nodes[n].id) {
            // Not before it is.
            self.hosts[h].lines[n].retry_at_ms = u64::MAX;
            return;
        }
        if !self.nodes[n].up {
            self.hosts[h].lines[n].retry_at_ms = self.now + 500 + self.dice.roll(2_500) as u64;
            return;
        }
        self.connections += 1;
        let (node, nonce) = challenge(NodeSlot(n as u16));
        let (after_ms, host) = (self.latency(), &mut self.hosts[h]);
        host.lines[n].connection = Some(self.connections);
        host.lines[n].retry_at_ms = self.now + 10_000;
        host.lines[n].to_host.send(NodeToClient::Challenge { node, nonce }, self.now, after_ms);
        host.client.node_connected(NodeSlot(n as u16), node, self.now);
        self.pump(h);
    }

    /// The node answers on the connection of host `h`.
    fn answer(&mut self, h: usize, n: usize, message: NodeToClient) {
        let after_ms = self.latency();
        if let Some(session) = self.nodes[n].sessions.get_mut(&h) {
            session.sent_at_ms = self.now;
        }
        self.hosts[h].lines[n].to_host.send(message, self.now, after_ms);
    }

    fn node_hears(&mut self, n: usize, h: usize, message: ClientToNode) {
        let Some(connection) = self.hosts[h].lines[n].connection else { return };
        let now = self.now;
        let node = &mut self.nodes[n];
        if let ClientToNode::Auth { .. } = message {
            if !node.up {
                return;
            }
            // One session for a key: the one before goes with its claim.
            node.claims.remove(&h);
            node.sessions.insert(h, Session { connection, spoken: false, sent_at_ms: now });
            return self.answer(h, n, NodeToClient::Welcome(PARAMS));
        }
        // What is said on a connection from before the node was down reaches nobody.
        let Some(session) = node.sessions.get_mut(&h).filter(|session| session.connection == connection) else {
            return;
        };
        let first = !std::mem::replace(&mut session.spoken, true);
        let speaks = matches!(message, ClientToNode::Speaks { .. });
        assert_eq!(speaks, first, "{message:?}");
        match message {
            ClientToNode::Release => _ = node.claims.remove(&h),
            ClientToNode::Claim { bounds, .. } => {
                let mine = self.hosts[h].client.id();
                let others = || node.claims.iter().filter(|(other, _)| **other != h);
                let refusal = if !node.arbitrates(&bounds) {
                    Some(ClaimRefusal::NotOwner)
                } else if others().any(|(other, _)| self.hosts[*other].client.id() == mine) {
                    Some(ClaimRefusal::IdentityHosting)
                } else if others().any(|(_, held)| !held.clear_of(&bounds)) {
                    Some(ClaimRefusal::Taken)
                } else {
                    None
                };
                let answer = match refusal {
                    None => {
                        node.claims.insert(h, bounds);
                        NodeToClient::Claimed { bounds }
                    }
                    Some(reason) => NodeToClient::ClaimRefused { bounds, reason },
                };
                self.answer(h, n, answer);
            }
            _ => {}
        }
    }

    /// Somebody takes another list while they run.
    fn take(&mut self, taker: Taker, list: Vec<NodeId>) {
        match taker {
            Taker::Node(n) => self.nodes[n].list = list,
            Taker::Host(h) => {
                let host = &mut self.hosts[h];
                for (n, line) in host.lines.iter_mut().enumerate() {
                    if line.connection.is_none() && list.contains(&self.nodes[n].id) {
                        line.retry_at_ms = self.now;
                    }
                }
                host.client.set_world(World::plain(list.clone()));
                host.list = list;
                self.pump(h);
            }
        }
    }

    /// A list is published, and everybody takes it at a moment of their own.
    fn publish(&mut self, list: &[NodeId]) {
        let nodes = (0..self.nodes.len()).map(Taker::Node);
        for taker in nodes.chain((0..self.hosts.len()).map(Taker::Host)).collect::<Vec<_>>() {
            let at_ms = self.now + self.dice.roll(TAKEN_MS) as u64;
            self.takes.push((at_ms, taker, list.to_vec()));
        }
    }

    /// When the next thing happens by itself.
    fn next(&self) -> u64 {
        let endings = self.endings.iter().map(|ending| ending.0).chain(self.takes.iter().map(|take| take.0));
        let alive = self.nodes.iter().flat_map(|node| node.sessions.values());
        let alive = alive.map(|session| session.sent_at_ms + 5_000);
        let hosts = self.hosts.iter().flat_map(|host| {
            let lines = host.lines.iter().flat_map(|line| {
                let retry = (line.connection.is_none() || line.retry_at_ms > self.now).then_some(line.retry_at_ms);
                [line.to_host.due(), retry].into_iter().flatten()
            });
            // Whatever waits for a host that sleeps waits until it wakes.
            let own = lines.chain(host.client.next_deadline_ms()).chain(host.again_at_ms);
            let own = own.map(|at_ms| at_ms.max(host.asleep_until_ms));
            own.chain(host.lines.iter().filter_map(|line| line.to_node.due())).collect::<Vec<_>>()
        });
        endings.chain(alive).chain(hosts).min().unwrap_or(u64::MAX).max(self.now)
    }

    /// Lets everything happen that happens by itself until `until`.
    fn run(&mut self, until: u64) {
        while self.next() <= until {
            self.now = self.next();
            let now = self.now;
            let (over, later) = std::mem::take(&mut self.endings).into_iter().partition(|ending| ending.0 <= now);
            self.endings = later;
            let over: Vec<(u64, usize, usize, u64)> = over;
            for (_, n, h, connection) in over {
                self.nodes[n].end(h, connection);
            }
            let (due, later) = std::mem::take(&mut self.takes).into_iter().partition(|take| take.0 <= now);
            self.takes = later;
            let due: Vec<(u64, Taker, Vec<NodeId>)> = due;
            for (_, taker, list) in due {
                self.take(taker, list);
            }
            for n in 0..self.nodes.len() {
                let quiet = self.nodes[n].sessions.iter();
                let quiet = quiet.filter(|(_, session)| session.sent_at_ms + 5_000 <= now);
                for h in quiet.map(|(h, _)| *h).collect::<Vec<_>>() {
                    self.answer(h, n, NodeToClient::Alive);
                }
            }
            for h in 0..self.hosts.len() {
                self.run_host(h);
            }
        }
        self.now = until;
    }

    fn run_host(&mut self, h: usize) {
        let now = self.now;
        for n in 0..self.nodes.len() {
            while self.hosts[h].lines[n].to_node.due().is_some_and(|at_ms| at_ms <= now) {
                let (_, message) = self.hosts[h].lines[n].to_node.in_flight.pop_front().expect("one is due");
                self.node_hears(n, h, message);
            }
        }
        if self.hosts[h].asleep_until_ms > now {
            return;
        }
        for n in 0..self.nodes.len() {
            if self.hosts[h].lines[n].retry_at_ms <= now {
                if self.hosts[h].lines[n].connection.is_none() {
                    self.connect(h, n);
                } else if self.hosts[h].client.session_params(NodeSlot(n as u16)).is_none() {
                    self.cut(h, n);
                }
            }
            while self.hosts[h].lines[n].to_host.due().is_some_and(|at_ms| at_ms <= now) {
                let (_, message) = self.hosts[h].lines[n].to_host.in_flight.pop_front().expect("one is due");
                self.hosts[h].client.node_received(NodeSlot(n as u16), message, now);
                self.pump(h);
            }
        }
        if self.hosts[h].again_at_ms.is_some_and(|at_ms| at_ms <= now) {
            self.hosts[h].again_at_ms = None;
            self.claim(h);
        }
        if self.hosts[h].client.next_deadline_ms().is_some_and(|at_ms| at_ms <= now) {
            self.hosts[h].client.tick(now);
            let next = self.hosts[h].client.next_deadline_ms();
            assert!(next.is_none_or(|at_ms| at_ms > now), "a timer spins");
            self.pump(h);
        }
    }

    /// The application of host `h` picks a box, also while the last one has yet to settle.
    fn claim(&mut self, h: usize) {
        let host = &mut self.hosts[h];
        let bounds = host.boxes[self.dice.roll(host.boxes.len() as u64)];
        host.client.claim(bounds, 16, self.now);
        self.pump(h);
        let host = &self.hosts[h];
        if host.client.hosting().is_some_and(|hosting| hosting.live) {
            assert_eq!(host.told_live, Some(bounds), "what is claimed and live has been reported");
        }
    }

    /// The host is started again, with the list of nodes as it is now.
    fn restart(&mut self, h: usize, list: &[NodeId], n: u8) {
        for n in 0..self.nodes.len() {
            self.hang_up(h, n, 10_000);
            self.hosts[h].lines[n].retry_at_ms = self.now;
        }
        let host = &mut self.hosts[h];
        (host.client, host.list) = (host_of(n), list.to_vec());
        (host.told_live, host.stands) = (None, None);
        host.client.set_world(World::plain(list.to_vec()));
        self.claim(h);
    }

    /// One thing goes wrong, or somebody decides something.
    fn trouble(&mut self, newest: &[NodeId]) {
        let (h, n) = (self.dice.roll(self.hosts.len() as u64), self.dice.roll(self.nodes.len() as u64));
        match self.dice.roll(14) {
            0..=2 if self.nodes[n].up => self.down(n),
            0..=4 if !self.nodes[n].up => {
                // It may have been given the new list while it was down.
                let node = &mut self.nodes[n];
                node.up = true;
                if self.dice.one_in(3) {
                    node.list = newest.to_vec();
                }
            }
            3 | 4 => self.cut(h, n),
            5..=7 => self.claim(h),
            8 if self.dice.one_in(2) => {
                self.hosts[h].client.release(self.now);
                self.hosts[h].told_live = None;
                self.pump(h);
            }
            9 => self.hosts[h].asleep_until_ms = self.now + self.dice.roll(30_000) as u64,
            10 if self.dice.one_in(2) => self.restart(h, newest, seed_of(h)),
            11 => self.take(Taker::Node(n), newest.to_vec()),
            12 => self.take(Taker::Host(h), newest.to_vec()),
            _ => {}
        }
    }
}

/// Hosts 0 and 1 are two devices of one person.
fn seed_of(h: usize) -> u8 {
    h as u8 + 1
}

fn host_of(n: u8) -> Client {
    let root = RootKey::from_seed(&[n.max(2); 32]);
    Client::new(ClientConfig::default(), root.device(&device_seed(n), NEVER))
}

/// Whether two hosts cannot both have these boxes by the word of one node: they want the same ground, or
/// they are two devices of one person and the same two nodes decide over the districts they want it in.
fn in_conflict(a: (&Host, &BlockBounds), b: (&Host, &BlockBounds)) -> bool {
    let deciding = |(host, bounds): (&Host, &BlockBounds)| {
        let nodes = district_nodes(bounds.district(), &host.list).expect("a list");
        BTreeSet::from([Some(nodes.first), nodes.second])
    };
    let one_person = a.0.client.id() == b.0.client.id();
    !a.1.clear_of(b.1) || (one_person && (a.1.district() == b.1.district() || deciding(a) == deciding(b)))
}

/// Whether a node is the first for one host's district and the second for the other's, because the two have
/// different lists or because the districts are two. While that node, or the way to it, is down both may
/// become live, each at the other node it has, and afterwards it can end neither: one host believes it,
/// and to the other its word is a second node's. For one district that lasts until both have the same list.
fn at_cross_purposes(a: (&Host, &BlockBounds), b: (&Host, &BlockBounds)) -> bool {
    let nodes = |(host, bounds): (&Host, &BlockBounds)| district_nodes(bounds.district(), &host.list).expect("a list");
    let (a, b) = (nodes(a), nodes(b));
    Some(a.first) == b.second || Some(b.first) == a.second
}

fn new_host(h: usize, nodes: usize, list: Vec<NodeId>, boxes: Vec<BlockBounds>, alone: bool) -> Host {
    let mut client = host_of(seed_of(h));
    client.set_world(World::plain(list.clone()));
    let line = |_| Line { connection: None, retry_at_ms: T, to_node: Wire::new(), to_host: Wire::new() };
    Host {
        client,
        list,
        lines: (0..nodes).map(line).collect(),
        boxes,
        alone,
        asleep_until_ms: 0,
        told_live: None,
        stands: None,
        again_ms: None,
        again_at_ms: None,
        refusals: vec![],
        suspended: 0,
    }
}

/// The boxes a host picks from in district `x`: one, the same grown, and one beside it.
fn boxes_in(x: i32) -> Vec<BlockBounds> {
    let boxes = [([12, 12], [10, 10]), ([12, 12], [30, 10]), ([32, 12], [10, 10])];
    boxes.map(|(min, size)| bounds([x * 256 + min[0], min[1]], size)).to_vec()
}

impl Schedule {
    fn new(dice: Dice, nodes: Vec<ModelNode>, hosts: Vec<Host>) -> Self {
        Self { now: T, dice, nodes, hosts, connections: 0, endings: vec![], takes: vec![], quiet: false }
    }

    /// Checks how everything stands after nothing has happened for long. Returns how many hosts of shared
    /// ground and how many of their own are live, how many pairs both have ground that only one of
    /// them can, for as long as their lists differ, and how many are two devices of one person that each
    /// have a block in a district of their own, of which the same two nodes are first and second in turn.
    fn judge(&self, seed: u64) -> [usize; 4] {
        let (mut lives, mut crossed, mut twice) = ([0usize; 2], 0, 0);
        for (h, host) in self.hosts.iter().enumerate() {
            let hosting = host.client.hosting();
            if host.alone {
                assert_eq!(host.refusals, [], "seed {seed}: host {h} was refused ground that nobody else wants");
                assert!(hosting.is_some_and(|hosting| hosting.live), "seed {seed}: host {h} is not live");
            }
            let live = hosting.filter(|hosting| hosting.live);
            lives[usize::from(host.alone)] += usize::from(live.is_some());
            for (n, node) in self.nodes.iter().enumerate() {
                let Some(live) = live else {
                    assert_eq!(node.claims.get(&h), None, "seed {seed}: host {h} left a claim at {n}");
                    continue;
                };
                let held = node.claims.get(&h);
                if held.is_some() {
                    assert_eq!(held, Some(&live.bounds), "seed {seed}: host {h} left a claim at {n}");
                }
                // At each of the district's two nodes that will have it, unless somebody else is in the way
                // there, and at no other. One that has another list by now still has what it granted.
                let mine = district_nodes(live.bounds.district(), &host.list).expect("a list").includes(node.id);
                assert!(mine || held.is_none(), "seed {seed}: host {h} left a claim at {n}");
                let wanted = mine && node.arbitrates(&live.bounds) && host.alone;
                assert!(held.is_some() || !wanted, "seed {seed}: host {h} has none at {n}");
            }
            if let Some(live) = live {
                let first = district_nodes(live.bounds.district(), &host.list).expect("a list").first;
                let first = self.nodes.iter().find(|node| node.id == first).expect("every node is there");
                assert_eq!(first.claims.contains_key(&h), live.first, "seed {seed}: host {h}");
                let second = district_nodes(live.bounds.district(), &host.list).expect("a list").second;
                let second =
                    second.map(|id| self.nodes.iter().find(|node| node.id == id).expect("every node is there"));
                assert_eq!(second.map(|node| node.claims.contains_key(&h)), live.second, "seed {seed}: host {h}");
            }
            for (o, other) in self.hosts.iter().enumerate().skip(h + 1) {
                let boxes = [host, other].map(|host| host.client.hosting().map(|hosting| hosting.bounds));
                let [Some(mine), Some(theirs)] = &boxes else { continue };
                if in_conflict((host, mine), (other, theirs)) {
                    let crosses = at_cross_purposes((host, mine), (other, theirs));
                    assert!(crosses, "seed {seed}: hosts {h} and {o} both want {mine:?} and {theirs:?}");
                    *if mine.district() == theirs.district() { &mut crossed } else { &mut twice } += 1;
                }
            }
        }
        [lives[0], lives[1], crossed, twice]
    }
}

/// Runs one schedule and checks how it ends, once with the lists of nodes as they are then and once when
/// everybody has the newest. Returns how many hosts of shared ground and how many of their own are live
/// in the end, how many were refused ground that somebody else had, how many pairs both had the same
/// ground before everybody had the same list, and how many people have two blocks in the end.
fn run_schedule(seed: u64) -> [usize; 5] {
    let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
    let newest: Vec<NodeId> = (0..2 + dice.roll(3)).map(|n| challenge(NodeSlot(n as u16)).0).collect();
    // One node more than the list some of them still have.
    let without = dice.roll(newest.len() as u64);
    let mut older = newest.clone();
    older.remove(without);
    let lists = [newest.clone(), if dice.one_in(3) { newest.clone() } else { older }];

    let nodes: Vec<ModelNode> = (0..newest.len())
        .map(|n| {
            let list = if n == without { newest.clone() } else { lists[dice.roll(2)].clone() };
            let up = !dice.one_in(4);
            ModelNode { id: newest[n], list, up, sessions: BTreeMap::new(), claims: BTreeMap::new() }
        })
        .collect();
    let shared_x = dice.roll(40) as i32;
    // The two devices of one person want the same ground, or each some in a district of its own.
    let own_x = if !dice.one_in(3) { shared_x } else { 50 + dice.roll(40) as i32 };
    let hosts: Vec<Host> = (0..4 + dice.roll(2))
        .map(|h| {
            // The last two have ground of their own. The others want the same corner of a district.
            let alone = h >= 2 + dice.roll(2);
            let x = match h {
                _ if alone => 100 + 10 * h as i32 + dice.roll(10) as i32,
                1 => own_x,
                _ => shared_x,
            };
            new_host(h, newest.len(), lists[dice.roll(2)].clone(), boxes_in(x), alone)
        })
        .collect();
    let mut all = Schedule::new(dice, nodes, hosts);
    for h in 0..all.hosts.len() {
        if !all.dice.one_in(3) {
            all.claim(h);
        }
    }
    for _ in 0..10 + all.dice.roll(40) {
        let after_ms = match all.dice.one_in(3) {
            true => all.dice.roll(15_000),
            false => all.dice.roll(1_500),
        };
        all.run(all.now + after_ms as u64);
        all.trouble(&newest);
    }

    // From here on nothing goes wrong, once what was under way has arrived.
    all.quiet = true;
    for node in &mut all.nodes {
        node.up = true;
    }
    for host in &mut all.hosts {
        host.asleep_until_ms = 0;
    }
    for h in 0..all.hosts.len() {
        if all.hosts[h].alone && all.hosts[h].client.hosting().is_none() {
            all.claim(h);
        }
    }
    all.run(all.now + 20_000 + QUIET_MS + LEFT_MS);
    let [_, _, crossed, _] = all.judge(seed);

    // The newest list reaches everybody who does not have it yet.
    all.publish(&newest);
    all.run(all.now + TAKEN_MS + QUIET_MS + LEFT_MS);
    let [shared, alone, still, twice] = all.judge(seed);
    assert_eq!(still, 0, "seed {seed}: with one list one of the two goes");
    let contested = all.hosts.iter().filter(|host| host.refusals.contains(&ClaimRefusal::Taken)).count();
    [shared, alone, contested, crossed, twice]
}

/// A tenth of `count` in a build that is not optimised, which takes thirty times as long over each.
const fn fewer(count: usize) -> usize {
    if cfg!(debug_assertions) { count / 10 } else { count }
}

/// Adds up what `run` returns for each number up to [`fewer`] of `seeds`, on all the processors there are.
fn of_all_seeds<const N: usize>(seeds: usize, run: impl Fn(u64) -> [usize; N] + Sync) -> [usize; N] {
    let seeds = fewer(seeds) as u64;
    let threads = std::thread::available_parallelism().map_or(1, |threads| threads.get() as u64);
    let add = |sum: [usize; N], counts: [usize; N]| std::array::from_fn(|n| sum[n] + counts[n]);
    let some_of_them = |from: u64| (from..=seeds).step_by(threads as usize).map(&run).fold([0; N], add);
    std::thread::scope(|scope| {
        let running: Vec<_> = (1..=threads).map(|from| scope.spawn(move || some_of_them(from))).collect();
        let ended = running.into_iter().map(|thread| thread.join().expect("what a schedule found is printed above"));
        ended.fold([0; N], add)
    })
}

#[test]
fn whatever_happens_no_two_hosts_keep_the_same_ground_and_nobody_loses_ground_that_is_his_alone() {
    // Include schedules 6435 and 6970, where two devices keep blocks in different districts.
    let counts = of_all_seeds(7_000, run_schedule);
    // The schedules did go through what they are about.
    let [shared, alone, contested, crossed, twice] = counts;
    let often = fewer(2_400);
    assert!(shared > often && alone > often && contested > often, "{counts:?}");
    // Two that keep the same ground come up once in a few hundred schedules, and so do two devices of one
    // person that each keep a block of their own. Nothing ends that while both stay.
    assert!((crossed > 10 && twice > 0) || cfg!(debug_assertions), "{counts:?}");
}

/// Two devices of one person want ground in two districts that have the same two nodes in turn, so each first
/// asks the node that the other asks last. Both are there from the start, and one that is refused claims
/// again ten seconds later or up to half as long again. Returns whether both were refused to begin with, and
/// whether it took longer than 30 seconds for one to be live.
fn run_two_devices(seed: u64) -> [usize; 2] {
    let dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
    let up = |id: NodeId| ModelNode { id, list: world(), up: true, sessions: BTreeMap::new(), claims: BTreeMap::new() };
    let grounds = [bounds_owned_by(N0, 0), bounds_owned_by(N1, 0)];
    let host = |h: usize| {
        let host = new_host(h, 2, world(), vec![grounds[h]], false);
        Host { again_ms: Some((10_000, 15_000)), ..host }
    };
    let mut all = Schedule::new(dice, world().into_iter().map(up).collect(), vec![host(0), host(1)]);
    assert!(in_conflict((&all.hosts[0], &grounds[0]), (&all.hosts[1], &grounds[1])));
    all.quiet = true;
    // Both are signed in when they claim, at most a fifth of a second apart.
    all.run(T + 2_000);
    all.claim(0);
    let apart_ms = all.dice.roll(200) as u64;
    all.run(all.now + apart_ms);
    all.claim(1);
    let begun = all.now;
    let live = |all: &Schedule, h: usize| all.hosts[h].client.hosting().is_some_and(|hosting| hosting.live);
    while !live(&all, 0) && !live(&all, 1) {
        all.run(all.now + 100);
        assert!(all.now < begun + 2 * 60_000, "seed {seed}: neither has a block after two minutes");
    }
    let took_ms = all.now - begun;
    let both = all.hosts.iter().all(|host| !host.refusals.is_empty());
    // The one that has it keeps it at both nodes, however often the other asks.
    let winner = usize::from(live(&all, 1));
    for _ in 0..20 {
        all.run(all.now + 5_000);
        assert!(!live(&all, 1 - winner), "seed {seed}: both have a block");
        assert_eq!(all.hosts[winner].client.hosting(), hosting(grounds[winner], true), "seed {seed}");
    }
    [usize::from(both), usize::from(took_ms > 30_000)]
}

#[test]
fn of_two_devices_of_one_person_that_refuse_each_other_one_soon_has_a_block_and_the_other_none() {
    let [both, long] = of_all_seeds(4_000, run_two_devices);
    // Both are refused more often than not, and hardly ever a second time.
    assert!(both > fewer(1_000) && long < fewer(100), "{both} {long}");
}

/// A list of two nodes or more changes three times, by one node at a time and ten minutes or more
/// apart, while the nodes stay up and now and then a connection breaks, a host sleeps, or a box is
/// changed. Two more hosts move between districts, and are refused where the other one is. Returns how often a
/// list was taken that changed the nodes of the district of a host's block.
fn run_changing_lists(seed: u64) -> [usize; 1] {
    let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
    let pool: Vec<NodeId> = (0..7).map(|n| challenge(NodeSlot(n)).0).collect();
    let mut list = pool[..2 + dice.roll(3)].to_vec();
    let node = |id: &NodeId| ModelNode {
        id: *id,
        list: list.clone(),
        up: list.contains(id),
        sessions: BTreeMap::new(),
        claims: BTreeMap::new(),
    };
    let nodes: Vec<ModelNode> = pool.iter().map(node).collect();
    let district_of = |h: usize, dice: &mut Dice| 100 * h as i32 + dice.roll(50) as i32;
    // Not two devices of one person, who may have one block.
    let mut hosts: Vec<Host> =
        (0..5).map(|h| new_host(h, pool.len(), list.clone(), boxes_in(district_of(h, &mut dice)), true)).collect();
    hosts.remove(0);
    let alone = hosts.len();
    // Two more go back and forth between ground of their own and ground that both want. All of it is in
    // districts that begin with the same two nodes, so that they can move in one step.
    let nodes_at = |x: &i32| district_nodes(bounds([x * 256 + 12, 12], [10, 10]).district(), &list);
    let contested = 600 + dice.roll(60) as i32;
    let alike: Vec<i32> = (700..).filter(|x| nodes_at(x) == nodes_at(&contested)).take(4).collect();
    for (h, own) in (5..).zip(alike.chunks(2)) {
        let boxes = own.iter().chain([&contested]).map(|x| boxes_in(*x).remove(0)).collect();
        hosts.push(new_host(h, pool.len(), list.clone(), boxes, false));
    }
    let mut all = Schedule::new(dice, nodes, hosts);
    all.quiet = true;
    for h in 0..all.hosts.len() {
        all.claim(h);
    }
    all.run(T + QUIET_MS);

    let mut moved = 0;
    for _ in 0..3 {
        let without = list.len() > 2 && all.dice.one_in(2);
        let before = list.clone();
        let others: Vec<NodeId> = pool.iter().copied().filter(|node| !list.contains(node)).collect();
        match without {
            true => _ = list.remove(all.dice.roll(list.len() as u64)),
            false => list.push(others[all.dice.roll(others.len() as u64)]),
        }
        // One that was taken off the last time is switched off by now, and a new one runs before it is
        // on the list.
        for (n, node) in pool.iter().enumerate() {
            match before.contains(node) || list.contains(node) {
                true => all.nodes[n].up = true,
                false if all.nodes[n].up => all.down(n),
                false => {}
            }
        }
        all.publish(&list);
        // Those that move do so just before they take the list, so that it comes while the move settles.
        for (at_ms, taker, _) in &all.takes {
            if let Taker::Host(h) = taker
                && *h >= alone
            {
                all.hosts[*h].again_at_ms = Some(at_ms.saturating_sub(all.dice.roll(400) as u64));
            }
        }
        let districts = all.hosts[..alone].iter().map(|host| host.boxes[0].district());
        moved +=
            districts.filter(|district| district_nodes(*district, &before) != district_nodes(*district, &list)).count();
        // Until everybody has it, the node that is new to a district may not have the block yet, and the one
        // that is not of the district any more is not asked for it again. So a block that loses either of the two
        // that hold it is at one node for that long, and so is a changed box. It is not also lost there.
        let taken = all.now + TAKEN_MS + CLAIM_NOT_OWNER_RETRY_MS;
        let breaks = all.dice.one_in(2);
        let mut broken = BTreeSet::new();
        let next = all.now + 10 * 60_000 + all.dice.roll(4 * 60_000) as u64;
        while all.now < next {
            // One thing at a time: what it costs is made good before the next.
            let after_ms = 15_000 + all.dice.roll(45_000) as u64;
            all.run((all.now + after_ms).min(next));
            let (h, n) = (all.dice.roll(all.hosts.len() as u64), all.dice.roll(all.nodes.len() as u64));
            let settled = all.now > taken;
            match all.dice.roll(6) {
                0 | 1 if settled || (breaks && broken.insert(h)) => all.cut(h, n),
                0..=2 if settled || !breaks => all.claim(h),
                3 => all.hosts[h].asleep_until_ms = all.now + all.dice.roll(14_000) as u64,
                4 if settled || !breaks => {
                    all.hosts[h].client.release(all.now);
                    all.hosts[h].told_live = None;
                    all.pump(h);
                    all.claim(h);
                }
                _ => {}
            }
            for (h, host) in all.hosts[..alone].iter().enumerate() {
                assert_eq!(host.suspended, 0, "seed {seed}: host {h} had its block nowhere for a moment");
            }
        }
    }
    all.run(all.now + QUIET_MS + LEFT_MS);
    let [_, live, _, _] = all.judge(seed);
    assert_eq!(live, alone);
    [moved]
}

#[test]
fn while_the_list_changes_one_node_at_a_time_every_block_stays_live_and_no_claim_is_left_behind() {
    let [moved] = of_all_seeds(400, run_changing_lists);
    assert!(moved > fewer(1_000), "{moved}");
}

/// What two hosts and two nodes have under way: what each host has asked and what it is told, by host
/// and node.
#[derive(Default)]
struct UnderWay {
    asked: BTreeMap<(usize, usize), VecDeque<ClientToNode>>,
    told: BTreeMap<(usize, usize), VecDeque<NodeToClient>>,
}

#[test]
fn of_two_newcomers_that_want_the_same_ground_one_gets_it_in_whatever_order_everything_arrives() {
    // Every order in which what is under way can arrive, one after the other: `choices` says which of
    // what could arrive next did, and with how many to choose from.
    let mut choices: Vec<(usize, usize)> = Vec::new();
    let (mut orders, mut winners) = (0, [0; 2]);
    let ground = bounds_owned_by(N0, 0);
    loop {
        let mut hosts = [client(1), client(2)];
        let mut holders: [Option<usize>; 2] = [None, None];
        let mut way = UnderWay::default();
        for client in &mut hosts {
            client.set_world(World::plain(world()));
            sign_in(client, N0, T);
            sign_in(client, N1, T);
            drain(client);
            client.claim(ground, 16, T);
        }
        let (mut told_live, mut refused) = ([false; 2], [false; 2]);
        let mut step = 0;
        loop {
            for (h, client) in hosts.iter_mut().enumerate() {
                for output in drain(client) {
                    match output {
                        ClientOutput::SendNode { node, message } => {
                            way.asked.entry((h, usize::from(node.0))).or_default().push_back(message);
                        }
                        ClientOutput::Event(ClientEvent::BlockLive { .. }) => told_live[h] = true,
                        ClientOutput::Event(ClientEvent::BlockRefused { .. }) => refused[h] = true,
                        _ => {}
                    }
                }
            }
            let asked = way.asked.iter().filter(|(_, queue)| !queue.is_empty()).map(|(at, _)| (*at, true));
            let told = way.told.iter().filter(|(_, queue)| !queue.is_empty()).map(|(at, _)| (*at, false));
            let ready: Vec<((usize, usize), bool)> = asked.chain(told).collect();
            if ready.is_empty() {
                break;
            }
            if step == choices.len() {
                choices.push((0, ready.len()));
            }
            let ((h, n), to_node) = ready[choices[step].0];
            step += 1;
            if !to_node {
                let message = way.told.get_mut(&(h, n)).and_then(VecDeque::pop_front).expect("it is ready");
                hosts[h].node_received(NodeSlot(n as u16), message, T);
                continue;
            }
            let message = way.asked.get_mut(&(h, n)).and_then(VecDeque::pop_front).expect("it is ready");
            let answer = match message {
                ClientToNode::Claim { bounds, .. } if holders[n].is_none_or(|holder| holder == h) => {
                    holders[n] = Some(h);
                    NodeToClient::Claimed { bounds }
                }
                ClientToNode::Claim { bounds, .. } => {
                    NodeToClient::ClaimRefused { bounds, reason: ClaimRefusal::Taken }
                }
                ClientToNode::Release => {
                    holders[n] = holders[n].filter(|holder| *holder != h);
                    continue;
                }
                message => panic!("nothing asks for {message:?}"),
            };
            way.told.entry((h, n)).or_default().push_back(answer);
        }
        orders += 1;
        let winner = holders[0].expect("somebody has it");
        winners[winner] += 1;
        assert_eq!(holders[1], Some(winner), "{choices:?}");
        for (h, client) in hosts.iter().enumerate() {
            let won = h == winner;
            assert_eq!((told_live[h], refused[h]), (won, !won), "{choices:?}");
            assert_eq!(client.hosting(), won.then(|| hosting(ground, true)).flatten(), "{choices:?}");
        }
        // The next order: the last choice that can be another one is.
        while choices.last().is_some_and(|(chosen, of)| chosen + 1 == *of) {
            choices.pop();
        }
        let Some(last) = choices.last_mut() else { break };
        last.0 += 1;
    }
    assert!(orders >= 20 && winners[0] > 0 && winners[0] == winners[1], "{orders} orders, {winners:?}");
}
