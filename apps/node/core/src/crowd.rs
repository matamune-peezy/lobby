//! The people out to the view distance ([`mv_proto::Crowd`]).
//!
//! A peer that asks ([`mv_proto::ClientToNode::WatchCrowd`]) is a watcher, and is sent a crowd every
//! [`Crowd::EVERY_MS`]: whole first, then only those near, then whole again, and so on. The watchers are spread
//! over the half second by when each began to watch, on [`SLOT_MS`] steps, so that a tick computes the crowds of
//! some of them and never of all at once.
//!
//! Where everybody stands is looked up in a grid of [`CELL_M`] cells, made again at each tick at which a crowd is
//! due, from the positions announced last. So a tick costs one look at each session and, for each watcher due,
//! one at the cells within its view distance, or at everybody on the street where they are fewer than those
//! cells. A watcher holds the numbers of those it was told of in its last whole crowd and of those it last told
//! were near, so at most [`Crowd::MOST`] of each.
//!
//! A watcher that is not on the street, or has not announced where it is, is sent one empty whole crowd and then
//! nothing until it is on the street again, when the next crowd is whole. The street is empty for it then, and
//! saying so twice a second would tell it nothing.
//!
//! A smaller view distance makes the next crowd whole and without the margin, so that whoever is beyond it goes
//! within [`Crowd::EVERY_MS`]. Asking for the same or a larger one changes nothing of when crowds come, so a peer
//! that asks again and again costs the node no more.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use mv_interest::Rooms;
use mv_proto::{Crowd, CrowdPerson, NodeToClient, PeerKey, Vec3};

use crate::{ConnId, Node, Session};

/// The steps on which crowds are due, in milliseconds. Every watcher is due on one of the
/// `Crowd::EVERY_MS / SLOT_MS` steps of each half second, so a node makes its grid no more often than that.
const SLOT_MS: u64 = 50;

/// The side of a cell of the grid, in metres.
const CELL_M: f32 = 64.0;

/// Who watches the crowd, and when each is due.
#[derive(Default)]
pub(crate) struct Crowds {
    watchers: BTreeMap<PeerKey, Watcher>,
    /// Every watcher, by when its next crowd is due.
    due: BTreeSet<(u64, PeerKey)>,
}

/// One peer that watches the crowd.
struct Watcher {
    /// How far it sees, in metres: 1 to [`Crowd::RADIUS_M`].
    radius: u16,
    /// When its next crowd is due. Mirrors its entry in `Crowds::due`.
    next_ms: u64,
    /// Whether the next crowd is whole.
    whole: bool,
    /// Whether whoever it was told of last may stay out to [`Crowd::MARGIN_M`] beyond its view distance in the
    /// next whole crowd. Not in the first one, nor in the first after it sees less far.
    margin: bool,
    /// The sessions it was told of in its last whole crowd, sorted.
    told: Vec<u64>,
    /// Those of them it was told were near in its last crowd, sorted.
    near: Vec<u64>,
    /// Whether it was sent an empty crowd because it is not on the street, and nothing since.
    silent: bool,
}

impl Crowds {
    /// When [`Node::tell_crowds`] has something to do.
    pub(crate) fn due_ms(&self) -> Option<u64> {
        self.due.first().map(|&(at, _)| at)
    }

    /// The peer's session ended, or it watches no more.
    pub(crate) fn forget(&mut self, peer: PeerKey) {
        if let Some(watcher) = self.watchers.remove(&peer) {
            self.due.remove(&(watcher.next_ms, peer));
        }
    }
}

/// Somebody on the street, as the grid holds them.
struct Person {
    /// Their session's number.
    session: u64,
    peer: PeerKey,
    position: Vec3,
    velocity: Vec3,
    /// See [`CrowdPerson::hue`].
    hue: [u8; 2],
}

/// Everybody on the street, by cell.
struct Street {
    people: Vec<Person>,
    /// The people in each cell that has any, by their index in `people`.
    cells: HashMap<(i32, i32), Vec<usize>>,
    /// The index of each in `people`, by session.
    by_session: HashMap<u64, usize>,
}

