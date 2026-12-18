//! Who receives whose updates, by distance.
//!
//! A node puts every peer's position, and the versions it speaks, into an [`Interest`] and calls
//! [`Interest::flush`] once per tick. For each member the result names the members it *selects* (it receives
//! their poses) and the members that *observe* it (it sends them its pose). The node introduces exactly those
//! pairs to each other. A client then calls [`mv_proto::pose_interval_ms`] for each of its observers to decide how often to send.
//!
//! The crate is pure logic. It does no I/O, reads no clock and uses no randomness, and the same calls always
//! give the same answers.
//!
//! # The rule
//!
//! The rule and its numbers are in [`InterestConfig::default`]. The peers send their own movement; no
//! server forwards it.
//!
//! - Members are indexed in a grid of 64 m cells on x and z, so a member only looks at the cells near it.
//! - A member starts to want another when their 3D distance is at most 128 m, and keeps wanting it until the
//!   distance exceeds 144 m. Both limits are inclusive. The gap stops flicker at the boundary.
//! - A member wants at most its 24 nearest, or everybody where they are few (see *The limit on links*). One
//!   it already wants counts as 8 m nearer than it is, so a newcomer must be clearly closer to take a
//!   place. Equal candidates are ordered by key.
//! - Work is incremental: a move, join or leave marks the members it can affect, and `flush` recomputes only
//!   those.
//!
//! # The observer cap
//!
//! Each peer uploads its own pose to every observer, so the number of observers is capped as well as the
//! number selected. `flush` applies
//! three steps:
//!
//! 1. `want(A)` is what A would select with no cap: the nearest `max_selected` members in range, by
//!    the rule above. What A wanted after the previous flush is what counts as "already wanted", whether or
//!    not it was granted.
//! 2. `grant(B)` is the nearest `max_observers` of the members that want B. One that B granted after the
//!    previous flush counts as `switch_margin` nearer than it is, and equal candidates are ordered by key.
//! 3. `selected(A)` is every B in `want(A)` that has A in `grant(B)`, and `observers(B)` is `grant(B)`. So B
//!    is in `selected(A)` exactly when A is in `observers(B)`.
//!
//! # The limit on links
//!
//! Two members of whom either selects the other hold a link, so what a link costs is paid once for both
//! ways. `max_links` bounds how many one member holds. In step 2 a wanter that B wants itself is granted
//! first: it is one of B's links already. Of the others B grants the nearest, as many as `max_links` leaves
//! beside everybody it wants. So `max_links` less `max_selected` is what a member keeps free for
//! those who come up to a crowd whose members all have somebody nearer: with no places kept they would
//! see an empty street until they stood in the middle of it.
//!
//! A crowd that fits into `max_links` needs no places kept, and everybody in it wants all the others: a
//! member that has no more than `max_links` candidates wants them all. Once there are more it wants
//! `max_selected` of them, and all of them again only when no more than [`REGROUP`] fewer than
//! `max_links` are within the leave distance.
//! Otherwise one person who comes and goes at a full party would have everybody there drop and open links.
//!
//! There is no refill: when B refuses A, A has one selected member fewer. It does not pick another instead.
//! With `max_observers` and `max_links` set to `usize::MAX` every member selects all it wants.
//!
//! # Versions
//!
//! Members need not all speak the same [`Versions`], and two that are not [compatible](Versions::compatible)
//! are out of range of each other wherever they stand. They are passed over where candidates are gathered, so
//! neither takes one of the other's places.
//!
//! # Rooms
//!
//! The same holds for two members that are in no [room](Rooms) together. A wall hides whoever is behind it, so
//! those inside a block and those on the street have no use for each other's poses. Within a room the rule is as above.
//!
//! # Example
//!
//! ```
//! use mv_interest::{Interest, InterestConfig, Versions};
//!
//! let mut interest = Interest::new(InterestConfig::default());
//! let versions = Versions { newest: 1, oldest: 1 };
//! interest.upsert("ada", [0.0, 0.0, 0.0], versions);
//! interest.upsert("bob", [100.0, 0.0, 0.0], versions);
//! let changes = interest.flush();
//! assert_eq!(changes[0].member, "ada");
//! assert_eq!(changes[0].selected_added, ["bob"]);
//! assert_eq!(interest.observers("bob"), ["ada"]);
//! ```

use std::collections::{BTreeMap, BTreeSet};
use std::mem;

use mv_proto::{Vec3, distance};

