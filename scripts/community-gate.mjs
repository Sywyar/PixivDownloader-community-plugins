import fs from 'node:fs';
import { transferReview, closeRejectedTransfer } from './transfer-reviews.mjs';
import { updateRequestLabels } from './sync-labels.mjs';
import path from 'node:path';
import { api, id, sha, list, policy, prefix, main, API_BYTES } from './github.mjs';
import { evaluate, hash } from './sdk.mjs';
import { prepareSubmission } from './submission-sdk.mjs';
import { readVersionCandidate, versionContext } from './version-review.mjs';
import { gatePath, execution, notificationExecution, facts, fingerprint, event, pull, prValue, classify, protectedSource } from './platform.mjs';
import { attachDecisions, loadDecisions } from './decisions.mjs';
import { finalizeReleases } from './publication-releases.mjs';
import { authorizeStatus, authorizationPassed, automaticRequestEligible, automaticAuthorization } from './status-authorization.mjs';
import { authorizeEmergencyKeys } from './emergency-authorization.mjs';
import { reviewedRequestCall } from './apply-result.mjs';
import { readRequestInfo, updateComment, notifyRequestInfo } from './community-comments.mjs';
import { archivePath, buildPath, buildArtifact } from './candidate.mjs';

export function appliedProjection(pr, files, result) {
    const recorded = result.receipts?.find(receipt => receipt.prNumber === pr.number && receipt.recordOnly);
    const transferred = recorded && result.receipts.some(receipt => receipt.files.some(file =>
        file.path === `audits/${recorded.reviewContext.checked.requestId}.json`));
    if (recorded && !transferred) return { number: pr.number, head: pr.head.sha, state: pr.state, merged: pr.merged,
        labels: ['state:awaiting-apply'], summary: 'This approval is recorded. Ownership remains unchanged until the other required party submits an approval and that request completes review.' };
    const applied = result.applied && result.receipts.some(receipt => receipt.prNumber === pr.number
        || files.some(file => file.filename.endsWith(`/${receipt.requestId}.json`) || file.filename.includes(`/${receipt.requestId}/`)));
    return { number: pr.number, head: pr.head.sha, state: pr.state, merged: pr.merged,
        labels: [applied ? 'state:completed' : 'state:awaiting-apply'], summary: applied
            ? `Verified generation ${result.sequence} is applied; release state has been read back. Admission checks retain their original results.`
            : 'PR merged. Protected state application or release readback is pending.' };
}

function conclusions(result) {
    return [result.validationPassed, result.riskPassed,
        authorizationPassed(result), result.flow === 'READY'];
}