impl Street {
    fn cell(position: Vec3) -> (i32, i32) {
        ((position[0] / CELL_M).floor() as i32, (position[2] / CELL_M).floor() as i32)
    }

    /// Everybody on the street whose cell may lie within `radius` of `at` on the ground, and maybe others.
    fn around(&self, at: Vec3, radius: f32) -> Vec<usize> {
        let reach = (radius / CELL_M).ceil() as i32 + 1;
        let side = 2 * i64::from(reach) + 1;
        if self.people.len() as i64 <= side * side {
            return (0..self.people.len()).collect();
        }
        let (x, z) = Self::cell(at);
        let mut found = Vec::new();
        for cell_x in x.saturating_sub(reach)..=x.saturating_add(reach) {
            for cell_z in z.saturating_sub(reach)..=z.saturating_add(reach) {
                found.extend(self.cells.get(&(cell_x, cell_z)).into_iter().flatten());
            }
        }
        found
    }
}

/// Whether a peer in these rooms is on the street. One that has said nothing of rooms is.
fn on_street(rooms: Rooms) -> bool {
    match rooms {
        Rooms::Every => true,
        Rooms::In { street, .. } => street,
    }
}

/// How far apart two positions are on the ground.
fn ground(a: Vec3, b: Vec3) -> f32 {
    (a[0] - b[0]).hypot(a[2] - b[2])
}

impl Node {
    /// Handles [`mv_proto::ClientToNode::WatchCrowd`] from a signed-in peer.
    pub(crate) fn watch_crowd(&mut self, peer: PeerKey, radius: u16, now: u64) {
        let radius = radius.min(Crowd::RADIUS_M);
        if radius == 0 || !self.sessions.contains_key(&peer) {
            return self.crowds.forget(peer);
        }
        if let Some(watcher) = self.crowds.watchers.get_mut(&peer) {
            if radius < watcher.radius {
                watcher.whole = true;
                watcher.margin = false;
            }
            watcher.radius = radius;
            return;
        }
        // On the next step, so that those who began to watch at different times are due at different ones.
        let next_ms = now.div_ceil(SLOT_MS).saturating_mul(SLOT_MS);
        let watcher =
            Watcher { radius, next_ms, whole: true, margin: false, told: Vec::new(), near: Vec::new(), silent: false };
        self.crowds.watchers.insert(peer, watcher);
        self.crowds.due.insert((next_ms, peer));
    }

    /// Sends every watcher that is due its crowd. See [`NodeToClient::Crowd`].
    pub(crate) fn tell_crowds(&mut self, now: u64) {
        if self.crowds.due_ms().is_none_or(|at| at > now) {
            return;
        }
        let street = self.street();
        let mut crowds: Vec<(ConnId, Crowd)> = Vec::new();
        while let Some(&(at, peer)) = self.crowds.due.first() {
            if at > now {
                break;
            }
            self.crowds.due.pop_first();
            let Some(watcher) = self.crowds.watchers.get_mut(&peer) else { continue };
            // A tick that comes late skips what it missed, and keeps the step.
            watcher.next_ms = at.saturating_add(Crowd::EVERY_MS * ((now - at) / Crowd::EVERY_MS + 1));
            self.crowds.due.insert((watcher.next_ms, peer));
            let Some(viewer) = self.sessions.get(&peer) else { continue };
            if let Some(crowd) = crowd(viewer, &street, watcher) {
                crowds.push((viewer.conn, crowd));
            }
        }
        for (conn, crowd) in crowds {
            self.send(conn, NodeToClient::Crowd(crowd));
        }
    }

    /// Everybody on the street that has said where they are.
    fn street(&self) -> Street {
        let mut street = Street { people: Vec::new(), cells: HashMap::new(), by_session: HashMap::new() };
        for (peer, session) in &self.sessions {
            let Some(place) = session.place.as_ref().filter(|_| on_street(session.rooms)) else { continue };
            let index = street.people.len();
            let identity = &session.identity.0.0;
            street.people.push(Person {
                session: session.id.0,
                peer: *peer,
                position: place.position,
                velocity: place.velocity,
                hue: [identity[0], identity[2]],
            });
            street.cells.entry(Street::cell(place.position)).or_default().push(index);
            street.by_session.insert(session.id.0, index);
        }
        street
    }
}

