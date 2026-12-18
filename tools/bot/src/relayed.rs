//! Peer links through nodes: the encrypted relay of `mv-client-core`, driven as the engine's
//! `TransportRoutes` drives it for a transport that does not say `direct`
//! (`packages/engine/extras/transport/TransportRoutes.ts`). A bot that is not given
//! [`BotConfig::direct`](crate::BotConfig::direct) has its links here and none in `mv-rtc`: it makes
//! no connection to a peer, signals nothing that names an address and answers no signal of a peer.
//!
//! * **Opening.** The client says `OpenLink`, and the relay is begun at once, at either end: the end
//!   that sends the request asks at the first node of [`Client::relay_routes`], or at the next one
//!   after the node whose relay failed in the last minute, and the other end makes itself ready at
//!   the first, or at the node a request already waits at. It is begun once the client has said all it
//!   has to say for now ([`Relayed::start_due`]), since the client may still have to say that the
//!   relay before is closed, which must not end this one.
//! * **Open.** Key confirmation succeeded: the link is open, and what comes on the relay is what comes
//!   on a link's channels. Voice on relay control is for a page's voice, and a bot has none: it is
//!   dropped, and never reaches the decoder.
//! * **Ended.** A relay that fails or closes ends the link, which the client opens again after its
//!   wait. A relay that was open and went with its node, while another node still introduces both,
//!   leaves a note so that the next one is begun at once and at the next node of the order.

use std::collections::HashMap;

use mv_client_core::{Client, NodeSlot};
use mv_proto::{PeerKey, RelayClass};

/// How long the node of a relay that failed or ended is remembered, in milliseconds, so that the next
/// relay to that peer is begun at the next node of the order.
const RETRY_MS: u64 = 60_000;

/// One link the client holds.
struct Path {
    /// Whether this end sends the request.
    initiator: bool,
    /// The node of the attempt, from its start until it fails or the link is closed.
    attempting: Option<NodeSlot>,
    /// Key confirmation succeeded and the client was told the link is open.
    open: bool,
}

/// The relay that last ended or failed for a peer.
struct Retry {
    /// The node it went through.
    after: NodeSlot,
    /// Until when the next relay is begun at the node after it.
    until: u64,
    /// It was open and was lost with its node while another node introduces the peer.
    lost: bool,
}

/// What became of a message handed to [`Relayed::send`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Sent {
    /// It was sealed and is on its way.
    Yes,
    /// There is no open relay to the peer: nothing was sent.
    NotOpen,
    /// It could not be sealed on an open relay, which is broken: the link has ended, and the caller must
    /// tell the client.
    Ended,
}

/// The relayed links of one bot.
#[derive(Default)]
pub(crate) struct Relayed {
    paths: HashMap<PeerKey, Path>,
    retry: HashMap<PeerKey, Retry>,
    /// Peers whose relay is to be begun once the client has said all it has to say now.
    due: Vec<PeerKey>,
    /// Peers whose downloads were written to the relay, with how much the content machine was last told is
    /// queued for each: the relay has no report of its queue running low, so it is looked at after each round.
    backlogs: HashMap<PeerKey, usize>,
}

impl Relayed {
    /// The client said `OpenLink`. The relay is begun by [`Relayed::start_due`].
    pub(crate) fn open(&mut self, client: &mut Client, peer: PeerKey, initiator: bool, now: u64) {
        self.close(client, peer, now);
        self.retry.retain(|_, retry| retry.until > now);
        if let Some(retry) = self.retry.get_mut(&peer) {
            retry.lost = false;
        }
        self.paths.insert(peer, Path { initiator, attempting: None, open: false });
        self.due.push(peer);
    }

    /// The client said `CloseLink`. Nothing more is reported for the link.
    pub(crate) fn close(&mut self, client: &mut Client, peer: PeerKey, now: u64) {
        let Some(path) = self.paths.get(&peer) else { return };
        let attempting = path.attempting;
        self.ended(client, peer, now);
        self.paths.remove(&peer);
        self.backlogs.remove(&peer);
        if attempting.is_some() {
            client.close_relay(peer);
        }
    }

    /// Whether a relay waits to be begun.
    pub(crate) fn has_due(&self) -> bool {
        !self.due.is_empty()
    }

    /// Begins the relays of the links opened since the last call. Returns the peers whose link ended at once,
    /// for want of a node that introduces both or of a relay the client would begin: the caller tells the
    /// client of each.
    pub(crate) fn start_due(&mut self, client: &mut Client, now: u64) -> Vec<PeerKey> {
        let mut ended = Vec::new();
        for peer in std::mem::take(&mut self.due) {
            let Some(path) = self.paths.get(&peer) else { continue };
            if path.attempting.is_some() || path.open {
                continue;
            }
            let available = routes(client, peer);
            let next = match self.retry.get(&peer) {
                Some(last) if last.until > now && path.initiator => {
                    available.iter().position(|&node| node == last.after).map_or(0, |at| at + 1)
                }
                _ => 0,
            };
            let Some(&node) = available.get(next % available.len().max(1)) else {
                self.paths.remove(&peer);
                ended.push(peer);
                continue;
            };
            self.paths.get_mut(&peer).expect("looked up above").attempting = Some(node);
            if !client.start_relay(peer, node, now) && self.failed(client, peer, now) {
                ended.push(peer);
            }
        }
        ended
    }

