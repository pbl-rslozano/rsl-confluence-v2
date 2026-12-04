import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertReleaseMutationAllowed, releaseAction } from './release-policy.mjs';
const base = {requestedDraft:true, existingDraft:true, expectedTarget:'abc', existingTarget:'abc'};
test('draft rerun may update the same draft commit',()=>assert.doesNotThrow(()=>assertReleaseMutationAllowed(base)));
test('draft request cannot change a published release',()=>assert.throws(()=>assertReleaseMutationAllowed({...base,existingDraft:false}),/published/));
test('a different source commit is refused for draft and published releases',()=>{for(const requestedDraft of [true,false])for(const existingDraft of [true,false])assert.throws(()=>assertReleaseMutationAllowed({...base,requestedDraft,existingDraft,existingTarget:'other'}),/another commit/);});
// 2.8.2: the repository has GitHub immutable releases. A release published for this same commit is left alone (its job
// succeeds with nothing to do), so a full publish run can complete the platforms that are still missing.
test('an existing draft for the same commit is updated',()=>{for(const requestedDraft of [true,false])assert.equal(releaseAction({...base,requestedDraft}),'update');});
test('a release already published for the same commit is skipped, not changed',()=>assert.equal(releaseAction({...base,requestedDraft:false,existingDraft:false}),'skip'));
test('a draft request against a published release still fails',()=>assert.throws(()=>releaseAction({...base,existingDraft:false}),/published/));
