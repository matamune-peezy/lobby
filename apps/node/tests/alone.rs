//! The node is one folder that could be lifted out of this repository.

use std::fs;
use std::path::Path;

/// What the node may use of the project: its own crates, and the two it shares with everything else.
const OWN: [&str; 4] = ["mv-node", "mv-node-core", "mv-interest", "mv-ws"];
const SHARED: [&str; 2] = ["mv-proto", "mv-identity"];

#[test]
fn the_node_uses_its_own_crates_the_protocol_and_the_identities_and_nothing_else() {
    let here = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut manifests = vec![here.join("Cargo.toml")];
    manifests.extend(
        fs::read_dir(here)
            .expect("the node's folder")
            .map(|entry| entry.expect("an entry of it").path().join("Cargo.toml"))
            .filter(|manifest| manifest.is_file()),
    );
    assert_eq!(manifests.len(), OWN.len(), "a crate came or went: {manifests:?}");
    for manifest in manifests {
        let text = fs::read_to_string(&manifest).expect("a manifest");
        for line in text.lines().filter(|line| line.starts_with("mv-") || line.contains("path =")) {
            let name = line.split(['.', ' ', '=']).next().unwrap_or_default();
            assert!(
                (OWN.contains(&name) || SHARED.contains(&name)) && !line.contains("path ="),
                "{} depends on something outside the node: {line}",
                manifest.display()
            );
        }
    }
}