/// The numbers of the interest rule.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct InterestConfig {
    /// Side of a grid cell in metres. Only affects speed, not results. Default 64.
    pub cell_size: f32,
    /// A member starts to want another at this 3D distance or less, in metres. Default 128.
    pub enter_distance: f32,
    /// A member stops wanting another beyond this 3D distance, in metres. Must not be less than
    /// `enter_distance`. Default 144.
    pub leave_distance: f32,
    /// The most members one member wants, and so the most it selects, where there are more than `max_links`
    /// allows. Default 24, which keeps 8 of `max_links` free: see the crate docs on links.
    pub max_selected: usize,
    /// How many metres nearer an already wanted target, or an already granted observer, counts than it is.
    /// Default 8.
    pub switch_margin: f32,
    /// The most observers one member has, which is the most peers it uploads its pose to. Default 32,
    /// which says nothing beside `max_links`.
    pub max_observers: usize,
    /// The most members one member selects or is observed by, each counted once: the most links it holds on
    /// account of interest. At least `max_selected`. Default 32.
    pub max_links: usize,
}

impl Default for InterestConfig {
    fn default() -> Self {
        Self {
            cell_size: 64.0,
            enter_distance: 128.0,
            leave_distance: 144.0,
            max_selected: 24,
            switch_margin: 8.0,
            max_observers: 32,
            max_links: 32,
        }
    }
}

/// Which versions of what two members say to each other one of them speaks: every one from `oldest` to
/// `newest`. What the numbers stand for is the caller's business.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Versions {
    /// The newest version it speaks.
    pub newest: u16,
    /// The oldest version it speaks.
    pub oldest: u16,
}

impl Versions {
    /// Whether there is a version both speak: the newest of each is at least the oldest of the other.
    pub fn compatible(self, other: Self) -> bool {
        self.newest >= other.oldest && other.newest >= self.oldest
    }
}

/// Which rooms a member is in: the street, the inside of one block, both (at the door, on the way in or
/// out) or neither.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rooms {
    /// In every room there is: a member of which nobody knows better. It meets all but those in none.
    Every,
    /// In these rooms and no others. With neither it meets nobody.
    In {
        /// On the street.
        street: bool,
        /// Inside this block. What the number stands for is the caller's business.
        block: Option<u64>,
    },
}

impl Rooms {
    /// On the street and nowhere else.
    pub const STREET: Self = Self::In { street: true, block: None };

    /// Whether there is a room both are in.
    pub fn meet(self, other: Self) -> bool {
        const NONE: Rooms = Rooms::In { street: false, block: None };
        match (self, other) {
            (Self::In { street, block }, Self::In { street: other_street, block: other_block }) => {
                street && other_street || block.is_some() && block == other_block
            }
            _ => self != NONE && other != NONE,
        }
    }
}

/// What decides, beside distance, whether two members can have to do with each other.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Standing {
    /// What the member speaks.
    pub versions: Versions,
    /// Where it is.
    pub rooms: Rooms,
}

impl Standing {
    /// Whether the two speak a version in common and are in a room together.
    pub fn meets(self, other: Self) -> bool {
        self.versions.compatible(other.versions) && self.rooms.meet(other.rooms)
    }
}

impl From<Versions> for Standing {
    /// A member in every room.
    fn from(versions: Versions) -> Self {
        Self { versions, rooms: Rooms::Every }
    }
}

/// What changed for one member in a [`Interest::flush`].
///
/// Apply the removals before the additions. A member that was removed and added again between two flushes is
/// a new member, so a survivor that had it before and has it again finds its key in both lists.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Change<K> {
    /// The member this change is about.
    pub member: K,
    /// Members it now receives poses from. Sorted ascending.
    pub selected_added: Vec<K>,
    /// Members it no longer receives poses from. Sorted ascending.
    pub selected_removed: Vec<K>,
    /// Members it must now send its pose to. Sorted ascending.
    pub observers_added: Vec<K>,
    /// Members it must no longer send its pose to. Sorted ascending.
    pub observers_removed: Vec<K>,
}

impl<K> Change<K> {
    fn is_empty(&self) -> bool {
        self.selected_added.is_empty()
            && self.selected_removed.is_empty()
            && self.observers_added.is_empty()
            && self.observers_removed.is_empty()
    }
}

/// How far below [`InterestConfig::max_links`] the number of those near a member must fall before it wants all of
/// them again. See the crate docs on links.
const REGROUP: usize = 4;

