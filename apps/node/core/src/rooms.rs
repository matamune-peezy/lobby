//! Which rooms the peers are in ([`mv_proto::Rooms`]), and how many people are inside each block.
//!
//! Who meets whom is interest's to work out from the rooms. What is here is what else comes of them: a
//! block's count, which those on the street are told in place of seeing anybody inside.
//!
//! A count is told at most every [`COUNTS_EVERY_MS`], to the peers that were told of the block. Nothing is
//! counted but at such a moment, and only for the blocks where somebody came or went, so a door that is gone through all
//! the time costs no more than one look at the visitors of its block in that time.

use std::collections::{BTreeMap, BTreeSet};

use mv_interest::Rooms;
use mv_proto::{BlockCount, NodeToClient, PeerKey};

use crate::{ConnId, Node};

/// The least time between two messages that tell of counts, in milliseconds.
const COUNTS_EVERY_MS: u64 = 1_000;

/// What peers have been told of how many people are inside blocks.
#[derive(Default)]
pub(crate) struct Counts {
    /// The last count told of each block with anybody inside.
    told: BTreeMap<PeerKey, u16>,
    /// The hosts of the blocks somebody came into or left since.
    changed: BTreeSet<PeerKey>,
    /// When those are told, if there are any, and the earliest time at which the next may be.
    next_ms: u64,
}

impl Counts {
    /// When [`Node::tell_counts`] has something to do.
    pub(crate) fn due_ms(&self) -> Option<u64> {
        (!self.changed.is_empty()).then_some(self.next_ms)
    }

    /// The counts of these blocks, as last told, for a peer that is told of the blocks for the first time.
    /// One that is empty is left out.
    pub(crate) fn told_of(&self, hosts: impl Iterator<Item = PeerKey>) -> Vec<BlockCount> {
        hosts.filter_map(|host| self.told.get(&host).map(|people| BlockCount { host, people: *people })).collect()
    }
}

impl Node {
    /// Handles [`mv_proto::ClientToNode::Rooms`] from a signed-in peer. Interest takes it at the next flush, with
    /// the peer's position, so whoever changes rooms all the time costs no more than whoever moves.
    pub(crate) fn enter(&mut self, peer: PeerKey, rooms: mv_proto::Rooms, now: u64) {
        let Some(session) = self.sessions.get_mut(&peer) else { return };
        // Interest has no use for the whole key. Two blocks that share eight bytes would have one room.
        let name = |host: PeerKey| u64::from_le_bytes(host.0.0[..8].try_into().expect("a key has 32 bytes"));
        let said = Rooms::In { street: rooms.street, block: rooms.block.map(name) };
        if std::mem::replace(&mut session.rooms, said) != said
            && let Some(place) = session.place.as_mut()
        {
            if !std::mem::replace(&mut place.pending, true) {
                self.moved.push(peer);
            }
            self.schedule_flush(now);
        }
        let Some(session) = self.sessions.get_mut(&peer) else { return };
        let inside = rooms.block.filter(|_| !rooms.street);
        let before = std::mem::replace(&mut session.inside, inside);
        if before != inside {
            for host in before.into_iter().chain(inside) {
                if self.visitors.get(&host).is_some_and(|visitors| visitors.contains(&peer)) {
                    self.count_again(host, now);
                }
            }
        }
    }

    /// Somebody may have come into the block of `host` or left it.
    pub(crate) fn count_again(&mut self, host: PeerKey, now: u64) {
        if self.counts.changed.is_empty() {
            self.counts.next_ms = self.counts.next_ms.max(now.saturating_add(u64::from(self.config.flush_interval_ms)));
        }
        self.counts.changed.insert(host);
    }

    /// A visit to the block of `host` ended. If nobody was told of people inside there is nothing to take back,
    /// and whoever came in since was noted as they did.
    pub(crate) fn somebody_left(&mut self, host: PeerKey, now: u64) {
        if self.counts.told.contains_key(&host) {
            self.count_again(host, now);
        }
    }

    /// Tells those who were told of a block how many people are inside it, where that has changed, if it is
    /// time to. See [`NodeToClient::Inside`].
    pub(crate) fn tell_counts(&mut self, now: u64) {
        if self.counts.due_ms().is_none_or(|due_ms| due_ms > now) {
            return;
        }
        self.counts.next_ms = now.saturating_add(COUNTS_EVERY_MS);
        let mut messages: BTreeMap<ConnId, Vec<BlockCount>> = BTreeMap::new();
        for host in std::mem::take(&mut self.counts.changed) {
            let visitors = self.visitors.get(&host).into_iter().flatten();
            let people = visitors.filter(|visitor| self.sessions[*visitor].inside == Some(host)).count() as u16;
            let told = match people {
                0 => self.counts.told.remove(&host),
                _ => self.counts.told.insert(host, people),
            };
            if told.unwrap_or(0) == people {
                continue;
            }
            let Some(block) = self.claims.get(&host) else { continue };
            for watcher in
                self.cells_in_view(block.bounds.cells()).filter_map(|cell| self.watchers.get(&cell)).flatten()
            {
                let session = &self.sessions[watcher];
                if session.blocks.contains_key(&host) {
                    messages.entry(session.conn).or_default().push(BlockCount { host, people });
                }
            }
        }
        for (conn, blocks) in messages {
            // As many as fit into one message: a count encodes to 36 bytes at most.
            for blocks in blocks.chunks(crate::MAX_PEERS_ENTRIES) {
                self.send(conn, NodeToClient::Inside { blocks: blocks.to_vec() });
            }
        }
    }
}
