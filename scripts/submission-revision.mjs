import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { API_BYTES, id, policy, prefix, sha } from './github.mjs';
import { checkedRepository, eligible, paged, readBlob, repositoryTree, unchanged } from './submission-github.mjs';
import { git } from './project.mjs';
import { hash } from './sdk.mjs';
import { activeKey } from './submission-check.mjs';

const changed = () => new Error('REVISION_TARGET_CHANGED');
const READBACK_ATTEMPTS = 5;

export function revisionTarget(pull, file, publisherId) {
    return { number: Number(id(pull.number)), repositoryId: id(pull.head.repo.id), branch: pull.head.ref,
        head: sha(pull.head.sha), draft: Boolean(pull.draft), file, publisherId };
}

export function checkRevisionTarget(snapshot, target, call, pushedHead, { allowMerged = false } = {}) {
    unchanged(snapshot, call);
    const pull = call(`${prefix}/pulls/${id(target.number)}`);
    if (pull.number !== target.number || pull.user.type !== 'User'
        || id(pull.user.id) !== snapshot.actor.id || id(pull.base.repo.id) !== policy.repositoryId
        || pull.base.ref !== policy.defaultBranch || !pull.head.repo || id(pull.head.repo.id) !== target.repositoryId
        || pull.head.ref !== target.branch || !/^community\/(?:first_release|update)\/[0-9a-f]{24}(?:-after-[1-9][0-9]*)?$/u.test(target.branch)) throw changed();
    const head = sha(pull.head.sha);
    if (allowMerged && pull.state === 'closed' && pull.merged === true) {
        unchanged(snapshot, call);
        if (head !== pushedHead) {
            const comparison = call(`${prefix}/compare/${sha(pushedHead)}...${head}`);
            if (comparison.status !== 'ahead' || comparison.merge_base_commit?.sha !== pushedHead) throw changed();
        }
        return { pull, merged: true };
    }
    if (pull.state !== 'open' || pull.merged || Boolean(pull.draft) !== target.draft
        || ![target.head, pushedHead].includes(head)) throw changed();
    const repo = checkedRepository(pull.head.repo.full_name, call);
    const sameRepo = snapshot.actor.id === policy.repositoryOwnerId;
    if (id(repo.id) !== target.repositoryId || id(repo.owner.id) !== snapshot.actor.id || repo.permissions?.push !== true
        || target.branch === repo.default_branch || (sameRepo ? repo.fork || target.repositoryId !== policy.repositoryId
            : !repo.fork || id(repo.parent.id) !== policy.repositoryId)) throw changed();
    const ref = call(`repos/${repo.full_name}/git/ref/heads/${target.branch}`);
    const branchHead = sha(ref.object.sha);
    if (ref.ref !== 'refs/heads/' + target.branch
        || branchHead !== pull.head.sha && !(branchHead === pushedHead && pull.head.sha === target.head)) throw changed();
    return { pull, name: repo.full_name, branchHead };
}

async function readback(check, head, wait = delay, allowUnpushed = false) {
    for (let attempt = 1; attempt <= READBACK_ATTEMPTS; attempt++) {
        const current = check();
        if (current.merged) return current;
        if (current.branchHead !== head) {
            if (allowUnpushed && attempt === 1) return current;
            throw changed();
        }
        if (current.pull.head.sha === head) return current;
        if (attempt < READBACK_ATTEMPTS) await wait(1000);
    }
    throw new Error('REVISION_HEAD_NOT_VISIBLE');
}

export async function recoverRevision(snapshot, target, sdk, call, head, wait, options) {
    const current = await readback(() => checkRevisionTarget(snapshot, target, call, head, options), head, wait, true);
    return current.merged ? current : revisionFiles(current, target, sdk, call);
}

// Only replace files introduced by this PR and belonging to its single version request.
export function readRevision(snapshot, target, sdk, call) {
    return revisionFiles(checkRevisionTarget(snapshot, target, call), target, sdk, call);
}

