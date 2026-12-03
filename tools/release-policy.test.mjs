import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertReleaseMutationAllowed } from './release-policy.mjs';
const base = {requestedDraft:true, existingDraft:true, expectedTarget:'abc', existingTarget:'abc'};
test('draft rerun may update the same draft commit',()=>assert.doesNotThrow(()=>assertReleaseMutationAllowed(base)));
test('draft request cannot change a published release',()=>assert.throws(()=>assertReleaseMutationAllowed({...base,existingDraft:false}),/published/));
test('a different source commit is refused for draft and published releases',()=>{for(const requestedDraft of [true,false])assert.throws(()=>assertReleaseMutationAllowed({...base,requestedDraft,existingTarget:'other'}),/another commit/);});
// 2.8.2: the repository has GitHub immutable releases; a published release can no longer take assets, so a rerun must
// stop before uploading (3 Dec 2026: v2.8.1-windows was published before its installers were attached).
test('a published release is immutable: no rerun may change it',()=>{for(const requestedDraft of [true,false])assert.throws(()=>assertReleaseMutationAllowed({...base,requestedDraft,existingDraft:false}),/immutable|published/);});