/// The crowd `viewer` is owed now, if any, and what it is told of from then on.
fn crowd(viewer: &Session, street: &Street, watcher: &mut Watcher) -> Option<Crowd> {
    let Some(place) = viewer.place.as_ref().filter(|_| on_street(viewer.rooms)) else {
        if std::mem::replace(&mut watcher.silent, true) {
            return None;
        }
        watcher.told.clear();
        watcher.near.clear();
        watcher.whole = true;
        watcher.margin = false;
        let anchor = viewer.place.as_ref().map_or([0, 0], |place| anchor(place.position));
        return Some(Crowd { anchor, whole: true, people: Vec::new() });
    };
    watcher.silent = false;
    let at = place.position;
    // Those that may be in it, each with how far they are.
    let others = |within: f32, indices: Vec<usize>| {
        indices.into_iter().map(|index| (&street.people[index], ground(street.people[index].position, at))).filter(
            move |(person, distance)| {
                *distance <= within && person.session != viewer.id.0 && !viewer.introduced.contains_key(&person.peer)
            },
        )
    };
    let radius = f32::from(watcher.radius);
    let mut chosen: Vec<(&Person, f32)> = if watcher.whole {
        let told = |person: &Person| watcher.told.binary_search(&person.session).is_ok();
        let keep = if watcher.margin { radius + f32::from(Crowd::MARGIN_M) } else { radius };
        let mut chosen: Vec<(&Person, f32)> = others(keep, street.around(at, keep))
            .filter(|&(person, distance)| distance <= radius || told(person))
            .collect();
        if chosen.len() > Crowd::MOST {
            let rank = |&(person, distance): &(&Person, f32)| {
                let distance = if told(person) { distance - Crowd::KEEP_M } else { distance };
                (distance, person.session)
            };
            chosen.select_nth_unstable_by(Crowd::MOST - 1, |a, b| {
                let (a, b) = (rank(a), rank(b));
                a.0.total_cmp(&b.0).then(a.1.cmp(&b.1))
            });
            chosen.truncate(Crowd::MOST);
        }
        chosen
    } else {
        let indices = watcher.told.iter().filter_map(|session| street.by_session.get(session).copied()).collect();
        others(Crowd::NEAR_LEAVE_M, indices)
            .filter(|&(person, distance)| {
                distance <= Crowd::NEAR_M || watcher.near.binary_search(&person.session).is_ok()
            })
            .collect()
    };
    chosen.sort_by(|a, b| a.1.total_cmp(&b.1).then(a.0.session.cmp(&b.0.session)));

    let anchor = anchor(at);
    let mut people: Vec<CrowdPerson> = Vec::with_capacity(chosen.len());
    let (mut told, mut near) = (Vec::new(), Vec::new());
    for (person, distance) in chosen {
        // Its number at the node is the session's, which comes from a count and not from any key.
        let Some(told_of) = Crowd::person(anchor, person.session as u32, person.position, person.velocity, person.hue)
        else {
            continue;
        };
        people.push(told_of);
        told.push(person.session);
        let near_by =
            if watcher.near.binary_search(&person.session).is_ok() { Crowd::NEAR_LEAVE_M } else { Crowd::NEAR_M };
        if distance <= near_by {
            near.push(person.session);
        }
    }
    told.sort_unstable();
    near.sort_unstable();
    let whole = watcher.whole;
    watcher.whole = !whole;
    if whole {
        watcher.told = told;
        watcher.margin = true;
    }
    watcher.near = near;
    Some(Crowd { anchor, whole, people })
}

/// Where a crowd for a viewer at `position` is anchored: there, in whole metres.
fn anchor(position: Vec3) -> [i32; 2] {
    [position[0].round() as i32, position[2].round() as i32]
}
