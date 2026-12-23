//! Who the person at the client says they are ([`PeerReliable::About`]) and what people write to each other
//! ([`PeerReliable::Say`]) or show each other ([`PeerReliable::Emote`]).
//!
//! Chat is only for people. A page can also opt into sharing its signed statement with
//! nodes and the host of the block it is inside for activity notifications.
//! A wall stops chat even though people around a door are linked through it.

use mv_proto::{MAX_ABOUT_LEN, MAX_SAY_LEN, PeerKey, PeerReliable, WORDS_BURST, WORDS_BURST_TAKEN, WORDS_EVERY_MS};

use crate::{Client, ClientEvent, ClientOutput, Link, Sight};
use mv_proto::{EMOTE_VERSION, MAX_EMOTE_LEN, emote_hash};

const CUSTOM_SLOTS: std::ops::RangeInclusive<u8> = 9..=16;
const LAST_EMOTE: u8 = 18;

/// What [`Client::say`] made of a text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Said {
    /// It went to so many peers. Which of them see what the person sees only they know.
    To(usize),
    /// The person has written too much of late. Nothing was sent.
    TooFast,
    /// It is empty or longer than [`MAX_SAY_LEN`]. Nothing was sent.
    BadLength,
}

/// What may still be sent: one for every [`WORDS_EVERY_MS`], and some that were saved up.
#[derive(Clone, Copy, Default)]
pub(crate) struct Saved {
    /// When everything that was spent is made up for.
    whole_ms: u64,
}

impl Saved {
    const EVERY_MS: u64 = WORDS_EVERY_MS as u64;

    /// Takes one, if there is one, where at most `burst` can be saved up.
    fn take(&mut self, burst: u32, now_ms: u64) -> bool {
        let most_ms = now_ms.saturating_add(Self::EVERY_MS * u64::from(burst));
        // Never more is owed than can be, also where the clock was set back.
        let whole_ms = self.whole_ms.clamp(now_ms, most_ms).saturating_add(Self::EVERY_MS);
        let taken = whole_ms <= most_ms;
        if taken {
            self.whole_ms = whole_ms;
        }
        taken
    }

    /// When the next can be taken.
    fn ready_at_ms(&self, burst: u32) -> u64 {
        self.whole_ms.saturating_sub(Self::EVERY_MS * u64::from(burst - 1))
    }
}

/// What the client keeps of words for one peer, whatever link there is to it.
#[derive(Default)]
pub(crate) struct Words {
    sending: Saved,
    receiving: Saved,
    gestures: Saved,
    heard_gestures: Saved,
    emote_due: bool,
    // Reliable, ordered delivery lets each side keep just the most recent clip per slot.
    sent: [Option<[u8; 16]>; 8],
    /// The peer has yet to be sent who the person is now.
    pub(crate) about_due: bool,
}

/// What the client keeps of words for itself.
#[derive(Default)]
pub(crate) struct State {
    about: Vec<u8>,
    /// Only pages report presence. Names are shared separately by choice.
    presence: Option<bool>,
    saying: Saved,
    emote: Emote,
}

#[derive(Default)]
struct Emote {
    start: u64,
    id: u8,
    clip: Vec<u8>,
    hash: [u8; 16],
}

impl Client {
    /// Mark this client as a page and choose whether its statement accompanies activity.
    pub fn set_presence(&mut self, share: bool, now_ms: u64) {
        self.ran(now_ms);
        if self.words.presence.replace(share) == Some(share) {
            return;
        }
        self.report_presence();
        if let Sight::Inside(host) = self.rooms.sight() {
            self.host_about(host, now_ms);
        }
    }

    fn report_presence(&mut self) {
        for slot in self.nodes.keys().copied() {
            if let Some(message) = self.presence_message(slot) {
                self.outputs.push_back(ClientOutput::SendNode { node: slot, message });
            }
        }
    }

    pub(crate) fn presence_message(&self, slot: crate::NodeSlot) -> Option<mv_proto::ClientToNode> {
        let share = self.words.presence?;
        if self.node_version(slot)? < mv_proto::PRESENCE_VERSION {
            return None;
        }
        Some(mv_proto::ClientToNode::Presence { statement: if share { self.words.about.clone() } else { vec![] } })
    }

