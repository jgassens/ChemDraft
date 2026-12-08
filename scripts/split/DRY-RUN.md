# MainWindow stage 1 dry run

2026-12-02 · ChemDraft 1.2.4

## Replay

Run from the repository root with the existing workspace dependencies. The replay creates a unique
scratch directory under the repository root and removes it when done. Append `-- --retain-final`
to keep the snapshots and verifier records. To resolve TypeScript from another checkout, pass
`-- --typescript "<checkout>"` (combine options after a single `--`).

```sh
node -e "const t=require('node:fs').readFileSync('scripts/split/DRY-RUN.md','utf8'); const f=String.fromCharCode(96).repeat(3); eval(t.split(f+'js\n')[1].split('\n'+f)[0])"
```

```js
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');

const root = process.cwd();
const main = 'apps/desktop/src/MainWindow.tsx';
const split = 'apps/desktop/src/documentWindow';
const tooling = 'scripts/split';
const generator = tooling + '/move-toplevel.mjs';
const verifier = tooling + '/verify-toplevel-move.mjs';
const frozenBlob = '3e338e9cc42db927cdb937d9f596b36cf8db49ed';
const disk = (dir, file) => path.join(dir, ...file.split('/'));
const read = (dir, file) => fs.readFileSync(disk(dir, file));
const json = file => JSON.parse(read(root, file).toString('utf8'));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const print = record => console.log(JSON.stringify(record));

const argv = process.argv.slice(1);
const tsArgs = [];
let retain = false;
while (argv.length) {
  const arg = argv.shift();
  if (arg === '--retain-final' && !retain) retain = true;
  else if (arg === '--typescript' && argv.length && !tsArgs.length) {
    const dir = argv.shift();
    assert(!dir.startsWith('--'), 'Missing TypeScript checkout path');
    tsArgs.push('--typescript', path.resolve(dir));
  } else throw new Error('Unknown or incomplete replay option: ' + arg);
}

function run(executable, args, expected = 0) {
  const command = JSON.stringify([executable, ...args]);
  const options = { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'] };
  let result;
  try {
    result = { exit: 0, stdout: execFileSync(executable, args, options), stderr: '' };
  } catch (error) {
    result = { exit: error.status, stdout: error.stdout || '', stderr: error.stderr || '' };
    if (result.exit !== expected) throw new Error(
      command + '\nExit ' + (result.exit ?? error.code) + '\n' + result.stdout + result.stderr);
  }
  assert.equal(result.exit, expected, command);
  return result;
}
const tool = (file, args, expected) =>
  run(process.execPath, [disk(root, file), ...args, ...tsArgs], expected);
const git = (...args) => run('git', args).stdout.trim();
const blob = dir => git('hash-object', '--no-filters', disk(dir, main));
const summary = stdout => JSON.parse(stdout.split(/\r?\n/, 1)[0]);

function filesUnder(dir, prefix) {
  return fs.readdirSync(disk(dir, prefix), { withFileTypes: true }).flatMap(entry => {
    const file = prefix + '/' + entry.name;
    if (entry.isDirectory()) return filesUnder(dir, file);
    assert(entry.isFile(), 'Expected regular file: ' + file);
    return [file];
  });
}

function state(dir) {
  const paths = [main, ...(fs.existsSync(disk(dir, split)) ? filesUnder(dir, split) : [])].sort();
  return paths.map(file => [file, read(dir, file)]);
}

// Whole-state digest: SHA-256 of compact UTF-8 JSON [path, file SHA-256] pairs in code-unit order.
// Paths are repository-relative with forward slashes. Each file hash covers its raw bytes.
const stateHash = entries =>
  sha256(JSON.stringify(entries.map(([file, bytes]) => [file, sha256(bytes)])));

// Tool/data digest: code-unit-sorted UTF-8 paths and raw file bytes, with each path and each
// file separately prefixed by its byte length as an unsigned 64-bit big-endian integer.
function toolingHash(files) {
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    for (const bytes of [Buffer.from(file, 'utf8'), read(root, file)]) {
      const length = Buffer.alloc(8);
      length.writeBigUInt64BE(BigInt(bytes.length));
      hash.update(length).update(bytes);
    }
  }
  return hash.digest('hex');
}

const steps = json(tooling + '/steps.json');
const stay = json(tooling + '/stay.json');
const manifests = filesUnder(root, tooling + '/manifests').filter(file => file.endsWith('.json'));
const inputs = [generator, verifier, tooling + '/steps.json', tooling + '/stay.json',
  tooling + '/pure-allowlist.json', ...manifests];
const filesByStep = new Map(steps.map(id => [id, Object.keys(json(
  tooling + '/manifests/' + id + '.json').files).sort()]));
const namesByStep = new Map(steps.map(id => [id, Object.values(json(
  tooling + '/manifests/' + id + '.json').files).flat().length]));
const movingNames = [...namesByStep.values()].reduce((count, names) => count + names, 0);
assert.deepEqual([steps.length, manifests.length, stay.length, movingNames,
  [...filesByStep.values()].flat().length], [22, 22, 51, 578, 60]);
assert.equal(git('rev-parse', 'HEAD:' + main), frozenBlob);
assert.equal(blob(root), frozenBlob);
assert(!fs.existsSync(disk(root, split)), 'Expected an unsplit checkout');
print({ platform: process.platform, arch: process.arch, node: process.version,
  commit: git('rev-parse', 'HEAD'), blob: frozenBlob, toolingHash: toolingHash(inputs) });

const scratch = fs.mkdtempSync(path.join(root, '.split-dry-run-'));
let keep = false;
try {
  function probeExtraFiles(prior) {
    for (const [extension, contents] of [['js', 'export {};\n'], ['json', '{}\n']]) {
      const probe = path.join(scratch, 'probe-' + extension);
      fs.cpSync(prior, probe, { recursive: true });
      const file = 'flags.' + extension;
      fs.writeFileSync(disk(probe, split + '/' + file), contents, { flag: 'wx' });
      fs.appendFileSync(disk(probe, main), '\nimport "./documentWindow/' + file + '";\n');
      const rejected = tool(verifier, ['--base-root', prior, '--head-root', probe, '--list'], 1);
      print({ probe: file, ...rejected });
    }
  }

  function chain(name, reference) {
    const chainRoot = path.join(scratch, name);
    let previous = path.join(chainRoot, 'base');
    fs.mkdirSync(path.dirname(disk(previous, main)), { recursive: true });
    fs.cpSync(disk(root, main), disk(previous, main));
    let before = state(previous);
    let inputBlob = blob(previous);
    assert.equal(inputBlob, frozenBlob);
    if (reference) assert.deepEqual(before, state(path.join(reference, 'base')));
    const records = [];
    let names = stay.length + movingNames;

    for (const [index, id] of steps.entries()) {
      const snapshot = path.join(chainRoot, id);
      fs.cpSync(previous, snapshot, { recursive: true });
      const check = summary(tool(generator, ['--check', '--root', snapshot]).stdout);
      assert.deepEqual(check, { names, stay: stay.length, done: steps.slice(0, index),
        next: id, pending: steps.length - index }, id);
      const generated = summary(tool(generator, ['--step', id, '--root', snapshot]).stdout);
      const verified = tool(verifier, ['--base-root', previous, '--head-root', snapshot, '--list']);
      const proof = summary(verified.stdout);
      const details = verified.stdout.trimEnd().split(/\r?\n/).slice(1);
      const moved = details.filter(line => line.startsWith('MOVED\t'));
      const orphaned = details.filter(line => line.startsWith('ORPHANED\t'));
      assert.equal(details.length, moved.length + orphaned.length, id);
      assert.equal(generated.step, id);
      assert.equal(proof.declarations, 632, id);
      assert.equal(proof.errors, 0, id);
      assert.equal(proof.moved, generated.movedDeclarations, id);
      assert.equal(proof.moved, moved.length, id);
      assert.equal(proof.orphanedImports, orphaned.length, id);
      assert.equal(proof.mainLinesAfter, generated.mainLinesAfter, id);
      const after = state(snapshot);
      const previousPaths = new Set(before.map(([file]) => file));
      const destinations = after.filter(([file]) => !previousPaths.has(file))
        .map(([file]) => file.slice(split.length + 1));
      assert.deepEqual(destinations, filesByStep.get(id), id);
      assert.equal(generated.files, destinations.length, id);
      assert.equal(proof.splitFiles, after.length - 1, id);
      if (reference) assert.deepEqual(after, state(path.join(reference, id)), id);
      const outputBlob = blob(snapshot);
      const row = { id, destinations, generated, proof, inputBlob, outputBlob,
        inputDigest: stateHash(before), digest: stateHash(after), orphaned };
      records.push({ ...row, moved });
      if (!reference) {
        print(row);
        if (index === 0) probeExtraFiles(snapshot);
      }
      names -= namesByStep.get(id);
      previous = snapshot;
      before = after;
      inputBlob = outputBlob;
    }

    const finalCheck = summary(tool(generator, ['--check', '--root', previous]).stdout);
    assert.deepEqual(finalCheck, { names: stay.length, stay: stay.length, done: steps,
      next: null, pending: 0 });
    assert.equal(records.reduce((count, row) => count + row.proof.moved, 0), 581);
    assert.equal(before.length - 1, 60);
    return { chainRoot, final: previous, finalCheck, records };
  }

  const first = chain('first');
  const second = chain('second', first.chainRoot);
  assert.deepEqual(second.records, first.records);
  print({ identical: true, steps: steps.length, finalCheck: first.finalCheck });
  if (retain) {
    fs.writeFileSync(path.join(scratch, 'records.json'), JSON.stringify(first.records, null, 2) + '\n');
    keep = true;
    print({ retainedFinal: first.final, scratch });
  }
} finally {
  if (!keep) fs.rmSync(scratch, { recursive: true, force: true });
}
```

