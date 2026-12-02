import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { API_BYTES, sha } from './github.mjs';
import { hash } from './sdk.mjs';
import { sourceFacts } from './project.mjs';
import { readFile } from './submission-fields.mjs';
import { projectFolder, projectIdentity, managementFolder, managementIdentity, submissionHome, STATE_BYTES, writeState } from './submission-state.mjs';
import { sourceCandidate } from './submission-candidate.mjs';
import { contentRelease } from './submission-content-release.mjs';
import { locales } from './submission-ui.mjs';
import { versionAvailable } from './submission-check.mjs';
import { readRevision, recoverRevision, revisionDelta, revisionPublisher } from './submission-revision.mjs';

// 启动目录只定位上次使用的项目；恢复前仍须用 GitHub 数字身份和当前源码核对。
export function sessionLocator(directory, home = submissionHome()) {
    const sourceRoot = fs.realpathSync(directory);
    const file = path.join(home, 'launches', hash(Buffer.from(sourceRoot)), 'last-session.json');
    return {
        read() {
            if (!fs.existsSync(file)) return null;
            try {
                const ref = JSON.parse(readFile(file, STATE_BYTES).toString('utf8'));
                if (ref.schemaVersion !== 1 || ref.sourceRoot !== sourceRoot || !/^[1-9][0-9]*$/u.test(ref.actorId)) throw new Error();
                const management = ref.identity?.scope === 'community-management';
                const identity = management ? managementIdentity(ref.actorId) : projectIdentity(ref.identity.repositoryId, ref.identity.projectDir, ref.identity.pluginId);
                if (!isDeepStrictEqual(ref.identity, identity)) throw new Error();
                const profile = path.join(management ? managementFolder(ref.actorId, home) : projectFolder(identity, home), 'profile.json');
                if (!fs.existsSync(profile)) return null;
                const data = JSON.parse(readFile(profile, STATE_BYTES).toString('utf8'));
                if (data.schemaVersion !== 1 || !isDeepStrictEqual(data.identity, identity)) throw new Error();
                const session = data.actors?.[ref.actorId]?.session;
                if (!session) return null;
                if (session.schemaVersion !== 1 || !Array.isArray(session.navigation)
                    || !['publish', 'revise', 'withdraw', 'YANK', 'UNYANK', 'REVOKE', 'rotation', 'transfer', 'emergency'].includes(session.operation)
                    || !locales.includes(session.locale)
                    || management && (['publish', 'revise'].includes(session.operation) || session.sourceCommit !== null)
                    || session.navigation.some(answer => !answer || !Array.isArray(answer.signature)
                        || !['ask', 'multiline', 'select', 'multiselect', 'confirm'].includes(answer.signature[0]))) throw new Error();
                return { identity, actorId: ref.actorId, session };
            } catch { throw Object.assign(new Error('PROJECT_SESSION_INVALID'), { statePath: file }); }
        },
        bind(store, actorId) { writeState(file, { schemaVersion: 1, sourceRoot, identity: store.identity, actorId }); },
    };
}

export function saveSession(context, values) {
    if (!context.store) return;
    context.store.update({ session: { schemaVersion: 1, locale: context.ui.locale, navigation: [],
        ...context.store.record.session, ...values, updatedAt: new Date().toISOString() } });
}

function pendingFile(store, digest) {
    if (!/^[a-f0-9]{64}$/u.test(digest)) throw new Error('PROJECT_SESSION_INVALID');
    return path.join(store.folder, `pending-${digest}.bin`);
}

