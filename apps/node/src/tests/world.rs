use super::*;
use crate::node_id;

/// A published list of the nodes with these names, each 32 equal bytes.
fn list_of(names: &[u8]) -> String {
    let node = |name: &u8| format!(r#"{{ "id": "{}", "url": "wss://{name}.example" }}"#, hex(&[*name; 32]));
    format!(r#"{{ "nodes": [{}] }}"#, names.iter().map(node).collect::<Vec<_>>().join(","))
}

#[test]
fn the_published_list_is_the_world_file_beside_the_page() {
    let url = |page: &str| {
        let list = PublishedList::of_world_file(&format!(r#"{{ "page": "{page}", "nodes": [] }}"#));
        list.map(|list| list.expect("a list to follow").url)
    };
    for (page, list) in [
        ("https://world.example/", "https://world.example/world.json"),
        ("https://world.example", "https://world.example/world.json"),
        ("https://world.example:8443/a/b/", "https://world.example:8443/a/b/world.json"),
        ("https://world.example/a/index.html?b=/c/#/d/", "https://world.example/a/world.json"),
        ("http://127.0.0.1:8080/", "http://127.0.0.1:8080/world.json"),
        ("http://localhost:8080/", "http://localhost:8080/world.json"),
        ("http://[::1]:8080/", "http://[::1]:8080/world.json"),
    ] {
        assert_eq!(url(page).as_deref(), Ok(list), "{page}");
    }
    for page in [
        "http://world.example/",
        "http://192.168.1.20/",
        "http://localhost.world.example/",
        "http://localhost@world.example/",
        "ws://127.0.0.1/",
        "file:///etc/",
        "/",
        "",
    ] {
        assert!(url(page).unwrap_err().contains("is neither an https address nor"), "{page}");
    }
}

#[test]
fn a_world_file_without_a_page_has_nothing_to_follow() {
    assert!(PublishedList::of_world_file(&list_of(&[1])).unwrap().is_none());
    assert!(PublishedList::of_world_file(r#"{ "page": 7, "nodes": [] }"#).is_err());
}

#[test]
fn a_published_list_has_from_1_to_64_nodes_none_twice_and_each_with_an_address() {
    assert_eq!(published_world(&list_of(&[2, 1])), Ok(World::plain(vec![node_id([1; 32]), node_id([2; 32])])));
    let most: Vec<u8> = (0..64).collect();
    assert_eq!(published_world(&list_of(&most)).unwrap().nodes().len(), 64);

    let too_many: Vec<u8> = (0..65).collect();
    for (text, reason) in [
        ("<!doctype html>".to_owned(), "it is not JSON"),
        (r#"{ "page": "https://world.example/" }"#.to_owned(), "it has no list"),
        (list_of(&[]), "it lists 0 nodes"),
        (list_of(&too_many), "it lists 65 nodes"),
        (list_of(&[1, 2, 1]), "it lists a node twice"),
        (list_of(&[1]).replace("01", "1"), "the \"id\" of node 1"),
        (list_of(&[1, 2]).replace("wss://2.", "https://2."), "the \"url\" of node 2"),
        (list_of(&[1]).replace("url", "address"), "the \"url\" of node 1"),
    ] {
        let error = published_world(&text).unwrap_err();
        assert!(error.starts_with(reason), "{error}");
    }
    // The same name in other letters is the same name.
    let twice = list_of(&[0xab, 0xcd]).replace(&"cd".repeat(32), &"AB".repeat(32));
    assert_eq!(published_world(&twice).unwrap_err(), "it lists a node twice");
}

/// `packages/engine/tests/world-list.test.mjs` has the same examples, so that nodes, hosts and pages
/// agree about which list is in order.
#[test]
fn the_address_of_a_node_is_one_that_hosts_and_pages_take_too() {
    for url in [
        "wss://node.example",
        "ws://127.0.0.1:7700/ws",
        "wss://node.example:443/a/b?c=d&e=%20",
        "wss://node.example?c=d",
        "ws://[::1]:7700",
        "ws://[2001:DB8::1]/",
        "ws://localhost:65535",
        "wss://my_node-1.3com.Example/",
    ] {
        assert!(is_address(url), "{url}");
        let uri: Uri = url.parse().unwrap();
        assert!(uri.host().is_some_and(|host| !host.is_empty()), "{url}");
    }
    for url in [
        "",
        "node.example",
        "https://node.example",
        "WSS://node.example",
        " wss://node.example",
        "wss://",
        "wss:///ws",
        "wss://?a",
        "wss://:443",
        "wss://node example",
        "wss://node.example/a b",
        "wss://node.example/#a",
        "wss://node.example\\ws",
        "wss://n\u{f6}de.example",
        "wss://me@node.example",
        "wss://node..example",
        "wss://node.example.",
        "wss://node.example:",
        "wss://node.example:port",
        "wss://node.example:+443",
        "wss://node.example:65536",
        "wss://127.1",
        "wss://127.0.0.256",
        "wss://127.0.0.01",
        "wss://0x7f.0.0.1",
        "wss://node.0x7f",
        "wss://::1",
        "wss://[::1",
        "wss://[::g]",
        "wss://[127.0.0.1]",
    ] {
        assert!(!is_address(url), "{url}");
    }
}

#[test]
fn each_change_is_told_once_and_nothing_while_all_is_as_it_was() {
    let (me, other) = (node_id([1; 32]), node_id([2; 32]));
    let mut held = Held { url: "URL".into(), id: me, world: World::plain(vec![me, other]), failing: false };
    let plain = |nodes: &[NodeId]| Ok(World::plain(nodes.to_vec()));
    let nothing = (None, Vec::new());

    assert_eq!(held.heard(plain(&[other, me])), nothing, "the same list in another order");

    let (nodes, lines) = held.heard(Err("it is asleep".into()));
    assert_eq!((nodes, lines.len()), (None, 1));
    assert!(lines[0].starts_with("warning: ") && lines[0].ends_with(": it is asleep"), "{lines:?}");
    assert_eq!(held.heard(Err("it is on fire".into())), nothing);

    // It works again, and has changed meanwhile.
    let (nodes, lines) = held.heard(plain(&[other]));
    assert_eq!(nodes, Some(World::plain(vec![other])));
    assert_eq!(lines[0], "the list of nodes at URL can be read again");
    assert!(lines[1].contains("URL: 1 in all, and not this one (0101"), "{lines:?}");
    assert_eq!(held.heard(plain(&[other])), nothing);

    let (nodes, lines) = held.heard(plain(&[me, other]));
    assert_eq!(nodes, Some(World::plain(vec![me, other])));
    assert_eq!(lines, ["took the list of nodes at URL: 2 in all, this one among them"]);

    // The next time it fails is told again, and so is its end, though the list is the same.
    assert_eq!(held.heard(Err("it is asleep".into())).1.len(), 1);
    assert_eq!(held.heard(plain(&[me, other])), (None, vec!["the list of nodes at URL can be read again".to_owned()]));
}

#[test]
fn the_wait_between_two_readings_is_the_one_given_give_or_take_an_eighth() {
    let mut pace = Pace { every: Duration::from_secs(120), retry: FIRST_RETRY };
    for reading in 0..1000 {
        let wait = pace.next_wait(reading % 7 == 0);
        assert!((Duration::from_secs(105)..=Duration::from_secs(135)).contains(&wait), "{wait:?}");
    }
}

#[test]
fn a_list_that_has_never_been_read_is_asked_for_sooner_and_then_less_and_less_often() {
    let about = |pace: &mut Pace, read: bool, seconds: u64| {
        let usual = Duration::from_secs(seconds);
        let wait = pace.next_wait(read);
        assert!((usual * 7 / 8..=usual * 9 / 8).contains(&wait), "{wait:?} and not about {usual:?}");
    };
    let mut pace = Pace { every: Duration::from_secs(120), retry: FIRST_RETRY };
    for seconds in [5, 10, 20, 40, 80, 120, 120] {
        about(&mut pace, false, seconds);
    }
    // Once it was read, a failure is no reason to hurry: there is a list to go by.
    let mut pace = Pace { every: Duration::from_secs(120), retry: FIRST_RETRY };
    for (read, seconds) in [(false, 5), (true, 120), (false, 120), (false, 120)] {
        about(&mut pace, read, seconds);
    }
    // Nobody waits longer than was asked for.
    let mut pace = Pace { every: Duration::from_secs(1), retry: FIRST_RETRY };
    about(&mut pace, false, 1);
}

#[test]
fn over_https_every_redirect_has_to_stay_on_https() {
    let followed = |page: &str| PublishedList::of_world_file(&format!(r#"{{ "page": "{page}" }}"#)).unwrap().unwrap();
    let agent = followed("https://world.example/").agent();
    assert!(agent.config().https_only());
    // The rule is checked for each address before anybody is connected to.
    let error = agent.get("http://127.0.0.1:1/").call().unwrap_err();
    assert!(matches!(error, ureq::Error::RequireHttpsOnly(_)), "{error}");
    assert_eq!(followed("http://127.0.0.1/").agent().config().max_redirects(), 0);
}

/// A published list of the nodes with these names and the areas in `areas`, the JSON of a list of them.
fn list_with_areas(names: &[u8], areas: &str) -> String {
    let list = list_of(names);
    format!(r#"{}, "areas": {areas} }}"#, list.strip_suffix(" }").unwrap())
}

/// An area of districts (2, 0) to (5, 3) for the nodes with these names, with `rest` after its members.
fn area(name: &str, nodes: &[u8], rest: &str) -> String {
    let nodes: Vec<String> = nodes.iter().map(|node| format!(r#""{}""#, hex(&[*node; 32]))).collect();
    format!(r#"{{ "name": "{name}", "districts": [2, 0, 5, 3], "nodes": [{}]{rest} }}"#, nodes.join(", "))
}

/// The harbour and the docks as `published_world` should read them: the harbour with every rule given and the
/// docks with none.
fn harbour_and_docks() -> Vec<Area> {
    vec![
        Area {
            name: "harbour".into(),
            first: District { x: 2, z: 0 },
            last: District { x: 5, z: 3 },
            nodes: vec![node_id([1; 32]), node_id([0xab; 32])],
            rules: GroundRules { margin: 20, gap: 30, max_side: 200 },
        },
        Area {
            name: "docks".into(),
            first: District { x: -7, z: -3 },
            last: District { x: -2, z: -2 },
            nodes: vec![node_id([2; 32])],
            rules: GroundRules::OPEN,
        },
    ]
}

#[test]
fn a_world_file_hands_out_areas_with_the_rules_they_give_and_the_usual_ones_for_the_rest() {
    let nodes = vec![node_id([1; 32]), node_id([2; 32]), node_id([3; 32]), node_id([0xab; 32])];
    // Names in either case, and whole numbers however they are written.
    let text = list_with_areas(
        &[1, 2, 3, 0xab],
        &format!(
            r#"[ {{ "name": "harbour", "districts": [2, 0, 5.0, 3e0], "nodes": ["{}", "{}"],
                    "rules": {{ "margin": 20, "gap": 30, "maxSide": 200 }} }},
                 {{ "name": "docks", "districts": [-7, -3, -2, -2], "nodes": ["{}"] }} ]"#,
            hex(&[1; 32]),
            "AB".repeat(32),
            hex(&[2; 32])
        ),
    );
    let world = World::new(nodes.clone(), harbour_and_docks()).unwrap();
    assert_eq!(published_world(&text), Ok(world.clone()));
    assert_eq!(crate::world_file(&text), Ok(world));
    assert_eq!(world_of(nodes.clone(), &serde_json::json!({ "areas": [] })), Ok(World::plain(nodes.clone())));

    // Rules left out are the usual ones, and the longest side is what the margin leaves room for.
    for (rules, expected) in [
        ("", GroundRules::OPEN),
        (r#", "rules": {}"#, GroundRules::OPEN),
        (r#", "rules": { "margin": 20 }"#, GroundRules { margin: 20, gap: 10, max_side: 216 }),
        (r#", "rules": { "gap": 40 }"#, GroundRules { margin: 12, gap: 40, max_side: 232 }),
        (r#", "rules": { "maxSide": 100 }"#, GroundRules { margin: 12, gap: 10, max_side: 100 }),
    ] {
        let world = published_world(&list_with_areas(&[1, 2], &format!("[{}]", area("harbour", &[1], rules)))).unwrap();
        assert_eq!(world.areas()[0].rules, expected, "{rules}");
    }
}

#[test]
fn an_area_of_another_shape_is_refused_with_what_is_wrong() {
    let one = hex(&[1; 32]);
    let with = |area: &str| list_with_areas(&[1, 2], &format!("[{area}]"));
    let harbour = |rest: &str| with(&area("harbour", &[1], rest));
    let districts =
        |districts: &str| with(&format!(r#"{{ "name": "a", "districts": {districts}, "nodes": ["{one}"] }}"#));
    let nodes = |nodes: &str| with(&format!(r#"{{ "name": "a", "districts": [2, 0, 5, 3], "nodes": {nodes} }}"#));
    let rule = |member: &str, value: &str| harbour(&format!(r#", "rules": {{ "{member}": {value} }}"#));
    for (text, reason) in [
        (list_with_areas(&[1], "{}"), r#"its "areas" are not a list"#),
        (list_with_areas(&[1], "null"), r#"its "areas" are not a list"#),
        (with(r#""harbour""#), "area 1: it is not an object"),
        (with(r#"[2, 0, 5, 3]"#), "area 1: it is not an object"),
        (harbour(r#", "colour": "blue""#), r#"area 1: it has a member "colour" that it may not have"#),
        (harbour(r#", "Rules": {}"#), r#"area 1: it has a member "Rules" that it may not have"#),
        (with(&format!(r#"{{ "districts": [2, 0, 5, 3], "nodes": ["{one}"] }}"#)), r#"area 1: its "name" is not text"#),
        (
            with(&format!(r#"{{ "name": 7, "districts": [2, 0, 5, 3], "nodes": ["{one}"] }}"#)),
            r#"area 1: its "name" is not"#,
        ),
        (with(&format!(r#"{{ "name": "a", "nodes": ["{one}"] }}"#)), r#"area 1: its "districts" are not four whole"#),
        (districts("[2, 0, 5]"), r#"area 1: its "districts" are not four"#),
        (districts("[2, 0, 5, 3, 4]"), r#"area 1: its "districts" are not four"#),
        (districts(r#"[2, 0, 5, "3"]"#), r#"area 1: its "districts" are not four"#),
        (districts("[2, 0, 5, 3.5]"), r#"area 1: its "districts" are not four"#),
        (districts("[2, 0, 5, 2147483648]"), r#"area 1: its "districts" are not four"#),
        (districts(r#"{ "x0": 2 }"#), r#"area 1: its "districts" are not four"#),
        (with(r#"{ "name": "a", "districts": [2, 0, 5, 3] }"#), r#"area 1: its "nodes" are not a list"#),
        (nodes(&format!(r#""{one}""#)), r#"area 1: its "nodes" are not a list"#),
        (nodes(&format!(r#"["{one}", "0a"]"#)), r#"area 1: node 2 of its "nodes" is not 64 hex digits"#),
        (nodes(&format!(r#"[{{ "id": "{one}" }}]"#)), r#"area 1: node 1 of its "nodes" is not 64 hex digits"#),
        (harbour(r#", "rules": []"#), r#"area 1: its "rules" are not an object"#),
        (harbour(r#", "rules": null"#), r#"area 1: its "rules" are not an object"#),
        (rule("height", "64"), r#"area 1: its "rules": it has a member "height" that it may not have"#),
        (rule("max_side", "64"), r#"area 1: its "rules": it has a member "max_side" that"#),
        (rule("margin", "-1"), r#"area 1: its "margin" is not a whole number of metres"#),
        (rule("margin", "20.5"), r#"area 1: its "margin" is not a whole number"#),
        (rule("gap", r#""20""#), r#"area 1: its "gap" is not a whole number"#),
        (rule("maxSide", "65536"), r#"area 1: its "maxSide" is not a whole number"#),
        (rule("maxSide", "true"), r#"area 1: its "maxSide" is not a whole number"#),
        // The second area is the one that is said to be wrong.
        (
            list_with_areas(&[1, 2], &format!("[{}, {}]", area("a", &[1], ""), r#"{ "name": "b" }"#)),
            r#"area 2: its "districts" are not four"#,
        ),
    ] {
        let error = published_world(&text).unwrap_err();
        assert!(error.starts_with(reason), "{error} and not {reason}, for {text}");
        assert_eq!(crate::world_file(&text).unwrap_err(), error);
    }
}

#[test]
fn areas_that_break_a_rule_are_refused_whole_and_the_area_is_named() {
    let at = |name: &str, districts: &str, nodes: &[u8]| area(name, nodes, "").replace("[2, 0, 5, 3]", districts);
    for (areas, reason) in [
        (
            vec![at("harbour", "[2, 0, 5, 3]", &[1]), at("docks", "[5, 3, 6, 6]", &[2])],
            "harbour and docks share ground",
        ),
        (vec![at("harbour", "[-1, -1, 0, 0]", &[1])], "harbour: the four districts around the start of the world"),
        (vec![at("harbour", "[5, 0, 2, 3]", &[1])], "harbour: the first district of an area has the lowest"),
        (vec![at("harbour", "[2, 0, 66, 3]", &[1])], "harbour: an area spans at most 64 districts"),
        (vec![at("harbour", "[2, 0, 5, 3]", &[9])], "harbour: each of its nodes is on the world's list"),
        (vec![at("harbour", "[2, 0, 5, 3]", &[1, 1])], "harbour: each of its nodes is on the world's list"),
        (vec![at("harbour", "[2, 0, 5, 3]", &[])], "harbour: an area has 1 to 8 nodes"),
        (vec![at("harbour", "[2, 0, 5, 3]", &[1]), at("docks", "[7, 0, 8, 3]", &[1])], "docks: a node is in one area"),
        (
            vec![at("harbour", "[2, 0, 5, 3]", &[1]), at("harbour", "[7, 0, 8, 3]", &[2])],
            "two areas are called harbour",
        ),
        (vec![at("Harbour", "[2, 0, 5, 3]", &[1])], "an area's name is 1 to 32 of a to z"),
        (vec![area("harbour", &[1], r#", "rules": { "margin": 70 }"#)], "a margin is 4 to 64 m, and this one is 70"),
        // So large a margin leaves no room for a side, and is refused as a margin all the same.
        (vec![area("harbour", &[1], r#", "rules": { "margin": 65535 }"#)], "a margin is 4 to 64 m"),
        (vec![area("harbour", &[1], r#", "rules": { "gap": 3 }"#)], "a gap is 4 to 64 m, and this one is 3"),
        (vec![area("harbour", &[1], r#", "rules": { "maxSide": 233 }"#)], "the longest side is 1 to 232 m"),
        (
            vec![area("harbour", &[1], r#", "rules": { "margin": 20, "maxSide": 217 }"#)],
            "the longest side is 1 to 216 m",
        ),
        (vec![area("harbour", &[1], r#", "rules": { "maxSide": 0 }"#)], "the longest side is 1 to"),
        (
            vec![at("harbour", "[2, 0, 5, 3]", &[1, 2]), at("docks", "[7, 0, 8, 3]", &[3])],
            "a world with areas keeps at least one node in no area, for open ground",
        ),
    ] {
        let text = list_with_areas(&[1, 2, 3], &format!("[{}]", areas.join(", ")));
        let error = published_world(&text).unwrap_err();
        assert!(error.starts_with("its areas break a rule: "), "{error}");
        assert!(error.contains(reason), "{error} and not {reason}");
    }
}

#[test]
fn a_world_whose_areas_break_a_rule_leaves_the_node_with_the_world_it_had() {
    let (me, other) = (node_id([1; 32]), node_id([0xab; 32]));
    let nodes = vec![node_id([1; 32]), node_id([2; 32]), node_id([3; 32]), other];
    let world = World::new(nodes.clone(), harbour_and_docks()).unwrap();
    let mut held = Held { url: "URL".into(), id: me, world: World::plain(nodes.clone()), failing: false };

    let (taken, lines) = held.heard(Ok(world.clone()));
    assert_eq!(taken.as_ref(), Some(&world));
    assert_eq!(
        lines,
        ["took the list of nodes at URL: 4 in all, this one among them, and 2 areas: harbour (this one's), docks"]
    );

    // A list whose areas break a rule is not read, and the world held stays.
    let broken =
        list_with_areas(&[1, 2, 3, 0xab], &format!("[{}]", area("harbour", &[1], r#", "rules": { "gap": 3 }"#)));
    let (taken, lines) = held.heard(published_world(&broken));
    assert_eq!((taken, lines.len()), (None, 1));
    assert!(
        lines[0].starts_with("warning: ")
            && lines[0].ends_with("its areas break a rule: a gap is 4 to 64 m, and this one is 3")
    );
    assert_eq!(held.world, world);

    // The same areas in another order, with their nodes in another order, are the same world.
    let mut areas = harbour_and_docks();
    areas.reverse();
    areas[1].nodes.reverse();
    let (taken, lines) = held.heard(Ok(World::new(nodes.clone(), areas).unwrap()));
    assert_eq!((taken, lines), (None, vec!["the list of nodes at URL can be read again".to_owned()]));

    // Other rules are another world, and so is the same list without areas.
    let mut areas = harbour_and_docks();
    areas[0].rules.gap = 31;
    assert!(held.heard(Ok(World::new(nodes.clone(), areas).unwrap())).0.is_some());
    let (taken, lines) = held.heard(Ok(World::plain(nodes.clone())));
    assert_eq!(taken, Some(World::plain(nodes)));
    assert_eq!(lines, ["took the list of nodes at URL: 4 in all, this one among them"]);
}
