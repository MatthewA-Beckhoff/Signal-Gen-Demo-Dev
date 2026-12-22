import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolvePublic } from '../src/server.js';

const root = path.resolve('public');

test('paths inside public resolve', () => {
  assert.equal(resolvePublic('/', root), path.join(root, 'index.html'));
  assert.equal(resolvePublic('/js/rules.js', root), path.join(root, 'js', 'rules.js'));
  assert.equal(resolvePublic('/js/', root), path.join(root, 'js', 'index.html'));
});

test('traversal attempts stay inside public or are refused', () => {
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/js/../../src/plc.js', '/..%5cpackage.json', '/%00']) {
    const r = resolvePublic(p, root);
    assert.ok(r === null || r.startsWith(root + path.sep), `${p} -> ${r}`);
    assert.ok(r === null || !r.endsWith('package.json') || r.startsWith(root + path.sep));
  }
  assert.equal(resolvePublic('/%E0%A4%A', root), null);   // malformed escape
});