    pub(crate) fn host_about(&mut self, host: PeerKey, now_ms: u64) {
        if let Some(peer) = self.peers.get_mut(&host) {
            peer.words.about_due = true;
            self.service_about(now_ms);
        }
    }

    /// Who the person says they are from now on: bytes for the engine at the other end, at most
    /// [`MAX_ABOUT_LEN`], or none to take it back. Returns whether it was taken.
    pub fn set_about(&mut self, statement: Vec<u8>, now_ms: u64) -> bool {
        self.ran(now_ms);
        if statement.len() > MAX_ABOUT_LEN {
            return false;
        }
        if self.words.about != statement {
            self.words.about = statement;
            if self.words.presence == Some(true) {
                self.report_presence();
            }
            self.peers.values_mut().for_each(|peer| peer.words.about_due = true);
            self.service_about(now_ms);
        }
        true
    }

    /// Writes `text` to everybody the client is joined with, for those who see what its person sees.
    pub fn say(&mut self, text: &str, now_ms: u64) -> Said {
        self.ran(now_ms);
        if text.is_empty() || text.len() > MAX_SAY_LEN {
            return Said::BadLength;
        }
        if !self.words.saying.take(WORDS_BURST, now_ms) {
            return Said::TooFast;
        }
        let room = self.seen_room();
        let mut to = 0;
        for peer in self.listeners() {
            let words = &mut self.peers.get_mut(&peer).expect("a listener is a peer").words;
            if words.sending.take(WORDS_BURST, now_ms) {
                let message = PeerReliable::Say { room, text: text.to_owned() };
                self.outputs.push_back(ClientOutput::SendReliable { peer, message });
                to += 1;
            }
        }
        Said::To(to)
    }

    /// Start or restart a built-in or custom gesture, or stop with id zero.
    pub fn set_emote(&mut self, id: u8, clip: Vec<u8>, now_ms: u64) -> bool {
        self.ran(now_ms);
        if id > LAST_EMOTE || CUSTOM_SLOTS.contains(&id) == clip.is_empty() || clip.len() > MAX_EMOTE_LEN {
            return false;
        }
        self.words.emote = Emote { start: now_ms, id, hash: emote_hash(&clip), clip };
        for peer in self.listeners() {
            if self.agreed_version(&peer) >= Some(EMOTE_VERSION) {
                self.peers.get_mut(&peer).unwrap().words.emote_due = true;
            }
        }
        self.service_emotes(now_ms);
        true
    }

    pub(crate) fn service_emotes(&mut self, now_ms: u64) {
        let emote = &self.words.emote;
        for (peer, entry) in &mut self.peers {
            let words = &mut entry.words;
            if !words.emote_due {
                continue;
            }
            if !matches!(entry.link, Link::Joined(_))
                || self.blocks.contains_key(peer)
                || crate::agreed_version(&self.nodes, peer) < Some(EMOTE_VERSION)
            {
                words.emote_due = false;
                continue;
            }
            if !words.gestures.take(WORDS_BURST, now_ms) {
                continue;
            }
            words.emote_due = false;
            let id = emote.id;
            let mut clip = vec![];
            if CUSTOM_SLOTS.contains(&id)
                && words.sent[usize::from(id - CUSTOM_SLOTS.start())].replace(emote.hash) != Some(emote.hash)
            {
                clip.clone_from(&emote.clip);
            }
            let elapsed_ms = now_ms.saturating_sub(emote.start).min(u64::from(u32::MAX)) as u32;
            let message = PeerReliable::Emote { id, elapsed_ms, clip };
            self.outputs.push_back(ClientOutput::SendReliable { peer: *peer, message });
        }
    }

    pub(crate) fn emote_due_ms(&self) -> Option<u64> {
        self.peers.values().filter(|p| p.words.emote_due).map(|p| p.words.gestures.ready_at_ms(WORDS_BURST)).min()
    }

    /// The room the person sees, as [`PeerReliable::Say`] names it.
    fn seen_room(&self) -> Option<PeerKey> {
        match self.rooms.sight() {
            Sight::Street => None,
            Sight::Inside(host) => Some(host),
            Sight::OwnBlock => Some(self.key()),
        }
    }

