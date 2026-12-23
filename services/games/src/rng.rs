//! Deterministic seed derivation.
//!
//! A match carries one 64-bit seed. Every sandbox call derives its own
//! 32-bit seed from (match seed, seq, tag), so replaying the move log with
//! the stored seed reproduces every call's randomness exactly.

/// SplitMix64 finalizer, used to mix a match seed with position and tag.
fn mix(mut x: u64) -> u64 {
    x ^= x >> 30;
    x = x.wrapping_mul(0xbf58476d1ce4e5b9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94d049bb133111eb);
    x ^ x >> 31
}

/// The seed for one sandbox call: setup uses `seq = -1`, a committed move
/// at seq `n` uses `seq = n`, and bot calls add a distinct tag so a bot and
/// the human move that triggered it never share a stream.
pub fn derive(match_seed: i64, seq: i64, tag: &str) -> u32 {
    let mut h = mix(match_seed as u64 ^ mix(seq as u64));
    for b in tag.as_bytes() {
        h = mix(h ^ (*b as u64));
    }
    // Keep it a non-zero u32; 0 would still work but a non-zero seed reads
    // clearly in a debugger.
    ((h & 0xffff_ffff) | 1) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derivation_is_stable_and_position_sensitive() {
        assert_eq!(derive(42, 0, "move"), derive(42, 0, "move"));
        assert_ne!(derive(42, 0, "move"), derive(42, 1, "move"));
        assert_ne!(derive(42, 0, "move"), derive(43, 0, "move"));
        assert_ne!(derive(42, 0, "move"), derive(42, 0, "bot"));
    }
}