## Frozen inputs and result

| Input | Identity |
| --- | --- |
| Integrated release rehearsal commit | `d3b87244a7f69af7861598246a96bce99c8c7213` |
| Unsplit MainWindow.tsx Git blob | `3e338e9cc42db927cdb937d9f596b36cf8db49ed` |
| Checkpoint 0 and S1-02 manifest cut | Checkpoint `c90d3e69d` and the S1-02 cut both used the rehearsal blob. The integrator froze the existing inventory for this blob. |
| Tool and inventory SHA-256 | `b7bf14754077a36cf1dc4e9609e6eda1ea42abba50e771ca2395193dd106670a` |
| Whole unsplit state SHA-256 | `b02065ee39eae267d7ffa06f5168e25341e42df98f69aa87870e69ab2cc70ce0` |

The tool digest covers both tools, `steps.json`, all 22 manifests, `stay.json` and the verifier's
`pure-allowlist.json`. The working-tree MainWindow.tsx hashed to the frozen LF blob with
`git hash-object --no-filters`. The initial generator check reported
`{"names":629,"stay":51,"done":[],"next":"M1a","pending":22}`. The identity verifier counted
632 declarations with zero moved, zero split files and zero errors.

M1a starts on the frozen unsplit blob and matching tooling digest. For each later step, check the
input blob and whole-state digest against the previous row's output. Compare the tool/data digest
before reusing any row. If the source blob or inventory differs, reconcile the manifest rows,
counts, persistent test expectations and move instructions with the planner before replaying on
the matching release base. Replay after any tool/data change.

Both chains matched in relative paths and actual file bytes at each step, including the base.
All 44 adjacent verifier invocations exited 0 with matching generator counts and zero errors.
The 22 adjacent counts sum to **581 statements** and **11,170 moved lines**. The 578 moved names
include three additional overload statements. The replay added 332 declaration export modifiers,
produced **60 split files**, and left **51 stay names**. The frozen counts match the historical inventory.

MainWindow.tsx went from 36,438 to **24,795 LF lines**, 69 more than the old prototype's 24,726.
The committed generator leaves older imports in place, including 11 converted to bare imports.
The 242 older import statements occupy 1,126 lines at M19, down from 1,129, and 53 generated
imports occupy another 182 lines before the marker and generated export lists. The prototype used
a different source and generator. Its intermediate bytes are unavailable in the worktree, so an
exact attribution of the 69-line difference is unavailable.

Both final generator checks returned the following.

```text
{"names":51,"stay":51,"done":["M1a","M1b","M2","M3a","M3b","M3c","M4","M5","M6","M7","M8","M9","M10","M11","M12","M13","M14","M15","M16","M17","M18","M19"],"next":null,"pending":0}
```

## Adjacent comparisons

Destinations are relative to `apps/desktop/src/documentWindow/`. Generator exports count
new declaration export modifiers. State SHA-256 covers MainWindow.tsx and every file in the
split directory. The top identity on each side is the MainWindow Git blob. The lower identity
is the whole-state SHA-256.

