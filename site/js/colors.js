// Member colours: palette, readable text colour, and similarity checks.
// Pure functions (no DOM) so they can be unit-tested in Node.

// 16 colours, every pair at least CIE76 ΔE 15 apart (checked in tests/todo-colors.test.mjs).
export const PALETTE = [
  '#3a86ff', '#d1495b', '#2a9d8f', '#e07a1f', '#7b2cbf', '#6a994e', '#d63384', '#8d6e63',
  '#c9a227', '#277da1', '#1b4965', '#9e0059', '#80b918', '#00b4d8', '#f4a261', '#6c757d',
];

export const isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));

export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };

export function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const L_DARK = luminance('#111111');
// White or near-black text, whichever has the higher WCAG contrast ratio on `hex`.
export function textOn(hex) {
  const L = luminance(hex);
  return 1.05 / (L + 0.05) >= (L + 0.05) / (L_DARK + 0.05) ? '#ffffff' : '#111111';
}

function toLab(hex) {
  const [r, g, b] = hexToRgb(hex).map(lin);
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const y = (0.2126 * r + 0.7152 * g + 0.0722 * b);
  const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

// CIE76 colour difference. ~2.3 is a just-noticeable difference; below ~15 two
// small swatches next to each other are easily confused.
export function deltaE(a, b) {
  const [l1, a1, b1] = toLab(a);
  const [l2, a2, b2] = toLab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

export const SIMILAR = 15;

// Colours for members who have not saved one yet: unused palette entries in order,
// then evenly spaced hues if the palette runs out.
export function assignDefaults(ids, saved) {
  const used = new Set([...saved.values()].map((c) => c.toLowerCase()));
  const out = new Map();
  let k = 0;
  for (const id of ids) {
    if (saved.has(id)) continue;
    let c = PALETTE.find((p) => !used.has(p));
    if (!c) c = hslHex((k++ * 137.508) % 360, 60, 45);
    used.add(c);
    out.set(id, c);
  }
  return out;
}

export function hslHex(h, s, l) {
  s /= 100; l /= 100;
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

// Pairs of members whose colours are identical or too similar: [[idA, idB, dE], ...]
export function clashes(colorMap) {
  const e = [...colorMap.entries()];
  const out = [];
  for (let i = 0; i < e.length; i++)
    for (let j = i + 1; j < e.length; j++) {
      const d = deltaE(e[i][1], e[j][1]);
      if (d < SIMILAR) out.push([e[i][0], e[j][0], d]);
    }
  return out;
}
