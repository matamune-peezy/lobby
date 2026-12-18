//! Exterior descriptions across the sandbox boundary. This local format
//! carries no indices, tessellation settings, shader programs or GPU handles.
//!
//! Each record has six bytes (shape, finish, sRGB, profile point count),
//! then little-endian signed 16-bit coordinates in 1/256 m. The origin is
//! the centre of the floor, so a side is below 256 m. Only an extrusion has a nonzero point count.
//! The renderer's most detailed templates determine the triangle charges.

/// Upper bound per building, including boxes and beams.
pub const MAX_SHAPES: usize = 512;
/// Every instance counts even when two shapes share their geometry.
pub const MAX_TRIANGLES: u32 = 32_768;
/// Largest possible description, all records with sixteen-point profiles.
pub const MAX_BYTES: usize = MAX_SHAPES * (6 + 34 * 2);

/// Bound uncommon geometry to keep one exterior from splitting the scene into hundreds of draws.
pub const MAX_TEMPLATES: usize = 16;
/// Vertices at full detail, summed across all instances.
pub const MAX_VERTICES: u32 = 65_535;

#[derive(Debug, PartialEq)]
/// Full tessellation charges and bounds.
pub struct Stats {
    /// Sum for all instances.
    pub vertices: u32,
    /// Triangles submitted at maximum resolution.
    pub triangles: u32,
    /// Low and high XYZ measured from the block corner.
    pub reach: [f32; 6],
}

/// Why a description is not allowed, with the first shape that breaks the rule.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Refusal {
    /// The rule.
    pub why: &'static str,
    /// The shape's number in the order they were drawn, from 1, and its kind.
    pub shape: Option<(usize, &'static str)>,
    /// How far it reaches out of the box, if that is the reason.
    pub beyond: Option<Beyond>,
}

/// How far a shape reaches out of the box.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Beyond {
    /// 0, 1 or 2 for x, y or z.
    pub axis: usize,
    /// Over the face with the highest coordinate, not the lowest.
    pub high: bool,
    /// In metres.
    pub by: f64,
}

impl From<&'static str> for Refusal {
    fn from(why: &'static str) -> Self {
        Self { why, shape: None, beyond: None }
    }
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let Some((number, kind)) = self.shape else { return f.write_str(self.why) };
        write!(f, "shape {number} ({kind}) ")?;
        let Some(Beyond { axis, high, by }) = self.beyond else { return write!(f, "is not allowed: {}", self.why) };
        let (face, axis) = (if high { "high" } else { "low" }, ["x", "y", "z"][axis]);
        write!(f, "is {by:.4} m beyond the {face} face of the block's box along {axis}")
    }
}

const AXES: [usize; 3] = [0, 1, 2];

/// The kinds of shapes as the writer names them.
const KINDS: [&str; 5] = ["box", "beam", "cylinder", "ellipsoid", "extrusion"];