| Step | New files and destinations | Generator moved | Generator exports | Verifier moved | Verifier moved lines | MainWindow lines after | ORPHANED specifiers | Input blob and state | Output blob and state |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| M1a | 2<br>`types/canvasTypes.ts`<br>`types/selectionTypes.ts` | 23 | 17 | 23 | 84 | 36369 | none | `3e338e9cc42db927cdb937d9f596b36cf8db49ed`<br>`b02065ee39eae267d7ffa06f5168e25341e42df98f69aa87870e69ab2cc70ce0` | `d217fecfc40ef36f9a7c37f612d95354ecc47c80`<br>`fc679d4c0bb136965a4449948040ce5d12a9e0e7950d8789af94b92843878273` |
| M1b | 2<br>`canvas/artTransformDragPreview.tsx`<br>`types/gestureStateTypes.ts` | 46 | 41 | 46 | 499 | 35873 | none | `d217fecfc40ef36f9a7c37f612d95354ecc47c80`<br>`fc679d4c0bb136965a4449948040ce5d12a9e0e7950d8789af94b92843878273` | `5a256113c8dad47ad289f499a5ab8f4eb06e18a7`<br>`6b1d5bbf7ccda6ba174876cfecdd66a26efaf2d9453467d395f868f05cca0e77` |
| M2 | 2<br>`canvasPrimitives.ts`<br>`documentLookup.ts` | 15 | 15 | 15 | 69 | 35797 | none | `5a256113c8dad47ad289f499a5ab8f4eb06e18a7`<br>`6b1d5bbf7ccda6ba174876cfecdd66a26efaf2d9453467d395f868f05cca0e77` | `34ee68f2cac79531c2a97f4ac3287206c8daa7f7`<br>`a61a226f7ef2ae73ae78474b93b4807a45fd8fd3af92d22c65eeb41c7ae51a30` |
| M3a | 6<br>`canvas/pageInteraction.tsx`<br>`canvas/pageSvgFragments.ts`<br>`canvas/svgEffectRegion.ts`<br>`canvas/textObjectContent.tsx`<br>`canvas/useStableCallbacks.ts`<br>`prompts/FileWarningsList.tsx` | 24 | 14 | 24 | 389 | 35379 | none | `34ee68f2cac79531c2a97f4ac3287206c8daa7f7`<br>`a61a226f7ef2ae73ae78474b93b4807a45fd8fd3af92d22c65eeb41c7ae51a30` | `07ff3842fd44ec659894b446033461354f300f7d`<br>`3e684aecb98b09e50f7382d556521e11f8f7287b73cb178c10202949ce5c10f5` |
| M3b | 5<br>`canvas/canvasOverlays.tsx`<br>`canvas/contextMenus.tsx`<br>`canvas/nativeBondPreviews.tsx`<br>`canvas/rulersAndTape.tsx`<br>`prompts/inViewportPrompts.tsx` | 34 | 24 | 34 | 669 | 34684 | none | `07ff3842fd44ec659894b446033461354f300f7d`<br>`3e684aecb98b09e50f7382d556521e11f8f7287b73cb178c10202949ce5c10f5` | `dd8e54bc7110d09b7b4f0587cb066a6ef0767b77`<br>`b85fff06be6438630bdf48dc7141b16c4938a25cfc91ad361ad4af8f6eb3a168` |
| M3c | 1<br>`canvas/Spin3dOverlayView.tsx` | 3 | 3 | 3 | 230 | 34438 | none | `dd8e54bc7110d09b7b4f0587cb066a6ef0767b77`<br>`b85fff06be6438630bdf48dc7141b16c4938a25cfc91ad361ad4af8f6eb3a168` | `e661359262eb23430bf8d07893a67db9c3d2ae80`<br>`d35e75aef0af2791ef367e86685afe1001a2e05e5243557fc6ee1f6ae12e0fe1` |
| M4 | 2<br>`selection/hitGeometry.ts`<br>`selection/nativeSelectionParts.ts` | 43 | 20 | 43 | 685 | 33685 | none | `e661359262eb23430bf8d07893a67db9c3d2ae80`<br>`d35e75aef0af2791ef367e86685afe1001a2e05e5243557fc6ee1f6ae12e0fe1` | `0b1f81ab30289f2ea6d6b45970bf2a87c9736867`<br>`e73178ba06255ae1dc4c4c7b0b885aea44689de1457d73536dbb330978ea220c` |
| M5 | 3<br>`selection/pointerPicks.ts`<br>`selection/regionSelection.ts`<br>`selection/selectionStatusText.ts` | 36 | 14 | 36 | 706 | 32932 | none | `0b1f81ab30289f2ea6d6b45970bf2a87c9736867`<br>`e73178ba06255ae1dc4c4c7b0b885aea44689de1457d73536dbb330978ea220c` | `c0de4953f201d9c094ff032d4cece635e48b24b8`<br>`2de625d2365f46458014d588c5d84600e29e021b769e2b1df9db4de7ff54e64a` |
| M6 | 3<br>`selection/doublePress.ts`<br>`selection/layerCommands.ts`<br>`selection/objectActivation.ts` | 29 | 6 | 29 | 412 | 32498 | none | `c0de4953f201d9c094ff032d4cece635e48b24b8`<br>`2de625d2365f46458014d588c5d84600e29e021b769e2b1df9db4de7ff54e64a` | `0aa24be3077909d4e8340c168a778e6c5b1d53c3`<br>`6593988e4e42944f0ce261e3c336799e6a40655757f0b3e2bd6ae67d9f8105a2` |
| M7 | 2<br>`canvas/artTransformPreviewSvg.ts`<br>`canvas/objectProjection.ts` | 36 | 17 | 36 | 576 | 31894 | none | `0aa24be3077909d4e8340c168a778e6c5b1d53c3`<br>`6593988e4e42944f0ce261e3c336799e6a40655757f0b3e2bd6ae67d9f8105a2` | `24de339ca710dcf86aa48e0e9e9711df52c79007`<br>`ece6d8822f2dc418192d4becf486b162c0c349712dac2062a84727248cb62026` |
| M8 | 1<br>`canvas/GraphicGlyph.tsx` | 12 | 2 | 12 | 651 | 31229 | none | `24de339ca710dcf86aa48e0e9e9711df52c79007`<br>`ece6d8822f2dc418192d4becf486b162c0c349712dac2062a84727248cb62026` | `b90bbc73951691c4dcef744c80679c97f412aa84`<br>`45517a9d10343a259f723bda5099b07ae6e4ebbdd57297fdf4b5ae0842b9f5f7` |
| M9 | 2<br>`canvas/ArtEditHandles.tsx`<br>`canvas/artEditHandleModel.ts` | 27 | 23 | 27 | 799 | 30401 | none | `b90bbc73951691c4dcef744c80679c97f412aa84`<br>`45517a9d10343a259f723bda5099b07ae6e4ebbdd57297fdf4b5ae0842b9f5f7` | `11feb744e90aececefe72b6935c60086ce5d9113`<br>`46588ec1cde9ac7fb231efcd9aa24d8d676e035eb107302433d39ce8a8dcd1d5` |
| M10 | 2<br>`canvas/selectionOverlays.tsx`<br>`canvas/transformControls.tsx` | 17 | 10 | 17 | 690 | 29693 | none | `11feb744e90aececefe72b6935c60086ce5d9113`<br>`46588ec1cde9ac7fb231efcd9aa24d8d676e035eb107302433d39ce8a8dcd1d5` | `133fca006d78f1cb5125de7ac9e33c395553eecf`<br>`0221f9041c923ce9d0e1d74c1586dfcc5e5d6417b17fc9f548c59d1e58709843` |
| M11 | 2<br>`artQaScenes.ts`<br>`canvas/artQaLayers.tsx` | 12 | 9 | 12 | 525 | 29163 | none | `133fca006d78f1cb5125de7ac9e33c395553eecf`<br>`0221f9041c923ce9d0e1d74c1586dfcc5e5d6417b17fc9f548c59d1e58709843` | `a32494df6f0d492ec0eb39d39e68367efe42c800`<br>`4edd8acff69322c4dbee70e1e01a878efa4927ffdafd6878e14522b1657447a5` |
| M12 | 3<br>`atomLabelEditSession.ts`<br>`status/objectToolbarLabels.ts`<br>`status/placementStatusText.ts` | 24 | 17 | 24 | 320 | 28818 | none | `a32494df6f0d492ec0eb39d39e68367efe42c800`<br>`4edd8acff69322c4dbee70e1e01a878efa4927ffdafd6878e14522b1657447a5` | `11cd60c1324c580bc70d5e2409acc45343a6a5bc`<br>`021514ddc0015fdd90f01970931a4cf805c7c246cc1394ab57b9a8b205f82639` |
| M13 | 1<br>`canvas/PageSvgSurface.tsx` | 4 | 1 | 4 | 166 | 28647 | none | `11cd60c1324c580bc70d5e2409acc45343a6a5bc`<br>`021514ddc0015fdd90f01970931a4cf805c7c246cc1394ab57b9a8b205f82639` | `ea907ddab41370eb02590f44d031ae585d59d629`<br>`46fcd6d78f3482902c61c7c3fbd399533d5540edaa78033cb9cd372d239fad1e` |
| M14 | 1<br>`canvas/DocumentObjectView.tsx` | 5 | 1 | 5 | 1632 | 26989 | none | `ea907ddab41370eb02590f44d031ae585d59d629`<br>`46fcd6d78f3482902c61c7c3fbd399533d5540edaa78033cb9cd372d239fad1e` | `cca9e4d7a9881b67a4b352e669e0e1b308c8a8a9`<br>`ccedd924ead1d745f9c3f5daeb00239d0687587b88d608263cf418c13e2994d5` |
| M15 | 6<br>`gestures/objectMovePreview.ts`<br>`gestures/pathArtPreview.ts`<br>`gestures/templatePreview.ts`<br>`gestures/transformInputMath.ts`<br>`gestures/viewportHelpers.ts`<br>`toolsetPositions.ts` | 64 | 26 | 64 | 525 | 26426 | none | `cca9e4d7a9881b67a4b352e669e0e1b308c8a8a9`<br>`ccedd924ead1d745f9c3f5daeb00239d0687587b88d608263cf418c13e2994d5` | `a89528d6035b832335a1afc1b92111a9146cb584`<br>`151c487e9aa394e4b88ea45338bf07de70ae96eea52292be212d56230d513166` |
| M16 | 7<br>`clipboard/clipboardPasteDecision.ts`<br>`clipboard/selectionClipboardPlacement.ts`<br>`commands/layoutCommandIds.ts`<br>`commands/moleculeRingStyleCommands.ts`<br>`commands/toolCommandSpecs.ts`<br>`proposalWindowLifecycle.ts`<br>`status/statusText.ts` | 50 | 26 | 50 | 689 | 25693 | none | `a89528d6035b832335a1afc1b92111a9146cb584`<br>`151c487e9aa394e4b88ea45338bf07de70ae96eea52292be212d56230d513166` | `02094da4c2e4cb764ca420fda80d098e7a7e8b74`<br>`048f136dbabba0cbc67eb9c2662f9d9190a77b318114b140a8f858ff30644708` |
| M17 | 3<br>`files/documentOpenStatus.ts`<br>`files/nativeFiles.ts`<br>`files/nativePaths.ts` | 42 | 28 | 42 | 310 | 25356 | none | `02094da4c2e4cb764ca420fda80d098e7a7e8b74`<br>`048f136dbabba0cbc67eb9c2662f9d9190a77b318114b140a8f858ff30644708` | `b4ec7f91a2b7a57e0d5e55883a9c368bbc14db55`<br>`dd0f9a0c260656be25891a87bac030d93a8cf96a82d83cd27d5c6232fa502390` |
| M18 | 1<br>`export/exportDialogResult.ts` | 12 | 0 | 12 | 231 | 25118 | none | `b4ec7f91a2b7a57e0d5e55883a9c368bbc14db55`<br>`dd0f9a0c260656be25891a87bac030d93a8cf96a82d83cd27d5c6232fa502390` | `4e3fd179ed9161cf840958a3757d056a35979e10`<br>`c400ffafdf0727d5789dab400ab869831f7ebb09bc2935175e975131d1a55047` |
| M19 | 3<br>`agentBridgeHost.ts`<br>`browserGates.ts`<br>`interactive3dWorkspaceModel.ts` | 23 | 18 | 23 | 313 | 24795 | none | `4e3fd179ed9161cf840958a3757d056a35979e10`<br>`c400ffafdf0727d5789dab400ab869831f7ebb09bc2935175e975131d1a55047` | `1e4ba2928d095236d6e390e653d1105716e52f3b`<br>`c8bf19ea0819db32911124abf5a0d60a3959adca714aefce560c5c8a541dddac` |

