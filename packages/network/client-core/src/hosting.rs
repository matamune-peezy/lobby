//! The claim of the client's own block, which it keeps at the two nodes that arbitrate the district. The
//! rules are on [`ClientToNode::Claim`], and how they look from outside is in the crate docs under
//! *Hosting*.
//!
//! What each of the two nodes holds and has been asked is kept with the connection to it
//! ([`super::Node`]), so it goes when the session does, as it does at the node. What is kept here is
//! what the application wants and which of two phases that is in. Everything else is worked out from
//! the two together by [`Client::service_claim`], which runs after whatever may have changed either
//! and whenever [`Wanted::look_at_ms`] has come.
//!
//! * **Settling.** The claim is not live, or not with this box. The nodes are gone through in one
//!   order, the district's second before its first, and the first that has yet to answer holds up the
//!   rest. Everybody goes in that order, so of two peers that want the same ground the one the
//!   second node hears first gets it at both. Once nobody holds it up any more and one of the two
//!   holds the claim, it is live.
//! * **Live.** It stays so while any node holds the block. Either of the two that does not is asked
//!   again.
//!
//! The world's list of nodes may change under a claim, and with it the two nodes
//! ([`Client::retarget_claim`]). The phase stays what it is. A node that is one of the two no longer and
//! holds the block is **astray**: it is asked nothing more, and goes on holding the block for a while.

use super::*;

/// How long a node the client is not signed in to holds up a claim that is to be made there, in
/// milliseconds. It counts from when the claim was made, or from when the client was signed in to any
/// node again after it had been signed in to none.
pub const CLAIM_AWAY_MS: u64 = 10_000;
/// How long a node that has been asked and does not answer holds up a claim, in milliseconds.
pub const CLAIM_UNANSWERED_MS: u64 = 5_000;
/// How long after a node refused a claim that is live at the other it is asked again, in
/// milliseconds.
pub const CLAIM_RETRY_MS: u64 = 5_000;
/// How long after a node said that the district is not its own ([`ClaimRefusal::NotOwner`]) it is asked again,
/// in milliseconds. Its list of nodes is then not the client's, and it may take the client's later.
pub const CLAIM_NOT_OWNER_RETRY_MS: u64 = 30_000;
/// For how long the first node of the district must have refused a live claim, because the ground or the
/// identity's place is taken there, for the client to give the block up, in milliseconds.
pub const CLAIM_CONTESTED_MS: u64 = 30_000;

/// A box and a visitor cap: what a [`ClientToNode::Claim`] carries.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Claim {
    pub(super) bounds: BlockBounds,
    pub(super) max_visitors: u16,
}

/// The block the application wants to host.
#[derive(Clone, Copy)]
pub(super) struct Wanted {
    claim: Claim,
    /// The two nodes that arbitrate its district, by the world's list as it is.
    pub(super) nodes: DistrictNodes,
    phase: Phase,
    /// The block as it was, while a change to it settles: the last claim that was live, and is
    /// wanted again if the change is refused. A node still holds that or the change.
    before: Option<Claim>,
    /// The last claim the application was told is live ([`ClientEvent::BlockLive`]), unless it was told
    /// since that the block is suspended.
    told: Option<Claim>,
    /// The application has asked for the claim that is live and was never told that it is, so it is to
    /// hear of it as soon as a node holds it.
    owed: bool,
    /// When something is due that only the passing of time brings about, as
    /// [`Client::service_claim`] last found it.
    pub(super) look_at_ms: Option<u64>,
}

#[derive(Clone, Copy)]
enum Phase {
    Settling {
        /// Since when a node the client is not signed in to counts as away. `None` while the client
        /// is signed in to none: nothing tells a node that is down from a network that is then.
        since_ms: Option<u64>,
    },
    Live,
}

/// A claim that was sent to a node and has not been answered.
#[derive(Clone, Copy)]
pub(super) struct Asked {
    claim: Claim,
    at_ms: u64,
    /// A [`ClientToNode::Release`] was sent after it, so the node will have dropped it again by
    /// the time its answer arrives, if it was granted at all.
    released: bool,
}

