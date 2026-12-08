//! API 0.1.29 bounded companion retry. The host knows nothing about what the report means: the
//! plugin declares one step, one row label and one number, and supplies every input up front.
use super::{
    dialogs, runner,
    wire::{self, Input, Retry, RetryCondition, StepResult, INPUT_BYTES},
};
use serde_json::Value;
use std::time::Duration;

/// Alternative inputs after the first, so at most three attempts.
pub(super) const RETRY_INPUTS: usize = 2;
pub(super) const LABEL_CHARACTERS: usize = 80;
/// One bound for the whole sequence. Each attempt keeps its own 600-second pipeline bound.
pub(super) const SEQUENCE_LIMIT: Duration = Duration::from_secs(1200);

const BAD_RETRY: &str = "A companion retry needs an input, one or two alternative inputs of up to 1 MiB, a declared step, and a label of up to 80 visible characters.";
const PATH_LABEL: &str = "A companion retry label cannot look like a file path: no backslash, \"file:\", or \"/\" at the start or after a non-letter, non-digit character, except after a parenthesized screw axis such as P2(1)/c. The label [local path removed] is also refused.";

/// Request-shape checks made before any box is shown or process started.
///
/// The condition is read from the report the plugin receives, after path redaction (see
/// `runner::path_like`). A label that redaction would rewrite, or its replacement text, could
/// never name a row the companion wrote, so it is refused here rather than silently never
/// retrying. Every other label passes redaction unchanged, and so does a row carrying it.
pub(super) fn check_request(retry: &Retry, input: Option<&Input>) -> Result<(), String> {
    let label = &retry.when.label;
    if input.is_none()
        || retry.inputs.is_empty()
        || retry.inputs.len() > RETRY_INPUTS
        || retry.inputs.iter().any(|text| text.len() > INPUT_BYTES)
        || !wire::id(&retry.when.step)
        || label.chars().take(LABEL_CHARACTERS + 1).count() > LABEL_CHARACTERS
        || dialogs::display_text(label, LABEL_CHARACTERS) != *label
        || label.is_empty()
        || !retry.when.not_equal.is_finite()
    {
        return Err(BAD_RETRY.into());
    }
    if runner::path_like(label) || label == runner::REDACTED_PATH {
        return Err(PATH_LABEL.into());
    }
    Ok(())
}

/// The farthest an alternative input may place any atom from the same atom of the first input:
/// 0.1, in the input's length unit (ångströms for XYZ). The confirmation box, the SDK and
/// AUTHORING.md state the same bound.
pub(super) const MAX_DISPLACEMENT: f64 = 0.1;
/// Decimal coordinates such as 1.1 - 1.0 do not subtract exactly in binary.
const DISPLACEMENT_ROUNDING: f64 = 1e-9;

const NOT_SAME_LAYOUT: &str = "Each companion retry input must match the first input line for line, with the same atom count line, comment line, elements in the same order, and bond records; only atom coordinates may change.";
const MOVED_TOO_FAR: &str =
    "Each companion retry input may move each atom at most 0.1 Å from its position in the first input.";
const NOT_MOVED: &str =
    "Each companion retry input must move at least one atom from its position in every earlier input.";

/// One atom record: its element, its coordinates, and whether its line ended in a carriage return.
struct Atom<'a> {
    element: &'a str,
    position: [f64; 3],
    carriage_return: bool,
}

/// An atom record with fields separated by spaces or tabs only, so that no reader sees another
/// line break in it.
fn atom(line: &str) -> Option<Atom<'_>> {
    let (body, carriage_return) = match line.strip_suffix('\r') {
        Some(body) => (body, true),
        None => (line, false),
    };
    if body
        .bytes()
        .any(|byte| byte.is_ascii_whitespace() && !matches!(byte, b' ' | b'\t'))
    {
        return None;
    }
    let mut fields = body.split([' ', '\t']).filter(|field| !field.is_empty());
    let element = fields.next()?;
    let mut position = [0.0; 3];
    for value in &mut position {
        *value = fields
            .next()?
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite())?;
    }
    fields.next().is_none().then_some(Atom {
        element,
        position,
        carriage_return,
    })
}

/// The atom positions of `text` when it is `first` with only atom coordinates (and the spaces or
/// tabs between an atom's fields) changed; every other line, the line breaks included, must be
/// byte for byte the same.
fn positions(first: &str, text: &str, atom_count: usize) -> Option<Vec<[f64; 3]>> {
    let first: Vec<&str> = first.split('\n').collect();
    let lines: Vec<&str> = text.split('\n').collect();
    let atoms = 2..2 + atom_count;
    if lines.len() != first.len() || first.len() < atoms.end {
        return None;
    }
    let mut placed = Vec::with_capacity(atom_count);
    for (index, (line, expected)) in lines.iter().zip(&first).enumerate() {
        if !atoms.contains(&index) {
            if line != expected {
                return None;
            }
            continue;
        }
        let (atom, expected) = (atom(line)?, atom(expected)?);
        if atom.element != expected.element || atom.carriage_return != expected.carriage_return {
            return None;
        }
        placed.push(atom.position);
    }
    Some(placed)
}

fn distance(a: &[f64; 3], b: &[f64; 3]) -> f64 {
    a.iter()
        .zip(b)
        .map(|(a, b)| (a - b) * (a - b))
        .sum::<f64>()
        .sqrt()
}

const AMBIGUOUS_STEREO: &str =
    "Companion retry refused because the coordinates change stereochemistry or leave it ambiguous.";
type Point = [f64; 3];

