//! Who may know where whom is, however far apart they are ([`mv_proto::NodeToClient::Friends`]).
//!
//! Interest finds the people near each other, and this those who know each other. Two members find each other
//! when each is on the other's list and both have a place. Otherwise neither learns anything, so whoever lists a
//! thousand strangers to see where they are gets a thousand silences. A member's identity is what its certificate
//! proved, so nobody is found as somebody else.
//!
//! Lists and places are taken up together, at most every [`FRIENDS_EVERY_MS`], whatever arrives in between. So a
//! peer that sends lists all the time costs the node one of them in that time. The work follows what changed: a
//! member that moved to another cell or has another list costs one look at each identity it lists.

use std::collections::{BTreeMap, BTreeSet};
use std::mem;

use mv_identity::IdentityId;
use mv_proto::{Cell, Friend, MAX_FOLLOWING, NodeToClient, PeerKey};

use crate::{ConnId, Node, SessionId};

/// The least time between two looks at who finds whom, in milliseconds.
const FRIENDS_EVERY_MS: u64 = 1_000;

/// The most entries (found plus gone) in one message. A [`Friend`] encodes to 74 bytes at most.
pub(crate) const MAX_ENTRIES: usize = 800;

/// One member.
struct Member {
    peer: PeerKey,
    identity: IdentityId,
    /// Whom it lists.
    list: BTreeSet<IdentityId>,
    cell: Option<Cell>,
    /// The members it has been told of, each with the cell it was told. Two members are told of each other or
    /// neither is, so whoever is in here has this member in theirs.
    told: BTreeMap<SessionId, Cell>,
}

/// What a member is to be told.
#[derive(Default)]
struct Change {
    found: Vec<Friend>,
    gone: Vec<PeerKey>,
}

/// Everybody's lists and places. Only sessions that know of friends are members.
#[derive(Default)]
pub(crate) struct Friends {
    members: BTreeMap<SessionId, Member>,
    /// The members each identity is.
    people: BTreeMap<IdentityId, BTreeSet<SessionId>>,
    /// Lists that have arrived and are not taken up yet, the last of each member.
    lists: BTreeMap<SessionId, Vec<IdentityId>>,
    /// Members that are in another cell since the last look.
    moved: BTreeSet<SessionId>,
    /// Who has left since the last look, for each member that had been told of them.
    left: BTreeMap<SessionId, Vec<PeerKey>>,
    /// The earliest time of the next look.
    next_ms: u64,
}

impl Friends {
    /// When [`Node::tell_friends`] has something to do.
    pub(crate) fn due_ms(&self) -> Option<u64> {
        let idle = self.lists.is_empty() && self.moved.is_empty() && self.left.is_empty();
        (!idle).then_some(self.next_ms)
    }

    pub(crate) fn join(&mut self, id: SessionId, peer: PeerKey, identity: IdentityId) {
        let member = Member { peer, identity, list: BTreeSet::new(), cell: None, told: BTreeMap::new() };
        self.members.insert(id, member);
        self.people.entry(identity).or_default().insert(id);
    }

    pub(crate) fn place(&mut self, id: SessionId, cell: Cell) {
        if let Some(member) = self.members.get_mut(&id)
            && member.cell.replace(cell) != Some(cell)
            && !member.list.is_empty()
        {
            self.moved.insert(id);
        }
    }

    pub(crate) fn leave(&mut self, id: SessionId) {
        let Some(member) = self.members.remove(&id) else { return };
        self.lists.remove(&id);
        self.moved.remove(&id);
        self.left.remove(&id);
        for other in member.told.keys() {
            if let Some(entry) = self.members.get_mut(other) {
                entry.told.remove(&id);
                self.left.entry(*other).or_default().push(member.peer);
            }
        }
        if let Some(ids) = self.people.get_mut(&member.identity) {
            ids.remove(&id);
            if ids.is_empty() {
                self.people.remove(&member.identity);
            }
        }
    }

    /// Takes everything up and says what each member has to be told, for those that have to be told anything.
    fn look(&mut self) -> BTreeMap<SessionId, Change> {
        let mut changes: BTreeMap<SessionId, Change> = BTreeMap::new();
        for (id, gone) in mem::take(&mut self.left) {
            changes.entry(id).or_default().gone = gone;
        }
        let mut changed = mem::take(&mut self.moved);
        for (id, list) in mem::take(&mut self.lists) {
            if let Some(member) = self.members.get_mut(&id) {
                member.list = list.into_iter().collect();
                changed.insert(id);
            }
        }
        for id in changed {
            let Some(member) = self.members.get(&id) else { continue };
            // Whom it may have to be told of: those it lists, and those it was told of when it listed them.
            let mut others: BTreeSet<SessionId> = member.told.keys().copied().collect();
            others.extend(member.list.iter().filter_map(|identity| self.people.get(identity)).flatten());
            others.remove(&id);
            for other in others {
                let (a, b) = (&self.members[&id], &self.members[&other]);
                let mutual = a.list.contains(&b.identity) && b.list.contains(&a.identity);
                let cells = a.cell.zip(b.cell).filter(|_| mutual);
                self.tell(id, other, cells.map(|(_, cell)| cell), &mut changes);
                self.tell(other, id, cells.map(|(cell, _)| cell), &mut changes);
            }
        }
        changes
    }

    /// Brings what `id` is told of `other` up to date: that it is in `cell`, or nothing.
    fn tell(&mut self, id: SessionId, other: SessionId, cell: Option<Cell>, changes: &mut BTreeMap<SessionId, Change>) {
        let (peer, identity) = (self.members[&other].peer, self.members[&other].identity);
        let Some(member) = self.members.get_mut(&id) else { return };
        let before = match cell {
            Some(cell) => member.told.insert(other, cell),
            None => member.told.remove(&other),
        };
        match cell {
            _ if before == cell => {}
            Some(cell) => changes.entry(id).or_default().found.push(Friend { peer, identity, cell }),
            None => changes.entry(id).or_default().gone.push(peer),
        }
    }
}

impl Node {
    /// Handles [`mv_proto::ClientToNode::Following`] from a signed-in peer.
    pub(crate) fn follow(&mut self, conn: ConnId, peer: PeerKey, people: Vec<IdentityId>, now: u64) {
        let Some(session) = self.sessions.get(&peer) else { return };
        if people.len() > MAX_FOLLOWING {
            return self.protocol_violation(conn, now);
        }
        self.friends.lists.insert(session.id, people);
    }

    /// Tells everybody where their friends are, as far as that has changed, if it is time to.
    pub(crate) fn tell_friends(&mut self, now: u64) {
        if self.friends.due_ms().is_none_or(|due_ms| due_ms > now) {
            return;
        }
        self.friends.next_ms = now.saturating_add(FRIENDS_EVERY_MS);
        for (id, Change { found, gone }) in self.friends.look() {
            let Some(conn) = self.members.get(&id).and_then(|peer| self.sessions.get(peer)).map(|s| s.conn) else {
                continue;
            };
            if found.len() + gone.len() <= MAX_ENTRIES {
                self.send(conn, NodeToClient::Friends { found, gone });
                continue;
            }
            for gone in gone.chunks(MAX_ENTRIES) {
                self.send(conn, NodeToClient::Friends { found: Vec::new(), gone: gone.to_vec() });
            }
            for found in found.chunks(MAX_ENTRIES) {
                self.send(conn, NodeToClient::Friends { found: found.to_vec(), gone: Vec::new() });
            }
        }
    }
}