/// What a node last said to a claim it does not hold.
#[derive(Clone, Copy)]
pub(super) struct Refused {
    at_ms: u64,
    /// It said that it does not arbitrate the district ([`ClaimRefusal::NotOwner`]).
    not_owner: bool,
    /// Since when it has said every time that somebody else is in the way.
    since_ms: u64,
}

impl Refused {
    /// See [`Client::ran`].
    fn not_later_than(&mut self, now_ms: u64) {
        self.at_ms = self.at_ms.min(now_ms);
        self.since_ms = self.since_ms.min(now_ms);
    }

    /// When the node may be asked again.
    fn again_ms(&self) -> u64 {
        self.at_ms.saturating_add(if self.not_owner { CLAIM_NOT_OWNER_RETRY_MS } else { CLAIM_RETRY_MS })
    }
}

/// Where one claim stands at one node.
enum At {
    /// The client is not signed in there.
    Away,
    /// It is what the node was last asked, at this time, and has yet to answer.
    Asked(u64),
    /// The node holds it.
    Held,
    /// The node said that it does not arbitrate the district, and may be asked again at this time.
    NotOwner(u64),
    /// None of these: the node is to be asked.
    Open,
}

impl Wanted {
    /// The nodes in the order in which they are asked.
    fn order(&self) -> impl Iterator<Item = NodeId> + use<> {
        [self.nodes.second, Some(self.nodes.first)].into_iter().flatten()
    }
}

impl Node {
    /// Gives up whatever this node holds for the client or has been asked to, and returns the
    /// visitors it had.
    fn release(&mut self, slot: NodeSlot, out: &mut VecDeque<ClientOutput>) -> BTreeSet<PeerKey> {
        if self.held.take().is_some() || self.asked.iter().any(|asked| !asked.released) {
            self.asked.iter_mut().for_each(|asked| asked.released = true);
            out.push_back(ClientOutput::SendNode { node: slot, message: ClientToNode::Release });
        }
        self.facade_due = false;
        std::mem::take(&mut self.visitors)
    }

    /// Where `claim` stands here.
    fn at(&self, claim: Claim) -> At {
        match (self.asked.back(), self.refused) {
            _ if !self.is_ready() => At::Away,
            (Some(asked), _) if asked.claim == claim && !asked.released => At::Asked(asked.at_ms),
            (None, _) if self.held == Some(claim) => At::Held,
            (_, Some(refused)) if refused.not_owner => At::NotOwner(refused.again_ms()),
            _ => At::Open,
        }
    }
}

impl Client {
    /// Host a block in this box, or change the block being hosted to it. See the crate docs
    /// under *Hosting*, and [`ClientToNode::Claim`] for the rules a node applies.
    ///
    /// Bounds that fail [`World::check`] (the rules of their district, by its area), and bounds in a
    /// district no node of the world's list arbitrates (the list is empty), are refused here with [`ClientEvent::BlockRefused`] and
    /// change nothing. Otherwise the claim is made at the two nodes that arbitrate the district, and goes
    /// with the world's list when that changes ([`Client::set_world`]). If
    /// the block being hosted is in a district that other nodes arbitrate, or the same two the other
    /// way round, it is released first, as the protocol asks: such a move is not one step, and if
    /// the new claim is refused nothing is left.
    ///
    /// A node keeps a claim for as long as the session lasts, and a session lasts only while the
    /// client announces (see [`ClientToNode::Announce`]). The client announces nothing until
    /// [`Client::set_pose`] has been called, so the session, and the claim with it, only stays
    /// alive once it has: a host needs a pose, wherever its avatar is.
    pub fn claim(&mut self, bounds: BlockBounds, max_visitors: u16, now_ms: u64) {
        self.ran(now_ms);
        let refuse = |reason| ClientOutput::Event(ClientEvent::BlockRefused { bounds, reason });
        let Ok(district) = self.world.check(&bounds) else {
            return self.outputs.push_back(refuse(ClaimRefusal::OutOfBounds));
        };
        let Some(nodes) = self.world.district_nodes(district) else {
            return self.outputs.push_back(refuse(ClaimRefusal::NotOwner));
        };
        let claim = Claim { bounds, max_visitors };
        if self.wanted.is_some_and(|wanted| wanted.nodes != nodes) {
            self.release(now_ms);
        }
        if let Some(wanted) = self.wanted.as_mut().filter(|wanted| wanted.claim == claim) {
            wanted.owed = matches!(wanted.phase, Phase::Live) && wanted.told != Some(claim);
            return self.service_claim(now_ms);
        }
        let before = match self.wanted {
            Some(Wanted { claim, phase: Phase::Live, .. }) => Some(claim),
            Some(wanted) => wanted.before,
            None => None,
        };
        let told = self.wanted.and_then(|wanted| wanted.told);
        // What the nodes said to another claim says nothing of this one.
        self.nodes.values_mut().for_each(|node| node.refused = None);
        let phase = Phase::Settling { since_ms: None };
        self.wanted = Some(Wanted { claim, nodes, phase, before, told, owed: false, look_at_ms: None });
        self.service_claim(now_ms);
    }