export async function publish(number, context, prepared, call = api, write = api, readGit, resolveVersion = versionContext, readApplication = finalizeReleases) {
    const pr = pull(number, call);
    const head = pr.head.sha;
    const identity = { number, head, state: pr.state, merged: pr.merged };
    const checks = [];
    const patch = (checkId, conclusion, summary) => write(prefix + '/check-runs/' + id(checkId), {
        method: 'PATCH', token: process.env.GATE_TOKEN,
        body: { status: conclusion === 'pending' ? 'queued' : 'completed', ...(conclusion === 'pending' ? {} : { conclusion }), output: { title: 'Community admission', summary } },
    });
    try {
        // 关闭后的通知只表达终态，不按更新后的默认分支重新签发合并准入检查。
        if (pr.state === 'closed') {
            if (!pr.merged) return { ...identity, labels: ['state:closed'],
                summary: 'PR closed without merging. No publication was applied.' };
            const files = list(prefix + '/pulls/' + number + '/files', null, call);
            const operation = classify(pr, files);
            if (operation === 'maintenance') return { ...identity, labels: ['type:maintenance', 'state:merged'],
                summary: 'Maintenance PR merged. No publication action is required. Admission checks retain their original results.' };
            if (prepared instanceof Error) throw prepared;
            return appliedProjection(pr, files, await readApplication(context, prepared, { call, readGit, write: false }));
        }
        // 先清除同 head 的旧成功，再读取完整原生事实；任一异常均保留失败。
        for (const name of policy.requiredContexts) {
            const check = write(prefix + '/check-runs', { method: 'POST', token: process.env.GATE_TOKEN,
                body: { name, head_sha: head, status: 'in_progress',
                    external_id: id(context.run.id) + ':' + context.run.run_attempt + ':' + number,
                    details_url: 'https://github.com/' + policy.repository + '/actions/runs/' + id(context.run.id) } });
            checks.push(id(check.id));
            if (id(check.app.id) !== id(policy.gateApp.id) || check.head_sha !== head) {
                throw new Error('CHECK_PUBLISHER_MISMATCH');
            }
            identity.checkId ??= checks[0];
        }
        identity.draft = pr.draft;
        if (prepared instanceof Error) throw prepared;
        const saveRequestInfo = (checked, request, requestCall = call) => {
            const requestInfo = readRequestInfo(prepared, checked, request, requestCall);
            if (requestInfo) identity.requestInfo = requestInfo;
        };
        const onChecked = (checked, request) => {
            if (request.head.sha !== head || checked.pr?.head !== head
                || checked.pr?.headId !== id(pr.head.repo.id)) throw new Error('PR_OR_BASE_CHANGED');
            saveRequestInfo(checked, request);
        };
        const version = await resolveVersion(number, prepared, context.current, call, readGit, { onChecked });
        const reviewCall = version?.completion?.reviewCall ?? call;
        if (!identity.requestInfo) saveRequestInfo(version?.checked, pull(number, reviewCall), reviewCall);
        const emergency = authorizeEmergencyKeys(prepared, version?.checked, context.current, pull(number, reviewCall), call, undefined, version?.transferRepresentations);
        const collect = () => {
            const input = facts(number, prepared, context.current, reviewCall, version);
            return authorizeStatus(attachDecisions(input, loadDecisions(number, prepared, context.current, reviewCall, readGit, undefined, input.after.version)),
                prepared, context, version, pull(number, reviewCall), call);
        };
        const confirmation = () => transferReview(version?.checked, pull(number, reviewCall), reviewCall, version?.transferRepresentations);
        const ownerReview = confirmation();
        const before = collect();
        if (before.after.pr.headSha !== (version?.completion?.receipt.headSha ?? head)) throw new Error('PR_HEAD_CHANGED');
        const result = evaluate(prepared, before);
        const after = collect();
        if (fingerprint(before) !== fingerprint(after)) throw new Error('REVIEW_FACTS_CHANGED');
        const states = conclusions(result).map(value => value ? 'success' : 'failure');
        emergency?.unchanged();
        if (result.human.status === 'PENDING' && !authorizationPassed(result)) states[2] = 'pending';
        if (!pr.draft && (version && !version.completion || states[2] === 'pending') && states[0] === 'success' && states[1] === 'success'
            && states[2] !== 'failure') states[3] = 'pending';
        if (ownerReview && ownerReview.status !== 'APPROVED') states[3] = ownerReview.status === 'PENDING' ? 'pending' : 'failure';
        const summary = 'Operation: ' + (version ? version.checked.operation : 'maintenance') + '\n\nInput: ' + result.snapshot.inputSha256
            + '\n\nHuman review: ' + result.human.status + '\n\nFlow: ' + result.flow
            + '\n\nAuthorization: ' + result.authorization
            + (ownerReview ? '\n\nOriginal owner confirmation: ' + ownerReview.status : '')
            + (version?.report ? '\n\nPlugin scan: ' + version.report.status + '; blocking findings: ' + result.blockingFindingIds.length
                + '\n\nFinding IDs (first 20): ' + result.blockingFindingIds.slice(0, 20).join(', ')
                + '\n\nRisk declaration: ' + (before.declaration.present ? before.declaration.signals.join(', ') || 'empty' : 'not declared')
                + '\n\nOrganization representation: ' + (version.checked.organizationRepresentationRequired?.length
                    ? 'requires human verification for GitHub organization IDs ' + version.checked.organizationRepresentationRequired.join(', ') : 'not applicable')
                + '\n\nPending archive: ' + version.url + '\n\nThis draft is not publication or SOURCE_REVIEWED.'
                : '\n\nPlugin scan: not applicable to this operation.')
            + (version && !version.completion ? automaticRequestEligible(version.checked) && !version.statusManualReason
                && automaticAuthorization(version.checked.operation, result.authorization)
                ? '\n\nWaiting for protected automatic request preparation and exact-head checks.'
                : '\n\nWaiting for a maintainer to run Complete community review for this exact head.' : '')
            + (version?.statusManualReason ? '\n\nCommunity restrictions require human review before restoring this version.' : '')
            + (version && !version.completion && id(pr.head.repo.id) !== policy.repositoryId && pr.maintainer_can_modify !== true
                ? '\n\nPlease enable **Allow edits from maintainers** on this pull request before completing the review.' : '')
            + (version?.checked.recoveryRequired ? '\n\nApplication requires explicit recovery approval in the protected release workflow.' : '')
            + (version && !version.report && version.checked.organizationRepresentationRequired?.length
                ? '\n\nOrganization representation requires human verification: ' + version.checked.organizationRepresentationRequired.join(', ') : '');
        for (let i = 0; i < checks.length; i++) patch(checks[i], states[i], summary);
        if (fingerprint(before) !== fingerprint(collect())) throw new Error('REVIEW_FACTS_CHANGED');
        emergency?.unchanged();
        if (JSON.stringify(ownerReview) !== JSON.stringify(confirmation())) throw new Error('REVIEW_FACTS_CHANGED');
        const latest = pull(number, call);
        if (latest.head.sha !== head || latest.base.sha !== pr.base.sha || latest.state !== pr.state || latest.merged !== pr.merged) throw new Error('PR_OR_BASE_CHANGED');
        for (let i = 0; i < checks.length; i++) {
            const check = call(prefix + '/check-runs/' + checks[i]);
            if (id(check.app.id) !== id(policy.gateApp.id) || check.head_sha !== head
                || check.status !== (states[i] === 'pending' ? 'queued' : 'completed')
                || (states[i] === 'pending' ? check.conclusion != null : check.conclusion !== states[i])) throw new Error('CHECK_READBACK_MISMATCH');
        }
        const type = { FIRST_RELEASE: 'new-plugin', UPDATE: 'update', KEY_ROTATION: 'key-rotation',
            YANK: 'yank', UNYANK: 'unyank', REVOKE: 'revoke', OWNERSHIP_TRANSFER: 'ownership-transfer' }[version?.checked.operation] ?? 'maintenance';
        const labels = [...result.labels, 'type:' + type, ...(version?.checked.recoveryRequired ? ['flow:recovery'] : [])];
        if (states[3] !== 'success') {
            const ready = labels.indexOf('state:ready');
            if (ready >= 0) labels.splice(ready, 1);
            if (states[2] === 'pending' && !labels.includes('review:pending')) labels.push('review:pending');
        }
        // 维护合并没有目录应用动作；只有发布执行器能显示 awaiting-apply/completed。
        if (!version && result.snapshot.state === 'MERGED') labels.splice(labels.indexOf('state:awaiting-apply'), 1);
        return { ...identity, labels, summary,
            ...(ownerReview?.status === 'REJECTED' ? { rejectedTransfer: { checked: version.checked,
                requestHead: pull(number, reviewCall).head.sha } } : {}) };
    } catch (error) {
        const pending = error.message === 'CANDIDATE_ARCHIVE_PENDING';
        const failures = [];
        for (const checkId of checks) {
            try { patch(checkId, pending ? 'pending' : 'failure', pending
                ? 'No complete verified candidate is visible. Check candidate archival and Draft Release access.' : 'Admission could not be verified. See the trusted workflow log.'); }
            catch (failure) { failures.push(failure.message); }
        }
        console.error('PR #' + number + ': ' + error.message);
        if (failures.length) throw new Error('CHECK_REVOCATION_FAILED: ' + failures.join(', '));
        if (pending) {
            const archive = context.failedArchive;
            const hint = archive
                ? `[Candidate archive run ${archive.runId}, attempt ${archive.attempt}](https://github.com/${policy.repository}/actions/runs/${archive.runId}/attempts/${archive.attempt}) failed. Check its log for this request.`
                : 'Check that candidate archival has finished and the trusted workflow token can read Draft Releases.';
            return { ...identity, labels: ['review:pending'], summary: `No complete verified candidate is visible. ${hint} Admission remains pending.` };
        }
        if (pr.state === 'closed' && pr.merged) return { ...identity, labels: ['state:apply-failed'], error: error.message,
            summary: 'Protected state or release readback failed. Admission checks retain their original results; inspect the publication workflow before retrying.' };
        return { ...identity, labels: ['ci:blocked', 'review:pending'], error: error.message,
            summary: error.message === 'CANDIDATE_ARCHIVE_READ_FORBIDDEN'
                ? 'GitHub rejected the Draft Release listing request with HTTP 401 or 403. Check the trusted workflow token, job permissions and API limits. Admission remains blocked.'
                : 'Admission could not be verified. See the trusted workflow log. This PR is not ready.' };
    }
}