/// Column and row of a grid cell: `floor(x / cell_size)` and `floor(z / cell_size)`.
type Cell = (i32, i32);

/// How much further than `leave_distance` the grid looks, as a factor: one part in a million.
///
/// The distance test subtracts two `f32` coordinates, and that can round a gap a hair over the limit down to
/// the limit. Such a member passes the distance test while it sits just outside the exact reach, possibly in
/// the next cell. The slack is more than any such rounding, so the cells looked at always hold every member
/// the distance test accepts, and the grid never changes a result.
const WINDOW_SLACK: f32 = 1.0 + 1.0 / (1 << 20) as f32;

#[derive(Clone, Debug)]
struct Member<K> {
    position: Vec3,
    standing: Standing,
    cell: Cell,
    /// Step 1: the members this one would like to receive.
    want: BTreeSet<K>,
    /// The members that have this one in their `want`.
    wanters: BTreeSet<K>,
    /// Step 3: the wanted members that granted this one.
    selected: BTreeSet<K>,
    /// Step 2: the wanters this one granted.
    observers: BTreeSet<K>,
}

/// A member's `selected` and `observers` as of the last flush, kept from the first time either is touched
/// until the next flush reports the difference.
#[derive(Clone, Debug)]
struct Baseline<K> {
    selected: BTreeSet<K>,
    observers: BTreeSet<K>,
    /// Members that were selected and have been removed since. They are reported as removed even if a new
    /// member with the same key is selected in the same flush.
    selected_gone: Vec<K>,
    /// The same for observers.
    observers_gone: Vec<K>,
}

/// Who selects whom among a set of members with positions. See the [crate docs](crate) for the rule.
///
/// `K` is the member's stable ID. Its order breaks ties, so it must not change while the member is present.
///
/// [`upsert`](Self::upsert) and [`remove`](Self::remove) only record what happened; [`flush`](Self::flush)
/// does the work. Between flushes [`selected`](Self::selected) and [`observers`](Self::observers) answer as
/// of the last flush, except that a removed member is dropped from every answer at once.
#[derive(Clone, Debug)]
pub struct Interest<K> {
    config: InterestConfig,
    members: BTreeMap<K, Member<K>>,
    /// The members in each occupied cell, with a copy of their positions and standings.
    cells: BTreeMap<Cell, Vec<(K, Vec3, Standing)>>,
    /// Members whose `want` may be out of date.
    stale_want: BTreeSet<K>,
    /// Members whose `observers` may be out of date.
    stale_grant: BTreeSet<K>,
    baselines: BTreeMap<K, Baseline<K>>,
}

impl<K: Copy + Ord + core::hash::Hash> Interest<K> {
    /// Creates an empty set of members.
    ///
    /// # Panics
    ///
    /// If the config cannot work: `cell_size` must be positive, `enter_distance` and `switch_margin` must
    /// not be negative, `leave_distance` must not be less than `enter_distance`, and all four must be finite.
    /// `max_links` must not be less than `max_selected`.
    pub fn new(config: InterestConfig) -> Self {
        assert!(config.cell_size.is_finite() && config.cell_size > 0.0, "cell_size must be positive and finite");
        assert!(
            config.enter_distance.is_finite() && config.enter_distance >= 0.0,
            "enter_distance must be finite and not negative"
        );
        assert!(
            config.leave_distance.is_finite() && config.leave_distance >= config.enter_distance,
            "leave_distance must be finite and not less than enter_distance"
        );
        assert!(
            config.switch_margin.is_finite() && config.switch_margin >= 0.0,
            "switch_margin must be finite and not negative"
        );
        assert!(config.max_links >= config.max_selected, "max_links must not be less than max_selected");
        Self {
            config,
            members: BTreeMap::new(),
            cells: BTreeMap::new(),
            stale_want: BTreeSet::new(),
            stale_grant: BTreeSet::new(),
            baselines: BTreeMap::new(),
        }
    }

    /// The config this was created with.
    pub fn config(&self) -> &InterestConfig {
        &self.config
    }

    /// The number of members.
    pub fn len(&self) -> usize {
        self.members.len()
    }

    /// Whether there are no members.
    pub fn is_empty(&self) -> bool {
        self.members.is_empty()
    }

    /// Whether `key` is a member.
    pub fn contains(&self, key: K) -> bool {
        self.members.contains_key(&key)
    }

