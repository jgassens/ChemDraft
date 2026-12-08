import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('handoff guides describe the same consent rule', () => {
  for (const file of ['packages/plugin-api/README.md', 'docs/plugin-architecture/AUTHORING.md', 'docs/plugin-architecture/shared-assistant-tools.md']) {
    const text = readFileSync(file, 'utf8').replace(/\s+/gu, ' ');
    assert.match(text, /Build\/Send confirmation and the candidate-list confirmation/);
    assert.match(text, /unchecked-by-default \*\*Remember this decision\*\*/);
    assert.match(text, /unchecked answer asks again next time/);
    assert.match(text, /checked approval or refusal is lasting, covers menu and assistant runs/);
    assert.match(text, /revocable under \*\*App handoff consents\*\* in the Plugin Manager/);
    assert.match(text, /remembered approval still shows a warnings-only Continue\/Cancel/);
  }
});

test('authoring guide documents the shared companion pattern grammar', () => {
  const text = readFileSync('docs/plugin-architecture/AUTHORING.md', 'utf8');
  assert.match(text, /### Companion parameter pattern grammar/);
  for (const rule of ['Printable ASCII only', 'No `\\d`, `\\w`, `\\s`, `\\b`', 'never empty', 'ascending ranges', 'optionally lazy', 'expanded size of at most 1000']) {
    assert.ok(text.includes(rule), `Missing grammar rule: ${rule}`);
  }
  assert.match(text.replace(/\s+/gu, ' '), /zero-width assertions are refused anywhere inside a quantified group/i);
});

test('authoring guide states companion isolation and retry safety rules', () => {
  const text = readFileSync('docs/plugin-architecture/AUTHORING.md', 'utf8').replace(/\s+/gu, ' ');
  for (const rule of [
    /fresh private directory for every attempt and candidate/,
    /files from one attempt are not available to the next/,
    /path is relative to the persistent pipeline workspace/,
    /must not detach helpers into a new session or process group/,
    /Stop, timeout and quit/,
    /cannot supervise detached helpers/,
    /first input has no bond records/,
    /every atom with three or more bonded neighbours, regardless of element/,
    /Three neighbours:\*\* the volume of the first three neighbours relative to the centre\. A centre near-planar in the first input is skipped/,
    /Four neighbours:\*\* the signed volume of the four neighbours\. A centre near-planar in the first input must stay near-planar \(1e-4 Å³ or less in absolute value\)/,
    /keep the sign of that volume and stay above 1e-4 Å³ in absolute value/,
    /more than 24 neighbours, or with a neighbour farther than 10 Å from it in the first input, is declined/,
    /the centre is judged by that plane alone/,
    /one least-squares plane fitted to them in the first input/,
  ]) assert.match(text, rule);
});
