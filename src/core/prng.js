/**
 * Deterministic pseudo-random number generation.
 *
 * QUORUM is reproducible: the same seed, node count and fault script always
 * produce the exact same election, the same messages and the same commits.
 * That is what makes the simulator testable and the demo shareable.
 */

/**
 * mulberry32 — a tiny, fast 32-bit PRNG with a full 2^32 period.
 * Returns a function that yields floats in [0, 1).
 *
 * @param {number} seed
 * @returns {() => number}
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Stable 32-bit hash (FNV-1a). Used to derive independent PRNG streams for
 * each node so that one node's drawing does not shift another node's timers.
 *
 * @param {string} value
 * @returns {number}
 */
export function hashString(value) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Derive a deterministic seed for a node from a simulation seed and node id.
 *
 * @param {number} seed
 * @param {string} id
 * @returns {number}
 */
export function deriveSeed(seed, id) {
  return (Math.imul(seed ^ hashString(id), 0x9e3779b1) >>> 0) || 0x1a2b3c4d;
}