function revisionFiles({ pull, name }, target, sdk, call) {
    const files = paged(`${prefix}/pulls/${target.number}/files`, call);
    if (files.length !== pull.changed_files || !files.some(f => f.filename === target.file)) throw changed();
    const tree = repositoryTree(name, pull.head.sha, call);
    const read = file => readBlob(name, tree.get(file), call);
    let size = 0;
    for (const file of files) {
        const entry = tree.get(file.filename);
        if (file.status !== 'added' || file.previous_filename || !entry || entry.mode !== '100644'
            || file.sha !== entry.sha || !Number.isSafeInteger(entry.size) || entry.size < 0) throw changed();
        if ((size += entry.size) > API_BYTES) throw new Error('SUBMISSION_SIZE_EXCEEDED');
    }
    const bytes = read(target.file);
    const submission = sdk.document('SUBMISSION', bytes, target.file).value;
    if (submission.publisherId !== target.publisherId) throw changed();
    const accountId = target.file.split('/')[1];
    if (target.file !== `submissions/${id(accountId)}/${submission.pluginId}/${submission.version}.json`) throw changed();
    const publisherFile = `publishers/${accountId}/${submission.publisherId}.json`;
    const allowed = new Set([target.file, publisherFile, submission.market.icon?.path,
        ...(submission.market.screenshots ?? []).map(image => image.path)]);
    const changes = new Map();
    for (const { filename } of files) {
        if (!allowed.has(filename) || filename !== target.file && filename !== publisherFile
            && !filename.startsWith(`assets/${accountId}/${submission.pluginId}/${submission.version}/`)) throw changed();
        changes.set(filename, filename === target.file ? bytes : read(filename));
    }
    return { pull, name, changes, submission, publisherFile };
}

export function revisionPublisher(state, previous, sdk) {
    const { publisherFile, changes, submission } = previous;
    const registered = state.read(publisherFile, 'PUBLISHER');
    const bytes = changes.get(publisherFile);
    const pending = bytes && sdk.document('PUBLISHER', bytes, publisherFile);
    const accountId = publisherFile.split('/')[1];
    for (const record of [registered, pending].filter(Boolean)) {
        if (record.value.publisherId !== submission.publisherId || record.value.githubAccount.id !== accountId) {
            throw new Error('REVISION_PUBLISHER_CHANGED');
        }
    }
    if (!registered && !pending) throw changed();
    if (registered && pending) {
        const currentKey = activeKey(registered.value), originalKey = activeKey(pending.value);
        if (registered.value.githubAccount.type !== pending.value.githubAccount.type
            || currentKey.keyId !== originalKey.keyId || currentKey.publicKeySpkiBase64 !== originalKey.publicKeySpkiBase64) {
            throw new Error('REVISION_PUBLISHER_CHANGED');
        }
    }
    return registered ?? pending;
}

export function revisionDelta(previous, changes) {
    const files = [];
    for (const file of new Set([...previous.keys(), ...changes.keys()])) {
        const before = previous.get(file), after = changes.get(file);
        if (before && after?.equals(before)) continue;
        files.push({ path: file, before: before ? hash(before) : null, after: after ? hash(after) : null });
    }
    return files;
}

export async function pushRevision({ snapshot, revision, previous, changes, preview, sdk, call, step, rememberHead, wait, readGit = git }) {
    const check = pushedHead => {
        if (!eligible(preview.result.owner, snapshot.actor, call)) throw new Error('OWNER_AUTHORIZATION_REQUIRED');
        return checkRevisionTarget(snapshot, revision, call, pushedHead);
    };
    const { name } = check();
    const checkout = fs.mkdtempSync(path.join(sdk.workspace, 'revision-'));
    const run = (...args) => readGit(checkout, ...args);
    run('init');
    run('remote', 'add', 'origin', `https://github.com/${name}.git`);
    await step('git_fetch', () => run('fetch', '--depth=1', 'origin', revision.head));
    if (run('rev-parse', 'FETCH_HEAD') !== revision.head) throw changed();
    // Build from the pinned tree without checking out PR files or applying repository filters.
    run('read-tree', revision.head);
    for (const file of preview.delta) {
        if (!previous.has(file.path) && run('ls-tree', revision.head, '--', file.path)) throw changed();
        const bytes = changes.get(file.path);
        if (!bytes) run('update-index', '--force-remove', '--', file.path);
        else {
            if (hash(bytes) !== file.after) throw new Error('PREVIEW_CHANGED');
            const blob = sha(run('hash-object', '-w', '--no-filters', sdk.save(bytes)));
            run('update-index', '--add', '--cacheinfo', '100644', blob, file.path);
        }
    }
    const head = sha(run('commit-tree', sha(run('write-tree')), '-p', revision.head, '-m', preview.title));
    if (run('show', '-s', '--format=%P', head) !== revision.head) throw changed();
    rememberHead(head);
    const ref = 'refs/heads/' + revision.branch;
    await step('git_push', () => {
        const current = check(head);
        if (current.branchHead === head) return;
        const remote = `https://github.com/${current.name}.git`;
        try { run('push', '--porcelain', `--force-with-lease=${ref}:${revision.head}`, remote, `${head}:${ref}`); }
        catch (error) {
            if (check(head).branchHead !== head) throw error;
        }
    });
    const { pull } = await readback(() => check(head), head, wait);
    return { number: pull.number, url: pull.html_url, head, revised: true };
}