## Repairs

| Category | Repairs |
| --- | --- |
| Manifests and stay list | none |
| Generator and regression tests | none |

The replay listing initially expected 629 names
at every step. At M1b the generator correctly reported 606 remaining after M1a, so the listing
now decrements the expected count using each manifest. Both chains above started fresh after
that correction.

## Extra-file probes

Probed, rejected. For each probe the verifier compared clean M1a with a separate copy of M1a
after adding the specified file and a bare import at the end of MainWindow.tsx. Exit 1 and
the explicit non-source-file diagnostic were observed for both.

### `apps/desktop/src/documentWindow/flags.js`

stdout

```text
{"moved":0,"movedLines":0,"mainLinesBefore":36369,"mainLinesAfter":36371,"declarations":632,"splitFiles":2,"orphanedImports":0,"errors":5}
```

stderr

```text
FAIL apps/desktop/src/MainWindow.tsx: comment before or between imports changed
FAIL apps/desktop/src/MainWindow.tsx: re-export marker must appear once, directly before the generated re-exports after the imports
FAIL apps/desktop/src/MainWindow.tsx: side-effect import "./documentWindow/flags.js"
FAIL apps/desktop/src/MainWindow.tsx: import "./documentWindow/flags.js" resolves to non-source file apps/desktop/src/documentWindow/flags.js
FAIL module evaluation order changed: was value:artBooleanOperationByCommandId, is module relative:apps/desktop/src/documentWindow/flags.js
```

### `apps/desktop/src/documentWindow/flags.json`

stdout

```text
{"moved":0,"movedLines":0,"mainLinesBefore":36369,"mainLinesAfter":36371,"declarations":632,"splitFiles":2,"orphanedImports":0,"errors":5}
```

stderr

```text
FAIL apps/desktop/src/MainWindow.tsx: comment before or between imports changed
FAIL apps/desktop/src/MainWindow.tsx: re-export marker must appear once, directly before the generated re-exports after the imports
FAIL apps/desktop/src/MainWindow.tsx: side-effect import "./documentWindow/flags.json"
FAIL apps/desktop/src/MainWindow.tsx: import "./documentWindow/flags.json" resolves to non-source file apps/desktop/src/documentWindow/flags.json
FAIL module evaluation order changed: was value:artBooleanOperationByCommandId, is module relative:apps/desktop/src/documentWindow/flags.json
```

## Older imports and the #528 guard

There were zero `ORPHANED` rows in either chain. All 11 predicted specifiers became bare
imports in place. Electron-mark geometry converted at M13, after M7 moved its other reader
into `canvas/objectProjection.ts`. The guard import stayed named. The 70 partially unused
older imports in the handoff count adjacent-step occurrences. Using lexical references, I
counted a statement whenever it lost at least one previously referenced binding, still had
another referenced binding, and kept its source bytes. There were 34 such statements in the
direct base-to-M19 comparison. A file-by-file esbuild ESM transform using the installed
TypeScript options and automatic JSX kept all 11 direct imports at their previous import
indices across their conversion steps. The first and last transformed MainWindow modules
also reached the same set of older specifiers directly.

In the table, unprefixed repo source paths are relative to `apps/desktop/src/`.
MainWindow line numbers are from the adjacent input. The moved reader points to the generated
destination. All 11 bare edges stay ahead of the generated import block. The normal entry
`main.tsx:9` still imports App.css directly. None of these 11 modules imports a stylesheet
or registers an event handler at module scope.

