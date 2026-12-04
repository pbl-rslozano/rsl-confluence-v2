import { pathToFileURL } from 'node:url';
// What a publish job may do with a release that already exists for its tag.
// 2.8.2: the repository has GitHub immutable releases, so a published release can never take more assets. A release
// already published for the same commit is therefore skipped ('skip'), a draft for the same commit is filled ('update'),
// and anything else is refused.
export function releaseAction({requestedDraft,existingDraft,existingTarget,expectedTarget}) {
 if(existingTarget !== expectedTarget) throw new Error('Release tag points to another commit');
 if(existingDraft) return 'update';
 if(requestedDraft) throw new Error('Draft request cannot mutate a published release');
 return 'skip';
}
/** Throws unless the existing release may be updated (kept for callers that only need the yes/no answer). */
export function assertReleaseMutationAllowed(args) {
 if(releaseAction(args) !== 'update') throw new Error('Release is already published (immutable): it cannot be changed');
}
if(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
 const [requestedDraft,existingDraft,existingTarget,expectedTarget]=process.argv.slice(2);
 if(!['true','false'].includes(requestedDraft)||!['true','false'].includes(existingDraft))throw new Error('Release draft state is missing or invalid');
 process.stdout.write(releaseAction({requestedDraft:requestedDraft==='true',existingDraft:existingDraft==='true',existingTarget,expectedTarget}) + '\n');
}