export function savePrepared(context, prepared) {
    if (!context.store) return;
    const all = [...prepared.changes, ...[...prepared.contentFiles ?? []].map(([name, bytes]) => ['@content/' + name, bytes])];
    const files = all.map(([file, bytes]) => ({ path: file, size: bytes.length, sha256: hash(bytes) }));
    const size = files.reduce((sum, file) => sum + file.size, 0);
    if (size > API_BYTES) throw new Error('INPUT_SIZE_EXCEEDED');
    const bytes = Buffer.concat(all.map(([, bytes]) => bytes));
    if (/-----BEGIN (?:ENCRYPTED |OPENSSH |RSA |EC )?PRIVATE KEY-----/u.test(bytes.toString('utf8'))) throw new Error('PRIVATE_KEY_IN_SUBMISSION');
    const digest = hash(bytes); const target = pendingFile(context.store, digest);
    if (fs.existsSync(target)) {
        if (!readFile(target, API_BYTES).equals(bytes)) throw new Error('PROJECT_SESSION_CHANGED');
    } else fs.writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
    const source = prepared.sourceRelease ? sourceFacts(context.projectRoot) : null;
    saveSession(context, { ...(prepared.revision ? { expectedRevision: prepared.revision } : {}),
        ...(context.replacingPrepared && source ? { sourceCommit: source.commit } : {}),
        prepared: { files, size, digest, title: prepared.title,
        revision: prepared.revision, pushedHead: prepared.pushedHead,
        snapshot: prepared.snapshot ?? context.snapshot, source,
        sourceRelease: prepared.sourceRelease ?? null, previousMarket: prepared.previousMarket ?? null } });
}

export function preparedChanges(store) {
    const prepared = store.record.session?.prepared;
    if (!prepared) return null;
    const bytes = readFile(pendingFile(store, prepared.digest), API_BYTES);
    if (bytes.length !== prepared.size || hash(bytes) !== prepared.digest || !Array.isArray(prepared.files)) throw new Error('PROJECT_SESSION_CHANGED');
    let offset = 0; const changes = new Map();
    for (const file of prepared.files) {
        if (typeof file.path !== 'string' || changes.has(file.path) || !Number.isSafeInteger(file.size) || file.size < 0
            || offset + file.size > bytes.length) throw new Error('PROJECT_SESSION_INVALID');
        const content = bytes.subarray(offset, offset + file.size); offset += file.size;
        if (hash(content) !== file.sha256) throw new Error('PROJECT_SESSION_CHANGED');
        changes.set(file.path, content);
    }
    if (offset !== bytes.length || !changes.size) throw new Error('PROJECT_SESSION_INVALID');
    const contentFiles = new Map();
    for (const [file, bytes] of changes) if (file.startsWith('@content/')) {
        const name = file.slice('@content/'.length);
        if (!/^content-[a-f0-9]{64}\.(?:md|html|png|jpg|webp)$/u.test(name)) throw new Error('PROJECT_SESSION_INVALID');
        contentFiles.set(name, bytes); changes.delete(file);
    }
    return { ...prepared, changes, ...(contentFiles.size ? { contentFiles } : {}) };
}

function checkPreparedSnapshot(context, prepared) {
    // 主线前进不改变已签名的请求字节；调用方仍须按当前状态完整校验并重新确认。
    sha(prepared.snapshot?.base);
    if (!isDeepStrictEqual({ ...prepared.snapshot, base: context.snapshot.base,
        ...(context.snapshot.masterBase ? { masterBase: context.snapshot.masterBase } : {}) }, context.snapshot)) throw new Error('SESSION_IDENTITY_CHANGED');
}

export async function recoverPreparedRevision(context, prepared) {
    checkPreparedSnapshot(context, prepared);
    const { revision, pushedHead, changes } = prepared;
    const { snapshot, sdk, state, call, transport } = context;
    const remote = await recoverRevision(snapshot, revision, sdk, call, pushedHead, transport?.wait, { allowMerged: true });
    if (remote.merged) {
        const bytes = changes.get(revision.file);
        if (!bytes) throw new Error('REVISION_TARGET_CHANGED');
        const submission = sdk.document('SUBMISSION', bytes, revision.file).value;
        const original = versionAvailable(state, submission.pluginId, submission.version, submission.package.sha256);
        const record = original?.value;
        if (!record || record.owner.publisherId !== revision.publisherId || submission.publisherId !== revision.publisherId
            || revision.file !== `submissions/${record.owner.accountId}/${record.pluginId}/${record.version}.json`
            || record.owner.accountType === 'User' && record.owner.accountId !== snapshot.actor.id
            || record.sourceCommit !== submission.source.commit || record.package.expectedSize !== submission.package.expectedSize
            || !state.reference(record.submissionRef).equals(bytes)) throw new Error('REVISION_TARGET_CHANGED');
        return { original };
    }
    if (remote.pull.head.sha !== pushedHead) return null;
    if (revisionDelta(remote.changes, changes).length) throw new Error('REVISION_TARGET_CHANGED');
    return { outcome: { number: remote.pull.number, head: pushedHead, url: remote.pull.html_url, reused: true } };
}