| Step and MainWindow import | Moved reader | Source findings and verdict |
| --- | --- | --- |
| M3a · `./OpenWarningsList` at 88 | `documentWindow/prompts/FileWarningsList.tsx:1` | `OpenWarningsList.tsx:3–9` loads `openWarnings.ts`, whose module scope includes the warning-code Set at 76 and object labels at 205. Its workflow-core value dependency is already a direct MainWindow import at 21. The Set is still reached via the bare edge in the same place, then also by MainWindow's named openWarnings import ending at 113. `OpenWarningsList.tsx:12,21` define handlers and the component. No import-time UI work. |
| M3b · `@scena/react-ruler` at 217 | `documentWindow/canvas/rulersAndTape.tsx:5` | The installed package reads as described below. The TypeScript transform retains the bare edge. Production tree shaking of the package's `sideEffects: false` path is outstanding. |
| M13 · `./electronMarkInteraction` at 14 | `documentWindow/canvas/PageSvgSurface.tsx:1` | `electronMarkInteraction.ts:1,4` contains a type-only import and a geometry function. No import-time effect. The M7 `documentWindow/canvas/objectProjection.ts:1` value edge also still reaches it. |
| M14 · `./AtomProblemMarker` at 23 | `documentWindow/canvas/DocumentObjectView.tsx:2` | `AtomProblemMarker.tsx:1–5` imports layout-engine, atomProblemCommands and keyboardShortcuts and defines the component. Its platform default is called on invocation. MainWindow's earlier layout-engine import at 18 and the retained atomProblemCommands and keyboardShortcuts imports at 24 and ending at 974 still reach those dependencies. `atomProblemCommands.ts:2,4` pulls workflow-core and dialogProtocol. `keyboardShortcuts.ts:23–25,54` pulls keybinding helpers and builds its alternates table. The bare marker edge keeps their route via the marker at 23. No registration at import. |
| M14 · `./textEditorMetrics` at 349 | `documentWindow/canvas/DocumentObjectView.tsx:20` | `textEditorMetrics.ts:1–2,7,21–22` has type imports and two functions. The bounding box and span measurements run during calls. No import-time DOM work. |
| M14 · `./textBoxEditor` at 350–353 | `documentWindow/canvas/DocumentObjectView.tsx:21–24` | `textBoxEditor.ts:2–7,25,32` has a layout-engine value dependency and function declarations. The engine is reached earlier on both sides through MainWindow at 18. Creating a text session and measuring SVG happen in calls. No import-time effect of the editor module. |
| M14 · `./atomLabelEditorWidth` at 998 | `documentWindow/canvas/DocumentObjectView.tsx:32` | `atomLabelEditorWidth.ts:1,27–45,78` declares an empty private context slot, a sentinel string and a measuring closure. The first measuring call creates its canvas. No eager DOM or browser access. |
| M16 · `./modifierLabels` at 116 | `documentWindow/status/statusText.ts:1` | `modifierLabels.ts:1,12` imports shortcut-engine and declares a function. Platform detection occurs when the function is called. The retained `drawingTools.ts:5` value import, reached from MainWindow at 530, also precedes the generated edge. No import-time effect of modifierLabels. |
| M17 · `@tauri-apps/api/path` at 1 | `documentWindow/files/nativePaths.ts:1` | The installed `path.js` reads as described below. It still has the first source import slot. The application's earlier startup route to core is unchanged. No import-time IPC or native window access. |
| M18 · `./dialogs/exportOptions` at 987 | `documentWindow/export/exportDialogResult.ts:12` | `dialogs/exportOptions.ts:1–4` has type-only imports and a predicate. The adjacent type import has no runtime edge. MainWindow's still earlier ExportForm import also reaches this module through `dialogs/ExportForm.tsx:9`. No import-time effect. |
| M18 · `./dialogs/exportPresentation` at 990 | `documentWindow/export/exportDialogResult.ts:13` | `dialogs/exportPresentation.ts:1–9` has a type-only import and stateless helpers. MainWindow's earlier ExportForm also imports the module at `dialogs/ExportForm.tsx:13`. No import-time effect. |

Package entry resolution was from the desktop importer. The desktop dependencies are declared
at `apps/desktop/package.json:45,47`. Installed package paths below are repository-relative
pnpm dependency paths.

- **M3b.** `apps/desktop/node_modules/@scena/react-ruler/package.json` at version 0.19.0
  declares no exports or browser override. The Vite module entry is
  `apps/desktop/node_modules/@scena/react-ruler/dist/ruler.esm.js`, with the CJS main as fallback.
  Lines 9–11 import React, framework-utils and Daybrush. The class IIFE at 52–567 wires a local
  prototype and default props. Canvas and ResizeObserver work starts at `componentDidMount`
  at 90 and pixel density is read in `_getRulerScale` at 520. The active
  `node_modules/.pnpm/framework-utils@1.1.0/node_modules/framework-utils/dist/utils.esm.js:85`
  exports helpers with no registration. The active
  `node_modules/.pnpm/@daybrush+utils@1.13.0/node_modules/@daybrush/utils/dist/utils.esm.js:130,141,157–210`
  captures browser globals and probes
  `(doc.body || doc.documentElement).style` for prefixed properties. React is already
  statically reachable from MainWindow's React import ending at 138 and from `main.tsx:1`.
  If Rollup prunes the bare edge or inlines Daybrush, compare where the Ruler and surviving
  Daybrush initializers actually land in the unsplit and M3b production document chunks.
  If a DOM probe survives and changes order, observe that probe and ruler rendering in a
  cold document startup. This production-order result is unknown pending integrator review.
- **M17.** `apps/desktop/node_modules/@tauri-apps/api/package.json` at version 2.11.0
  resolves the `./*` export's import condition to `./path.js`. There is no browser
  override. The root module/main entries apply to the root specifier. The `path.js:1,18–19`
  dependency and enum fill use `core.js` and an internal enum object. The `path.js:609,619,702`
  calls read native state or invoke IPC inside `sep`, `delimiter` and `basename`. Core
  imports a tslib helper at `core.js:1` and initializes private WeakMaps around 131 and 277.
  The same core entry loads through `main.tsx:5 → perf/runtime.ts:4` before
  `App.tsx:18` invokes the dynamic MainWindow loader. At source order the path module stays
  at its original edge and the alternative value edge lands in nativePaths. Compare the
  retained enum/core startup placement in the production build if Rollup folds this route.

On #528 head `8d03808ec`, `loadCommitStereoEngine` is imported at MainWindow:27 and
`moleculeInspectorPreviewRef` is declared at 2567. On the rehearsal base the corresponding
positions are 32 and 2611, with the guard warming call at 6212. Every adjacent verifier
conserved the retained `MainWindow` declaration. An independent syntax-node hash of its
UTF-8 text across the base and all 22 outputs was
`3ff80d2907248b47712ec8b152bec4d569932690d7cd532c3a29632851b69943`.
The `./commitChemistryGuard` import also retained its text SHA-256
`4bd76ad7982470426a317b9d407501571e9b9153d5d801f6d98d0c9a6837b6b4` throughout.
The load call remains in the retained component, and the module edge was present in both
endpoint ESM transforms. No guard-related orphan or bare conversion was reported.

## Initializer order

I matched 37 moved bindings (36 explicit initializers and one implicit undefined binding)
against the adjacent MOVED destinations, then walked static split value imports and value
re-exports in source order. Source anchors
from the frozen MainWindow are the retained caches at 1907–1909, the two retained React lazy
wrappers at 2003–2004, and `artBooleanOperationByCommandId` at 2012. The command map still
reads the keys imported from `commands.ts:236` as it initializes. Every moved binding below
used to initialize after the retained caches. Its destination now initializes before the
MainWindow body, hence before all retained initializers. Adjacent MainWindow input lines and
destination output lines are listed below. Names within each row are in old execution order.