function latestGateProjection(projection, call) {
    if (projection.checkId === undefined) return true;
    const name = policy.requiredContexts[0], checkId = id(projection.checkId), request = ':' + id(projection.number);
    const endpoint = `${prefix}/commits/${sha(projection.head)}/check-runs?check_name=${encodeURIComponent(name)}&app_id=${id(policy.gateApp.id)}&filter=all`;
    const checks = list(endpoint, 'check_runs', call).filter(check =>
        check.name === name && id(check.app.id) === id(policy.gateApp.id)
        && check.head_sha === projection.head && check.external_id?.endsWith(request));
    if (checks.some(check => BigInt(id(check.id)) > BigInt(checkId))) return false;
    if (!checks.some(check => id(check.id) === checkId)) throw new Error('GATE_NOTIFICATION_CHECK_MISSING');
    return true;
}

export function notify(projections, call = api) {
    for (const projection of projections) {
        if (projection.requestInfo !== undefined && projection.summary === undefined) {
            notifyRequestInfo(projection, call);
            continue;
        }
        const number = Number(id(projection.number));
        const matches = () => {
            const pr = pull(number, call);
            return pr.head.sha === projection.head && (projection.state === undefined || pr.state === projection.state && pr.merged === projection.merged)
                && (projection.draft === undefined || pr.draft === projection.draft);
        };
        if (!matches()) continue;
        if (!latestGateProjection(projection, call)) {
            console.log('PR #' + number + ': skipping superseded Gate projection ' + id(projection.checkId));
            continue;
        }
        if (projection.execution) {
            if (typeof projection.summary !== 'string') throw new Error('SUMMARY_PROJECTION_INVALID');
            const marker = '<!-- community-request-execution -->';
            const run = id(projection.execution.runId), attempt = id(projection.execution.attempt);
            const body = `${marker}\nHead: ${sha(projection.head)}\n\n### Request execution\n\n[Workflow run ${run}, attempt ${attempt}](https://github.com/${policy.repository}/actions/runs/${run}/attempts/${attempt})\n\n${projection.summary}`;
            try { updateComment(number, marker, body, matches, call); }
            finally { notifyRequestInfo(projection, call); }
            continue;
        }
        try {
            if (!Array.isArray(projection.labels) || projection.labels.some(name => typeof name !== 'string')) throw new Error('LABEL_PROJECTION_INVALID');
            updateRequestLabels(number, { operations: projection.labels.filter(name => name.startsWith('type:')),
                states: projection.labels.filter(name => !name.startsWith('type:')) }, call);
            if (typeof projection.summary !== 'string') throw new Error('SUMMARY_PROJECTION_INVALID');
            const marker = '<!-- community-review-summary -->';
            const body = marker + '\nHead: ' + projection.head + '\n\n' + projection.summary;
            updateComment(number, marker, body, matches, call);
        } finally { notifyRequestInfo(projection, call); }
        if (projection.rejectedTransfer && closeRejectedTransfer(projection, call)) {
            // job token 的关闭动作不会再唤醒其它 workflow，当前通知直接记录终态。
            notify([{ ...projection, checkId: undefined, rejectedTransfer: undefined, state: 'closed', merged: false, labels: ['state:closed'],
                summary: 'The original owner rejected this transfer. The request is closed; ownership was not changed.' }], call);
        }
    }
}