fn difference(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// The most ligands a near-planar centre may have. Generous for any real coordination sphere;
/// a larger neighbourhood is declined rather than judged.
const MAX_PLANE_DEGREE: usize = 24;
/// The farthest any point of a near-planar centre may lie from its plane, in ångströms.
const PLANE_TOLERANCE: f64 = 1e-4;
/// The least root-mean-square spread, in ångströms, of a near-planar neighbourhood along its
/// second principal axis. A thinner neighbourhood describes a line or a point, not a plane.
const MIN_PLANE_SPREAD: f64 = 1e-3;
/// The farthest any ligand of a near-planar centre may lie from that centre, in ångströms.
/// Generous for any real bond; a wider neighbourhood is declined rather than judged.
const MAX_LIGAND_DISTANCE: f64 = 10.0;
/// Cyclic one-sided Jacobi sweeps for an n x 3 matrix. Convergence is quadratic, so a few
/// sweeps reach machine precision; the fixed bound keeps the cost constant.
const JACOBI_SWEEPS: usize = 32;

enum Stereo {
    Tetrahedron([usize; 4]),
    DoubleBond([usize; 4]),
    Axial([usize; 4]),
    /// A centre followed by its ligands. Every point must stay within `PLANE_TOLERANCE` of their
    /// least-squares plane, which is fitted afresh to each coordinate set (see `plane_fit`), and
    /// every ligand within `MAX_LIGAND_DISTANCE` of the centre.
    Plane(Vec<usize>),
}

/// Whether every point after the first lies within `MAX_LIGAND_DISTANCE` of the first.
fn within_reach(points: &[usize], positions: &[Point]) -> bool {
    let Some(&centre) = points.first() else {
        return false;
    };
    points
        .iter()
        .all(|&i| distance(&positions[i], &positions[centre]) <= MAX_LIGAND_DISTANCE)
}

/// Singular values and right singular vectors of the n x 3 matrix whose rows are `rows`, by
/// cyclic one-sided Jacobi rotations applied to the matrix itself, so small singular values keep
/// their accuracy instead of being squared as in the covariance. `vectors[k]` belongs to
/// `values[k]`. The input must be finite and of moderate magnitude.
fn singular_values(mut rows: Vec<Point>) -> ([f64; 3], [Point; 3]) {
    // Columns of `v` accumulate the rotations, so column k is the k-th right singular vector.
    let mut v = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    for _ in 0..JACOBI_SWEEPS {
        let mut rotated = false;
        for (p, q) in [(0, 1), (0, 2), (1, 2)] {
            let (mut alpha, mut beta, mut gamma) = (0.0, 0.0, 0.0);
            for row in &rows {
                alpha += row[p] * row[p];
                beta += row[q] * row[q];
                gamma += row[p] * row[q];
            }
            if gamma == 0.0 || gamma.abs() <= f64::EPSILON * (alpha * beta).sqrt() {
                continue;
            }
            rotated = true;
            let zeta = (beta - alpha) / (2.0 * gamma);
            // The smaller rotation angle, with sign(0) = +1 so equal norms still rotate;
            // `hypot` keeps a huge `zeta` from overflowing.
            let sign = if zeta < 0.0 { -1.0 } else { 1.0 };
            let t = sign / (zeta.abs() + zeta.hypot(1.0));
            let c = 1.0 / t.hypot(1.0);
            let s = t * c;
            for row in rows.iter_mut().chain(v.iter_mut()) {
                let (kp, kq) = (row[p], row[q]);
                row[p] = c * kp - s * kq;
                row[q] = s * kp + c * kq;
            }
        }
        if !rotated {
            break;
        }
    }
    let values = [0, 1, 2].map(|k| rows.iter().map(|row| row[k] * row[k]).sum::<f64>().sqrt());
    let vectors = [0, 1, 2].map(|k| [v[0][k], v[1][k], v[2][k]]);
    (values, vectors)
}

/// The least-squares plane through `points`: its centroid (relative to the first point), its unit normal, and the
/// root-mean-square spread along its second principal axis, all in ångströms. The fit runs on
/// coordinates centred on the centroid and scaled by their largest extent. `None` when any value
/// is not finite or the points coincide.
fn plane_fit(points: &[usize], positions: &[Point]) -> Option<(Point, Point, f64)> {
    if points.len() < 3 {
        return None;
    }
    let count = points.len() as f64;
    // Work in the frame of the centre atom so a distant origin cannot swamp the geometry.
    let origin = positions[points[0]];
    let local: Vec<Point> = points
        .iter()
        .map(|&i| difference(positions[i], origin))
        .collect();
    if local.iter().flatten().any(|value| !value.is_finite()) {
        return None;
    }
    let mut centroid = [0.0; 3];
    for point in &local {
        for (sum, value) in centroid.iter_mut().zip(point) {
            *sum += value;
        }
    }
    let centroid = centroid.map(|sum| sum / count);
    let offsets: Vec<Point> = local
        .iter()
        .map(|&point| difference(point, centroid))
        .collect();
    if offsets.iter().flatten().any(|value| !value.is_finite()) {
        return None;
    }
    let scale = offsets
        .iter()
        .flatten()
        .fold(0.0_f64, |largest, value| largest.max(value.abs()));
    if scale == 0.0 || !scale.is_finite() {
        return None;
    }
    let scaled = offsets
        .iter()
        .map(|offset| offset.map(|value| value / scale))
        .collect();
    let (values, vectors) = singular_values(scaled);
    let mut order = [0, 1, 2];
    order.sort_unstable_by(|&a, &b| values[a].total_cmp(&values[b]));
    let normal = vectors[order[0]];
    let length = dot(normal, normal).sqrt();
    let spread = values[order[1]] * scale / count.sqrt();
    if !length.is_finite() || length == 0.0 || !spread.is_finite() {
        return None;
    }
    Some((centroid, normal.map(|value| value / length), spread))
}

impl Stereo {
    /// A near-planar check over `points`, the centre first.
    fn plane(points: Vec<usize>) -> Result<Self, &'static str> {
        if points.len() < 3 || points.len() > MAX_PLANE_DEGREE + 1 {
            return Err(AMBIGUOUS_STEREO);
        }
        Ok(Self::Plane(points))
    }

    fn sign(&self, positions: &[Point]) -> Result<Option<bool>, &'static str> {
        let value = match self {
            Self::Plane(points) => {
                if !within_reach(points, positions) {
                    return Err(AMBIGUOUS_STEREO);
                }
                let (centroid, normal, spread) =
                    plane_fit(points, positions).ok_or(AMBIGUOUS_STEREO)?;
                if spread < MIN_PLANE_SPREAD {
                    return Err(AMBIGUOUS_STEREO);
                }
                for &i in points {
                    let local =
                        difference(difference(positions[i], positions[points[0]]), centroid);
                    let height = dot(local, normal);
                    if !height.is_finite() || height.abs() > PLANE_TOLERANCE {
                        return Err(AMBIGUOUS_STEREO);
                    }
                }
                return Ok(None);
            }
            Self::Tetrahedron(indices) => {
                let [a, b, c, d] = indices.map(|i| positions[i]);
                // Signed volume in cubic ångströms; d is the centre for a pyramid.
                dot(difference(a, d), cross(difference(b, d), difference(c, d))) / 6.0
            }
            Self::DoubleBond(indices) | Self::Axial(indices) => {
                let [a, b, c, d] = indices.map(|i| positions[i]);
                let axis = difference(c, b);
                let left = cross(axis, difference(a, b));
                let right = cross(axis, difference(d, c));
                // E/Z is the sign of cos(dihedral): an ordinary planar alkene has |cos| = 1.
                // A collinear substituent gives a zero normal and an undefined dihedral.
                let left_area = dot(left, left).sqrt();
                let right_area = dot(right, right).sqrt();
                if left_area < 1e-4 || right_area < 1e-4 {
                    return Err(AMBIGUOUS_STEREO);
                }
                if matches!(self, Self::Axial(_)) {
                    // Axial handedness is the sign of sin(dihedral) along the terminal axis.
                    dot(cross(left, right), axis)
                        / (left_area * right_area * dot(axis, axis).sqrt())
                } else {
                    dot(left, right) / (left_area * right_area)
                }
            }
        };
        if !value.is_finite() {
            return Err(AMBIGUOUS_STEREO);
        }
        Ok((value.abs() > 1e-4).then_some(value.is_sign_positive()))
    }
}