| Step | Binding and locations (old MainWindow line → new documentWindow path and line) | Source order and readers |
| --- | --- | --- |
| M1a | none |  |
| M1b | `ART_TRANSFORM_DRAG_PREVIEW_MAX_RASTER_PX` 1967 → `canvas/artTransformDragPreview.tsx:11` | Was after lazy and the command map. The raster helper reads the number during preview rendering at canvas/artTransformDragPreview.tsx:115–119. |
| M2 | `DOCUMENT_OBJECT_LAYER_OFFSET` 1488 → `canvasPrimitives.ts:3` | Was before lazy and the command map, after the retained caches. Canvas layer z-index reads the number in render, for example canvas/PageSvgSurface.tsx:99 on M13. |
| M3a | none |  |
| M3b | `RULER_THICKNESS` 1494 → `canvas/rulersAndTape.tsx:9`<br>`exportDialogBackdropStyle` 25344 → `prompts/inViewportPrompts.tsx:146`<br>`exportDialogPanelStyle` 25355 → `prompts/inViewportPrompts.tsx:157`<br>`exportDialogHeaderStyle` 25370 → `prompts/inViewportPrompts.tsx:172`<br>`exportDialogTitleStyle` 25377 → `prompts/inViewportPrompts.tsx:179`<br>`exportDialogHintStyle` 25384 → `prompts/inViewportPrompts.tsx:186`<br>`exportDialogWarningStyle` 25391 → `prompts/inViewportPrompts.tsx:193`<br>`exportDialogFooterStyle` 25396 → `prompts/inViewportPrompts.tsx:198`<br>`exportDialogButtonStyle` 25403 → `prompts/inViewportPrompts.tsx:205`<br>`exportDialogPrimaryButtonStyle` 25414 → `prompts/inViewportPrompts.tsx:216` | Ruler thickness was before lazy. Prompt styles were after the command map. The new order is ruler thickness, then prompt styles in their original order. DocumentRulers reads thickness when rendered, at canvas/rulersAndTape.tsx:36–62. JSX style reads at prompts/inViewportPrompts.tsx:46–66 and 108–125 happen during render. The two pinned spreads copy earlier plain literals in their own module. |
| M3c | none |  |
| M4 | none |  |
| M5 | none |  |
| M6 | `DOUBLE_PRESS_MS` 1737 → `selection/doublePress.ts:9`<br>`DOUBLE_PRESS_SCREEN_PX` 1738 → `selection/doublePress.ts:10` | Both were after the command map and keep their mutual order. selection/doublePress.ts:46–47,64 uses them as call-time double-press thresholds. |
| M7 | `ART_TRANSFORM_DRAG_PREVIEW_BOUNDS_ONLY` 1656 → `canvas/artTransformPreviewSvg.ts:8` | Was after the command map. canvas/artTransformPreviewSvg.ts:36 reads the literal inside the preview function. |
| M8 | `GraphicGlyph` 28961 → `canvas/GraphicGlyph.tsx:385` | Was after retained lazy calls and both other memo calls. GraphicGlyph now runs before retained lazy and before the other memos. Its pinned memo wraps the inline component without running its body. |
| M9 | none |  |
| M10 | none |  |
| M11 | `ART_TRANSFORM_QA_OBJECT_IDS` 1679 → `artQaScenes.ts:9`<br>`ART_STYLE_QA_OBJECT_IDS` 1680 → `artQaScenes.ts:10` | Both were after the command map and keep their mutual order. artQaScenes.ts:23–63 and canvas/artQaLayers.tsx:25,159–162 read the literal arrays inside builders or render paths. |
| M12 | none |  |
| M13 | `PageSvgSurface` 25905 → `canvas/PageSvgSurface.tsx:19` | Was after the command map and before DocumentObjectView, with GraphicGlyph already hoisted into a dependency. PageSvgSurface now runs after GraphicGlyph and before retained lazy and the command map. The pinned wrapper receives the hoisted, uncalled function at canvas/PageSvgSurface.tsx:21. |
| M14 | `DocumentObjectView` 25906 → `canvas/DocumentObjectView.tsx:73` | Was after retained lazy and the command map, with GraphicGlyph and PageSvgSurface already in earlier modules. After the move the memo order is GraphicGlyph, DocumentObjectView, PageSvgSurface, then retained lazy and the command map. canvas/DocumentObjectView.tsx:75 defines the hoisted, uncalled component passed to the memo. |
| M15 | `PROJECTED_PLANE_TILT_DRAG_PX` 1452 → `gestures/transformInputMath.ts:10`<br>`PEN_CONTROL_DRAG_THRESHOLD_PX` 1455 → `gestures/pathArtPreview.ts:6`<br>`OBJECT_RESIZE_MIN_SCALE` 1457 → `gestures/transformInputMath.ts:12`<br>`SPIN_AXIS_X` 1597 → `gestures/transformInputMath.ts:16`<br>`SPIN_AXIS_Y` 1598 → `gestures/transformInputMath.ts:17`<br>`SPIN_AXIS_Z` 1599 → `gestures/transformInputMath.ts:18`<br>`TOOLSET_STAGGER_STEP_PX` 25828 → `toolsetPositions.ts:15` | The first three thresholds were before lazy and the map. The axes and stagger were after the map. pathArtPreview now runs before transformInputMath, so the pen threshold precedes the tilt threshold. Transform declarations keep their mutual order, followed by the toolset literal. The readers run during gestures and layout calls at gestures/pathArtPreview.ts:148, gestures/transformInputMath.ts:103–118,230 and toolsetPositions.ts:28–34. |
| M16 | `SELECTION_CLIPBOARD_PASTE_OFFSET_PX` 1559 → `clipboard/selectionClipboardPlacement.ts:24` | Was between the lazy wrappers and the command map. clipboard/selectionClipboardPlacement.ts:123 reads the number while computing paste placement. |
| M17 | `nativeOpenDocumentEvent` 1612 → `files/nativeFiles.ts:34`<br>`NATIVE_OPEN_DEDUPE_WINDOW_MS` 1615 → `files/nativeFiles.ts:37`<br>`tauriDialogModulePromise` 25442 → `files/nativeFiles.ts:162` | The event string and dedupe window were after both lazy calls and the map. The uninitialized promise binding came later. Relative order is preserved within nativeFiles. nativeFiles.ts:195–198 registers only on a listener call, and M19 MainWindow:11103 reads the window in the native-open callback. The promise lifetime is detailed below. |
| M18 | `exportContentFrames` 25062 → `export/exportDialogResult.ts:81`<br>`exportFrameCache` 25073 → `export/exportDialogResult.ts:92`<br>`exportFrameRevision` 25074 → `export/exportDialogResult.ts:93` | All were after retained lazy and the command map and keep their mutual order. The pinned maps allocate empty caches and the pinned revision starts at zero. The cache access is detailed below. |
| M19 | `INTERACTIVE_3D_DRAG_UPDATE_INTERVAL_MS` 1481 → `interactive3dWorkspaceModel.ts:90`<br>`INTERACTIVE_3D_POST_OPEN_POLL_COUNT` 1482 → `interactive3dWorkspaceModel.ts:91`<br>`INTERACTIVE_3D_POST_OPEN_POLL_MS` 1483 → `interactive3dWorkspaceModel.ts:92` | All were before lazy and the map and keep their mutual order. Final MainWindow:6499,6541–6543 reads the numbers when scheduling drag updates and post-open polling. |

The literal declarations allocate private values or arrays without reading app state. The prompt
spreads preserve the dependency order `HintStyle → WarningStyle` and `ButtonStyle →
PrimaryButtonStyle`. The style source objects are read as whole JSX styles after module loading
or copied by those spreads. Across the audit, there was no load-time call into a moved value.
Earlier split modules may now initialize the listed values sooner, but their application readers
still run after the module graph finishes evaluating.

The frozen source had lazy(VibeCodeGuideForm), lazy(StructureTemplatePicker),
memo(PageSvgSurface), memo(DocumentObjectView), then memo(GraphicGlyph). In the split graph,
MainWindow imports `GraphicGlyph` directly at M8. At M13 `PageSvgSurface.tsx:14` also imports
it. At M14 the MainWindow import block reaches DocumentObjectView before PageSvgSurface, and
`DocumentObjectView.tsx:55` also reaches GraphicGlyph. At M19 the source order of these calls
is memo(GraphicGlyph), memo(DocumentObjectView), memo(PageSvgSurface), then the two retained lazy
calls. `mainWindowModuleSurface.test.ts:193–198` pins one wrap per view. Installed React
`cjs/react.production.js:440–451` constructs wrappers without invoking component bodies or lazy
loaders. The dev build can create a task at `cjs/react.development.js:1104–1118`; it is a
debugging effect covered by the verifier README. The wrappers do not register a view or touch
the document at module load. The source reorder is benign for app behavior.