    /// Every joined peer that a node introduces and that hosts no block the client knows of.
    fn listeners(&self) -> Vec<PeerKey> {
        let joined = self.peers.iter().filter(|(_, entry)| matches!(entry.link, Link::Joined(_)));
        let peers = joined.map(|(peer, _)| *peer).filter(|peer| !self.blocks.contains_key(peer));
        peers.filter(|peer| self.agreed_version(peer).is_some()).collect()
    }

    fn about_listeners(&self) -> Vec<PeerKey> {
        let mut peers = self.listeners();
        if let Sight::Inside(host) = self.rooms.sight()
            && self.words.presence.is_some()
            && self.blocks.contains_key(&host)
            && self.peers.get(&host).is_some_and(|peer| matches!(peer.link, Link::Joined(_)))
            && self.agreed_version(&host).is_some()
        {
            peers.push(host);
        }
        peers
    }

    /// Sends who the person is to those who have yet to hear it.
    pub(crate) fn service_about(&mut self, now_ms: u64) {
        if self.peers.values().all(|peer| !peer.words.about_due) {
            return;
        }
        for peer in self.about_listeners() {
            let words = &mut self.peers.get_mut(&peer).expect("a listener is a peer").words;
            if words.about_due && words.sending.take(WORDS_BURST, now_ms) {
                words.about_due = false;
                let statement = if self.blocks.contains_key(&peer) && self.words.presence != Some(true) {
                    vec![]
                } else {
                    self.words.about.clone()
                };
                let message = PeerReliable::About { statement };
                self.outputs.push_back(ClientOutput::SendReliable { peer, message });
            }
        }
    }

    /// When [`Client::service_about`] has something to do that had to wait.
    pub(crate) fn about_due_ms(&self) -> Option<u64> {
        if self.peers.values().all(|peer| !peer.words.about_due) {
            return None;
        }
        let words = self.about_listeners().into_iter().map(|peer| &self.peers[&peer].words);
        words.filter(|words| words.about_due).map(|words| words.sending.ready_at_ms(WORDS_BURST)).min()
    }

    /// A joined peer is linked anew: it knows nothing of who the person is.
    pub(crate) fn introduce_person(&mut self, peer: PeerKey, now_ms: u64) {
        if let Some(entry) = self.peers.get_mut(&peer) {
            entry.words.sent = Default::default();
            entry.words.emote_due = self.words.emote.id != 0;
            entry.words.about_due = !self.words.about.is_empty();
            self.service_emotes(now_ms);
            self.service_about(now_ms);
        }
    }

    /// Takes a personal statement, message or gesture.
    pub(crate) fn hear(&mut self, peer: PeerKey, message: PeerReliable, now_ms: u64) {
        if matches!(message, PeerReliable::Emote { .. }) && self.agreed_version(&peer) < Some(EMOTE_VERSION) {
            return;
        }
        let seen = self.seen_room();
        let Some(entry) = self.peers.get_mut(&peer) else { return };
        if !matches!(entry.link, Link::Joined(_)) {
            return;
        }
        if let PeerReliable::Emote { id, elapsed_ms, clip } = message {
            if id > LAST_EMOTE
                || clip.len() > MAX_EMOTE_LEN
                || (!CUSTOM_SLOTS.contains(&id) && !clip.is_empty())
                || !entry.words.heard_gestures.take(WORDS_BURST_TAKEN, now_ms)
            {
                return;
            }
            self.outputs.push_back(ClientOutput::Event(ClientEvent::PeerEmote { peer, id, elapsed_ms, clip }));
            return;
        }
        let fits = match &message {
            PeerReliable::About { statement } => statement.len() <= MAX_ABOUT_LEN,
            PeerReliable::Say { text, .. } => (1..=MAX_SAY_LEN).contains(&text.len()),
            _ => return,
        };
        if !fits {
            return entry.fail(peer, true, &self.timing, now_ms, &mut self.outputs);
        }
        if !entry.words.receiving.take(WORDS_BURST_TAKEN, now_ms) {
            return;
        }
        let event = match message {
            PeerReliable::About { statement } => ClientEvent::PeerAbout { peer, statement },
            PeerReliable::Say { room, text } if room == seen => ClientEvent::PeerSaid { peer, text },
            _ => return,
        };
        self.outputs.push_back(ClientOutput::Event(event));
    }
}
