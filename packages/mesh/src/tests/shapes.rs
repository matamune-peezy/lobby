use crate::shapes::MAX_SHAPES;

fn check(bytes: &[u8], size: [u32; 3]) -> Result<u32, &'static str> {
    crate::shapes::check(bytes, size).map(|data| data.triangles).map_err(|refusal| refusal.why)
}

const SIZE: [u32; 3] = [20, 40, 20];
fn shape(kind: u8, data: &[i16]) -> Vec<u8> {
    let points = if kind == 4 { (data.len() - 2) / 2 } else { 0 };
    let mut bytes = vec![kind, 2, 255, 100, 0, points as u8];
    bytes.extend(data.iter().flat_map(|v| (v * 256).to_le_bytes()));
    bytes
}

#[test]
fn charge_geometry_and_check_the_complete_solid() {
    let cube = shape(0, &[0, 20, 0, 20, 40, 20]);
    assert_eq!(check(&cube, SIZE), Ok(12));
    assert_eq!(check(&shape(1, &[-8, 2, 0, 8, 18, 0, 2, 2]), SIZE), Ok(12));
    assert_eq!(check(&shape(2, &[0, 0, 0, 0, 30, 0, 10, 0]), SIZE), Ok(32));
    assert_eq!(check(&shape(2, &[0, 0, 0, 0, 30, 0, 10, 5]), SIZE), Ok(64));
    assert_eq!(check(&shape(3, &[0, 20, 0, 10, 20, 10]), SIZE), Ok(288));
    for bad in [
        shape(0, &[0, 20, 0, 20, 41, 20]),
        shape(1, &[0, 0, 0, 5, 5, 0, 2, 2]),
        shape(2, &[0, 0, 0, 10, 20, 0, 1, 1]),
        shape(2, &[0, 1, 0, 0, 1, 0, 1, 1]),
        shape(3, &[1, 20, 0, 10, 20, 10]),
    ] {
        assert!(check(&bad, SIZE).is_err());
    }
}

#[test]
fn reject_crossings_degeneracies_and_out_of_box_extrusions() {
    for good in [shape(4, &[0, 8, -4, 2, 0, -4, 4, 2]), shape(4, &[0, 8, 4, 2, 0, -4, -4, 2])] {
        assert_eq!(check(&good, SIZE), Ok(8));
    }
    for bad in [
        shape(4, &[0, 2, 0, 0, 1, 1]),
        shape(4, &[0, 2, 0, 0, 1, 1, 2, 2]),
        shape(4, &[0, 2, 0, 5, 3, -4, -5, 1, 5, 1, -3, -4]),
        shape(4, &[0, 2, 0, 0, 2, 0, 0, 11]),
        shape(4, &[0, 2, 0, 0, 2, 0, 2, 0, 1, 1]),
    ] {
        assert!(check(&bad, SIZE).is_err());
    }
}

#[test]
fn enforce_each_budget_and_reject_truncation() {
    let mut cube = shape(0, &[0, 20, 0, 10, 30, 10]);
    assert_eq!(check(&cube.repeat(MAX_SHAPES), SIZE), Ok(6144));
    assert_eq!(check(&cube.repeat(MAX_SHAPES + 1), SIZE), Err("too many shapes"));
    assert_eq!(check(&shape(3, &[0, 10, 0, 1, 1, 1]).repeat(114), SIZE), Err("too many triangles"));
    for i in 1..cube.len() {
        assert!(check(&cube[..i], SIZE).is_err());
    }
    for at in [0, 1, 5] {
        let old = cube[at];
        cube[at] = 255;
        assert!(check(&cube, SIZE).is_err());
        cube[at] = old;
    }
}

#[test]
fn repeated_templates_are_free_but_distinct_tapers_are_bounded() {
    let mut bytes = Vec::new();
    for i in 1i16..=16 {
        let mut record = shape(2, &[0, 1, 0, 0, 20, 0, 2, 1]);
        record[20..22].copy_from_slice(&i.to_le_bytes());
        bytes.extend(record);
    }
    assert_eq!(check(&bytes.repeat(2), SIZE), Ok(2048));
    bytes.extend(shape(2, &[0, 1, 0, 0, 20, 0, 2, 1]));
    assert_eq!(check(&bytes, SIZE), Err("too many profiles and tapers"));
}

#[test]
fn reach_is_measured_from_the_corner_and_reported_costs_are_untrusted() {
    let bytes = shape(0, &[0, 1, 0, 2, 2, 4]);
    assert_eq!(crate::place::place(24, 12, &bytes, SIZE).unwrap().reach, [9., 0., 8., 11., 2., 12.]);
    assert!(crate::place::place(24, 0, &bytes, SIZE).is_err());
    assert!(crate::place::place(0, 12, &bytes, SIZE).is_err());
}

#[test]
fn a_refusal_names_the_first_shape_that_breaks_the_rule_and_how_far_it_reaches() {
    let said = |shapes: &[Vec<u8>]| crate::shapes::check(&shapes.concat(), SIZE).unwrap_err().to_string();
    let good = shape(0, &[0, 20, 0, 20, 40, 20]);
    let beyond = |what: &str, face: &str, axis: &str| {
        format!("shape {what} m beyond the {face} face of the block's box along {axis}")
    };
    let too_high = shape(0, &[0, 6, 0, 1, 72, 1]);
    assert_eq!(said(&[good.clone(), too_high.clone()]), beyond("2 (box) is 30.0000", "low", "y"));
    assert_eq!(said(&[shape(3, &[0, 20, 8, 1, 1, 3]), too_high]), beyond("1 (ellipsoid) is 1.0000", "high", "z"));
    assert_eq!(said(&[shape(2, &[-9, 1, 0, -9, 5, 0, 2, 2])]), beyond("1 (cylinder) is 1.0000", "low", "x"));
    assert_eq!(said(&[shape(4, &[0, 42, 0, 0, 1, 1, 0, 1])]), beyond("1 (extrusion) is 2.0000", "high", "y"));
    assert_eq!(
        said(&[good, shape(4, &[2, 2, 0, 0, 1, 1, 0, 1])]),
        "shape 2 (extrusion) is not allowed: its top must be above its bottom"
    );
}