fn stereo_checks(
    first: &str,
    origin: &[Point],
) -> Result<Vec<(Stereo, Option<bool>)>, &'static str> {
    let mut neighbours = vec![Vec::new(); origin.len()];
    let mut double_degree = vec![0; origin.len()];
    let mut doubles = Vec::new();
    let mut lines = first.lines().skip(2);
    let elements: Vec<_> = lines
        .by_ref()
        .take(origin.len())
        .map(|line| line.split_ascii_whitespace().next().ok_or(NOT_SAME_LAYOUT))
        .collect::<Result<_, _>>()?;
    let mut leaf_identity = vec![None; origin.len()];
    // composition() has already validated the zero-based bond records and their endpoints.
    for line in lines.filter(|line| !line.trim().is_empty()) {
        let mut fields = line.split_ascii_whitespace();
        let a: usize = fields
            .next()
            .and_then(|s| s.parse().ok())
            .ok_or(NOT_SAME_LAYOUT)?;
        let b: usize = fields
            .next()
            .and_then(|s| s.parse().ok())
            .ok_or(NOT_SAME_LAYOUT)?;
        let order = fields.next().ok_or(NOT_SAME_LAYOUT)?;
        for (i, other) in [(a, b), (b, a)] {
            neighbours[i].push(other);
            // Only single-atom ligands can be proved equivalent from their element and bond
            // alone. X marks a connection point whose identity can depend on its index.
            leaf_identity[i] =
                (neighbours[i].len() == 1 && elements[i] != "X").then_some((elements[i], order));
        }
        if order == "D" {
            doubles.push((a, b));
            double_degree[a] += 1;
            double_degree[b] += 1;
        }
    }
    if neighbours.iter().all(Vec::is_empty) {
        return Err("Companion retry requires bond records in the first input to verify connectivity and stereochemistry.");
    }
    let mut checks = Vec::new();
    let equivalent =
        |a: usize, b: usize| leaf_identity[a].is_some() && leaf_identity[a] == leaf_identity[b];
    for (i, adjacent) in neighbours.iter_mut().enumerate() {
        adjacent.sort_unstable();
        if adjacent.windows(2).any(|pair| pair[0] == pair[1]) {
            return Err(AMBIGUOUS_STEREO);
        }
        let indices = match *adjacent.as_slice() {
            [a, b, c, d] => [a, b, c, d],
            [a, b, c, ..] => [a, b, c, i],
            _ => continue,
        };
        // Preserve every element's drawn handedness, even for an ordinary pyramidal amine.
        // A planar original with three neighbours has no handedness to preserve. With four, an
        // alternative must remain planar because its configuration is ambiguous. With five or
        // more, a centre whose whole neighbourhood fits one plane is judged by that plane alone;
        // any other must keep the drawn handedness of its first three neighbours.
        let centre = Stereo::Tetrahedron(indices);
        let sign = centre.sign(origin)?;
        if adjacent.len() >= 5 {
            if adjacent.len() > MAX_PLANE_DEGREE {
                return Err(AMBIGUOUS_STEREO);
            }
            let mut points = vec![i];
            points.extend_from_slice(adjacent);
            if !within_reach(&points, origin) {
                return Err(AMBIGUOUS_STEREO);
            }
            let plane = Stereo::plane(points)?;
            if plane.sign(origin).is_ok() {
                checks.push((plane, None));
                continue;
            }
            if sign.is_none() {
                return Err(AMBIGUOUS_STEREO);
            }
        }
        if sign.is_some() || adjacent.len() >= 4 {
            checks.push((centre, sign));
        }
    }
    let interior = |i: usize| double_degree[i] == 2 && neighbours[i].len() == 2;
    let equivalent_leaves = |end: usize, inward: usize| {
        let mut ligands = neighbours[end].iter().copied().filter(|&i| i != inward);
        matches!((ligands.next(), ligands.next(), ligands.next()), (Some(a), Some(b), None) if equivalent(a, b))
    };
    for (a, d) in doubles {
        // Only start at a terminal bond. A cumulated chain is visited from each end at most,
        // independently of bond record order. Measure the two terminal planes once.
        let (b, first_inner) = if interior(a) { (d, a) } else { (a, d) };
        if interior(b) {
            continue;
        }
        let (mut last_inner, mut c) = (b, first_inner);
        let mut length = 1;
        while interior(c) {
            let next = if neighbours[c][0] == last_inner {
                neighbours[c][1]
            } else {
                neighbours[c][0]
            };
            (last_inner, c) = (c, next);
            length += 1;
        }
        if neighbours[b].len() == 1
            || neighbours[c].len() == 1
            || (length > 1
                && (b >= c
                    || equivalent_leaves(b, first_inner)
                    || equivalent_leaves(c, last_inner)))
        {
            continue;
        }
        // Avoid quadratic expansion of an untrusted high-degree bond graph. Each stored
        // torsion in a normal alkene has one of at most two substituents at either end.
        if (neighbours[b].len() - 1).saturating_mul(neighbours[c].len() - 1)
            > first.len().saturating_sub(checks.len())
        {
            return Err("The companion retry input defines too many double-bond torsions.");
        }
        for &a in neighbours[b].iter().filter(|&&a| a != first_inner) {
            for &d in neighbours[c].iter().filter(|&&d| d != last_inner) {
                let indices = [a, b, c, d];
                let torsion = if length % 2 == 0 {
                    Stereo::Axial(indices)
                } else {
                    Stereo::DoubleBond(indices)
                };
                let sign = torsion.sign(origin)?.ok_or(AMBIGUOUS_STEREO)?;
                checks.push((torsion, Some(sign)));
            }
        }
    }
    Ok(checks)
}