For M17, `nativeFiles.ts:162–175` initializes the binding to undefined implicitly. The first
open, save or prewarm call reaches `loadTauriDialogModule` and assigns the lazy import promise.
The rejected prewarm path clears it in its catch. MainWindow's prewarm call is in the mount
effect (M19 MainWindow:2794). There is no module-load dialog import, event subscription or
cache write. For M18, `exportDialogResult.ts:81–89` reads and writes exportContentFrames only
inside `exportPresentationDocument`. `exportDialogResult.ts:92–100` uses the cache and
increments the revision only for a miss inside `exportDialogFrame`. Advancing empty WeakMap
allocation and zero initialization has no effect on a reader.

I rechecked the 12 source hashes in `scripts/split/pure-allowlist.json` against the frozen
blob and checked the bindings and reader sites. The eight moved pins cover two style spreads,
three memos and three export-cache declarations. The four retained pins are the Spin 3D WeakMap, the two
lazy wrappers and `pendingCrashNoteChecked`. The latter is a local flag initialized to false.
The Spin 3D WeakMap is empty at allocation and is first read and populated by
`spin3dStereoReference` (frozen MainWindow:1920–1923). The retained command map is outside
the allowlist and remains an effect in the verifier.

## Worker checks

macOS Intel (Darwin x86_64), Node 24.21.0, pnpm 10.12.1, TypeScript 5.9.3 and esbuild
0.27.7. The worker completed both replay chains, the import and initializer review, and both
extra-file probes on this host. I used the locally cached pinned pnpm and a disposable copy of
the repository with the existing dependency links, so Vite and Vitest could write their temp
files locally. The targeted tests ran on the unsplit sources. The root lint command ran after
copying the verified M19 tree into that copy.

| Command | Result |
| --- | --- |
| `pnpm vitest run scripts/split/move-toplevel.test.ts --maxWorkers=4` | Passed, 80 tests |
| `pnpm vitest run scripts/split/verify-toplevel-move.test.ts --maxWorkers=4` | Passed, 244 tests |
| `pnpm lint` on M19 | Passed, `tsc -p tsconfig.json --noEmit` exited 0 |
| `node scripts/split/verify-toplevel-move.mjs --base HEAD` in the worker checkout | Passed, moved 0, declarations 632, split files 0, errors 0 |

The completed cross-host and generated-tree checks are recorded in Integrator results.

## Integrator results

On macOS Apple silicon (darwin arm64, Node 26.9.0), the reviewer replay of `68083cbd` exited
0. The tooling digest was `b7bf1475…670a`; all 22 rows and the final digest
`c8bf19ea0819db32911124abf5a0d60a3959adca714aefce560c5c8a541dddac` matched, and both
extra-file probes were rejected.

On Windows x64 (win32 x64, Node 24.19.0) at `b7474c18`, the replay exited 0 using the
fallback form: the JS block was saved as `replay.cjs` and run with
`node -e "require('./replay.cjs')"`, because the replay reads `process.argv.slice(1)`.
All 22 digests and the final digest matched, the tooling digest was `b7bf1475…670a`, and
both probes were rejected.