    /// Adds a member, or moves it and takes its standing anew if it is already present.
    ///
    /// Nothing is recomputed until the next [`flush`](Self::flush). Moving a member to where it already is
    /// with the standing it has does nothing. A member whose position is not finite is in range of nobody.
    pub fn upsert(&mut self, key: K, position: Vec3, standing: impl Into<Standing>) {
        let standing = standing.into();
        let cell = self.cell(position);
        let Some(member) = self.members.get_mut(&key) else {
            let member = Member {
                position,
                standing,
                cell,
                want: BTreeSet::new(),
                wanters: BTreeSet::new(),
                selected: BTreeSet::new(),
                observers: BTreeSet::new(),
            };
            self.members.insert(key, member);
            self.cells.entry(cell).or_default().push((key, position, standing));
            self.mark_nearby(position, standing);
            self.stale_want.insert(key);
            return;
        };
        if member.position == position && member.standing == standing {
            return;
        }
        let (old_position, old_standing, old_cell) = (member.position, member.standing, member.cell);
        member.position = position;
        member.standing = standing;
        member.cell = cell;
        // Whoever wants the mover ranks it by distance, a refused wanter just the same, so all wanters are
        // marked, not only the mover's observers.
        // Whoever the mover wants ranks it as an observer by distance, and the mover ranks its own wanters.
        self.stale_want.extend(member.wanters.iter().copied());
        self.stale_grant.extend(member.want.iter().copied());
        self.stale_grant.insert(key);
        if cell == old_cell {
            let entry = self.cells.get_mut(&cell).and_then(|members| members.iter_mut().find(|entry| entry.0 == key));
            *entry.expect("a member is listed in its cell") = (key, position, standing);
        } else {
            self.erase(key, old_cell);
            self.cells.entry(cell).or_default().push((key, position, standing));
        }
        // Both ends matter: members near the old position may lose the mover, members near the new one may
        // gain it, including after a teleport across the whole grid.
        self.mark_nearby(old_position, old_standing);
        self.mark_nearby(position, standing);
        self.stale_want.insert(key);
    }

    /// Removes a member. Its former observers and targets learn of it in the next flush.
    ///
    /// The member is dropped from every [`selected`](Self::selected) and [`observers`](Self::observers)
    /// answer at once. Adding the same key again later adds a new member with no history. Removing a key
    /// that is not a member does nothing.
    pub fn remove(&mut self, key: K) {
        let Some(member) = self.members.remove(&key) else { return };
        self.erase(key, member.cell);
        self.stale_want.remove(&key);
        self.stale_grant.remove(&key);
        self.baselines.remove(&key);
        // Members near the gap may want someone else now, and the members it wanted have a free place.
        self.mark_nearby(member.position, member.standing);
        for wanter in &member.wanters {
            self.stale_want.insert(*wanter);
            self.member_mut(*wanter).want.remove(&key);
        }
        for target in &member.want {
            self.stale_grant.insert(*target);
            self.member_mut(*target).wanters.remove(&key);
        }
        for target in &member.selected {
            let other = self.members.get_mut(target).expect("interest sets only name members");
            let baseline = remember(&mut self.baselines, *target, other);
            if baseline.observers.remove(&key) {
                baseline.observers_gone.push(key);
            }
            other.observers.remove(&key);
        }
        for observer in &member.observers {
            let other = self.members.get_mut(observer).expect("interest sets only name members");
            let baseline = remember(&mut self.baselines, *observer, other);
            if baseline.selected.remove(&key) {
                baseline.selected_gone.push(key);
            }
            other.selected.remove(&key);
        }
    }

    /// The position last given for `key`, or `None` if it is not a member.
    pub fn position(&self, key: K) -> Option<Vec3> {
        self.members.get(&key).map(|member| member.position)
    }