/// Every alternative must be the first input with only atom coordinates changed (see `positions`),
/// must move no atom more than `MAX_DISPLACEMENT` from the first input, and must move at least one
/// atom from where every earlier input has it. Returns the inputs in attempt order.
pub(super) fn variants(first: &Input, retry: &Retry) -> Result<Vec<Input>, String> {
    let expected = dialogs::composition(first)?;
    let origin = positions(&first.text, &first.text, expected.atom_count).ok_or(NOT_SAME_LAYOUT)?;
    let stereo = stereo_checks(&first.text, &origin)?;
    let mut inputs = vec![first.clone()];
    let mut placed = vec![origin.clone()];
    for text in &retry.inputs {
        let input = Input {
            extension: first.extension,
            text: text.clone(),
        };
        let atoms =
            positions(&first.text, &input.text, expected.atom_count).ok_or(NOT_SAME_LAYOUT)?;
        if atoms.iter().zip(&origin).any(|(atom, start)| {
            let moved = distance(atom, start);
            moved.is_nan() || moved > MAX_DISPLACEMENT + DISPLACEMENT_ROUNDING
        }) {
            return Err(MOVED_TOO_FAR.into());
        }
        if placed.contains(&atoms) {
            return Err(NOT_MOVED.into());
        }
        for (centre, sign) in &stereo {
            if centre.sign(&atoms)? != *sign {
                return Err(AMBIGUOUS_STEREO.into());
            }
        }
        placed.push(atoms);
        inputs.push(input);
    }
    Ok(inputs)
}

/// The value of the one row labelled `condition.label` in the report of step `condition.step`.
///
/// The row is looked up only at `json.tables[i].rows[j]`: `json` must be an object whose `tables`
/// is an array; a table that is not an object with a `rows` array, and a row that is not an
/// object, contributes no rows. A row matches when its `label` is a string equal to the declared
/// label. Exactly one row across all tables must match. Its `value` must be a JSON number or a
/// string whose trimmed text parses as a decimal number, and the number must be finite.
/// A step that is absent, or appears more than once, yields no value.
pub(super) fn reading(steps: &[StepResult], condition: &RetryCondition) -> Option<f64> {
    let mut reports = steps.iter().filter(|step| step.id == condition.step);
    let report = reports.next()?;
    if reports.next().is_some() {
        return None;
    }
    let mut matches = report
        .json
        .get("tables")?
        .as_array()?
        .iter()
        .filter_map(|table| table.get("rows")?.as_array())
        .flatten()
        .filter(|row| row.get("label").and_then(Value::as_str) == Some(condition.label.as_str()));
    let row = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    let value = row.get("value")?;
    value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse().ok())
        .filter(|value: &f64| value.is_finite())
}

/// The plugin's poor-result condition: a readable finite value other than the declared number.
pub(super) fn wants_retry(steps: &[StepResult], condition: &RetryCondition) -> bool {
    reading(steps, condition).is_some_and(|value| value != condition.not_equal)
}

