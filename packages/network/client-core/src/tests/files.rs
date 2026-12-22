//! Where the blobs of a block can be had over HTTPS too.

use super::*;
use mv_proto::{FILES_VERSION, MAX_FILES_ADDRESS_LEN, PeerVersion};

const AT: &str = "https://203.0.113.7";

fn files(address: &str) -> PeerReliable {
    PeerReliable::Files { address: address.into() }
}

/// A standalone host with this peer joined, who speaks `version`, and no outputs pending.
fn host_with(peer: &DeviceIdentity, version: u16) -> Client {
    let mut host = Client::new(ClientConfig { direct_host: true, ..ClientConfig::default() }, device(1));
    welcome(&mut host, N0, PARAMS, T);
    let peers = vec![PeerVersion { peer: peer.key.public(), version }];
    host.node_received(N0, NodeToClient::Versions { peers }, T);
    introduce(&mut host, N0, peer, true, true, T);
    join(&mut host, peer, T);
    drain(&mut host);
    host
}

#[test]
fn a_standalone_host_names_the_address_right_before_each_scene_that_has_a_manifest() {
    let peer = device(2);
    let mut host = host_with(&peer, FILES_VERSION);
    let sent = |address: &str| ClientOutput::SendReliable { peer: peer.key.public(), message: files(address) };
    assert!(host.send_scene(peer.key.public(), manifest(1), T));
    assert_eq!(drain(&mut host), [scene_sent(&peer, manifest(1))], "there is no address yet");

    assert!(host.set_files_address(Some(AT.into())));
    assert_eq!(drain(&mut host), [], "it goes with the next scene");
    assert!(host.send_scene(peer.key.public(), manifest(2), T));
    assert_eq!(drain(&mut host), [sent(AT), scene_sent(&peer, manifest(2))]);
    assert!(host.send_scene(peer.key.public(), None, T));
    assert_eq!(drain(&mut host), [scene_sent(&peer, None)], "there is nothing to fetch");

    assert!(!host.set_files_address(Some("x".repeat(MAX_FILES_ADDRESS_LEN + 1))));
    assert!(host.set_files_address(None));
    assert!(host.send_scene(peer.key.public(), manifest(1), T));
    assert_eq!(drain(&mut host), [scene_sent(&peer, manifest(1))]);
}

#[test]
fn a_visitor_of_an_older_version_is_not_sent_what_it_could_not_read() {
    let peer = device(2);
    let mut host = host_with(&peer, FILES_VERSION - 1);
    assert!(host.set_files_address(Some(AT.into())));
    assert!(host.send_scene(peer.key.public(), manifest(1), T));
    assert_eq!(drain(&mut host), [scene_sent(&peer, manifest(1))]);
}

#[test]
fn only_a_standalone_host_has_an_address() {
    assert!(!client(1).set_files_address(Some(AT.into())));
}

#[test]
fn an_address_counts_from_a_host_that_is_linked_directly_and_from_nobody_else() {
    // A relay keeps the visitor's own address from the other end, which a download would tell it.
    let peer = device(2);
    let mut relayed = client(1);
    welcome(&mut relayed, N0, PARAMS, T);
    introduce(&mut relayed, N0, &peer, true, true, T);
    relayed.link_reliable(peer.key.public(), files(AT), T);
    join(&mut relayed, &peer, T);
    drain(&mut relayed);
    relayed.link_reliable(peer.key.public(), files(AT), T);
    assert_eq!(drain(&mut relayed), []);

    // The client of a standalone host has direct links alone, as a visitor has to such a host.
    let mut direct = host_with(&peer, FILES_VERSION);
    direct.link_reliable(peer.key.public(), files(AT), T);
    assert_eq!(drain(&mut direct), [event(ClientEvent::PeerFiles { peer: peer.key.public(), address: AT.into() })]);

    // One that is too long closes the link, as whatever breaks the protocol does.
    direct.link_reliable(peer.key.public(), files(&"x".repeat(MAX_FILES_ADDRESS_LEN + 1)), T);
    assert!(drain(&mut direct).contains(&peer_left(&peer)));
}
