//! People out to the view distance: [`Crowd`]. Like the previews they are passive, and never enter the tables
//! of peers, blocks or visits.
//!
//! A node tells of them only the peer that asked it, and the client asks one node: the first of the world's
//! list that it is signed in to. Nodes that are on no list come after those that are, by their slot.
//!
//! The node that was asked stays asked for as long as its session lasts, even when one that comes before it
//! is signed in to later or the world's list changes. Its numbers for people mean nothing at another node, so
//! a change of node would have the application drop every dot and wait for the next whole crowd; one that
//! comes only when a node is lost is enough. When it is lost the next is asked, and the application is told
//! that nobody is there until that one has said otherwise.

use mv_proto::{ClientToNode, Crowd, Vec3};

use crate::{Client, ClientEvent, ClientOutput, NodeSlot};

/// One person of a [`ClientEvent::Crowd`], in the world.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CrowdDot {
    /// The asked node's number for them, the same for as long as that node is asked and their session there
    /// lasts. It names nobody anywhere else.
    pub id: u32,
    /// Where their feet are.
    pub position: Vec3,
    /// How they move, in metres a second.
    pub velocity: Vec3,
    /// The two bytes of their identity that the colours of an avatar are taken from.
    pub hue: [u8; 2],
}

/// What the client keeps of the crowd it watches.
#[derive(Default)]
pub(crate) struct State {
    /// How far to ask, in metres. 0 while the application watches no crowd.
    radius: u16,
    /// The node that is asked now, if any.
    asked: Option<NodeSlot>,
    /// Whether the application has been told of a crowd since it was last told of nobody.
    told: bool,
}

impl Client {
    /// Be told of the people on the street out to `radius_m` metres, of at most [`Crowd::RADIUS_M`], by one
    /// node, as [`ClientEvent::Crowd`]. 0 stops it: the node is told so, and nothing more it says counts. A
    /// change asks the node again; the same radius again does nothing. See the module docs for which node.
    pub fn watch_crowd(&mut self, radius_m: u16) {
        let radius = radius_m.min(Crowd::RADIUS_M);
        if radius == self.crowd.radius {
            return;
        }
        self.crowd.radius = radius;
        match self.crowd.asked {
            Some(node) if radius == 0 => {
                self.crowd.asked = None;
                self.outputs.push_back(ClientOutput::SendNode { node, message: ClientToNode::WatchCrowd(0) });
                self.clear_crowd();
            }
            Some(node) => {
                self.outputs.push_back(ClientOutput::SendNode { node, message: ClientToNode::WatchCrowd(radius) })
            }
            None => self.service_crowd(),
        }
    }

    /// Asks a node for the crowd if one should be and none is: after the asked one is lost, after a node is
    /// signed in to, and when the application begins to watch.
    pub(super) fn service_crowd(&mut self) {
        if let Some(asked) = self.crowd.asked {
            if self.nodes.get(&asked).is_some_and(|node| node.is_ready()) {
                return;
            }
            self.crowd.asked = None;
            self.clear_crowd();
        }
        if self.crowd.radius == 0 {
            return;
        }
        let rank = |id| self.world.nodes().iter().position(|listed| *listed == id).unwrap_or(usize::MAX);
        let eligible = self.nodes.iter().filter(|(_, node)| node.is_ready());
        // Of equal rank the lowest slot comes first: `min_by_key` keeps the first.
        let Some((&slot, _)) = eligible.min_by_key(|(_, node)| rank(node.id)) else { return };
        self.crowd.asked = Some(slot);
        let message = ClientToNode::WatchCrowd(self.crowd.radius);
        self.outputs.push_back(ClientOutput::SendNode { node: slot, message });
    }

    /// Tells the application that nobody is there, if it was told of anybody.
    fn clear_crowd(&mut self) {
        if std::mem::take(&mut self.crowd.told) {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::Crowd { whole: true, people: Vec::new() }));
        }
    }

    /// A crowd from the node on `slot`, signed in to in a session that has crowds. Only the asked node's
    /// counts, and of that only one that keeps the rules ([`Crowd::is_valid`]), whole.
    pub(super) fn receive_crowd(&mut self, slot: NodeSlot, crowd: Crowd) {
        if self.crowd.asked != Some(slot) || !crowd.is_valid() {
            return;
        }
        let people = crowd
            .people
            .iter()
            .map(|person| {
                let (position, velocity) = crowd.place(person);
                CrowdDot { id: person.id, position, velocity, hue: person.hue }
            })
            .collect();
        self.crowd.told = true;
        self.outputs.push_back(ClientOutput::Event(ClientEvent::Crowd { whole: crowd.whole, people }));
    }
}