/// Run attempt 0, then the next variant only while the previous attempt completed and `retry`
/// holds for it, up to `variants` (never more than three). Earlier completed attempts are dropped
/// here, so the caller can only open the final one. `attempt` returns whether the host started it
/// (its first companion step launched) along with its outcome. An error, including a refusal before
/// a later attempt starts, ends the sequence and is returned as is.
///
/// Returns the number of attempts started and the final outcome. The first attempt always counts:
/// it is the one the click approved, and the result names its input. A later attempt that ended
/// before its first step started is not counted, so the count still names the last input that ran.
pub(super) fn run_sequence<A, E>(
    variants: usize,
    mut attempt: impl FnMut(usize) -> (bool, Result<A, E>),
    mut retry: impl FnMut(&A) -> bool,
) -> (usize, Result<A, E>) {
    let variants = variants.clamp(1, RETRY_INPUTS + 1);
    let mut started = 0;
    loop {
        let index = started;
        let (launched, outcome) = attempt(index);
        // A completed attempt ran its steps, so it started.
        if index == 0 || launched || outcome.is_ok() {
            started += 1;
        }
        match outcome {
            Ok(completed) if started < variants && retry(&completed) => drop(completed),
            outcome => return (started, outcome),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authoring_describes_pattern_cost_and_path_label_rule() {
        let docs = include_str!("../../../../../docs/plugin-architecture/AUTHORING.md");
        assert!(docs.contains("a negated class 2 + floor(items / 8)"));
        assert!(docs.contains("`/` at the start or after a non-letter, non-digit character"));
        assert!(docs.contains("a parenthesized screw axis such as `P2(1)/c`"));
        assert!(
            PATH_LABEL.contains("\"/\" at the start or after a non-letter, non-digit character")
        );
        assert!(PATH_LABEL.contains("a parenthesized screw axis such as P2(1)/c"));
    }

    fn check(first: &str, alternatives: Vec<String>) -> Result<Vec<Input>, String> {
        let first = Input {
            extension: wire::Extension::Xyz,
            text: first.to_owned(),
        };
        variants(
            &first,
            &Retry {
                inputs: alternatives,
                when: RetryCondition {
                    step: "build".into(),
                    label: "Quality".into(),
                    not_equal: 0.0,
                },
            },
        )
    }

    // A rigid translation preserves the geometry and meets the distinct-input requirement.
    fn translated(first: &str) -> String {
        let mut lines: Vec<_> = first.split('\n').map(str::to_owned).collect();
        let count = lines[0].parse::<usize>().unwrap();
        for line in &mut lines[2..2 + count] {
            let atom = atom(line).unwrap();
            let [x, y, z] = atom.position;
            *line = format!("{} {} {y} {z}", atom.element, x + 0.01);
        }
        lines.join("\n")
    }

    #[test]
    fn bondless_xyz_cannot_establish_stereo_for_a_retry() {
        let xyz = "2\n\nC 0 0 0\nF 1 0 0\n\n";
        let error = check(xyz, vec![xyz.replace("F 1", "F 1.01")]).unwrap_err();
        assert!(error.contains("bond records") && error.contains("connectivity"));
    }

    #[test]
    fn pyramidal_retries_preserve_the_volume_relative_to_the_centre() {
        for element in ["Sb", "Bi", "P", "As", "S", "Se"] {
            let first = format!(
                "4\n\n{element} 0 0 0.02\nF 1 0 0\nCl 0 1 0\nC -1 -1 0\n0 3 S\n0 1 S\n0 2 S\n"
            );
            assert!(check(&first, vec![first.replace("0.02", "0.03")]).is_ok());
            assert!(check(&first, vec![translated(&first)]).is_ok(), "{element}");
            for height in ["-0.02", "0.000001"] {
                assert_eq!(
                    check(&first, vec![first.replace("0.02", height)]).unwrap_err(),
                    AMBIGUOUS_STEREO,
                    "{element}"
                );
            }
        }
        let ammonia = "4\n\nN 0 0 0.02\nH 1 0 0\nH 0 1 0\nH -1 -1 0\n0 1 S\n0 2 S\n0 3 S\n";
        assert_eq!(
            check(ammonia, vec![ammonia.replace("0.02", "-0.02")]).unwrap_err(),
            AMBIGUOUS_STEREO
        );
    }

    #[test]
    fn substituted_aziridine_preserves_pyramidal_nitrogen() {
        // The ring fluorine distinguishes the two paths around the ring from nitrogen.
        let first = "5\n\nN 0 0 0.02\nC -0.75 -0.6 0\nC 0.75 -0.6 0\nC 0 1.4 0\nF 1.4 -1 1\n0 3 S\n1 2 S\n0 1 S\n2 4 S\n0 2 S\n";
        let valid = translated(first);
        assert!(check(first, vec![valid.clone()]).is_ok());
        for height in ["-0.02", "0.000001"] {
            let changed = first.replace("N 0 0 0.02", &format!("N 0 0 {height}"));
            assert_eq!(
                check(first, vec![valid.clone(), changed]).unwrap_err(),
                AMBIGUOUS_STEREO
            );
        }
    }

    #[test]
    fn planar_amide_nitrogen_can_move_within_its_plane() {
        let first = "5\n\nN 0 0 0\nC 1.3 0 0\nO 1.9 1 0\nH -0.5 0.9 0\nC -0.7 -1.2 0\n1 2 D\n0 3 S\n0 1 S\n0 4 S\n";
        assert!(check(first, vec![first.replace("N 0 0 0", "N 0.04 0 0")]).is_ok());
    }

    #[test]
    fn higher_coordination_uses_the_first_three_neighbours_in_atom_order() {
        let first = "6\n\nFe 0 0 0.02\nCl 1 0 0\nCl 0 1 0\nCl -1 -1 0\nCl 0 0 1\nCl 0 0 -1\n0 4 S\n0 2 S\n0 5 S\n0 3 S\n0 1 S\n";
        assert!(check(first, vec![translated(first)]).is_ok());
        assert_eq!(
            check(first, vec![first.replace("Fe 0 0 0.02", "Fe 0 0 -0.02")]).unwrap_err(),
            AMBIGUOUS_STEREO
        );
    }

    #[test]
    fn an_overflowing_volume_cannot_qualify_as_near_planar() {
        let first = "4\n\nN 0 0 0\nF 1e200 0 0\nCl 0 1e200 0\nC 0 0 1e200\n0 1 S\n0 2 S\n0 3 S\n";
        let moved = first.replace("N 0 0 0", "N 0 0 0.01");
        assert_eq!(check(first, vec![moved]).unwrap_err(), AMBIGUOUS_STEREO);
    }

    #[test]
    fn allene_retries_preserve_the_handedness_across_the_terminal_planes() {
        let first = "7\n\nC -1 0 0\nC 0 0 0\nC 1 0 0\nF -2 1 0\nH -2 -1 0\nCl 2 0 0.04\nH 2 0 -0.04\n0 1 D\n2 1 D\n0 3 S\n2 5 S\n0 4 S\n2 6 S\n";
        let valid = first.replace("F -2 1", "F -2 1.02");
        assert!(check(first, vec![valid.clone()]).is_ok());
        let inverted = first
            .replace("Cl 2 0 0.04", "Cl 2 0 -0.04")
            .replace("H 2 0 -0.04", "H 2 0 0.04");
        assert_eq!(
            check(first, vec![valid, inverted]).unwrap_err(),
            AMBIGUOUS_STEREO
        );

        // Equivalent H ligands at one end remove the axial stereocentre.
        let symmetric = first.replace("F -2", "H -2");
        let planar = symmetric
            .replace("2 0 0.04", "2 0.04 0")
            .replace("2 0 -0.04", "2 -0.04 0");
        assert!(check(&symmetric, vec![planar]).is_ok());

        // A third cumulated double bond restores coplanar terminal substituents (E/Z).
        let triene = "6\n\nC -1 0 0\nC 0 0 0\nC 1 0 0\nC 2 0 0\nF -2 1 0\nCl 3 0.04 0\n2 3 D\n2 1 D\n0 1 D\n0 4 S\n3 5 S\n";
        assert!(check(triene, vec![triene.replace("F -2 1", "F -2 1.02")]).is_ok());
        assert_eq!(
            check(triene, vec![triene.replace("0.04", "-0.04")]).unwrap_err(),
            AMBIGUOUS_STEREO
        );

        let ketene =
            "5\n\nC -1 0 0\nC 0 0 0\nO 1 0 0\nF -2 1 0\nH -2 -1 0\n0 1 D\n2 1 D\n0 3 S\n0 4 S\n";
        assert!(check(ketene, vec![ketene.replace("F -2 1", "F -2 1.02")]).is_ok());
    }

    #[test]
    fn tetrahedral_retries_preserve_an_initially_defined_signed_volume() {
        // Four distinct ligands in a fixed order. The Br height sets the sign.
        let flat =
            "5\n\nC 0 0 0\nF 1 0 0\nCl 0 1 0\nH -1 0 0\nBr 0 -1 0.02\n0 1 S\n0 2 S\n0 3 S\n0 4 S\n";
        let height = |z: &str| flat.replace("Br 0 -1 0.02", &format!("Br 0 -1 {z}"));
        for z in ["-0.02", "0.000001"] {
            assert_eq!(check(flat, vec![height(z)]).unwrap_err(), AMBIGUOUS_STEREO);
        }
        assert!(check(flat, vec![translated(flat)]).is_ok());
        assert!(check(&height("0.000001"), vec![height("0.000002")]).is_ok());
        let tetra = "5\n\nC 0 0 0\nF 1 1 1\nCl -1 -1 1\nH -1 1 -1\nBr 1 -1 -1\n0 4 S\n0 1 S\n0 3 S\n0 2 S\n";
        assert!(check(tetra, vec![tetra.replace("F 1 1 1", "F 1 1 1.03")]).is_ok());
    }

    #[test]
    fn near_planar_four_coordinate_centres_stay_near_planar() {
        let flat =
            "5\n\nC 0 0 0\nF 1 0 0\nCl 0 1 0\nH -1 0 0\nBr 0 -1 0.0001\n0 1 S\n0 2 S\n0 3 S\n0 4 S\n";
        let height = |z: &str| flat.replace("Br 0 -1 0.0001", &format!("Br 0 -1 {z}"));
        for (original, alternative) in [("0.0001", "-0.02"), ("-0.0001", "0.02")] {
            assert_eq!(
                check(&height(original), vec![height(alternative)]).unwrap_err(),
                AMBIGUOUS_STEREO
            );
        }
        assert!(check(&height("0.0001"), vec![height("-0.0001")]).is_ok());
    }

    #[test]
    fn near_planar_five_coordinate_centres_check_every_ligand() {
        let first = "6\n\nFe 0 0 0\nCl 1 0 0\nCl 0 1 0\nCl -1 0 0\nCl 0 -1 0\nCl 1 1 0\n0 1 S\n0 2 S\n0 3 S\n0 4 S\n0 5 S\n";
        assert!(check(first, vec![translated(first)]).is_ok());
        for (ligand, moved) in [
            ("Cl 1 0 0", "Cl 1 0 0.02"),
            ("Cl 0 1 0", "Cl 0 1 0.02"),
            ("Cl -1 0 0", "Cl -1 0 0.02"),
            ("Cl 0 -1 0", "Cl 0 -1 0.02"),
            ("Cl 1 1 0", "Cl 1 1 0.02"),
        ] {
            let moved = first.replace(ligand, moved);
            assert_eq!(check(first, vec![moved]).unwrap_err(), AMBIGUOUS_STEREO);
        }
    }

    #[test]
    fn near_planar_plane_uses_ligands_beyond_a_collinear_first_triple() {
        let first = "6\n\nFe 0 0 0\nCl 1 0 0\nCl -1 0 0\nCl 2 0 0\nCl 0 1 0\nCl 0 -1 0\n0 1 S\n0 2 S\n0 3 S\n0 4 S\n0 5 S\n";
        assert!(check(first, vec![translated(first)]).is_ok());
        for (ligand, moved) in [
            ("Cl 1 0 0", "Cl 1 0 0.02"),
            ("Cl -1 0 0", "Cl -1 0 0.02"),
            ("Cl 2 0 0", "Cl 2 0 0.02"),
            ("Cl 0 1 0", "Cl 0 1 0.02"),
            ("Cl 0 -1 0", "Cl 0 -1 0.02"),
        ] {
            let moved = first.replace(ligand, moved);
            assert_eq!(check(first, vec![moved]).unwrap_err(), AMBIGUOUS_STEREO);
        }
    }

    #[test]
    fn every_double_bond_substituent_pair_preserves_its_torsion_in_every_retry() {
        let cis =
            "5\n\nC 0 0 0\nC 1 0 0\nF 0 1 0\nCl 1 1 0\nH 1 -0.02 0\n0 1 D\n0 2 S\n1 3 S\n1 4 S\n";
        let valid = cis.replace("Cl 1 1 0", "Cl 1 1.04 0");
        assert!(check(cis, vec![valid.clone()]).is_ok());
        for h in ["H 1 0.02 0", "H 1 0.000001 0.02", "H 1 0 0"] {
            let changed = cis.replace("H 1 -0.02 0", h);
            assert_eq!(
                check(cis, vec![valid.clone(), changed]).unwrap_err(),
                AMBIGUOUS_STEREO
            );
        }
        let ambiguous = cis.replace("H 1 -0.02 0", "H 1 0 0.02");
        assert_eq!(
            check(&ambiguous, vec![valid]).unwrap_err(),
            AMBIGUOUS_STEREO
        );
    }

    // Square planar Fe with a fifth in-plane ligand inside the square.
    const SQUARE: &str = "6\n\nFe 0 0 0\nCl 1 0 0\nCl -1 0 0\nCl 0 1 0\nCl 0 -1 0\nCl 0.5 0.5 0\n0 1 S\n0 2 S\n0 3 S\n0 4 S\n0 5 S\n";

    fn plane_of(first: &str, centre: usize) -> Result<Stereo, &'static str> {
        let count = first.split('\n').next().unwrap().parse().unwrap();
        let origin = positions(first, first, count).unwrap();
        for (check, _) in stereo_checks(first, &origin)? {
            if let Stereo::Plane(ref points) = check {
                if points.contains(&centre) {
                    return Ok(check);
                }
            }
        }
        panic!("no plane check");
    }

    #[test]
    fn near_planar_centre_with_collinear_first_ligands_is_accepted() {
        let first = "6\n\nFe 0 0 0\nCl 1 0 0\nCl -1 0 0\nCl 2 0 0\nCl 0.3 1 0\nCl 0.3 -1 0\n0 1 S\n0 2 S\n0 3 S\n0 4 S\n0 5 S\n";
        assert!(check(first, vec![translated(first)]).is_ok());
        let moved = first.replace("Cl 0.3 1 0", "Cl 0.3 1.05 0");
        assert!(check(first, vec![moved]).is_ok());
    }

    #[test]
    fn near_planar_interior_point_may_move_within_the_tolerance() {
        let moved = SQUARE.replace("Cl 0.5 0.5 0", "Cl 0.5 0.5 0.00008");
        assert!(check(SQUARE, vec![moved]).is_ok());
        // The fitted plane follows a lifted point part of the way; 0.0002 Å leaves it about
        // 0.00014 Å from the fit.
        let too_far = SQUARE.replace("Cl 0.5 0.5 0", "Cl 0.5 0.5 0.0002");
        assert_eq!(check(SQUARE, vec![too_far]).unwrap_err(), AMBIGUOUS_STEREO);
    }

    #[test]
    fn nearly_collinear_neighbourhood_is_not_a_plane() {
        let first = "6\n\nFe 0 0 0\nCl 1 0 0\nCl -1 0 0\nCl 2 0 0\nCl -2 0 0\nCl 0.5 1e-12 0\n0 1 S\n0 2 S\n0 3 S\n0 4 S\n0 5 S\n";
        assert_eq!(
            check(first, vec![translated(first)]).unwrap_err(),
            AMBIGUOUS_STEREO
        );
    }

    #[test]
    fn near_planar_fit_follows_a_retry_that_stays_within_the_tolerance() {
        // Every atom stays within 0.0001 Å of the original plane, though the triangle through
        // any three of them tilts.
        let moved = SQUARE
            .replace("Fe 0 0 0", "Fe 0 0 -0.00008")
            .replace("Cl 1 0 0", "Cl 1 0 0.00008");
        assert!(check(SQUARE, vec![moved]).is_ok());
        // Moving one ligand outward within the plane is accepted.
        let outward = SQUARE.replace("Cl 0 -1 0", "Cl 0 -1.05 0");
        assert!(check(SQUARE, vec![outward]).is_ok());
    }

    #[test]
    fn near_planar_point_beyond_the_tolerance_is_declined() {
        // A saddle keeps the fitted plane at z = 0, so each lifted ligand lies 0.0002 Å from it.
        let saddle = SQUARE
            .replace("Cl 1 0 0", "Cl 1 0 0.0002")
            .replace("Cl -1 0 0", "Cl -1 0 0.0002")
            .replace("Cl 0 1 0", "Cl 0 1 -0.0002")
            .replace("Cl 0 -1 0", "Cl 0 -1 -0.0002");
        assert_eq!(
            check(SQUARE, vec![saddle.clone()]).unwrap_err(),
            AMBIGUOUS_STEREO
        );
        let plane = plane_of(SQUARE, 0).unwrap();
        let placed = positions(SQUARE, &saddle, 6).unwrap();
        assert_eq!(plane.sign(&placed), Err(AMBIGUOUS_STEREO));
        let half = saddle.replace("0.0002", "0.00009");
        assert!(check(SQUARE, vec![half]).is_ok());
    }

    #[test]
    fn thin_neighbourhoods_are_not_planes() {
        // A 2e-12 Å baseline with a third point 0.05 Å away spans only a line.
        let positions: Vec<Point> = vec![[0.0, 0.0, 0.0], [2e-12, 0.0, 0.0], [1e-12, 0.05, 0.0]];
        let plane = Stereo::plane(vec![0, 1, 2]).unwrap();
        assert_eq!(plane.sign(&positions), Err(AMBIGUOUS_STEREO));
        let first = "6\n\nFe 0 0 0\nCl 2e-12 0 0\nCl 1e-12 0.05 0\nCl 0 0.02 0\nCl 2e-12 0.03 0\nCl 1e-12 0.04 0\n0 1 S\n0 2 S\n0 3 S\n0 4 S\n0 5 S\n";
        assert_eq!(
            check(first, vec![translated(first)]).unwrap_err(),
            AMBIGUOUS_STEREO
        );
        // Coincident or non-finite points have no plane at all.
        let point = vec![[1.0, 2.0, 3.0]; 3];
        assert_eq!(plane.sign(&point), Err(AMBIGUOUS_STEREO));
        let huge = vec![[1e200, 0.0, 0.0], [0.0, 1e200, 0.0], [0.0, 0.0, 0.0]];
        assert_eq!(plane.sign(&huge), Err(AMBIGUOUS_STEREO));
        let nan = vec![[f64::NAN, 0.0, 0.0], [0.0, 1.0, 0.0], [1.0, 0.0, 0.0]];
        assert_eq!(plane.sign(&nan), Err(AMBIGUOUS_STEREO));
    }

    // Rotates `first` rigidly about the origin by `angle` about the x axis, then `turn` about z.
    fn rotated(first: &str, angle: f64, turn: f64) -> String {
        let mut lines: Vec<_> = first.split('\n').map(str::to_owned).collect();
        let count = lines[0].parse::<usize>().unwrap();
        for line in &mut lines[2..2 + count] {
            let atom = atom(line).unwrap();
            let [x, y, z] = atom.position;
            let (y, z) = (
                y * angle.cos() - z * angle.sin(),
                y * angle.sin() + z * angle.cos(),
            );
            let (x, y) = (
                x * turn.cos() - y * turn.sin(),
                x * turn.sin() + y * turn.cos(),
            );
            *line = format!("{} {x} {y} {z}", atom.element);
        }
        lines.join("\n")
    }

    #[test]
    fn tilted_and_rotated_planar_centres_are_accepted() {
        for (angle, turn) in [(0.7, 0.3), (1.2, -2.0), (std::f64::consts::FRAC_PI_2, 0.0)] {
            let tilted = rotated(SQUARE, angle, turn);
            assert!(check(&tilted, vec![translated(&tilted)]).is_ok(), "{angle}");
            // A small rigid tilt of the whole plane is still planar.
            assert!(
                check(&tilted, vec![rotated(SQUARE, angle + 0.02, turn)]).is_ok(),
                "{angle}"
            );
            let collinear = "6\n\nFe 0 0 0\nCl 1 0 0\nCl -1 0 0\nCl 2 0 0\nCl 0.3 1 0\nCl 0.3 -1 0\n0 1 S\n0 2 S\n0 3 S\n0 4 S\n0 5 S\n";
            let tilted = rotated(collinear, angle, turn);
            assert!(check(&tilted, vec![translated(&tilted)]).is_ok(), "{angle}");
        }
        let lifted = rotated(SQUARE, 0.7, 0.3).replace("Fe 0 0 0", "Fe 0 0 0.02");
        assert_eq!(
            check(&rotated(SQUARE, 0.7, 0.3), vec![lifted]).unwrap_err(),
            AMBIGUOUS_STEREO
        );
    }

    // Five ligands on 2 Å arms around an in-plane Fe.
    const WHEEL: &str = "6\n\nFe 0 0 0\nCl 2 0 0\nCl 0 2 0\nCl -2 0 0\nCl 0 -2 0\nCl 1.4142 1.4142 0\n0 1 S\n0 2 S\n0 3 S\n0 4 S\n0 5 S\n";

    // Moves every atom of `first` by `offset`.
    fn shifted(first: &str, offset: Point) -> String {
        let mut lines: Vec<_> = first.split('\n').map(str::to_owned).collect();
        let count = lines[0].parse::<usize>().unwrap();
        for line in &mut lines[2..2 + count] {
            let atom = atom(line).unwrap();
            let [x, y, z] = atom.position;
            *line = format!(
                "{} {} {} {}",
                atom.element,
                x + offset[0],
                y + offset[1],
                z + offset[2]
            );
        }
        lines.join("\n")
    }

    #[test]
    fn near_planar_centre_moved_within_the_tolerance_is_judged_by_its_plane() {
        // The tetrahedron of the centre and its first three ligands reaches 0.000107 Å³, while
        // every point stays within 0.0000667 Å of the fitted plane.
        let moved = WHEEL.replace("Fe 0 0 0", "Fe 0 0 0.00008");
        assert!(check(WHEEL, vec![moved.clone()]).is_ok());
        let plane = plane_of(WHEEL, 0).unwrap();
        assert!(matches!(plane, Stereo::Plane(ref points) if points[0] == 0));
        assert_eq!(plane.sign(&positions(WHEEL, &moved, 6).unwrap()), Ok(None));
        for height in ["0.0002", "0.02", "-0.02"] {
            let lifted = WHEEL.replace("Fe 0 0 0", &format!("Fe 0 0 {height}"));
            assert_eq!(
                check(WHEEL, vec![lifted]).unwrap_err(),
                AMBIGUOUS_STEREO,
                "{height}"
            );
        }
    }

    // Regular hexagon in the plane x + y + z = 0, centred on one of its own vertices.
    fn hexagon() -> String {
        let u = [1.0 / 2f64.sqrt(), -1.0 / 2f64.sqrt(), 0.0];
        let w = [1.0 / 6f64.sqrt(), 1.0 / 6f64.sqrt(), -2.0 / 6f64.sqrt()];
        let vertex = |k: usize| {
            let a = k as f64 * std::f64::consts::FRAC_PI_3;
            [0, 1, 2].map(|i| a.cos() * u[i] + a.sin() * w[i])
        };
        let first = vertex(0);
        let mut text = String::from("6\n\n");
        for k in 0..6 {
            let p = vertex(k);
            let element = if k == 0 { "Fe" } else { "Cl" };
            text.push_str(&format!(
                "{element} {} {} {}\n",
                p[0] - first[0],
                p[1] - first[1],
                p[2] - first[2]
            ));
        }
        text.push_str("0 1 S\n0 2 S\n0 3 S\n0 4 S\n0 5 S\n");
        text
    }

    #[test]
    fn regular_hexagon_in_a_diagonal_plane_is_planar() {
        let first = hexagon();
        assert!(plane_of(&first, 0).is_ok());
        assert!(check(&first, vec![translated(&first)]).is_ok());
        let turned = rotated(&first, 0.7, 0.3);
        let result = check(&turned, vec![shifted(&turned, [0.03, -0.02, 0.05])]);
        assert!(result.is_ok(), "{result:?} {turned}");
    }

    #[test]
    fn jacobi_converges_for_equal_norm_non_orthogonal_columns() {
        let rows = vec![[1.0, 0.6, 0.0], [0.0, 0.8, 0.0]];
        let (values, vectors) = singular_values(rows);
        let mut sorted = values;
        sorted.sort_by(|a, b| b.partial_cmp(a).unwrap());
        assert!((sorted[0] - 1.6f64.sqrt()).abs() < 1e-12, "{values:?}");
        assert!((sorted[1] - 0.4f64.sqrt()).abs() < 1e-12, "{values:?}");
        assert!(sorted[2].abs() < 1e-12, "{values:?}");
        for (a, b) in [(0, 1), (0, 2), (1, 2)] {
            assert!(dot(vectors[a], vectors[b]).abs() < 1e-12);
        }
    }

    #[test]
    fn collinear_points_far_apart_have_no_second_axis() {
        let positions: Vec<Point> = (0..6)
            .map(|k| {
                let t = f64::from(k) * 10_000.0;
                [t, 4.0 * t, 9.0 * t]
            })
            .collect();
        let points: Vec<usize> = (0..6).collect();
        let (_, _, spread) = plane_fit(&points, &positions).unwrap();
        assert!(spread < 1e-9, "{spread}");
        assert_eq!(
            Stereo::plane(points).unwrap().sign(&positions),
            Err(AMBIGUOUS_STEREO)
        );
    }

    #[test]
    fn distant_translation_keeps_collinear_ligands_collinear() {
        let line = "6\n\nFe 0 0 0\nCl 2 0 0\nCl 1 0 0\nCl -1 0 0\nCl -2 0 0\nCl 0.5 0 0\n0 1 S\n0 2 S\n0 3 S\n0 4 S\n0 5 S\n";
        let moved = line.replace("Cl 1 0 0", "Cl 1.058 0 0");
        for offset in [[0.0; 3], [1e14, 1e14, 1e14]] {
            let first = shifted(line, offset);
            let retry = shifted(&moved, offset);
            assert_eq!(
                check(&first, vec![retry]).unwrap_err(),
                AMBIGUOUS_STEREO,
                "{offset:?}"
            );
        }
    }

    #[test]
    fn planar_set_translated_by_a_million_is_accepted() {
        let moved = WHEEL.replace("Fe 0 0 0", "Fe 0 0 0.00008");
        let offset = [1e6, -1e6, 1e6];
        let first = shifted(WHEEL, offset);
        assert!(check(&first, vec![shifted(&moved, offset)]).is_ok());
    }

    #[test]
    fn translated_and_rotated_planar_sets_are_accepted() {
        let moved = WHEEL.replace("Fe 0 0 0", "Fe 0 0 0.00008");
        for offset in [[0.0, 0.0, 0.0], [1000.0, -2500.0, 400.0], [-1e5, 3e4, 7e4]] {
            for (angle, turn) in [(0.0, 0.0), (0.7, 0.3), (1.2, -2.0)] {
                let first = shifted(&rotated(WHEEL, angle, turn), offset);
                let retry = shifted(&rotated(&moved, angle, turn), offset);
                assert!(
                    check(&first, vec![translated(&first), retry]).is_ok(),
                    "{offset:?} {angle}"
                );
                let lifted = shifted(
                    &rotated(&WHEEL.replace("Fe 0 0 0", "Fe 0 0 0.02"), angle, turn),
                    offset,
                );
                assert_eq!(
                    check(&first, vec![lifted]).unwrap_err(),
                    AMBIGUOUS_STEREO,
                    "{offset:?} {angle}"
                );
            }
        }
    }

    #[test]
    fn near_planar_neighbour_beyond_reach_is_declined() {
        let near = WHEEL.replace("Cl 1.4142 1.4142 0", "Cl 6.7 6.7 0");
        assert!(check(&near, vec![translated(&near)]).is_ok());
        let far = WHEEL.replace("Cl 1.4142 1.4142 0", "Cl 7.5 7.5 0");
        assert_eq!(
            check(&far, vec![translated(&far)]).unwrap_err(),
            AMBIGUOUS_STEREO
        );
        // A non-planar centre with a distant ligand is declined as well.
        let tilted = far.replace("Cl 0 -2 0", "Cl 0 -2 1");
        assert_eq!(
            check(&tilted, vec![translated(&tilted)]).unwrap_err(),
            AMBIGUOUS_STEREO
        );
        // The bound also holds for a retry that carries a ligand past it.
        let edge = WHEEL.replace("Cl 1.4142 1.4142 0", "Cl 7.06 7.06 0");
        assert!(check(&edge, vec![translated(&edge)]).is_ok());
        let pushed = edge.replace("Cl 7.06 7.06 0", "Cl 7.1 7.1 0");
        assert_eq!(check(&edge, vec![pushed]).unwrap_err(), AMBIGUOUS_STEREO);
    }

    #[test]
    fn oversized_near_planar_neighbourhood_is_declined() {
        let count = 40_000;
        let mut first = format!("{}\n\nFe 0 0 0\n", count + 1);
        for i in 1..=count {
            first.push_str(&format!("Cl {i} 0 0\n"));
        }
        for i in 1..=count {
            first.push_str(&format!("0 {i} S\n"));
        }
        let origin = positions(&first, &first, count + 1).unwrap();
        assert_eq!(stereo_checks(&first, &origin).err(), Some(AMBIGUOUS_STEREO));
        let points: Vec<usize> = (0..=count).collect();
        assert_eq!(Stereo::plane(points).err(), Some(AMBIGUOUS_STEREO));
        // The bound itself is accepted when the neighbourhood is planar.
        let mut wheel = format!("{}\n\nFe 0 0 0\n", MAX_PLANE_DEGREE + 1);
        for i in 0..MAX_PLANE_DEGREE {
            let angle = i as f64 * std::f64::consts::TAU / MAX_PLANE_DEGREE as f64;
            wheel.push_str(&format!("Cl {} {} 0\n", angle.cos(), angle.sin()));
        }
        for i in 1..=MAX_PLANE_DEGREE {
            wheel.push_str(&format!("0 {i} S\n"));
        }
        assert!(plane_of(&wheel, 0).is_ok());
    }
}