/// Check the entire description before allowing a host or visitor to use
/// any of it. Returns full-detail costs and the reach from the lowest corner.
pub fn check(bytes: &[u8], size: [u32; 3]) -> Result<Stats, Refusal> {
    let [x, y, z] = size;
    if !(1..=232).contains(&x) || !(1..=64).contains(&y) || !(1..=232).contains(&z) {
        return Err("invalid block size".into());
    }
    if bytes.len() > MAX_BYTES {
        return Err("description too long".into());
    }
    let hi = [x as f64 * 128., y as f64 * 256., z as f64 * 128.];
    let lo = [-hi[0], 0., -hi[2]];
    let mut min = hi;
    let mut max = lo;
    let mut fits = |axis: usize, center: f64, radius: f64| {
        min[axis] = min[axis].min(center - radius);
        max[axis] = max[axis].max(center + radius);
        let (under, over) = (lo[axis] - min[axis], max[axis] - hi[axis]);
        let by = under.max(over);
        if by <= 0. { Ok(()) } else { Err(Beyond { axis, high: over >= under, by: by / 256. }) }
    };
    let mut vertices = 0;
    let mut profiles = Vec::new();
    let mut tapers = Vec::new();
    let mut rest = bytes;
    let mut count = 0;
    let mut triangles = 0;
    while !rest.is_empty() {
        count += 1;
        if count > MAX_SHAPES {
            return Err("too many shapes".into());
        }
        let (header, tail) = rest.split_first_chunk::<6>().ok_or("short header")?;
        if header[1] > 4 {
            return Err("unknown finish".into());
        }
        let points = header[5] as usize;
        let fields = match (header[0], points) {
            (0 | 3, 0) => 6,
            (1 | 2, 0) => 8,
            (4, 3..=16) => 2 + 2 * points,
            _ => return Err("unknown shape or invalid profile size".into()),
        };
        let (data, tail) = tail.split_at_checked(2 * fields).ok_or("short shape")?;
        rest = tail;
        let shape = Some((count, KINDS[header[0] as usize]));
        let refused = |why| Refusal { why, shape, beyond: None };
        let outside = |why| move |beyond| Refusal { why, shape, beyond: Some(beyond) };
        let get = |i: usize| i16::from_le_bytes([data[i * 2], data[i * 2 + 1]]) as f64;
        let (v, t) = match header[0] {
            // Box side lengths or ellipsoid radii.
            kind @ (0 | 3) => {
                for axis in AXES {
                    let r = get(3 + axis) * if kind == 0 { 0.5 } else { 1. };
                    if r <= 0. {
                        return Err(refused("every side or radius must be above zero"));
                    }
                    fits(axis, get(axis), r).map_err(outside("box or ellipsoid outside block"))?;
                }
                if kind == 0 { (24, 12) } else { (187, 288) }
            }
            // Endpoints and either a rectangular cross-section or two radii.
            kind @ (1 | 2) => {
                let [dx, dy, dz] = AXES.map(|i| get(i + 3) - get(i));
                let length = (dx * dx + dy * dy + dz * dz).sqrt();
                let (a, b) = (get(6), get(7));
                if length == 0. || a < 0. || b < 0. || a + b == 0. || (kind == 1 && a * b == 0.) {
                    return Err(refused("degenerate beam or cylinder"));
                }
                let horizontal = (dx * dx + dz * dz).sqrt();
                let (u, v) = if horizontal == 0. { (1., 0.) } else { (dz / horizontal, -dx / horizontal) };
                let across = [u, 0., v];
                let depth = [-v * dy / length, (v * dx - u * dz) / length, u * dy / length];
                for i in AXES {
                    let (r0, r1) = if kind == 1 {
                        let half = (across[i].abs() * a + depth[i].abs() * b) * 0.5;
                        (half, half)
                    } else {
                        let scale = (1. - ([dx, dy, dz][i] / length).powi(2)).max(0.).sqrt();
                        (a * scale, b * scale)
                    };
                    fits(i, get(i), r0)
                        .and_then(|()| fits(i, get(i + 3), r1))
                        .map_err(outside("beam or cylinder outside block"))?;
                }
                if kind == 1 {
                    (24, 12)
                } else {
                    if a != b && a * b != 0. && !tapers.iter().any(|&(u, v)| a * v == b * u) {
                        tapers.push((a, b));
                    }
                    if a * b == 0. { (67, 32) } else { (100, 64) }
                }
            }
            _ => {
                // Floor and roof heights, then the XZ perimeter. Every other
                // vertex must be strictly on the same side of every edge.
                // Testing only consecutive turns would accept a star polygon.
                if get(0) >= get(1) {
                    return Err(refused("its top must be above its bottom"));
                }
                fits(1, get(0), 0.).and_then(|()| fits(1, get(1), 0.)).map_err(outside("extrusion outside block"))?;
                if !profiles.contains(&&data[4..]) {
                    profiles.push(&data[4..]);
                }
                let point = |k: usize| (get(2 + 2 * k), get(3 + 2 * k));
                let mut side = 0.;
                for i in 0..points {
                    let j = (i + 1) % points;
                    let (x, z) = point(i);
                    let (u, v) = point(j);
                    fits(0, x, 0.).and_then(|()| fits(2, z, 0.)).map_err(outside("extrusion outside block"))?;
                    for k in 0..points {
                        if k == i || k == j {
                            continue;
                        }
                        let (p, q) = point(k);
                        let cross = (u - x) * (q - z) - (v - z) * (p - x);
                        if cross == 0. || side * cross < 0. {
                            return Err(refused("profile must be strictly convex"));
                        }
                        side = cross;
                    }
                }
                let n = 4 * points as u32 - 4;
                (3 * n, n)
            }
        };
        if profiles.len() + tapers.len() > MAX_TEMPLATES {
            return Err("too many profiles and tapers".into());
        }
        vertices += v;
        triangles += t;
        if vertices > MAX_VERTICES {
            return Err("too many vertices".into());
        }
        if triangles > MAX_TRIANGLES {
            return Err("too many triangles".into());
        }
    }
    let mut reach = [0.; 6];
    if count > 0 {
        for i in AXES {
            reach[i] = ((min[i] - lo[i]) / 256.) as f32;
            reach[i + 3] = ((max[i] - lo[i]) / 256.) as f32;
        }
    }
    Ok(Stats { vertices, triangles, reach })
}