// 唤醒只定位本次事件对应的 PR；master 代码检查不扫描开放投稿。
export function gateRequests(payload, call = api) {
    if (payload.pull_request) return [Number(id(payload.pull_request.number))];
    if (payload.inputs?.prNumber) return [Number(id(payload.inputs.prNumber))];
    if (!payload.workflow_run) return [];
    const run = call(`${prefix}/actions/runs/${id(payload.workflow_run.id)}`);
    if (id(run.repository.id) !== policy.repositoryId || run.status !== 'completed') throw new Error('GATE_TRIGGER_INVALID');
    const patterns = {
        '.github/workflows/submission-check.yml': /^Submission PR #([1-9][0-9]*)$/u,
        '.github/workflows/community-archive.yml': /^Archive Submission PR #([1-9][0-9]*)$/u,
        '.github/workflows/community-review-event.yml': /^Review PR #([1-9][0-9]*)$/u,
        '.github/workflows/community-review-decision.yml': /^Community decision PR #([1-9][0-9]*) head [a-f0-9]{40}$/u,
        '.github/workflows/community-review-complete.yml': /^Complete community review PR #([1-9][0-9]*) head [a-f0-9]{40}$/u,
    };
    if (!patterns[run.path]) throw new Error('GATE_TRIGGER_INVALID');
    const named = patterns[run.path].exec(run.display_title ?? '');
    if (run.path === '.github/workflows/community-review-event.yml' && run.event === 'issue_comment' && !named) return [];
    // 名称只是定位提示，准入仍独立复核当前 PR、执行来源及全部证据。
    const numbers = named ? [Number(id(named[1]))] : [...new Set((run.pull_requests ?? []).map(pr => Number(id(pr.number))))];
    try {
        if (run.path === buildPath && run.conclusion === 'success' && buildArtifact(run, call)) return [];
        if (run.path !== archivePath) return numbers;
        // 管理请求没有候选；归档空跑的完成事件不能再次占用最终授权队列。
        return numbers.filter(number => {
            const pr = pull(number, call), files = list(`${prefix}/pulls/${number}/files`, null, call);
            const operation = classify(pr, files);
            return operation === 'version' || operation === 'review-completed'
                && files.some(file => file.filename.startsWith('submissions/'));
        });
    } catch {
        // 路由无法确认时继续完整校验并撤回旧成功，不能将读取失败当作无需检查。
        return numbers;
    }
}

