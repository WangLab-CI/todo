import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PALETTE, isHex, textOn, deltaE, SIMILAR, assignDefaults, clashes } from '../site/js/colors.js';

test('palette colours are valid and mutually distinguishable', () => {
  assert.equal(new Set(PALETTE).size, PALETTE.length);
  for (const c of PALETTE) assert.ok(isHex(c), c);
  for (let i = 0; i < PALETTE.length; i++)
    for (let j = i + 1; j < PALETTE.length; j++)
      assert.ok(deltaE(PALETTE[i], PALETTE[j]) >= SIMILAR, `${PALETTE[i]} vs ${PALETTE[j]}: ${deltaE(PALETTE[i], PALETTE[j]).toFixed(1)}`);
});

test('readable text colour', () => {
  assert.equal(textOn('#000000'), '#ffffff');
  assert.equal(textOn('#ffff00'), '#111111');
  assert.equal(textOn('#1b4965'), '#ffffff');
  assert.equal(textOn('#3a86ff'), '#111111');   // dark text: 4.7:1 vs white 3.5:1
});

test('deltaE: identical 0, black-white ~100', () => {
  assert.equal(deltaE('#3a86ff', '#3a86ff'), 0);
  assert.ok(Math.abs(deltaE('#000000', '#ffffff') - 100) < 0.5);
});

test('defaults skip saved colours and never repeat', () => {
  const saved = new Map([['a', PALETTE[0]]]);
  const ids = Array.from({ length: 30 }, (_, i) => (i ? `u${i}` : 'a'));
  const d = assignDefaults(ids, saved);
  assert.ok(!d.has('a'));
  const all = [PALETTE[0], ...d.values()];
  assert.equal(new Set(all).size, all.length);
  for (const c of d.values()) assert.ok(isHex(c), c);
});

test('clashes flags identical and near-identical colours only', () => {
  const m = new Map([['a', '#3a86ff'], ['b', '#3a86ff'], ['c', '#3b87fe'], ['d', '#d1495b']]);
  const pairs = clashes(m).map(([x, y]) => x + y).sort();
  assert.deepEqual(pairs, ['ab', 'ac', 'bc']);
});