    /// Stop hosting: give up the claim, or stop asking for it. Every visitor is reported as
    /// having left ([`ClientEvent::VisitorLeft`]) and nothing else. What waited to be sent to
    /// them with [`Client::send_program`] is dropped.
    pub fn release(&mut self, now_ms: u64) {
        self.ran(now_ms);
        let Some(wanted) = self.wanted.take() else { return };
        let others = self.nodes.values().map(|node| node.id).filter(|id| !wanted.nodes.includes(*id));
        let everywhere: Vec<NodeId> = wanted.order().chain(others).collect();
        let mut visitors = BTreeSet::new();
        for id in everywhere {
            visitors.append(&mut self.release_at(id));
        }
        self.visitors_left(visitors);
    }

    /// The block the application asked to host with [`Client::claim`], if that still stands.
    pub fn hosting(&self) -> Option<Hosting> {
        let wanted = self.wanted?;
        let live = matches!(wanted.phase, Phase::Live);
        let holds = |node: &Node| matches!(node.at(wanted.claim), At::Held);
        let holds_it = |id: NodeId| live && matches!(self.at(id, wanted.claim), At::Held);
        Some(Hosting {
            bounds: wanted.claim.bounds,
            max_visitors: wanted.claim.max_visitors,
            live: live && self.nodes.values().any(holds),
            first: holds_it(wanted.nodes.first),
            second: wanted.nodes.second.map(holds_it),
        })
    }

    /// The world's list of nodes has changed, and with it perhaps the two that arbitrate the district of the
    /// claim. One that is live stays so. One that settles goes on with the new two, and whichever of them
    /// the client is not signed in to has its whole time to come.
    pub(super) fn retarget_claim(&mut self) {
        let Some(wanted) = &mut self.wanted else { return };
        // With an empty list nobody knows any better than before.
        let Some(nodes) = self.world.district_nodes(wanted.claim.bounds.district()) else { return };
        if nodes == wanted.nodes {
            return;
        }
        wanted.nodes = nodes;
        if let Phase::Settling { since_ms } = &mut wanted.phase {
            *since_ms = None;
        }
        // Whatever a node refused as one of the other two, or as neither, it is asked afresh.
        self.nodes.values_mut().for_each(|node| node.refused = None);
    }

    /// Whether the node on this slot holds the client's block, and no other does.
    pub(super) fn holds_block_alone(&self, slot: NodeSlot) -> bool {
        self.nodes.iter().all(|(other, node)| node.held.is_some() == (*other == slot))
    }

    /// Every node is gone, and with them whatever they held. Nothing is reported.
    pub(super) fn unsettle_claim(&mut self) {
        if let Some(wanted) = &mut self.wanted {
            wanted.phase = Phase::Settling { since_ms: None };
            (wanted.before, wanted.told, wanted.owed) = (None, None, false);
            wanted.look_at_ms = None;
        }
    }

