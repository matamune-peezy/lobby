//! Whom the person follows ([`ClientToNode::Following`]) and where those are who follow them back
//! ([`NodeToClient::Friends`](mv_proto::NodeToClient::Friends)).
//!
//! Every node is given the list, and forgets it with the session. A friend is there while any node says so, and
//! where several do the first slot's word counts. No node is trusted further than it has to be: whoever is not on
//! the list as it is now is dropped, so somebody who is followed no longer is gone at once.

use std::collections::BTreeMap;

use mv_proto::mv_identity::IdentityId;
use mv_proto::{ClientToNode, Friend, MAX_FOLLOWING, PeerKey};

use crate::{Client, ClientEvent, ClientOutput, NodeSlot};

/// The most friends the client keeps of what one node says.
const MAX_FRIENDS: usize = 2 * MAX_FOLLOWING;

/// What the client keeps of friends.
#[derive(Default)]
pub(crate) struct State {
    /// In ascending order, each once.
    following: Vec<IdentityId>,
    /// Where the application was last told each friend is.
    told: BTreeMap<PeerKey, Friend>,
}

impl State {
    /// The friends the application knows of.
    pub(crate) fn peers(&self) -> impl Iterator<Item = PeerKey> {
        self.told.keys().copied()
    }
}

impl Client {
    /// Whom the person looks for and may be found by from now on. More than [`MAX_FOLLOWING`] are cut off.
    pub fn set_following(&mut self, mut people: Vec<IdentityId>, now_ms: u64) {
        self.ran(now_ms);
        let own = self.id();
        people.retain(|identity| *identity != own);
        people.truncate(MAX_FOLLOWING);
        people.sort_unstable();
        people.dedup();
        if self.friends.following == people {
            return;
        }
        self.friends.following = people;
        let slots: Vec<NodeSlot> = self.nodes.keys().copied().collect();
        slots.into_iter().for_each(|slot| self.tell_following(slot));
        let peers: Vec<PeerKey> = self.friends.peers().collect();
        let listed: Vec<PeerKey> = self.nodes.values().flat_map(|node| node.friends.keys().copied()).collect();
        peers.into_iter().chain(listed).for_each(|peer| self.reconcile_friend(peer));
    }

    /// Gives a node the list, if it can take one.
    pub(crate) fn tell_following(&mut self, slot: NodeSlot) {
        let Some(node) = self.nodes.get(&slot) else { return };
        if node.is_ready() {
            let people = self.friends.following.clone();
            self.outputs.push_back(ClientOutput::SendNode { node: slot, message: ClientToNode::Following { people } });
        }
    }

    /// A node welcomed the client. It takes everybody to follow nobody until it is told otherwise.
    pub(crate) fn begin_following(&mut self, slot: NodeSlot) {
        if !self.friends.following.is_empty() {
            self.tell_following(slot);
        }
    }

    /// Takes a [`NodeToClient::Friends`](mv_proto::NodeToClient::Friends).
    pub(crate) fn apply_friends(&mut self, slot: NodeSlot, found: Vec<Friend>, gone: Vec<PeerKey>) {
        let Some(node) = self.nodes.get_mut(&slot) else { return };
        for peer in &gone {
            node.friends.remove(peer);
        }
        for friend in &found {
            if node.friends.len() < MAX_FRIENDS || node.friends.contains_key(&friend.peer) {
                node.friends.insert(friend.peer, *friend);
            }
        }
        let peers = gone.into_iter().chain(found.into_iter().map(|friend| friend.peer));
        peers.for_each(|peer| self.reconcile_friend(peer));
    }

    /// Brings what the application knows of one friend in line with what the nodes say now.
    pub(crate) fn reconcile_friend(&mut self, peer: PeerKey) {
        let wanted = |friend: &&Friend| self.friends.following.binary_search(&friend.identity).is_ok();
        let now = self.nodes.values().filter_map(|node| node.friends.get(&peer)).find(wanted).copied();
        let before = match now {
            Some(friend) => self.friends.told.insert(peer, friend),
            None => self.friends.told.remove(&peer),
        };
        match now {
            _ if before == now => {}
            Some(friend) => self.outputs.push_back(ClientOutput::Event(ClientEvent::FriendSeen { friend })),
            None => self.outputs.push_back(ClientOutput::Event(ClientEvent::FriendGone { peer })),
        }
    }
}
