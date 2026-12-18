//! Who holds which block.

use std::collections::{BTreeMap, BTreeSet};

use mv_identity::IdentityId;
use mv_proto::{Block, BlockBounds, Cell, District, PeerKey};

/// Every claim the node holds, found by host, by district, by cell and by the identity that owns it.
///
/// This only keeps the books. The rules of [`mv_proto::ClientToNode::Claim`] are applied by the
/// node, which asks the questions here in the order the protocol gives.
#[derive(Default)]
pub(crate) struct Claims {
    /// Every claim, by the peer that holds it. Each holds one at most.
    by_host: BTreeMap<PeerKey, Block>,
    /// The hosts with a claim in each district that has any. A claim is wholly inside one (see
    /// [`BlockBounds`]), so a district's entry is all there is to check a new claim in it against.
    by_district: BTreeMap<District, BTreeSet<PeerKey>>,
    /// The hosts whose claim reaches into each cell that any does. A large one is in several.
    by_cell: BTreeMap<Cell, BTreeSet<PeerKey>>,
    /// The host holding each identity's claim.
    by_owner: BTreeMap<IdentityId, PeerKey>,
}

impl Claims {
    /// How many claims are held.
    pub(crate) fn len(&self) -> usize {
        self.by_host.len()
    }

    /// The claim `host` holds.
    pub(crate) fn get(&self, host: &PeerKey) -> Option<&Block> {
        self.by_host.get(host)
    }

    /// The peer that holds `owner`'s claim.
    pub(crate) fn host_for(&self, owner: &IdentityId) -> Option<PeerKey> {
        self.by_owner.get(owner).copied()
    }

    /// Whether `bounds` leave `gap` metres clear of every claim held by a peer other than `host`, along x
    /// or along z ([`BlockBounds::clear_by`]). Only the claims of the same district count: two blocks in
    /// different districts are always clear of each other ([`mv_proto::World::clear`]), so `gap` is that
    /// district's. `bounds` must have passed [`mv_proto::World::check`].
    pub(crate) fn is_clear(&self, host: &PeerKey, bounds: &BlockBounds, gap: u16) -> bool {
        let there = self.by_district.get(&bounds.district()).into_iter().flatten();
        let gap = i64::from(gap);
        there.map(|host| &self.by_host[host]).all(|other| other.host == *host || bounds.clear_by(&other.bounds, gap))
    }

    /// The claims that reach into `cell`, by host.
    pub(crate) fn in_cell(&self, cell: Cell) -> impl Iterator<Item = &Block> {
        self.by_cell.get(&cell).into_iter().flatten().map(|host| &self.by_host[host])
    }

    /// Records a claim, in place of the one its host held if it held one, and returns that one.
    pub(crate) fn insert(&mut self, block: Block) -> Option<Block> {
        let previous = self.remove(&block.host);
        self.by_district.entry(block.bounds.district()).or_default().insert(block.host);
        for cell in cells(&block.bounds) {
            self.by_cell.entry(cell).or_default().insert(block.host);
        }
        self.by_owner.insert(block.owner, block.host);
        self.by_host.insert(block.host, block);
        previous
    }

    /// Drops the claim `host` holds, and returns it.
    pub(crate) fn remove(&mut self, host: &PeerKey) -> Option<Block> {
        let block = self.by_host.remove(host)?;
        take_out(&mut self.by_district, block.bounds.district(), host);
        for cell in cells(&block.bounds) {
            take_out(&mut self.by_cell, cell, host);
        }
        self.by_owner.remove(&block.owner);
        Some(block)
    }
}

/// Every cell the box reaches into.
fn cells(bounds: &BlockBounds) -> impl Iterator<Item = Cell> + use<> {
    let (first, last) = bounds.cells();
    (first.x..=last.x).flat_map(move |x| (first.z..=last.z).map(move |z| Cell { x, z }))
}

/// Takes the host off the list of one place, and the list away once it is empty.
fn take_out<K: Ord>(lists: &mut BTreeMap<K, BTreeSet<PeerKey>>, place: K, host: &PeerKey) {
    if let Some(hosts) = lists.get_mut(&place) {
        hosts.remove(host);
        if hosts.is_empty() {
            lists.remove(&place);
        }
    }
}