    /// Nothing about the claim has happened later than this: see [`Client::ran`]. What is due is worked
    /// out afresh by the next [`Client::tick`], which is due at once if anything was.
    pub(super) fn claim_not_later_than(&mut self, now_ms: u64) {
        let earlier = |at_ms: &mut u64| *at_ms = now_ms.min(*at_ms);
        for node in self.nodes.values_mut() {
            node.asked.iter_mut().for_each(|asked| earlier(&mut asked.at_ms));
            node.refused.iter_mut().for_each(|refused| refused.not_later_than(now_ms));
            node.astray_ms.iter_mut().for_each(earlier);
        }
        let Some(wanted) = &mut self.wanted else { return };
        if let Phase::Settling { since_ms } = &mut wanted.phase {
            since_ms.iter_mut().for_each(earlier);
        }
        wanted.look_at_ms.iter_mut().for_each(earlier);
    }

    /// Where `claim` stands at the node of this name.
    fn at(&self, id: NodeId, claim: Claim) -> At {
        self.nodes.values().find(|node| node.id == id).map_or(At::Away, |node| node.at(claim))
    }

    /// The node of this name, if the client is signed in to it.
    fn arbiter(&mut self, id: NodeId) -> Option<(NodeSlot, &mut Node)> {
        self.nodes.iter_mut().find(|(_, node)| node.id == id && node.is_ready()).map(|(slot, node)| (*slot, node))
    }

    /// Sends this node a [`ClientToNode::Claim`] and remembers that its answer is owed.
    fn ask_claim(&mut self, id: NodeId, claim: Claim, now_ms: u64) {
        let Some((node, state)) = self.arbiter(id) else { return };
        state.asked.push_back(Asked { claim, at_ms: now_ms, released: false });
        let message = ClientToNode::Claim { bounds: claim.bounds, max_visitors: claim.max_visitors };
        self.outputs.push_back(ClientOutput::SendNode { node, message });
    }

    /// Gives up what this node holds for the client and returns the visitors it had.
    fn release_at(&mut self, id: NodeId) -> BTreeSet<PeerKey> {
        let found = self.nodes.iter_mut().find(|(_, node)| node.id == id && node.is_ready());
        found.map(|(slot, node)| node.release(*slot, &mut self.outputs)).unwrap_or_default()
    }

