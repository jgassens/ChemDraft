/// Rounding slack for a product that should be a whole number of pixels: binary floating point can
/// land a hair above it, which must not round up a whole extra pixel.
const PIXEL_ROUNDING_EPSILON: f64 = 1e-6;

/// The smallest whole number of physical pixels that covers `logical` CSS pixels at `scale`.
/// Linux content fit uses it so a palette window is never a fraction of a pixel short of its
/// content (GitHub #304).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn physical_extent_covering(logical: f64, scale: f64) -> u32 {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    if !logical.is_finite() || logical <= 0.0 {
        return 0;
    }
    let physical = (logical * scale - PIXEL_ROUNDING_EPSILON).ceil().max(1.0);
    if physical >= f64::from(u32::MAX) {
        u32::MAX
    } else {
        physical as u32
    }
}

/// The smallest whole number of GTK (logical) units that covers `physical` pixels at GTK's window
/// `scale`. GTK3 scales are whole numbers, so this only differs from rounding at scale 3 and up
/// (1966 / 3 = 655.33 rounds to 655, 1965 pixels: one short).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn logical_extent_covering(physical: u32, scale: f64) -> i32 {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let logical = (f64::from(physical) / scale - PIXEL_ROUNDING_EPSILON)
        .ceil()
        .max(1.0);
    if logical >= f64::from(i32::MAX) {
        i32::MAX
    } else {
        logical as i32
    }
}