On macOS Intel (darwin x64, 2026-12-02), a disposable checkout followed For the integrator
steps 1–4. The unsplit build:web passed, the `--retain-final` replay was identical across
22 steps, and the copy of the M19 sources passed its digest checks. On the split tree,
`pnpm lint` and build:web passed. `pnpm vitest run --maxWorkers=4` passed 28,582 tests,
failed 3 and skipped 147. The failures were 5 s timeouts in
`ringFillLayering.dom.test.ts` ("keeps molecule handles, hover rings and label editor above a
later 400 labels") and `toolbarZoomCells.dom.test.tsx` ("stays four cells with working
buttons after reorder, drag-out, gallery re-add and Restore Defaults", macos and windows).
The same three failed identically when run alone on the unsplit tree on that host; they are
inherited host-speed timeouts, not caused by the split.

Of 115 hash-stripped asset groups, 111 were identical in bytes, startup role and static and
dynamic edges. Four differed in bytes only, with unchanged edges and startup set:
AboutWindow +6, ToolPalette -6 and startup index +12 from build-stamp text; MainWindow +85
from preload-dependency order and minified alias names. No chunk or lazy boundary moved.

The outstanding M3b production import check is resolved as benign: in both production builds
the Ruler class sits at the same offset in the MainWindow chunk, and the Daybrush DOM probe
is absent from every chunk (tree-shaken).

For the macOS Intel Fast Refresh observation, `./run-app --dev` ran on the split tree. Editing
the aria-label "Close the warnings list" at
`apps/desktop/src/documentWindow/prompts/FileWarningsList.tsx:24` produced
`[vite] (client) hmr update /src/documentWindow/prompts/FileWarningsList.tsx` without a page
reload, and the drawing survived the hot swap. This was observed through the dev server in a
browser on the same Vite server, not the native window.

Known limits, logged for 1.2.5: the probe check asserts only exit 1, not the specific
non-source-file diagnostic; step 3's build replaces dist, so the unsplit chunk files are not
kept for steps 4 and 6; and step 4 grouping collapses same-named chunks.

## For the integrator

Run in a disposable full checkout with its dependencies already present and this report
available at `scripts/split/DRY-RUN.md`. Start with the frozen unsplit sources. Confirm the
git blob with `git rev-parse HEAD:apps/desktop/src/MainWindow.tsx` and compare the replay
header's tooling digest against the frozen record. Record the host and architecture for each
run with `node -p "process.platform + ' ' + process.arch"`.

1. Capture the unsplit web build and assets. `apps/desktop/package.json:13` defines
   `build:web` as `vite build`. Use the same build inputs and options for both runs.

   ```sh
   pnpm --filter @chemdraft/desktop build:web
   node -e "const f=require('node:fs'),p=require('node:path'),ts=require('typescript');const dist=p.join('apps','desktop','dist'),assets=p.join(dist,'assets');const walk=d=>f.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(p.join(d,e.name)):[p.join(d,e.name)]);const names=walk(assets).map(x=>p.relative(assets,x).split(p.sep).join('/')).sort(),known=new Set(names);const rows=names.map(name=>{const disk=p.join(assets,...name.split('/')),statics=[],dynamic=[];const edge=(out,s)=>{if(s&&ts.isStringLiteralLike(s)&&s.text.startsWith('.')){const to=p.posix.normalize(p.posix.join(p.posix.dirname(name),s.text));if(known.has(to))out.push(to)}};if(/\.(?:m?js)$/.test(name)){const sf=ts.createSourceFile(name,f.readFileSync(disk,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);const visit=n=>{if(ts.isImportDeclaration(n)||ts.isExportDeclaration(n))edge(statics,n.moduleSpecifier);if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword)edge(dynamic,n.arguments[0]);ts.forEachChild(n,visit)};visit(sf)}return {name,normalized:name.replace(/-[A-Za-z0-9_-]{8}(?=\.[^.]+$)/,''),bytes:f.statSync(disk).size,statics,dynamic}});const by=new Map(rows.map(r=>[r.name,r])),startup=new Set();const add=n=>{if(by.has(n)&&!startup.has(n)){startup.add(n);by.get(n).statics.forEach(add)}};const html=f.readFileSync(p.join(dist,'index.html'),'utf8');for(const m of html.matchAll(/(?:src|href)=[\x22\x27][^\x22\x27 ]*\/assets\/([^\x22\x27 ]+)[\x22\x27]/g))add(m[1]);f.writeFileSync(process.argv[1],JSON.stringify(rows.map(r=>({...r,startup:startup.has(r.name)})),null,2)+'\n')" -- split-before-assets.json
   ```

2. Replay and retain the verified M19 snapshot. Compare all 22 digest rows with this report.
   Substitute the printed `retainedFinal` path for `<retainedFinal>` in the copy command.
   Run that command only in the disposable checkout. It checks the unsplit input and the
   whole M19 state before copying the verified sources and checking the copy's digest.

   ```sh
   node -e "const t=require('node:fs').readFileSync('scripts/split/DRY-RUN.md','utf8'); const f=String.fromCharCode(96).repeat(3); eval(t.split(f+'js\n')[1].split('\n'+f)[0])" -- --retain-final
   node -e "const f=require('node:fs'),p=require('node:path'),a=require('node:assert/strict'),c=require('node:crypto');const source=p.resolve(process.argv[1]),target=process.cwd(),main='apps/desktop/src/MainWindow.tsx',split='apps/desktop/src/documentWindow';const disk=(base,name)=>p.join(base,...name.split('/'));const sha=b=>c.createHash('sha256').update(b).digest('hex');const list=(base,dir)=>f.readdirSync(disk(base,dir),{withFileTypes:true}).flatMap(e=>{const name=dir+'/'+e.name;if(e.isDirectory())return list(base,name);a(e.isFile(),name);return [name]});const digest=(base,paths)=>sha(JSON.stringify(paths.sort().map(n=>[n,sha(f.readFileSync(disk(base,n)))])));const final='c8bf19ea0819db32911124abf5a0d60a3959adca714aefce560c5c8a541dddac';a.equal(f.existsSync(disk(target,split)),false);a.equal(digest(target,[main]),'b02065ee39eae267d7ffa06f5168e25341e42df98f69aa87870e69ab2cc70ce0');a.equal(digest(source,[main,...list(source,split)]),final);f.cpSync(disk(source,main),disk(target,main));f.cpSync(disk(source,split),disk(target,split),{recursive:true,errorOnExist:true,force:false});a.equal(digest(target,[main,...list(target,split)]),final);" -- "<retainedFinal>"
   ```

3. Run the generated-tree checks in order, then capture the same asset listing from the M19
   build. The full suite includes the 13 MainWindow source-text readers through
   `readMainWindowSources`, the module export-surface test, and the existing MainWindow
   importers (164 in the handoff). Preserve the command results and counts.

   ```sh
   pnpm lint
   pnpm vitest run
   pnpm --filter @chemdraft/desktop build:web
   node -e "const f=require('node:fs'),p=require('node:path'),ts=require('typescript');const dist=p.join('apps','desktop','dist'),assets=p.join(dist,'assets');const walk=d=>f.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(p.join(d,e.name)):[p.join(d,e.name)]);const names=walk(assets).map(x=>p.relative(assets,x).split(p.sep).join('/')).sort(),known=new Set(names);const rows=names.map(name=>{const disk=p.join(assets,...name.split('/')),statics=[],dynamic=[];const edge=(out,s)=>{if(s&&ts.isStringLiteralLike(s)&&s.text.startsWith('.')){const to=p.posix.normalize(p.posix.join(p.posix.dirname(name),s.text));if(known.has(to))out.push(to)}};if(/\.(?:m?js)$/.test(name)){const sf=ts.createSourceFile(name,f.readFileSync(disk,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);const visit=n=>{if(ts.isImportDeclaration(n)||ts.isExportDeclaration(n))edge(statics,n.moduleSpecifier);if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword)edge(dynamic,n.arguments[0]);ts.forEachChild(n,visit)};visit(sf)}return {name,normalized:name.replace(/-[A-Za-z0-9_-]{8}(?=\.[^.]+$)/,''),bytes:f.statSync(disk).size,statics,dynamic}});const by=new Map(rows.map(r=>[r.name,r])),startup=new Set();const add=n=>{if(by.has(n)&&!startup.has(n)){startup.add(n);by.get(n).statics.forEach(add)}};const html=f.readFileSync(p.join(dist,'index.html'),'utf8');for(const m of html.matchAll(/(?:src|href)=[\x22\x27][^\x22\x27 ]*\/assets\/([^\x22\x27 ]+)[\x22\x27]/g))add(m[1]);f.writeFileSync(process.argv[1],JSON.stringify(rows.map(r=>({...r,startup:startup.has(r.name)})),null,2)+'\n')" -- split-after-assets.json
   ```

4. Compare asset membership, exact filenames, bytes and edge roles from both lists. The
   following command groups the build's actual results by hash-stripped name and prints both
   sides as JSON lines. The static closure from the HTML entries marks startup assets.
   Follow the dynamic edges from that closure and from other entries to compare lazy
   boundaries. For separate workers or Vite preload wrappers, inspect the emitted worker
   and preload references as well. `workerRuntimeChunks` at
   `apps/desktop/vite.config.ts:180` configures worker output. Derive the app's chunks
   from the actual build results. Investigate unexplained size or boundary changes without
   a fixed byte threshold.

   ```sh
   node -e "const f=require('node:fs');const read=x=>JSON.parse(f.readFileSync(x,'utf8'));const before=read('split-before-assets.json'),after=read('split-after-assets.json');const group=rows=>{const by=new Map(),index=new Map(rows.map(r=>[r.name,r.normalized]));for(const {normalized,...r} of rows){if(!by.has(normalized))by.set(normalized,[]);by.get(normalized).push({...r,statics:r.statics.map(n=>index.get(n)),dynamic:r.dynamic.map(n=>index.get(n))})}return by};const a=group(before),b=group(after);for(const asset of [...new Set([...a.keys(),...b.keys()])].sort())console.log(JSON.stringify({asset,before:a.get(asset)||[],after:b.get(asset)||[]}));"
   ```

5. Retain the baseline and M19 command results and chunk comparison with the replay evidence
   before releasing M1a. Run the same commands on macOS Intel, macOS Apple silicon and Windows
   x64 as available and compare the 22 SHA-256s on the same frozen inputs. Record unavailable
   hosts. The macOS build and Rust CI commands are in `.github/workflows/ci.yml:77,100–106`.
   Linux and Windows Vitest commands are at 41 and 127. An unsplit CI result cannot substitute
   for the generated-tree checks. Use the web build command on Windows.

6. Resolve M3b's production import question before accepting that move. Use the retained
   M3b snapshot in a fresh disposable checkout and compare the actual transformed imports
   and Ruler/Daybrush initializer placement against the baseline. If the source review leaves
   any other effect unresolved, compare adjacent transformed files or trace actual module
   evaluation before accepting the affected step. For a failure in the verifier, types,
   source readers or build, reopen the responsible package with the first failing step and
   exact diagnostic. Keep the generated tree as replayed.

7. Record the macOS Fast Refresh observation separately. In the disposable generated checkout
   run `./run-app --dev` and open a drawing with at least one molecule. Read the export lines
   of a new component-only file before editing one string in it. M19's
   `apps/desktop/src/documentWindow/prompts/FileWarningsList.tsx:9` has a single component
   export, and "Close the warnings list" at line 24 is an editable string. Record the file,
   the edited string, the dev-server signal and whether the drawing survives a hot swap or is
   lost on page reload. This is a development observation. Either result satisfies it.

The replay prints the scratch directory when retention is enabled. Keep the required evidence
and remove that unique rehearsal directory and the disposable build checkout when finished.