    /// Does what is due about the claim, and works out when to look again. See the module docs.
    pub(super) fn service_claim(&mut self, now_ms: u64) {
        let Some(mut wanted) = self.wanted else { return };
        for node in self.nodes.values_mut() {
            let astray = node.held.is_some() && !wanted.nodes.includes(node.id);
            node.astray_ms = astray.then(|| node.astray_ms.unwrap_or(now_ms));
        }
        let sooner = |look_at_ms: Option<u64>, at_ms: u64| Some(look_at_ms.map_or(at_ms, |sooner| sooner.min(at_ms)));
        loop {
            wanted.look_at_ms = None;
            let was_live = matches!(wanted.phase, Phase::Live) || wanted.before.is_some();
            if matches!(wanted.phase, Phase::Live) {
                self.release_stale(&wanted);
            }
            if was_live && self.nodes.values().all(|node| node.held.is_none()) {
                if wanted.told.take().is_some() {
                    self.outputs.push_back(ClientOutput::Event(ClientEvent::BlockSuspended));
                }
                (wanted.phase, wanted.before, wanted.owed) = (Phase::Settling { since_ms: None }, None, false);
            }
            match &mut wanted.phase {
                Phase::Live => {
                    for id in wanted.order() {
                        if !matches!(self.at(id, wanted.claim), At::Open | At::NotOwner(_)) {
                            continue;
                        }
                        let refused = self.arbiter(id).and_then(|(_, node)| node.refused);
                        match refused.map(|refused| refused.again_ms()) {
                            Some(at_ms) if now_ms < at_ms => wanted.look_at_ms = sooner(wanted.look_at_ms, at_ms),
                            _ => self.ask_claim(id, wanted.claim, now_ms),
                        }
                    }
                    // Those that have the list from before the change go by a node that is astray.
                    if wanted.order().any(|id| matches!(self.at(id, wanted.claim), At::Held)) {
                        let astray =
                            self.nodes.values().filter_map(|node| Some((node.id, node.held.and(node.astray_ms)?)));
                        for (id, since_ms) in astray.collect::<Vec<_>>() {
                            let until_ms = since_ms.saturating_add(WORLD_GRACE_MS);
                            if now_ms < until_ms {
                                wanted.look_at_ms = sooner(wanted.look_at_ms, until_ms);
                                continue;
                            }
                            let visitors = self.release_at(id);
                            self.visitors_left(visitors);
                        }
                    }
                    if wanted.owed && self.nodes.values().any(|node| matches!(node.at(wanted.claim), At::Held)) {
                        (wanted.told, wanted.owed) = (Some(wanted.claim), false);
                        let bounds = wanted.claim.bounds;
                        self.outputs.push_back(ClientOutput::Event(ClientEvent::BlockLive { bounds }));
                    }
                    break;
                }
                Phase::Settling { since_ms } => {
                    // Without a connection to any node the wait for those that are away begins afresh, or
                    // one that takes a moment longer to come back than the rest would be passed over.
                    *since_ms = self.nodes.values().any(Node::is_ready).then(|| since_ms.unwrap_or(now_ms));
                    let Some(away_ms) = since_ms.map(|since_ms| since_ms.saturating_add(CLAIM_AWAY_MS)) else { break };
                    let (mut held, mut held_up, mut strangers) = (false, false, 0);
                    for id in wanted.order() {
                        let until_ms = match self.at(id, wanted.claim) {
                            At::Held => {
                                held = true;
                                continue;
                            }
                            At::NotOwner(at_ms) if now_ms < at_ms => {
                                strangers += 1;
                                wanted.look_at_ms = sooner(wanted.look_at_ms, at_ms);
                                continue;
                            }
                            At::Away => away_ms,
                            At::Asked(at_ms) => at_ms.saturating_add(CLAIM_UNANSWERED_MS),
                            At::Open | At::NotOwner(_) => {
                                self.ask_claim(id, wanted.claim, now_ms);
                                now_ms.saturating_add(CLAIM_UNANSWERED_MS)
                            }
                        };
                        if now_ms < until_ms {
                            wanted.look_at_ms = sooner(wanted.look_at_ms, until_ms);
                            held_up = true;
                            break;
                        }
                    }
                    if held_up {
                        break;
                    }
                    if strangers == wanted.order().count() {
                        self.wanted = Some(wanted);
                        return self.refuse_claim(ClaimRefusal::NotOwner, now_ms);
                    }
                    if !held {
                        // Nothing to do but wait for an answer, for a node to come back, or until one that
                        // said the district is not its own may be asked again.
                        break;
                    }
                    (wanted.phase, wanted.before, wanted.told) = (Phase::Live, None, Some(wanted.claim));
                    let bounds = wanted.claim.bounds;
                    self.outputs.push_back(ClientOutput::Event(ClientEvent::BlockLive { bounds }));
                }
            }
        }
        self.wanted = Some(wanted);
    }

    /// The claim is live with one box, so a node that will not have it, or is not asked to, must not go on
    /// telling peers of another: the box is released there.
    fn release_stale(&mut self, wanted: &Wanted) {
        let stale = |node: &&Node| {
            let other = node.held.is_some_and(|claim| claim != wanted.claim);
            other && node.asked.is_empty() && (node.refused.is_some() || !wanted.nodes.includes(node.id))
        };
        for id in self.nodes.values().filter(stale).map(|node| node.id).collect::<Vec<_>>() {
            let visitors = self.release_at(id);
            self.visitors_left(visitors);
        }
    }

