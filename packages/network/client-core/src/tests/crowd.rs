//! The people out to the view distance: which node is asked, and what of its crowds the application is told.
use super::*;
use mv_proto::{Crowd, CrowdPerson};

/// A client in a world of the three test nodes, signed in to these in the newest version, with no outputs
/// pending.
fn signed_in(slots: &[NodeSlot]) -> Client {
    let mut client = client(1);
    client.set_world(World::plain(world_of_three()));
    for slot in slots {
        welcome(&mut client, *slot, PARAMS, T);
    }
    drain(&mut client);
    client
}

fn watch(node: NodeSlot, radius: u16) -> ClientOutput {
    ClientOutput::SendNode { node, message: ClientToNode::WatchCrowd(radius) }
}

/// The crowd messages among these outputs.
fn asks(outputs: &[ClientOutput]) -> Vec<ClientOutput> {
    outputs
        .iter()
        .filter(|output| matches!(output, ClientOutput::SendNode { message: ClientToNode::WatchCrowd(_), .. }))
        .cloned()
        .collect()
}

fn person(id: u32) -> CrowdPerson {
    CrowdPerson { id, at: [64, -32], height: 3, velocity: [4, 0, -8], hue: [7, 9] }
}

fn crowd(whole: bool, ids: &[u32]) -> Crowd {
    Crowd { anchor: [100, 200], whole, people: ids.iter().map(|id| person(*id)).collect() }
}

fn send(client: &mut Client, slot: NodeSlot, crowd: Crowd) -> Vec<ClientOutput> {
    client.node_received(slot, NodeToClient::Crowd(crowd), T);
    drain(client)
}

fn told(whole: bool, ids: &[u32]) -> ClientOutput {
    let dot = |id| CrowdDot { id, position: [102.0, 1.5, 199.0], velocity: [1.0, 0.0, -2.0], hue: [7, 9] };
    event(ClientEvent::Crowd { whole, people: ids.iter().map(|id| dot(*id)).collect() })
}

fn cleared() -> ClientOutput {
    told(true, &[])
}

#[test]
fn only_the_first_node_of_the_list_is_asked_and_only_its_crowd_counts() {
    let mut c = signed_in(&[N2, N1]);
    c.watch_crowd(350);
    assert_eq!(drain(&mut c), [watch(N1, 350)], "the second of the list comes before the third");
    c.watch_crowd(350);
    assert_eq!(drain(&mut c), [], "the same radius again asks nothing");
    c.watch_crowd(5000);
    assert_eq!(drain(&mut c), [watch(N1, Crowd::RADIUS_M)], "a change asks again, at most as far as may be");

    // One before it that comes later changes nothing.
    welcome(&mut c, N0, PARAMS, T);
    assert_eq!(asks(&drain(&mut c)), []);

    assert_eq!(send(&mut c, N1, crowd(true, &[3, 1])), [told(true, &[3, 1])]);
    assert_eq!(send(&mut c, N1, crowd(false, &[1])), [told(false, &[1])]);
    for other in [N0, N2] {
        assert_eq!(send(&mut c, other, crowd(true, &[5])), [], "a node that was not asked does not count");
    }
}

#[test]
fn a_node_is_asked_when_one_is_signed_in_to_and_in_the_order_of_the_list_without_one() {
    let mut c = client(1);
    c.watch_crowd(350);
    assert_eq!(drain(&mut c), [], "there is nobody to ask");
    welcome(&mut c, N2, PARAMS, T);
    welcome(&mut c, N1, PARAMS, T);
    assert_eq!(asks(&drain(&mut c)), [watch(N2, 350)], "the first that is signed in to");
    c.node_disconnected(N2, T);
    assert_eq!(asks(&drain(&mut c)), [watch(N1, 350)], "on no list, by slot");
}

#[test]
fn when_the_asked_node_is_lost_the_next_is_asked_and_the_application_drops_everybody() {
    let mut c = signed_in(&[N0, N1, N2]);
    c.watch_crowd(350);
    assert_eq!(drain(&mut c), [watch(N0, 350)]);
    send(&mut c, N0, crowd(true, &[1, 2]));

    c.node_disconnected(N0, T);
    let lost = event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Disconnected });
    assert_eq!(drain(&mut c), [lost, cleared(), watch(N1, 350)]);
    assert_eq!(send(&mut c, N1, crowd(true, &[4])), [told(true, &[4])]);

    // The application has been told nobody is there since, so losing a node it heard nothing of says no more.
    c.node_disconnected(N1, T);
    assert_eq!(drain(&mut c)[1..], [cleared(), watch(N2, 350)]);
    c.node_disconnected(N2, T);
    assert_eq!(drain(&mut c)[1..], [], "nobody is left to ask and nothing to drop");

    // Signed in again, the first comes back with the radius as it is now.
    c.watch_crowd(500);
    welcome(&mut c, N1, PARAMS, T);
    assert_eq!(asks(&drain(&mut c)), [watch(N1, 500)]);
}

#[test]
fn a_crowd_that_breaks_the_rules_is_dropped_whole() {
    let mut c = signed_in(&[N0]);
    c.watch_crowd(350);
    drain(&mut c);
    assert_eq!(send(&mut c, N0, crowd(true, &[1, 2, 1])), [], "somebody twice");
    let many: Vec<u32> = (0..=Crowd::MOST as u32).collect();
    assert_eq!(send(&mut c, N0, crowd(true, &many)), [], "too many");
    let most = &many[..Crowd::MOST];
    let outputs = send(&mut c, N0, crowd(true, most));
    assert!(
        matches!(&outputs[..], [ClientOutput::Event(ClientEvent::Crowd { people, .. })] if people.len() == Crowd::MOST)
    );
}

#[test]
fn a_radius_of_nothing_stops_the_node_and_what_it_still_sends() {
    let mut c = signed_in(&[N0, N1]);
    c.watch_crowd(0);
    assert_eq!(drain(&mut c), [], "nothing was watched");
    c.watch_crowd(350);
    drain(&mut c);
    send(&mut c, N0, crowd(true, &[1]));
    c.watch_crowd(0);
    assert_eq!(drain(&mut c), [watch(N0, 0), cleared()]);
    assert_eq!(send(&mut c, N0, crowd(true, &[1])), [], "what was on its way is not taken");
    c.node_disconnected(N0, T);
    assert_eq!(asks(&drain(&mut c)), [], "nobody else is asked");
}