    /// Recomputes everything made stale since the last flush. Returns one [`Change`] per member whose
    /// selected or observers set changed, sorted by member, never including removed members (removal shows
    /// up as `*_removed` in the survivors' changes).
    ///
    /// A flush with nothing to do returns an empty list.
    pub fn flush(&mut self) -> Vec<Change<K>> {
        // Step 1: what each stale member wants. This depends only on positions and on what the member wanted
        // before, so the order of the work does not matter.
        for key in mem::take(&mut self.stale_want) {
            let Some(member) = self.members.get(&key) else { continue };
            let want = self.select(key, member);
            if want == member.want {
                continue;
            }
            let dropped: Vec<K> = member.want.difference(&want).copied().collect();
            let gained: Vec<K> = want.difference(&member.want).copied().collect();
            for target in dropped {
                self.member_mut(target).wanters.remove(&key);
                self.stale_grant.insert(target);
            }
            for target in gained {
                self.member_mut(target).wanters.insert(key);
                self.stale_grant.insert(target);
            }
            self.member_mut(key).want = want;
            // How many it may grant goes by how many it wants, and whom it wants it grants first.
            self.stale_grant.insert(key);
        }
        // Steps 2 and 3: whom each stale member grants. Every want is final by now, and a grant depends only
        // on the member's own wanters, so again the order does not matter.
        for key in mem::take(&mut self.stale_grant) {
            let Some(member) = self.members.get(&key) else { continue };
            let granted = self.grant(member);
            if granted == member.observers {
                continue;
            }
            let refused: Vec<K> = member.observers.difference(&granted).copied().collect();
            let admitted: Vec<K> = granted.difference(&member.observers).copied().collect();
            let member = self.members.get_mut(&key).expect("checked above");
            remember(&mut self.baselines, key, member);
            member.observers = granted;
            for observer in refused {
                let other = self.members.get_mut(&observer).expect("interest sets only name members");
                remember(&mut self.baselines, observer, other);
                other.selected.remove(&key);
            }
            for observer in admitted {
                let other = self.members.get_mut(&observer).expect("interest sets only name members");
                remember(&mut self.baselines, observer, other);
                other.selected.insert(key);
            }
        }
        // Report every touched member's difference from the last flush.
        let mut changes = Vec::new();
        for (key, baseline) in mem::take(&mut self.baselines) {
            let Some(member) = self.members.get(&key) else { continue };
            let change = Change {
                member: key,
                selected_added: member.selected.difference(&baseline.selected).copied().collect(),
                selected_removed: removed(&baseline.selected, &member.selected, baseline.selected_gone),
                observers_added: member.observers.difference(&baseline.observers).copied().collect(),
                observers_removed: removed(&baseline.observers, &member.observers, baseline.observers_gone),
            };
            if !change.is_empty() {
                changes.push(change);
            }
        }
        changes
    }

    /// The members `key` receives poses from: those it wants that granted it. Sorted ascending. Empty if
    /// `key` is not a member.
    pub fn selected(&self, key: K) -> Vec<K> {
        self.members.get(&key).map(|member| member.selected.iter().copied().collect()).unwrap_or_default()
    }

    /// The members `key` sends its pose to: those that have `key` in their [`selected`](Self::selected).
    /// Sorted ascending. Empty if `key` is not a member.
    pub fn observers(&self, key: K) -> Vec<K> {
        self.members.get(&key).map(|member| member.observers.iter().copied().collect()).unwrap_or_default()
    }

    /// Step 1 for one member: of the members in range that it meets all if they
    /// fit, or else the nearest `max_selected`, where one already wanted stays in range up to `leave_distance` and counts as `switch_margin`
    /// nearer.
    fn select(&self, key: K, member: &Member<K>) -> BTreeSet<K> {
        let mut candidates = Vec::new();
        // How many are within `leave_distance`, wanted or not. A member that wants but some goes by these, and
        // not by its candidates: the ones it dropped may be candidates no longer, and it would take all back.
        let mut near = 0;
        for (other, position, standing) in self.nearby(member.position) {
            if other == key || !member.standing.meets(standing) {
                continue;
            }
            let distance = distance(member.position, position);
            let (limit, advantage) = if member.want.contains(&other) {
                (self.config.leave_distance, self.config.switch_margin)
            } else {
                (self.config.enter_distance, 0.0)
            };
            near += usize::from(distance <= self.config.leave_distance);
            // Written so that a distance that is not a number is out of range.
            if distance <= limit {
                candidates.push((distance - advantage, other));
            }
        }
        let InterestConfig { max_selected, max_links, .. } = self.config;
        let fits =
            if member.want.len() > max_selected { candidates.len() <= max_links } else { near + REGROUP <= max_links };
        if fits && max_links != usize::MAX {
            return candidates.into_iter().map(|(_, key)| key).collect();
        }
        nearest(candidates, max_selected)
    }

