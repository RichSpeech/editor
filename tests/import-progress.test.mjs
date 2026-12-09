import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, updateImportProgress, runImport } from '../web/js/importProgress.js';

test('file reads report bytes and completion for text and audio buffers', async () => {
  const previous = globalThis.FileReader;
  globalThis.FileReader = class {
    readAsText() { this.result = 'hello'; this.finish(); }
    readAsArrayBuffer() { this.result = new Uint8Array([1,2,3,4,5]).buffer; this.finish(); }
    finish() { queueMicrotask(() => { this.onprogress({loaded:2,total:5,lengthComputable:true}); this.onload(); }); }
  };
  try {
    for (const mode of ['text','arrayBuffer']) {
      const updates = [];
      const result = await readFile({size:5}, mode, (p) => updates.push(p));
      assert.deepEqual(updates, [{loaded:2,total:5}, {loaded:5,total:5}]);
      assert.equal(mode === 'text' ? result : result.byteLength, mode === 'text' ? 'hello' : 5);
    }
  } finally { globalThis.FileReader = previous; }
});

test('progress distinguishes measured transfers from processing and restores controls on failure', async () => {
  const previous = globalThis.document;
  const elements = new Map();
  for (const id of ['import-progress','import-progress-bar','import-progress-label','import-progress-detail']) {
    elements.set(id, {hidden:true, focus(){}, removeAttribute(name){delete this[name];}});
  }
  const surfaces = [{inert:false}, {inert:true}];
  globalThis.document = { getElementById: (id) => elements.get(id), querySelectorAll: () => surfaces };
  try {
    updateImportProgress('Downloading', {loaded:5,total:10});
    assert.equal(elements.get('import-progress-bar').value, 50);
    assert.match(elements.get('import-progress-detail').textContent, /50%/);
    updateImportProgress('Decoding');
    assert.equal(elements.get('import-progress-bar').value, undefined);
    const errors = [];
    await runImport('Reading', async () => {
      assert.equal(elements.get('import-progress').hidden, false);
      assert.ok(surfaces.every((s) => s.inert));
      let duplicateRan = false;
      await runImport('Duplicate', async () => { duplicateRan = true; }, () => {});
      assert.equal(duplicateRan, false);
      throw new Error('Read failed');
    }, (err) => errors.push(err.message));
    assert.deepEqual(errors, ['Reading: Read failed']);
    assert.equal(elements.get('import-progress').hidden, true);
    assert.deepEqual(surfaces.map((s) => s.inert), [false,true]);
  } finally { globalThis.document = previous; }
});
