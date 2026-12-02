import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { git } from '../project.mjs';
import { policy, prefix } from '../github.mjs';
import { hash, root } from '../sdk.mjs';
import { openProject, projectFolder, projectIdentity } from '../submission-state.mjs';
import { restorePrepared, savePrepared, saveSession, sessionLocator } from '../submission-session.mjs';
import { stateReader } from '../submission-github.mjs';
import { checkPull } from '../submission-pr.mjs';
import { runWizard } from '../submit.mjs';
import { candidateTag } from '../submission-candidate.mjs';
import { prepareSubmission, withEmergencyState, withRepositoryFiles } from './local-sdk.mjs';
import { readRevision, revisionPublisher, revisionTarget } from '../submission-revision.mjs';

const encoded = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const commit = (cwd, title) => git(cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', title);
const write = (root, file, bytes) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
};

for (const update of [false, true]) test('完整向导修订' + (update ? '已发布插件的新版本' : '首次投稿') + '并保留原 PR', async t => {
    const sdk = prepareSubmission(), workspace = sdk.workspace;
    const keys = fs.mkdtempSync(path.join(path.dirname(root), 'revision-key-test-'));
    const priorExit = process.exitCode;
    t.after(() => { process.exitCode = priorExit; fs.rmSync(keys, { recursive: true }); fs.rmSync(workspace, { recursive: true }); });
    const vector = name => JSON.parse(fs.readFileSync(path.join(sdk.resources, 'resources/community/v1/vectors', name + '.json'), 'utf8'));
    const old = vector('submission');
    const { version, pluginId, publisherId } = old;
    const noteBytes = Buffer.from('# Revised release notes\n\n- First change\n- Second change\n');
    const noteName = 'content-' + hash(noteBytes) + '.md', marketTag = 'market-content-' + pluginId + '-' + version;
    const noteUrl = old.source.repository + '/releases/download/' + marketTag + '/' + noteName;
    const manualReadme = { en: { format: 'markdown', resources: {}, asset: {
        name: noteName, url: noteUrl, mediaType: 'text/markdown', size: noteBytes.length, sha256: hash(noteBytes) } } };
    const actor = { id: update ? policy.repositoryOwnerId : '101', type: 'User', login: update ? policy.repository.split('/')[0] : 'author' };
    const pair = generateKeyPairSync('ed25519');
    for (const [name, key, type] of [['private', pair.privateKey, 'pkcs8'], ['public', pair.publicKey, 'spki']]) {
        write(keys, name + '-key.pem', key.export({ format: 'pem', type }));
    }
    const publisher = vector('structure/publisher');
    publisher.githubAccount.id = actor.id;
    publisher.signingKeys[0].publicKeySpkiBase64 = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const publisherFile = `publishers/${actor.id}/${publisherId}.json`;
    const submissionFile = `submissions/${actor.id}/${pluginId}/${version}.json`;
    const source = path.join(workspace, 'source'), repository = { id: '405', full_name: 'example/plugin', owner: actor, default_branch: 'main' };
    fs.mkdirSync(source); git(source, 'init', '-b', 'main');
    git(source, 'config', 'core.autocrlf', 'false');
    git(source, 'remote', 'add', 'origin', old.source.repository + '.git');
    for (const folder of ['.', 'second']) {
        write(source, path.join(folder, '.pixivdownloader-plugin-project'), 'pixivdownloader-plugin-project-v1\n');
        write(source, path.join(folder, 'pom.xml'), '<project/>\n');
    }
    write(source, 'LICENSE', 'Original fixture license\n');
    git(source, '-c', 'core.autocrlf=false', 'add', '.'); commit(source, 'original source');
    const originalSource = git(source, 'rev-parse', 'HEAD');
    old.source.commit = originalSource;
    old.source.archive.url = old.source.repository + '/archive/' + originalSource + '.zip';
    const baseFiles = new Map(), oldFiles = new Map([[submissionFile, encoded(old)]]);
    if (update) {
        const binding = vector('structure/binding'), published = vector('structure/published');
        binding.pluginId = published.pluginId = pluginId; binding.owner.accountId = published.owner.accountId = actor.id;
        published.version = '2.3.3';
        old.source.previousReviewedCommit = published.sourceCommit;
        baseFiles.set('plugin-bindings/' + pluginId + '.json', encoded(binding));
        baseFiles.set('published/' + pluginId + '/2.3.3.json', encoded(published));
        baseFiles.set(publisherFile, encoded(publisher));
    } else {
        old.content = { readme: manualReadme };
        oldFiles.set(publisherFile, encoded(publisher));
        const image = fs.readFileSync(path.join(sdk.resources, 'resources/community/v1/vectors/images/static.png'));
        const imagePath = `assets/${actor.id}/${pluginId}/${version}/${hash(image)}.png`;
        old.market.icon = { path: imagePath, alt: { en: 'Previous icon' } };
        oldFiles.set(imagePath, image);
    }
    oldFiles.set(submissionFile, encoded(old));
    const upstream = { id: policy.repositoryId, full_name: policy.repository, default_branch: 'master',
        owner: { id: policy.repositoryOwnerId }, permissions: { push: true }, fork: false };
    const fork = update ? upstream : { id: '202', full_name: 'author/renamed-fork', default_branch: 'master',
        owner: actor, fork: true, parent: upstream, permissions: { push: true } };
    const remote = path.join(workspace, 'community.git'), authoring = path.join(workspace, 'seed');
    fs.mkdirSync(remote); git(remote, 'init', '--bare'); fs.mkdirSync(authoring); git(authoring, 'init', '-b', 'master');
    write(authoring, 'README.md', 'Fixture\n');
    for (const [name, bytes] of baseFiles) write(authoring, name, bytes);
    git(authoring, 'add', '.'); commit(authoring, 'community base');
    const mergeBase = git(authoring, 'rev-parse', 'HEAD');
    const branch = 'community/' + (update ? 'update' : 'first_release') + '/' + 'e'.repeat(24);
    git(authoring, 'switch', '-c', branch);
    for (const [name, bytes] of oldFiles) write(authoring, name, bytes);
    git(authoring, '-c', 'core.autocrlf=false', 'add', '.'); commit(authoring, 'original submission');
    git(authoring, 'push', remote, branch);
    const originalHead = git(authoring, 'rev-parse', 'HEAD');
    git(authoring, 'switch', 'master');
    if (!update) {
        write(authoring, publisherFile, oldFiles.get(publisherFile));
        git(authoring, '-c', 'core.autocrlf=false', 'add', publisherFile);
        commit(authoring, 'publisher registered by another plugin');
        baseFiles.set(publisherFile, oldFiles.get(publisherFile));
    }
    git(authoring, 'push', remote, 'master');
    const base = git(authoring, 'rev-parse', 'HEAD');
    let currentBase = base;
    const head = () => git(remote, '--git-dir', remote, 'rev-parse', 'refs/heads/' + branch);
    const snapshot = { base, repositoryId: policy.repositoryId, actor };
    const url = 'https://github.com/' + policy.repository + '/pull/17';
    let state = 'open', merged = false, draft = false;
    const pr = (sha = head()) => ({ id: 123, number: 17, state, merged, draft, changed_files: docs(sha).size, html_url: url, user: actor,
        base: { ref: 'master', repo: upstream, sha: currentBase }, head: { ref: branch, repo: fork, sha } });

    write(source, 'LICENSE', 'Fixture license\n'); git(source, '-c', 'core.autocrlf=false', 'add', '.'); commit(source, 'revised source');
    const sourceCommit = git(source, 'rev-parse', 'HEAD');
    const archive = path.join(workspace, 'fixed.zip');
    git(source, '-c', 'core.autocrlf=false', 'archive', '--format=zip', '--prefix=fixed/', '-o', archive, sourceCommit);
    const sourceUrl = commit => `${old.source.repository}/archive/${commit}.zip`;
    const archives = new Map([[sourceUrl(sourceCommit), fs.readFileSync(archive)]]);
    let sourceTip = sourceCommit, invalidArchive = false;
    const pkg = path.join(workspace, 'plugin.jar');
    write(workspace, 'package/plugin.properties', `plugin.id=${pluginId}\nplugin.version=${version}\nplugin.class=example.Plugin\nplugin.description=Example\npixiv.execution-mode=host-process-full-trust\npixiv.risk-signals=NETWORK\n`);
    sdk.run('jar', ['--create', '--no-manifest', '--file', pkg, '-C', path.join(workspace, 'package'), '.']);
    const packageBytes = fs.readFileSync(pkg);
    const candidate = { schemaVersion: 1, repositoryId: repository.id, repository: repository.full_name, sourceCommit,
        runId: '301', runAttempt: 1, pluginId, version, buildProfile: old.buildProfile,
        artifact: { file: `pixivdownload-plugin-${pluginId}-${version}.jar`, size: packageBytes.length, sha256: hash(packageBytes) } };
    const marketRelease = { id: 402, tag_name: marketTag, draft: false, prerelease: true };
    const releases = [];
    const addCandidate = (value, bytes, releaseId, firstAsset) => {
        const release = { id: releaseId, tag_name: candidateTag(value), target_commitish: value.sourceCommit, prerelease: true, draft: false };
        const contents = [encoded(value), bytes];
        const assets = contents.map((data, index) => {
            const name = index ? value.artifact.file : 'source-candidate.json';
            return { id: firstAsset + index, name, state: 'uploaded', size: data.length, digest: 'sha256:' + hash(data),
                browser_download_url: old.source.repository + '/releases/download/' + release.tag_name + '/' + name };
        });
        releases.push({ value, release, assets, contents });
        return release;
    };
    const release = addCandidate(candidate, packageBytes, 401, 501);
    if (update) {
        const secondId = pluginId + '-second';
        write(workspace, 'package/plugin.properties', fs.readFileSync(path.join(workspace, 'package/plugin.properties'), 'utf8')
            .replace(`plugin.id=${pluginId}\n`, `plugin.id=${secondId}\n`));
        const secondPackage = path.join(workspace, 'second.jar');
        sdk.run('jar', ['--create', '--no-manifest', '--file', secondPackage, '-C', path.join(workspace, 'package'), '.']);
        const bytes = fs.readFileSync(secondPackage), file = `pixivdownload-plugin-${secondId}-${version}.jar`;
        const second = { ...candidate, pluginId: secondId, buildProfile: { ...candidate.buildProfile, projectDir: 'second' },
            artifact: { file, size: bytes.length, sha256: hash(bytes) } };
        addCandidate(second, bytes, 403, 511);
    }
    const fixedHead = new Map([[base, baseFiles], [originalHead, oldFiles]]);
    const run = { repository, path: '.github/workflows/candidate.yml', status: 'completed', conclusion: 'success',
        event: 'push', head_sha: sourceCommit, head_branch: 'main', run_attempt: 1 };
    let headReadsFail = false, interruptPush = false, advanceOnPush = false, pushes = 0, commits = 0;
    let losePushResponse = !update, lagReads = 0, lagHead, waits = 0, afterWait, beforeReadPull;
    const docs = (sha = head()) => {
        if (!fixedHead.has(sha)) {
            const paths = git(remote, '--git-dir', remote, 'diff', '--no-renames', '--name-only', '-z', mergeBase, sha).split('\0').filter(Boolean);
            fixedHead.set(sha, new Map(paths.map(file => [file,
                execFileSync('git', ['--git-dir', remote, 'show', sha + ':' + file], { windowsHide: true })])));
        }
        return fixedHead.get(sha);
    };
    const call = withEmergencyState((endpoint, options = {}) => {
        assert.equal(options.method ?? 'GET', 'GET', endpoint);
        if (endpoint === 'user') return actor;
        if (endpoint === prefix) return upstream;
        if (endpoint === 'repos/' + fork.full_name) return fork;
        if (endpoint === prefix + '/git/ref/heads/master') return { object: { sha: currentBase } };
        if (endpoint.startsWith(prefix + '/compare/')) {
            const [before, after] = endpoint.split('/').at(-1).split('...');
            const common = git(remote, '--git-dir', remote, 'merge-base', before, after);
            return { status: common === before ? 'ahead' : 'diverged', merge_base_commit: { sha: common } };
        }
        if (endpoint.startsWith(prefix + '/releases/tags/')) throw Object.assign(new Error('GITHUB_NOT_FOUND'), { github: true });
        if (endpoint === prefix + '/pulls/17') {
            if (headReadsFail) throw new Error('FIXTURE_INTERRUPTED');
            beforeReadPull?.();
            if (lagHead && lagReads > 0) { lagReads--; return pr(lagHead); }
            return pr();
        }
        if (endpoint.startsWith(prefix + '/pulls?state=open')) return [state === 'open' ? [pr()] : []];
        if (endpoint.includes('/pulls/17/files?')) return [[...docs()].map(([filename, bytes]) => ({
            filename, status: 'added', sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') }))];
        if (endpoint === 'repos/' + fork.full_name + '/git/ref/heads/' + branch) return { ref: 'refs/heads/' + branch, object: { sha: head() } };
        if (endpoint === 'repos/' + repository.full_name) return repository;
        if (endpoint.startsWith('repos/' + repository.full_name + '/')) {
            const ref = decodeURIComponent(endpoint.split('/').at(-1));
            if (endpoint.includes('/commits/')) {
                const tagged = releases.find(item => ref === 'refs/tags/' + item.release.tag_name);
                return { sha: tagged?.release.target_commitish ?? ref };
            }
            if (endpoint.endsWith('/git/ref/heads/main')) return { object: { sha: sourceTip } };
            if (endpoint.includes('/git/ref/tags/')) return { ref: 'refs/tags/' + decodeURIComponent(endpoint.split('/').at(-1)) };
            if (endpoint.includes('/actions/runs?')) return [{ workflow_runs: [], total_count: 0 }];
            if (endpoint.includes('/actions/runs/')) {
                const requested = releases.find(item => endpoint.includes('/actions/runs/' + item.value.runId + '/'));
                return { ...run, head_sha: requested.value.sourceCommit };
            }
            if (endpoint.includes('/releases?')) return [[...releases.map(item => item.release), marketRelease]];
            if (endpoint.endsWith('/releases/402')) return marketRelease;
            if (endpoint.includes('/402/assets?')) return [[{ id: 503, name: noteName, size: noteBytes.length,
                digest: 'sha256:' + hash(noteBytes), state: 'uploaded' }]];
            for (const item of releases) {
                if (endpoint.endsWith('/releases/' + item.release.id)) return item.release;
                if (endpoint.includes('/' + item.release.id + '/assets?')) return [item.assets];
                const asset = item.assets.find(a => endpoint.endsWith('/releases/assets/' + a.id));
                if (asset) return asset;
            }
        }
        docs();
        return withRepositoryFiles(withRepositoryFiles(() => assert.fail(endpoint), policy.repository, fixedHead), fork.full_name, fixedHead)(endpoint);
    });
    const transport = {
        wait(ms) { assert.equal(ms, 1000); waits++; afterWait?.(); },
        download(url, dest, limit, expected) {
            if (invalidArchive && url === sourceUrl(sourceTip) && expected) throw new Error('DOWNLOAD_DIGEST_CHANGED');
            const packaged = releases.find(item => item.assets[1].browser_download_url === url);
            const bytes = packaged?.contents[1] ?? (url === noteUrl ? noteBytes : archives.get(url));
            assert(bytes, url);
            assert(bytes.length <= limit);
            const facts = { size: bytes.length, sha256: hash(bytes) };
            if (expected) assert.deepEqual(facts, { size: expected.size, sha256: expected.sha256 });
            fs.writeFileSync(dest, bytes, { flag: 'wx' }); return { ...facts, url };
        },
        binary(endpoint, dest) {
            if (endpoint.endsWith('/503')) return fs.writeFileSync(dest, noteBytes, { flag: 'wx' });
            for (const item of releases) {
                const index = item.assets.findIndex(asset => endpoint.endsWith('/releases/assets/' + asset.id));
                if (index >= 0) return fs.writeFileSync(dest, item.contents[index], { flag: 'wx' });
            }
            assert.fail(endpoint);
        },
        git(cwd, ...args) {
            if (args[0] === 'remote' || args[0] === 'push') {
                assert.equal(args[3], 'https://github.com/' + fork.full_name + '.git');
                args[3] = pathToFileURL(remote).href;
            }
            if (args[0] === 'commit-tree') { commits++; args.unshift('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid'); }
            if (args[0] === 'push' && advanceOnPush) {
                const parent = head();
                const next = git(remote, '--git-dir', remote, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
                    'commit-tree', parent + '^{tree}', '-p', parent, '-m', 'Concurrent review edit');
                git(remote, '--git-dir', remote, 'update-ref', 'refs/heads/' + branch, next, parent);
            }
            const parent = args[0] === 'push' && head();
            const result = git(cwd, ...args);
            if (args[0] === 'push') {
                pushes++;
                lagHead = parent;
                if (interruptPush) { headReadsFail = true; throw new Error('FIXTURE_INTERRUPTED'); }
                if (losePushResponse) throw new Error('LOST_PUSH_RESPONSE');
            }
            return result;
        },
    };
    let notes = 'contentNone', summary = 'Revised summary', previews = 0, selectedProjects = 0;
    let readme = update ? 'contentNone' : 'keepContent';
    const wizard = (operation, { resume, previewAction, onSelect, onMultiline, onConfirm, say = () => {} } = {}) => runWizard(source, { stateHome: path.join(workspace, 'state'), call, transport,
        ui: { locale: 'en-US', text: key => key, resume, close() {}, task: (_, work) => work(), say,
            select(key, options, _, initial) {
                if (key === 'project') {
                    selectedProjects++;
                    const projectDir = onSelect?.(key) ?? '.';
                    return options.find(p => p.projectDir === projectDir);
                }
                const value = onSelect?.(key) ?? { operation, pendingAction: 'revise', profile: old.buildProfile.id,
                    keyAction: 'existingKey', imageAction: 'clearImages', changelogSource: notes, readmeSource: readme }[key] ?? initial ?? options[0];
                assert(options.includes(value)); return value;
            },
            ask(key, fallback) { return { privateKey: path.join(keys, 'private-key.pem'), publicKey: path.join(keys, 'public-key.pem'),
                summary, license: 'MIT' }[key] ?? fallback ?? ''; },
            multiline: () => onMultiline?.() ?? noteBytes.toString('utf8'),
            multiselect: (_, options, initial) => initial ?? [],
            confirm(key, value) {
                onConfirm?.(key, value);
                if (key === 'preview') {
                    previews++; assert.equal(value.revision.number, 17); assert.equal(value.revision.head, head());
                    assert.equal(value.branch, branch); assert(!value.actions.includes('CREATE_READY_PR'));
                    assert.equal(value.result.operation, update ? 'UPDATE' : 'FIRST_RELEASE');
                    if (!update && value.revision.head === originalHead) {
                        assert.deepEqual(value.delta.find(f => f.path === publisherFile), { path: publisherFile,
                            before: hash(oldFiles.get(publisherFile)), after: null });
                    }
                    assert(value.delta.some(f => f.path === submissionFile)); previewAction?.();
                }
                return true;
            } } });
    const operation = update ? 'publish' : 'revise';
    const home = path.join(workspace, 'state');
    const locator = sessionLocator(source, home);
    const target = revisionTarget(pr(), submissionFile, publisherId);
    const seed = (sourceCommit, revision, withCandidate = false) => {
        const store = openProject(projectIdentity(repository.id, '.', pluginId), actor.id, { home });
        const context = { store, projectRoot: source, snapshot, ui: { locale: 'en-US' } };
        saveSession(context, { operation, sourceCommit, expectedRevision: revision, navigation: [] });
        savePrepared(context, { changes: oldFiles, title: 'Original submission', revision,
            ...(withCandidate ? { sourceRelease: { repository: repository.full_name, id: String(release.id), tag: release.tag_name } } : {}) });
        locator.bind(store, actor.id);
        store.close();
        const saved = locator.read().session.prepared;
        const pendingFile = path.join(store.folder, `pending-${saved.digest}.bin`);
        const bytes = fs.readFileSync(pendingFile);
        return () => {
            assert.deepEqual(locator.read().session.prepared, saved);
            assert.deepEqual(fs.readFileSync(pendingFile), bytes);
        };
    };
    if (update) {
        const verify = seed(originalSource);
        state = 'closed';
        assert.deepEqual(await wizard(operation, { resume: true }), { failed: 'SOURCE_CHANGED' });
        verify();
        assert.deepEqual([selectedProjects, commits, pushes], [0, 0, 0]);
        state = 'open';
        const steps = [];
        const viewed = await wizard('publish', { onSelect(key) {
            if (!['pendingAction', 'licenseAction'].includes(key)) return;
            steps.push(key);
            if (key === 'licenseAction') throw new Error('WIZARD_BACK');
            return steps.length === 1 ? 'revise' : 'viewPending';
        } });
        assert.deepEqual(steps, ['pendingAction', 'licenseAction', 'pendingAction']);
        assert.equal(viewed.original.url, url);
        assert.deepEqual([commits, pushes], [0, 0]);
        for (const backtrack of [false, true]) {
            let changingProject = false;
            assert.deepEqual(await wizard('publish', { onSelect(key) {
                if (key === 'project') return backtrack && !changingProject ? '.' : 'second';
                if (key === 'licenseAction') {
                    if (!backtrack || changingProject) throw new Error('WIZARD_SAVE');
                    changingProject = true;
                    throw new Error('WIZARD_BACK');
                }
                if (changingProject && ['profile', 'pendingAction'].includes(key)) {
                    // B's profile follows the new project selection, so only backtrack from A.
                    if (locator.read().session.navigation.at(-1)?.value?.projectDir !== 'second') throw new Error('WIZARD_BACK');
                }
            } }), { saved: true });
            assert.equal(locator.read().identity.projectDir, 'second');
            assert.equal(locator.read().session.expectedRevision, undefined);
        }
        assert.deepEqual([commits, pushes, previews], [0, 0, 0]);
        for (const change of [() => { state = 'closed'; }, () => { fork.permissions.push = false; }]) {
            const verify = seed(sourceCommit, undefined, true);
            assert.deepEqual(await wizard(operation, { resume: true, onSelect(key) {
                if (key === 'pendingAction') change();
            } }), { failed: 'REVISION_TARGET_CHANGED' });
            verify();
            assert.equal(locator.read().session.expectedRevision, undefined);
            assert.deepEqual([commits, pushes], [0, 0]);
            state = 'open'; fork.permissions.push = true;
        }
        const verifySavedDraft = seed(sourceCommit, undefined, true);
        const rename = fs.renameSync;
        const mock = t.mock.method(fs, 'renameSync', (from, to) => {
            if (path.basename(to) === 'profile.json'
                && JSON.parse(fs.readFileSync(from, 'utf8')).actors[actor.id]?.session?.prepared?.revision) {
                throw Object.assign(new Error('FIXTURE_SAVE_FAILED'), { code: 'ENOSPC' });
            }
            return rename(from, to);
        });
        try {
            assert.deepEqual(await wizard(operation, { resume: true }), { failed: 'FIXTURE_SAVE_FAILED' });
        } finally { mock.mock.restore(); }
        verifySavedDraft();
        assert.deepEqual([commits, pushes, previews], [0, 0, 0]);

        const verifyInterrupted = seed(sourceCommit, undefined, true);
        let decisions = 0;
        const draftViewed = await wizard(operation, { resume: true, onSelect(key) {
            if (key === 'pendingAction') { decisions++; return 'viewPending'; }
        } });
        assert.equal(draftViewed.original.url, url);
        verifyInterrupted();
        assert(!locator.read().session.navigation.some(answer => answer.signature[1] === 'pendingAction'));
        notes = 'contentManual';
        assert.deepEqual(await wizard(operation, { resume: true, onSelect(key) {
            if (key === 'pendingAction') { decisions++; return 'revise'; }
            if (key === 'readmeSource') throw new Error('WIZARD_SAVE');
        } }), { saved: true });
        assert.equal(decisions, 2);
        assert.deepEqual(locator.read().session.expectedRevision, target);
        const navigation = locator.read().session.navigation;
        assert.equal(navigation.find(answer => answer.signature[1] === 'project').value.projectDir, '.');
        assert.equal(navigation.find(answer => answer.signature[1] === 'contentInput').value, noteBytes.toString('utf8'));
        verifyInterrupted();

        state = 'closed';
        const endpoints = ['user', prefix, prefix + '/git/ref/heads/master', prefix + '/pulls/17',
            `repos/${repository.full_name}`, `${prefix}/git/trees/${base}?recursive=1`];
        const responses = JSON.stringify(Object.fromEntries(endpoints.map(endpoint => [endpoint, call(endpoint)])));
        const child = `
            import { runWizard } from './scripts/submit.mjs';
            const [source, stateHome, json] = process.argv.slice(1);
            const responses = JSON.parse(json);
            let previews = 0;
            const result = await runWizard(source, { stateHome, call(endpoint, options) {
                if (!Object.hasOwn(responses, endpoint) || options?.method && options.method !== 'GET') {
                    throw new Error('UNEXPECTED_FIXTURE_ENDPOINT');
                }
                return responses[endpoint];
            }, ui: { locale: 'en-US', resume: true, say() {}, close() {}, task: (_, work) => work(),
                confirm(key) { if (key === 'preview') previews++; return false; } } });
            console.log(JSON.stringify({ result, previews }));
            process.exitCode = 0;
        `;
        const closed = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', child, source, home, responses],
            { cwd: root, encoding: 'utf8', windowsHide: true }));
        assert.deepEqual(closed, { result: { failed: 'REVISION_TARGET_CHANGED' }, previews: 0 });
        verifyInterrupted();
        state = 'open';
        lagHead = base; lagReads = 1;
        assert.deepEqual(await wizard(operation, { resume: true }), { failed: 'REVISION_TARGET_CHANGED' });
        lagHead = undefined;
        fork.permissions.push = false;
        assert.deepEqual(await wizard(operation, { resume: true }), { failed: 'REVISION_TARGET_CHANGED' });
        fork.permissions.push = true;
        verifyInterrupted();
        assert.deepEqual([commits, pushes, previews], [0, 0, 0]);
        selectedProjects = 0;
        lagReads = 2;
    } else {
        const verify = seed(originalSource, target);
        draft = true;
        assert.deepEqual(await wizard(operation, { resume: true }), { failed: 'REVISION_TARGET_CHANGED' });
        verify();
        draft = false;
        const store = openProject(projectIdentity(repository.id, '.', pluginId), actor.id, { home });
        try {
            const restored = await restorePrepared({ store, sdk, snapshot, call, state: stateReader(sdk, base, call) }, () => null);
            assert(!restored.changes.has(publisherFile));
            assert.deepEqual(restored.changes.get(submissionFile), oldFiles.get(submissionFile));
            verify();
        } finally { store.close(); }
        const previous = readRevision(snapshot, target, sdk, call);
        const readPublisher = value => ({ read: () => ({ value }) });
        const renamed = { ...publisher, githubAccount: { ...publisher.githubAccount, loginAtRegistration: 'renamed' } };
        assert.equal(revisionPublisher(readPublisher(renamed), previous, sdk).value, renamed);
        const wrongType = { ...publisher, githubAccount: { ...publisher.githubAccount, type: 'Organization' } };
        const wrongKey = { ...publisher, signingKeys: [{ ...publisher.signingKeys[0], keyId: 'wrong-key' }] };
        for (const conflict of [wrongType, wrongKey]) {
            assert.throws(() => revisionPublisher(readPublisher(conflict), previous, sdk), /REVISION_PUBLISHER_CHANGED/u);
        }
    }
    interruptPush = !update;
    let restoredContentPreviews = 0;
    const replayedQuestions = ['profile', 'licenseAction', 'keyAction', 'category', 'linkAction', 'changelogSource'];
    const result = await wizard(operation, { resume: true, onSelect(key) {
        if (key === 'project' || update && replayedQuestions.includes(key)) assert.fail('unexpected resumed question: ' + key);
    }, onMultiline: () => assert.fail('the saved multiline notes must be replayed'), onConfirm(key, value) {
        if (update && key === 'contentPreview') {
            restoredContentPreviews++;
            assert.equal(value.contentText, noteBytes.toString('utf8'));
        }
    } });
    if (interruptPush) {
        assert.deepEqual(result, { failed: 'FIXTURE_INTERRUPTED' }); interruptPush = headReadsFail = false;
        lagReads = 2;
        assert.equal((await wizard(operation, { resume: true })).head, head());
    } else {
        assert.equal(result.url, url, JSON.stringify(result));
        assert.equal(restoredContentPreviews, 1);
    }
    assert.equal(waits, 2);
    assert.equal(commits, 1); assert.equal(pushes, 1); assert.equal(previews, 1); assert.equal(selectedProjects, 0);
    assert.equal(git(remote, '--git-dir', remote, 'rev-parse', head() + '^'), originalHead);
    const checked = await checkPull(17, sdk, call, transport.download);
    assert.equal(checked.pr.head, head()); assert.equal(checked.validation, 'STATIC_VALIDATED');
    if (!update) {
        assert(!docs().has(old.market.icon.path));
        assert(!docs().has(publisherFile));
        assert.deepEqual(execFileSync('git', ['--git-dir', remote, 'show', 'master:' + publisherFile], { windowsHide: true }), oldFiles.get(publisherFile));
        assert.equal(checked.publisherSha256, hash(oldFiles.get(publisherFile)));
    }
    const revised = JSON.parse(docs().get(submissionFile));
    assert.equal(revised.source.commit, sourceCommit); assert.equal(revised.package.sha256, hash(packageBytes));
    assert.equal(revised.market.summary.en, summary); assert.equal(revised.license.expression, 'MIT');
    assert.equal((await wizard('revise')).reused, true); assert.equal(pushes, 1);
    if (update) {
        summary = 'Revision merged after response was lost';
        interruptPush = true;
        assert.deepEqual(await wizard('revise'), { failed: 'FIXTURE_INTERRUPTED' });
        interruptPush = headReadsFail = false;
        const submittedHead = head(), submitted = docs().get(submissionFile);
        const request = JSON.parse(submitted);
        const archive = bytes => ({ path: `records/${hash(bytes)}.json`, size: bytes.length, sha256: hash(bytes) });
        const registered = { ...vector('structure/published'), owner: { accountId: actor.id, accountType: 'User', publisherId },
            pluginId, version, sourceCommit, package: request.package, submissionRef: archive(submitted) };
        const publishedFile = `published/${pluginId}/${version}.json`;
        git(authoring, 'fetch', remote, branch);
        git(authoring, 'switch', '--detach', submittedHead);
        write(authoring, publishedFile, encoded(registered));
        write(authoring, registered.submissionRef.path, submitted);
        git(authoring, '-c', 'core.autocrlf=false', 'add', '.');
        commit(authoring, 'append protected publication');
        const reviewedHead = git(authoring, 'rev-parse', 'HEAD');
        git(authoring, 'push', remote, `HEAD:refs/heads/${branch}`);
        git(authoring, 'switch', 'master');
        git(authoring, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
            'merge', '--no-ff', '-m', 'merge reviewed revision', reviewedHead);
        git(authoring, 'push', remote, 'master');
        currentBase = git(authoring, 'rev-parse', 'HEAD');
        const registeredFiles = new Map([...baseFiles, ...docs(reviewedHead)]);
        fixedHead.set(currentBase, registeredFiles);
        state = 'closed';
        assert.deepEqual(await wizard('revise', { resume: true }), { failed: 'REVISION_TARGET_CHANGED' });
        merged = true;
        const other = encoded({ ...request, market: { ...request.market, summary: { en: 'Different request, same package' } } });
        for (const [ref, bytes, failed] of [
            [archive(other), other, 'REVISION_TARGET_CHANGED'],
            [archive(other), null, 'AUDIT_REFERENCE_MISMATCH'],
        ]) {
            const files = new Map(registeredFiles);
            files.set(publishedFile, encoded({ ...registered, submissionRef: ref }));
            if (bytes) files.set(ref.path, bytes);
            fixedHead.set(currentBase, files);
            assert.deepEqual(await wizard('revise', { resume: true }), { failed });
            assert.equal(locator.read().session.prepared.pushedHead, submittedHead);
        }
        fixedHead.set(currentBase, registeredFiles);
        const publishedBase = currentBase;
        currentBase = base; state = 'open'; merged = false;
        beforeReadPull = () => {
            currentBase = publishedBase; state = 'closed'; merged = true;
            beforeReadPull = undefined;
        };
        const messages = [];
        const recovered = await wizard('revise', { resume: true, say: (...args) => messages.push(args) });
        assert.deepEqual(recovered.original, registered);
        assert(messages.some(([key]) => key === 'sessionBaseUpdated'));
        assert(messages.some(([key, value]) => key === 'versionACTIVE' && value.publicationState === 'PUBLICATION_UNCONFIRMED'));
        assert.deepEqual([commits, pushes, previews], [2, 2, 2]);
        assert.equal(locator.read(), null);
    }
    if (!update) {
        assert.deepEqual(revised.content.readme, manualReadme);
        const badSource = { ...revised, content: { readme: { en: { ...manualReadme.en, sourcePath: 'README.md',
            sourceUrl: old.source.repository + '/blob/' + originalSource + '/README.md' } } } };
        assert.throws(() => sdk.document('SUBMISSION', badSource, submissionFile), /PATH_MISMATCH/u);
        summary = 'Only the summary changed';
        lagReads = 2; lagHead = undefined;
        assert.equal((await wizard('publish')).url, url);
        assert.equal(waits, 3);
        assert.deepEqual(JSON.parse(docs().get(submissionFile)), { ...revised, market: { ...revised.market, summary: { en: summary } } });
        notes = 'contentManual';
        const beforeNotes = JSON.parse(docs().get(submissionFile));
        assert.equal((await wizard('revise')).url, url);
        const afterNotes = JSON.parse(docs().get(submissionFile));
        assert.deepEqual(afterNotes, { ...beforeNotes, content: { ...beforeNotes.content,
            releaseNotes: { en: { format: 'markdown', asset: manualReadme.en.asset, resources: {} } } } });
        notes = 'keepContent';
        const expected = revisionTarget(pr(), submissionFile, publisherId);
        assert.throws(() => readRevision(snapshot, { ...expected, head: originalHead }, sdk, call), /REVISION_TARGET_CHANGED/u);
        summary = 'Concurrent closure';
        const stopped = await wizard('revise', { previewAction: () => { state = 'closed'; } });
        assert.deepEqual(stopped, { failed: 'REVISION_TARGET_CHANGED' }); assert.equal(pushes, 3);
        state = 'open'; draft = true;
        assert.throws(() => readRevision(snapshot, expected, sdk, call), /REVISION_TARGET_CHANGED/u);
        state = 'closed'; draft = false; merged = true;
        assert.throws(() => readRevision(snapshot, expected, sdk, call), /REVISION_TARGET_CHANGED/u);
        state = 'open'; merged = false; advanceOnPush = true;
        assert.deepEqual(await wizard('revise', { resume: true }), { failed: 'REVISION_TARGET_CHANGED' });
        assert.equal(pushes, 3);
        assert.equal(git(remote, '--git-dir', remote, 'show', '-s', '--format=%s', head()), 'Concurrent review edit');
        advanceOnPush = false;
        summary = 'Readback timeout';
        lagHead = undefined; lagReads = Infinity;
        const before = [commits, pushes, waits];
        assert.deepEqual(await wizard('revise'), { failed: 'REVISION_HEAD_NOT_VISIBLE' });
        const pushed = head();
        assert.deepEqual([commits, pushes, waits], [before[0] + 1, before[1] + 1, before[2] + 4]);
        lagReads = 2;
        assert.equal((await wizard('revise', { resume: true })).head, pushed);
        assert.deepEqual([commits, pushes, waits], [before[0] + 1, before[1] + 1, before[2] + 6]);

        summary = 'Concurrent state change during readback';
        lagHead = undefined; lagReads = Infinity;
        afterWait = () => { draft = true; };
        assert.deepEqual(await wizard('revise'), { failed: 'REVISION_TARGET_CHANGED' });
        assert.deepEqual([commits, pushes, waits], [before[0] + 2, before[1] + 2, before[2] + 7]);
        fork.permissions.push = false;
        assert.throws(() => readRevision(snapshot, revisionTarget(pr(), submissionFile, publisherId), sdk, call), /REVISION_TARGET_CHANGED/u);

        fork.permissions.push = true;
        draft = false; lagReads = 0; afterWait = undefined;
        const writes = [commits, pushes];
        git(source, 'switch', '-c', 'updated-source');
        write(source, 'LICENSE', 'Updated fixture license\n');
        git(source, '-c', 'core.autocrlf=false', 'add', 'LICENSE'); commit(source, 'updated source for a new candidate');
        const updatedCommit = git(source, 'rev-parse', 'HEAD');
        sourceTip = updatedCommit;
        const previousPush = await wizard('revise', { resume: true });
        assert.equal(previousPush.head, head());
        assert.equal(previousPush.reused, true);
        assert.deepEqual([commits, pushes], writes);

        git(source, 'switch', 'main');
        assert.equal(fs.readFileSync(path.join(source, 'LICENSE'), 'utf8'), 'Fixture license\n');
        sourceTip = sourceCommit;
        summary = 'Prepared before source update';
        const saveAtPreview = () => { throw new Error('WIZARD_SAVE'); };
        assert.deepEqual(await wizard('revise', { previewAction: saveAtPreview }), { saved: true });
        const originalDraft = locator.read();
        const beforeUpdate = originalDraft.session.prepared;
        assert.equal(beforeUpdate.revision.head, head());
        assert.equal(beforeUpdate.source.commit, sourceCommit);
        const pending = path.join(projectFolder(originalDraft.identity, home), `pending-${beforeUpdate.digest}.bin`);
        const originalBytes = fs.readFileSync(pending);
        const verifyOldDraft = () => {
            const { session } = locator.read();
            assert.equal(session.sourceCommit, sourceCommit);
            assert.deepEqual(session.prepared, beforeUpdate);
            assert.deepEqual(fs.readFileSync(pending), originalBytes);
            assert.deepEqual([commits, pushes], writes);
        };
        git(source, 'switch', 'updated-source');
        sourceTip = updatedCommit;
        assert.deepEqual(await wizard('revise', { resume: true }), { failed: 'CANDIDATE_NOT_FOUND' });
        verifyOldDraft();

        const updatedArchive = path.join(workspace, 'updated.zip');
        git(source, 'archive', '--format=zip', '--prefix=fixed/', '-o', updatedArchive, updatedCommit);
        archives.set(sourceUrl(updatedCommit), fs.readFileSync(updatedArchive));
        addCandidate({ ...candidate, sourceCommit: updatedCommit, runId: '302' }, packageBytes, 404, 521);
        assert.deepEqual(await wizard('revise', { resume: true, onSelect(key) {
            if (key === 'licenseAction') throw new Error('WIZARD_SAVE');
        } }), { saved: true });
        verifyOldDraft();

        invalidArchive = true;
        assert.deepEqual(await wizard('revise', { resume: true }), { failed: 'DOWNLOAD_DIGEST_CHANGED' });
        invalidArchive = false;
        verifyOldDraft();

        const rename = fs.renameSync;
        const mock = t.mock.method(fs, 'renameSync', (from, to) => {
            if (path.basename(to) === 'profile.json'
                && JSON.parse(fs.readFileSync(from, 'utf8')).actors[actor.id]?.session?.prepared?.source?.commit === updatedCommit) {
                throw Object.assign(new Error('FIXTURE_SAVE_FAILED'), { code: 'ENOSPC' });
            }
            return rename(from, to);
        });
        try {
            assert.deepEqual(await wizard('revise', { resume: true }), { failed: 'FIXTURE_SAVE_FAILED' });
        } finally { mock.mock.restore(); }
        verifyOldDraft();

        const beforePreview = previews;
        assert.deepEqual(await wizard('revise', { resume: true, previewAction: saveAtPreview }), { saved: true });
        const replacement = locator.read().session;
        assert.equal(replacement.sourceCommit, updatedCommit);
        assert.equal(replacement.prepared.source.commit, updatedCommit);
        assert.deepEqual(replacement.prepared.revision, beforeUpdate.revision);
        assert.notEqual(replacement.prepared.digest, beforeUpdate.digest);
        assert(!fs.existsSync(pending));
        assert.deepEqual([commits, pushes, previews], [...writes, beforePreview + 1]);
    }
});