    /// Step 2 for one member: its wanters that it wants too, and of the others the nearest for whom
    /// `max_links` leaves room, but no more than `max_observers` in all. One already granted counts as
    /// `switch_margin` nearer.
    fn grant(&self, member: &Member<K>) -> BTreeSet<K> {
        let spare = self.config.max_links - member.want.len();
        let ranked = |wanters: &mut dyn Iterator<Item = &K>| -> Vec<(f32, K)> {
            wanters
                .map(|wanter| {
                    let position = self.members.get(wanter).expect("interest sets only name members").position;
                    let advantage = if member.observers.contains(wanter) { self.config.switch_margin } else { 0.0 };
                    (distance(member.position, position) - advantage, *wanter)
                })
                .collect()
        };
        let mut granted = if member.wanters.len() <= spare {
            member.wanters.clone()
        } else {
            let mut granted = nearest(ranked(&mut member.wanters.difference(&member.want)), spare);
            granted.extend(member.wanters.intersection(&member.want).copied());
            granted
        };
        if granted.len() > self.config.max_observers {
            granted = nearest(ranked(&mut granted.iter()), self.config.max_observers);
        }
        granted
    }

    fn member_mut(&mut self, key: K) -> &mut Member<K> {
        self.members.get_mut(&key).expect("interest sets only name members")
    }

    /// The cell that holds `position`. Coordinates too large for an `i32` cell number all land in the
    /// outermost cell, which costs speed there and changes no result.
    fn cell(&self, position: Vec3) -> Cell {
        let size = self.config.cell_size;
        ((position[0] / size).floor() as i32, (position[2] / size).floor() as i32)
    }

    /// The cells that can hold a member within `leave_distance` of `position`: first and last column, first
    /// and last row, with the reach widened by [`WINDOW_SLACK`].
    fn window(&self, position: Vec3) -> (Cell, Cell) {
        let size = self.config.cell_size;
        let reach = self.config.leave_distance * WINDOW_SLACK;
        let first = |value: f32| ((value - reach) / size).floor() as i32;
        let last = |value: f32| ((value + reach) / size).floor() as i32;
        ((first(position[0]), last(position[0])), (first(position[2]), last(position[2])))
    }

    /// Every member in the cells around `position`, with its position and its standing.
    fn nearby(&self, position: Vec3) -> impl Iterator<Item = (K, Vec3, Standing)> + '_ {
        let (columns, rows) = self.window(position);
        (columns.0..=columns.1)
            .flat_map(move |column| self.cells.range((column, rows.0)..=(column, rows.1)))
            .flat_map(|(_, members)| members.iter().copied())
    }

    /// Marks every member in the cells around `position` that meets `standing` for a new `want`. What the
    /// others want has nothing to do with whoever stands there so.
    fn mark_nearby(&mut self, position: Vec3, standing: Standing) {
        let (columns, rows) = self.window(position);
        for column in columns.0..=columns.1 {
            for members in self.cells.range((column, rows.0)..=(column, rows.1)).map(|(_, members)| members) {
                self.stale_want.extend(members.iter().filter(|entry| entry.2.meets(standing)).map(|entry| entry.0));
            }
        }
    }

    fn erase(&mut self, key: K, cell: Cell) {
        let members = self.cells.get_mut(&cell).expect("a member's cell exists");
        let index = members.iter().position(|entry| entry.0 == key).expect("a member is listed in its cell");
        members.swap_remove(index);
        if members.is_empty() {
            self.cells.remove(&cell);
        }
    }
}

/// Keeps `member`'s sets as they are now, unless they were already kept since the last flush. Call it before
/// changing `selected` or `observers`.
fn remember<'a, K: Copy + Ord>(
    baselines: &'a mut BTreeMap<K, Baseline<K>>,
    key: K,
    member: &Member<K>,
) -> &'a mut Baseline<K> {
    baselines.entry(key).or_insert_with(|| Baseline {
        selected: member.selected.clone(),
        observers: member.observers.clone(),
        selected_gone: Vec::new(),
        observers_gone: Vec::new(),
    })
}

/// What was in `before` and is not in `now`, plus `gone`, sorted ascending. `gone` has no repeats and shares
/// no key with `before`.
fn removed<K: Copy + Ord>(before: &BTreeSet<K>, now: &BTreeSet<K>, mut gone: Vec<K>) -> Vec<K> {
    gone.extend(before.difference(now).copied());
    gone.sort_unstable();
    gone
}

/// The `limit` candidates with the lowest score. Equal scores are ordered by key, so the result does not
/// depend on the order of `candidates`.
fn nearest<K: Copy + Ord>(mut candidates: Vec<(f32, K)>, limit: usize) -> BTreeSet<K> {
    candidates.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    candidates.truncate(limit);
    candidates.into_iter().map(|(_, key)| key).collect()
}

#[cfg(test)]
mod tests;