// 只在同一可信 workflow 的 jobs 间交接数据；不接受 PR artifact 或其它 run 的结果。
export function freezeVersions(context, rows, sdk) {
    const evidence = new Map();
    for (const row of rows) for (const ref of [...(row.version?.candidate?.evidence ?? []),
        ...(row.version?.statusAuthorization?.audit ? [row.version.statusAuthorization.audit] : [])]) {
        const bytes = fs.readFileSync(path.join(sdk.workspace, ref.path));
        if (bytes.length !== ref.size || hash(bytes) !== ref.sha256) throw new Error('GATE_EVIDENCE_CHANGED');
        evidence.set(ref.path, { ...ref, bytes: bytes.toString('base64') });
    }
    const bytes = Buffer.from(JSON.stringify({ source: context.current, runId: id(context.run.id),
        attempt: context.run.run_attempt, rows, evidence: [...evidence.values()] }));
    if (bytes.length > API_BYTES) throw new Error('GATE_TRANSFER_LIMIT');
    return bytes;
}

export function restoreVersions(bytes, context, sdk, readGit) {
    if (bytes.length > API_BYTES) throw new Error('GATE_TRANSFER_LIMIT');
    const value = JSON.parse(bytes.toString('utf8'));
    if (value.runId !== id(context.run.id) || value.attempt !== context.run.run_attempt
        || !Array.isArray(value.rows) || !Array.isArray(value.evidence)) throw new Error('GATE_TRANSFER_CHANGED');
    if (value.source !== context.current) {
        protectedSource(value.source, context.current, readGit);
        return null;
    }
    for (const ref of value.evidence) {
        const raw = Buffer.from(ref.bytes, 'base64');
        if (raw.toString('base64') !== ref.bytes || raw.length !== ref.size || hash(raw) !== ref.sha256) throw new Error('GATE_EVIDENCE_CHANGED');
        const file = sdk.invoke({ command: 'path', root: sdk.workspace, path: ref.path, mustExist: false }).path;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        if (fs.existsSync(file)) {
            if (!fs.readFileSync(file).equals(raw)) throw new Error('GATE_EVIDENCE_CHANGED');
        } else fs.writeFileSync(file, raw, { flag: 'wx' });
    }
    return value.rows;
}

