//! Which rooms the client is in ([`Rooms`]) and how many people are inside the blocks nearby.
//!
//! The application says what its person sees ([`Client::set_sight`]). From that and from where the avatar is
//! the client works out the rooms, and tells each node whenever they change:
//!
//! * **On the way in** it is in the block's room as well from when the avatar is at the box of a block it visits
//!   ([`ClientConfig::host_pose_m`]), so links to those inside open while the person is still at the wall.
//! * **On the way through**, in or out, it stays in the room it left for [`ROOM_KEPT_MS`]. Whoever turns
//!   around in the door finds everybody still there, and no link is closed and opened for it.

use std::collections::BTreeMap;

use mv_proto::{BlockCount, ClientToNode, PeerKey, Rooms};

use crate::{Client, ClientEvent, ClientOutput, NodeSlot, Stage, counted};

#[cfg(doc)]
use crate::ClientConfig;
#[cfg(doc)]
use mv_proto::NodeToClient;

/// How long the client stays in a room its person has left, in milliseconds.
pub const ROOM_KEPT_MS: u64 = 3_000;

/// What the person at the client sees. See [`Client::set_sight`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Sight {
    /// The street, wherever they stand. A client begins with this.
    #[default]
    Street,
    /// The inside of the block this peer hosts.
    Inside(PeerKey),
    /// What is in one's own block, as a program that only hosts it. Such a client is never on the street. It is in
    /// the room of its block so that it stays introduced to those inside, at every node they share, also where
    /// a visit ends because the node goes off the world's list: a link through that node must not break for it.
    OwnBlock,
}

/// What the client keeps of rooms.
#[derive(Default)]
pub(crate) struct State {
    sight: Sight,
    /// What was seen before, and until when the client stays in that room.
    left: Option<(Sight, u64)>,
    /// The rooms as last worked out. `None` until then.
    rooms: Option<Rooms>,
    /// How many people the application was last told are inside each block. One that is empty is left out.
    counts: BTreeMap<PeerKey, u16>,
}

impl State {
    /// What the person sees.
    pub(crate) fn sight(&self) -> Sight {
        self.sight
    }

    /// When the room that was left last is given up.
    pub(crate) fn due_ms(&self) -> Option<u64> {
        self.left.map(|(_, until_ms)| until_ms)
    }

    /// The clock was set back.
    pub(crate) fn set_back(&mut self, back_ms: u64) {
        if let Some((_, until_ms)) = &mut self.left {
            *until_ms = until_ms.saturating_sub(back_ms);
        }
    }
}

impl Client {
    /// What the person at this client sees from now on. Only those who see the same are introduced to each
    /// other, and to the host of a block they visit. See [`Rooms`].
    pub fn set_sight(&mut self, sight: Sight, now_ms: u64) {
        self.ran(now_ms);
        let before = std::mem::replace(&mut self.rooms.sight, sight);
        // A client that is nowhere yet leaves nobody behind, and a host was never on the street.
        if sight == Sight::OwnBlock {
            self.rooms.left = None;
        } else if before != sight && !self.nodes.is_empty() {
            self.rooms.left = Some((before, now_ms.saturating_add(ROOM_KEPT_MS)));
        }
        self.service_rooms(now_ms);
        if sight != before
            && let Sight::Inside(host) = sight
        {
            self.host_about(host, now_ms);
        }
    }

    /// The rooms the client is in now.
    pub fn rooms(&self) -> Rooms {
        self.rooms.rooms.unwrap_or_else(|| self.settle_rooms())
    }

    /// How many people are inside the block of this host, as far as the nodes say.
    pub fn people_inside(&self, host: PeerKey) -> u16 {
        self.rooms.counts.get(&host).copied().unwrap_or(0)
    }

    fn settle_rooms(&self) -> Rooms {
        let State { sight, left, rooms, .. } = &self.rooms;
        let left = left.map(|(sight, _)| sight);
        let left_block = || match left {
            Some(Sight::Inside(host)) => Some(host),
            _ => None,
        };
        match *sight {
            Sight::OwnBlock => Rooms { street: false, block: Some(self.key()) },
            Sight::Inside(host) => {
                // An application whose person looks elsewhere may say late, or never, that a block is gone.
                let gone = host != self.key() && !self.blocks.contains_key(&host);
                Rooms { street: gone || left == Some(Sight::Street), block: Some(host) }
            }
            Sight::Street => {
                // Of several whose box the avatar is at, the one it was at before, or else the nearest.
                let before = rooms.and_then(|rooms| rooms.block).filter(|host| self.at_box.contains(host));
                let block = before.or_else(|| {
                    let pose = self.pose.as_ref()?;
                    let apart = |host: &PeerKey| Some(self.blocks.get(host)?.bounds.distance_to(pose.position));
                    let near = self.at_box.iter().filter_map(|host| Some((apart(host)?, *host)));
                    near.min_by(|a, b| a.0.total_cmp(&b.0)).map(|(_, host)| host)
                });
                Rooms { street: true, block: block.or_else(left_block) }
            }
        }
    }

    /// Works out the rooms again and tells them to every node that was told others.
    pub(crate) fn service_rooms(&mut self, now_ms: u64) {
        self.rooms.left = self.rooms.left.filter(|(_, until_ms)| now_ms < *until_ms);
        let rooms = self.settle_rooms();
        self.rooms.rooms = Some(rooms);
        for (slot, node) in &mut self.nodes {
            if matches!(node.stage, Stage::Ready(_)) && node.rooms != rooms {
                node.rooms = rooms;
                self.outputs.push_back(ClientOutput::SendNode { node: *slot, message: ClientToNode::Rooms(rooms) });
            }
        }
    }

    /// Takes a [`NodeToClient::Inside`]. What it says of a block the node has not listed is dropped.
    pub(crate) fn apply_counts(&mut self, slot: NodeSlot, blocks: Vec<BlockCount>) {
        for BlockCount { host, people } in blocks {
            let Some(node) = self.nodes.get_mut(&slot) else { return };
            if node.blocks.contains_key(&host) {
                node.inside.insert(host, people);
                self.reconcile_count(host);
            }
        }
    }

    /// Brings what the application knows of how many are inside a block in line with what the nodes say now:
    /// the highest count of the nodes whose listing of the block counts, since each knows the visitors it
    /// admitted. A block that is gone takes its count along, and nothing is said of it.
    pub(crate) fn reconcile_count(&mut self, host: PeerKey) {
        if !self.blocks.contains_key(&host) {
            self.rooms.counts.remove(&host);
            return;
        }
        let words = self.nodes.iter().filter_map(|(slot, node)| {
            counted(&self.nodes, &self.world, *slot, &host)?;
            node.inside.get(&host).copied()
        });
        let people = words.max().unwrap_or(0);
        let before = match people {
            0 => self.rooms.counts.remove(&host),
            _ => self.rooms.counts.insert(host, people),
        };
        if before.unwrap_or(0) != people {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::PeopleInside { host, people }));
        }
    }
}