    /// Key confirmation with `peer` succeeded. True if the client is to be told the link is open.
    pub(crate) fn opened(&mut self, client: &Client, peer: PeerKey) -> bool {
        let Some(path) = self.paths.get_mut(&peer).filter(|path| path.attempting.is_some()) else { return false };
        path.open = true;
        path.attempting = client.relay_node(peer).or(path.attempting);
        true
    }

    /// The relay to `peer` closed, failed or was refused. True if the link has ended, and the caller tells
    /// the client.
    pub(crate) fn closed(&mut self, client: &mut Client, peer: PeerKey, now: u64) -> bool {
        self.paths.get(&peer).is_some_and(|path| path.attempting.is_some()) && self.failed(client, peer, now)
    }

    /// Whether what came on the relay from `peer` belongs to a link the client holds open.
    pub(crate) fn carries(&self, peer: PeerKey) -> bool {
        self.paths.get(&peer).is_some_and(|path| path.open)
    }

    /// Seals one message on the open relay to `peer`. Downloads are paced by the client and counted until
    /// the peer has acknowledged them ([`Relayed::queued`]).
    pub(crate) fn send(
        &mut self,
        client: &mut Client,
        peer: PeerKey,
        class: RelayClass,
        bytes: &[u8],
        now: u64,
    ) -> Sent {
        if !self.carries(peer) {
            return Sent::NotOpen;
        }
        if client.send_relay_at(peer, class, bytes, now) {
            if class == RelayClass::Blob {
                self.backlogs.entry(peer).or_insert(usize::MAX);
            }
            return Sent::Yes;
        }
        // A download that does not fit is the content machine's to deal with, as a full channel is.
        if class == RelayClass::Blob {
            return Sent::NotOpen;
        }
        self.close(client, peer, now);
        Sent::Ended
    }

    /// How many bytes of downloads to `peer` wait to be sent or acknowledged.
    pub(crate) fn queued(&self, client: &Client, peer: PeerKey) -> usize {
        if self.carries(peer) { client.relay_queued(peer) } else { 0 }
    }

    /// The peers whose queue of downloads changed since the content machine was last told, with what it is now.
    /// A queue that has emptied is told once and then forgotten.
    pub(crate) fn backlogs(&mut self, client: &Client) -> Vec<(PeerKey, usize)> {
        let mut changed = Vec::new();
        let paths = &self.paths;
        self.backlogs.retain(|&peer, told| {
            let queued = if paths.get(&peer).is_some_and(|path| path.open) { client.relay_queued(peer) } else { 0 };
            if queued != *told {
                changed.push((peer, queued));
                *told = queued;
            }
            queued != 0
        });
        changed
    }

    /// The relay of the link to `peer` failed: the link ends. The node it went through is noted, so that the next
    /// relay is begun at the next node of the order.
    fn failed(&mut self, client: &mut Client, peer: PeerKey, now: u64) -> bool {
        let Some(path) = self.paths.get(&peer) else { return false };
        if let Some(after) = path.attempting {
            self.retry.insert(peer, Retry { after, until: now + RETRY_MS, lost: false });
            self.ended(client, peer, now);
        }
        self.paths.remove(&peer);
        self.backlogs.remove(&peer);
        true
    }

    /// Notes that an open relay ended with its node while another node still introduces the peer, so that
    /// the next is begun at once. An end that sends the request moves on only if its node has gone from
    /// the list; one that waits for it, also if a request waits at another node.
    fn ended(&mut self, client: &Client, peer: PeerKey, now: u64) {
        let Some(path) = self.paths.get(&peer) else { return };
        let (Some(attempting), true) = (path.attempting, path.open) else { return };
        let available = routes(client, peer);
        if available.is_empty() || (available.contains(&attempting) && (path.initiator || available[0] == attempting)) {
            return;
        }
        self.retry.insert(peer, Retry { after: attempting, until: now + RETRY_MS, lost: true });
    }
}

/// The nodes a relay to `peer` may go through, in the order it is begun at them: the node a verified request of
/// the peer waits at first, as the page orders them.
fn routes(client: &Client, peer: PeerKey) -> Vec<NodeSlot> {
    let mut routes = client.relay_routes(peer);
    if let Some(request) = client.requested_relay(peer) {
        routes.sort_by_key(|&slot| slot != request);
    }
    routes
}