    /// The claim that is wanted does not stand. The block as it was is wanted again if this was a
    /// change to one that still is, and it has been live all the while; whoever has granted the
    /// change is asked for it again. Otherwise everything is given up.
    fn refuse_claim(&mut self, reason: ClaimRefusal, now_ms: u64) {
        let Some(wanted) = &mut self.wanted else { return };
        let bounds = wanted.claim.bounds;
        match wanted.before.take() {
            Some(before) => {
                (wanted.claim, wanted.phase) = (before, Phase::Live);
                // It may be in another district. The two districts had the same two nodes when the change was asked
                // for, and since then the world's list may have changed.
                self.retarget_claim();
            }
            None => self.release(now_ms),
        }
        self.outputs.push_back(ClientOutput::Event(ClientEvent::BlockRefused { bounds, reason }));
        self.service_claim(now_ms);
    }

    /// Handles a node's answer to a claim: [`NodeToClient::Claimed`], or with a `refusal`
    /// [`NodeToClient::ClaimRefused`]. Answers come in the order the claims were sent, so this
    /// one must be for the oldest claim not yet answered; if it is not, the node broke the
    /// protocol.
    ///
    /// Only the answer to the newest claim counts, and only if the application has not released
    /// it or moved elsewhere since: answers to claims it has already replaced only keep track of
    /// what the node holds.
    pub(super) fn claim_answered(
        &mut self,
        slot: NodeSlot,
        bounds: BlockBounds,
        refusal: Option<ClaimRefusal>,
        now_ms: u64,
    ) {
        let Some(node) = self.nodes.get_mut(&slot) else { return };
        let Some(asked) = node.asked.pop_front().filter(|asked| asked.claim.bounds == bounds) else {
            return self.lose_node(slot, NodeLostReason::ProtocolError, true, now_ms);
        };
        if asked.released {
            return;
        }
        if refusal.is_none() {
            // The node keeps the preview with the box, so a new box has none yet.
            if node.held.is_none_or(|held| held.bounds != bounds) {
                node.facade_due = !self.facade.is_empty();
            }
            node.held = Some(asked.claim);
            node.refused = None;
        }
        node.publish_due(slot, &self.facade, &self.exterior, &mut self.outputs);
        let newest = node.asked.is_empty();
        let Some(wanted) = self.wanted else { return };
        if !newest || asked.claim != wanted.claim {
            // Every node that could have a say holds what was asked for before the claim that is
            // wanted now: that is the block as it is until the newer claim settles.
            let stands = |id| match self.nodes.values().find(|node| node.id == id && node.is_ready()) {
                Some(node) => node.held == Some(asked.claim) || node.refused.is_some_and(|refused| refused.not_owner),
                None => true,
            };
            if let Phase::Settling { .. } = wanted.phase
                && refusal.is_none()
                && wanted.order().all(stands)
            {
                self.wanted = Some(Wanted { before: Some(asked.claim), ..wanted });
            }
            return self.service_claim(now_ms);
        }
        match refusal {
            None => {}
            // It was asked before the list changed, and has no say any more.
            Some(_) if !wanted.nodes.includes(node.id) => {}
            Some(ClaimRefusal::NotOwner) => {
                node.refused = Some(Refused { at_ms: now_ms, not_owner: true, since_ms: now_ms });
            }
            Some(reason) => {
                if let Phase::Settling { .. } = wanted.phase {
                    return self.refuse_claim(reason, now_ms);
                }
                let in_the_way = matches!(reason, ClaimRefusal::Taken | ClaimRefusal::IdentityHosting);
                let before = node.refused.filter(|refused| in_the_way && !refused.not_owner);
                let since_ms = before.map_or(now_ms, |refused| refused.since_ms);
                node.refused = Some(Refused { at_ms: now_ms, not_owner: false, since_ms });
                // The second node's refusal never ends a live claim: where the two differ, the first
                // is believed, so somebody who holds the ground at the second alone has to go.
                if node.id == wanted.nodes.first && now_ms.saturating_sub(since_ms) >= CLAIM_CONTESTED_MS {
                    return self.refuse_claim(reason, now_ms);
                }
            }
        }
        self.service_claim(now_ms);
    }
}