export async function restorePrepared(context, findPendingVersion) {
    const prepared = preparedChanges(context.store);
    if (!prepared) return null;
    if (prepared.revision && prepared.pushedHead) {
        const recovered = await recoverPreparedRevision(context, prepared);
        if (recovered) return { ...prepared, ...recovered };
    } else checkPreparedSnapshot(context, prepared);
    if (!prepared.sourceRelease && !findPendingVersion) return prepared;
    const files = [...prepared.changes.keys()].filter(file => file.startsWith('submissions/'));
    if (!files.length && !prepared.sourceRelease) return prepared;
    if (files.length !== 1) throw new Error('PROJECT_SESSION_INVALID');
    const submission = context.sdk.document('SUBMISSION', prepared.changes.get(files[0]), files[0]).value;
    const original = versionAvailable(context.state, submission.pluginId, submission.version, submission.package.sha256);
    if (original) {
        if (prepared.revision) throw new Error('REVISION_TARGET_CHANGED');
        return { ...prepared, original };
    }
    const pending = !prepared.revision && findPendingVersion?.(submission);
    if (pending) return { ...prepared, pending };
    if (prepared.revision) {
        const file = `publishers/${files[0].split('/')[1]}/${submission.publisherId}.json`;
        if (prepared.changes.has(file) && context.state.tree.has(file)) {
            const previous = readRevision(context.snapshot, prepared.revision, context.sdk, context.call);
            if (!isDeepStrictEqual(prepared.changes.get(file), previous.changes.get(file))) throw new Error('REVISION_TARGET_CHANGED');
            revisionPublisher(context.state, previous, context.sdk);
            prepared.changes.delete(file);
        }
    }
    if (!prepared.sourceRelease) return prepared;
    const source = sourceFacts(context.projectRoot);
    if (!isDeepStrictEqual(source, prepared.source)) throw new Error('SOURCE_CHANGED');
    const candidate = await sourceCandidate({ ...context, resumeCandidateId: prepared.sourceRelease.id, resumeCandidateTag: prepared.sourceRelease.tag }, source,
        { projectDir: submission.buildProfile.projectDir }, submission.buildProfile.id);
    if (candidate.sourceRelease.repository !== prepared.sourceRelease.repository || candidate.sourceRelease.tag !== prepared.sourceRelease.tag
        || candidate.packageUrl !== submission.package.url
        || candidate.facts.sha256 !== submission.package.sha256 || candidate.facts.size !== submission.package.expectedSize) throw new Error('CANDIDATE_PREVIEW_CHANGED');
    const contents = contentRelease(context, submission, prepared.contentFiles);
    const urls = new Set(Object.values(submission.content ? context.sdk.invoke({ command: 'content', value: submission.content,
        locale: submission.market.defaultLocale }) : {}).map(asset => asset.url));
    return { ...prepared, submission, fetch: (url, ...args) => urls.has(url) ? contents.fetch(url, ...args) : candidate.fetch(url, ...args),
        beforeWrite: async () => { await candidate.beforeWrite(); await contents.beforeWrite(); }, actions: [...candidate.actions, ...contents.actions],
        recheck: async () => {
            if (!isDeepStrictEqual(sourceFacts(context.projectRoot), source)) throw new Error('SOURCE_CHANGED');
            await candidate.recheck();
        } };
}
