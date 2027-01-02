import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAdminOperation } from '../lib/admin.js';
import { parseArgs } from '../lib/commands.js';

const operation = args => parseAdminOperation(parseArgs(['admin','korean-posts',...args]));
test('preparing posts is a preview until --confirm', () => {
  const preview = operation(['prepare']);
  assert.deepEqual(preview.body,{days:2,dryRun:true}); assert.equal(preview.mutates,false);
  const go = operation(['prepare','--days','7','--confirm']);
  assert.deepEqual(go.body,{days:7,dryRun:false}); assert.equal(go.mutates,true); assert.equal(go.requiresRun,false);
  assert.throws(()=>operation(['prepare','--days','31']));
  assert.throws(()=>operation(['list']));
});