export async function preparedVersion(number, context, prepared, rows, call = api, readGit, options) {
    if (rows === null) return versionContext(number, prepared, context.current, call, readGit, options);
    const row = rows.find(row => row.number === number), pr = pull(number, call);
    if (!row) throw new Error('GATE_TRANSFER_CHANGED');
    // 队列外准备的结果可能已被签名流程推进；废弃整份快照并重新验签，不复用旧授权。
    if (row.head !== pr.head.sha || row.base !== pr.base.sha || row.state !== pr.state || row.merged !== pr.merged) {
        return versionContext(number, prepared, context.current, call, readGit, options);
    }
    if (row.checked) options?.onChecked?.(row.checked, pr);
    // 归档可在 PR head 和 base 均不变时完成或恢复，出队后重新读取候选。
    if (row.retryCandidate) {
        return readVersionCandidate(row.checked, pr, prepared, context.current, call, readGit);
    }
    if (row.error) throw new Error(row.error);
    if (row.version?.completion) row.version.completion.reviewCall = reviewedRequestCall(row.version.completion.receipt, call);
    return row.version;
}

export async function gate(mode) {
    const context = execution(gatePath);
    const payload = event();
    const numbers = gateRequests(payload);
    if (!numbers.length) {
        fs.appendFileSync(process.env.GITHUB_OUTPUT, 'requests=false\nprojections=[]\n', 'utf8');
        return;
    }
    const trigger = payload.workflow_run;
    if (trigger?.path === archivePath && String(trigger.repository?.id) === policy.repositoryId
        && ['failure', 'timed_out'].includes(trigger.conclusion)) {
        context.failedArchive = { runId: id(trigger.id), attempt: id(trigger.run_attempt) };
    }
    let prepared;
    try { prepared = prepareSubmission(); } catch (error) { prepared = error; }
    if (mode === 'prepare') {
        if (prepared instanceof Error) throw prepared;
        const rows = [];
        for (const number of numbers) {
            const pr = pull(number);
            const row = { number, head: pr.head.sha, base: pr.base.sha, state: pr.state, merged: pr.merged };
            let checked, version;
            try {
                version = pr.state === 'open' ? await versionContext(number, prepared, context.current, api, undefined,
                    { onChecked: value => { checked = value; } }) : null;
                const reviewed = pull(number, version?.completion?.reviewCall ?? api, context.current);
                authorizeStatus({ after: { pr: prValue(reviewed) }, evidence: [] }, prepared, context, version, reviewed);
                rows.push({ ...row, version });
            }
            catch (error) { rows.push({ ...row, checked, retryCandidate: Boolean(checked && !version), error: error.message }); }
        }
        const file = path.join(prepared.workspace, 'gate-input.json');
        fs.writeFileSync(file, freezeVersions(context, rows, prepared), { flag: 'wx' });
        fs.appendFileSync(process.env.GITHUB_OUTPUT, 'manifest=' + file + '\n', 'utf8');
        return;
    }
    let rows;
    try {
        if (prepared instanceof Error) throw prepared;
        const file = process.env.COMMUNITY_GATE_INPUT;
        if (!file || !fs.existsSync(file) || !fs.lstatSync(file).isFile() || fs.statSync(file).size > API_BYTES) throw new Error('GATE_TRANSFER_LIMIT');
        rows = restoreVersions(fs.readFileSync(file), context, prepared);
        if (rows && (rows.length !== numbers.length || numbers.some(number => rows.filter(row => row.number === number).length !== 1))) throw new Error('GATE_TRANSFER_CHANGED');
    } catch (error) {
        // 准备或交接失败也必须撤回同 head 的旧成功，不能只让 job 失败而保留准入。
        prepared = error;
    }
    const resolve = (number, sdk, _current, call, readGit, options) => preparedVersion(number, context, sdk, rows, call, readGit, options);
    const projections = [];
    for (const number of numbers) projections.push(await publish(number, context, prepared, api, api, undefined, resolve));
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'projections=' + JSON.stringify(projections) + '\n', 'utf8');
    if (projections.some(row => row.error)) throw new Error('COMMUNITY_ADMISSION_BLOCKED');
}

main(import.meta.url, () => {
    if (process.argv[2] === 'notify') {
        notificationExecution(gatePath);
        notify(JSON.parse(process.env.COMMUNITY_PROJECTIONS));
    } else if (['prepare', 'publish'].includes(process.argv[2]) && process.argv.length === 3) return gate(process.argv[2]);
    else throw new Error('USAGE: community-gate.mjs prepare|publish|notify');
});
