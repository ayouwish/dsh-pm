/**
 * dsh-pm — DeepSeek Harness host plugin for the `pm` roadmap/task system.
 *
 * The plugin does not reimplement pm: it drives the existing `pm.py` (zero-dep,
 * git-backed) so the roadmap stays a plain git repo. It adds three seams:
 *
 *   1. agent tools  — pm_projects / pm_queue / pm_next / pm_task / pm_report /
 *                     pm_dispatch / pm_sync / pm_build / pm_list
 *   2. web routes   — /plugins/pm/health, /plugins/pm/ (overview),
 *                     /plugins/pm/p/<project> (board), served from pm's build
 *   3. system prompt — one short section telling agents how to claim/report
 *
 * Everything is optional: routes mount when `webServer` exists, tools when
 * `tools` exists, the prompt when `systemPrompt` exists. `apply` never throws.
 *
 * @module dsh-pm
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
    closeSync,
    existsSync,
    mkdirSync,
    openSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Cordis plugin name. */
export const name = 'pm';
/** Services are optional; reach them through ctx.inject/ctx.get. */
export const inject = [];
/** Version reported by /plugins/pm/health. */
export const PLUGIN_VERSION = '0.1.7';

const DEFAULT_TIMEOUT_MS = 120_000;

function firstExisting(candidates) {
    for (const candidate of candidates) {
        if (!candidate) continue;
        const abs = path.resolve(String(candidate));
        if (existsSync(abs)) return abs;
    }
    return undefined;
}

/** Resolve the roadmap repo: config.roadmap > PM_ROADMAP > ~/.pm/client.json. */
export function resolveRoadmap(config = {}) {
    if (config.roadmap) {
        const abs = path.resolve(String(config.roadmap));
        if (existsSync(path.join(abs, 'hub.json'))) return abs;
        throw new Error(`dsh-pm: config.roadmap 不是 roadmap 仓库（缺 hub.json）: ${abs}`);
    }
    if (process.env.PM_ROADMAP) {
        const abs = path.resolve(process.env.PM_ROADMAP);
        if (existsSync(path.join(abs, 'hub.json'))) return abs;
    }
    try {
        const cfgPath = path.join(process.env.PM_HOME || path.join(os.homedir(), '.pm'), 'client.json');
        if (existsSync(cfgPath)) {
            const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
            if (cfg.roadmap) {
                const abs = path.resolve(cfg.roadmap);
                if (existsSync(path.join(abs, 'hub.json'))) return abs;
            }
        }
    } catch {
        /* fall through */
    }
    throw new Error('dsh-pm: 未配置 roadmap（cordis.patch.yml 的 config.roadmap 或 PM_ROADMAP）');
}

/** Resolve pm.py: config.pm > PM_PM > <roadmap>/pm.py > ~/.pm/pm.py. */
export function resolvePm(config = {}, roadmap) {
    return firstExisting([
        config.pm,
        process.env.PM_PM,
        roadmap ? path.join(roadmap, 'pm.py') : undefined,
        path.join(os.homedir(), '.pm', 'pm.py'),
    ]);
}

function resolvePython(config = {}) {
    if (config.python) return String(config.python);
    if (process.env.PM_PYTHON) return process.env.PM_PYTHON;
    return process.platform === 'win32' ? 'python' : 'python3';
}

/** Read the roadmap project list from hub.json. */
export function listProjects(config = {}) {
    try {
        const roadmap = resolveRoadmap(config);
        const hub = JSON.parse(readFileSync(path.join(roadmap, 'hub.json'), 'utf8'));
        return Object.entries(hub.projects || {}).map(([id, meta]) => ({
            id,
            name: (meta && meta.name) || id,
        }));
    } catch {
        return [];
    }
}

/**
 * Run a command and capture stdout/stderr through temp files.
 *
 * `spawnSync` with piped stdio creates named pipes, which some sandboxes
 * (including the DSH file sandbox) refuse with EPERM. Files avoid that and
 * behave identically on Windows/macOS/Linux.
 */
function capture(command, args, options) {
    const tmpDir = options.tmpDir
        || path.join(options.cwd || os.tmpdir(), 'out', '.dsh-pm-tmp');
    mkdirSync(tmpDir, { recursive: true });
    const id = `${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const outPath = path.join(tmpDir, `out-${id}.txt`);
    const errPath = path.join(tmpDir, `err-${id}.txt`);
    const outFd = openSync(outPath, 'w');
    const errFd = openSync(errPath, 'w');
    let result;
    try {
        result = spawnSync(command, args, {
            cwd: options.cwd,
            env: options.env,
            timeout: options.timeout,
            stdio: ['ignore', outFd, errFd],
        });
    } finally {
        try { closeSync(outFd); } catch { /* ignore */ }
        try { closeSync(errFd); } catch { /* ignore */ }
    }
    let stdout = '';
    let stderr = '';
    try {
        stdout = readFileSync(outPath, 'utf8');
        stderr = readFileSync(errPath, 'utf8');
    } finally {
        try { rmSync(outPath, { force: true }); } catch { /* ignore */ }
        try { rmSync(errPath, { force: true }); } catch { /* ignore */ }
    }
    return { result, stdout, stderr };
}

/**
 * Run one pm.py command and return its stdout.
 * The agent session id is forwarded as DSH_SESSION_ID so claim/report bind
 * automatically; a tool-level project is forwarded as PM_PROJECT.
 */
function runPm(config, args, exec, project) {
    const roadmap = resolveRoadmap(config);
    const pm = resolvePm(config, roadmap);
    if (!pm) {
        throw new Error('dsh-pm: 找不到 pm.py（config.pm / PM_PM / <roadmap>/pm.py）');
    }
    const env = { ...process.env, PM_ROADMAP: roadmap };
    if (project) env.PM_PROJECT = String(project);
    const sessionId = exec && exec.agent && exec.agent.id;
    if (sessionId) env.DSH_SESSION_ID = String(sessionId);
    const { result, stdout, stderr } = capture(resolvePython(config), [pm, '--roadmap', roadmap, ...args], {
        cwd: roadmap,
        env,
        timeout: config.timeoutMs || DEFAULT_TIMEOUT_MS,
    });
    if (result.error) throw new Error(`dsh-pm: 无法执行 pm.py: ${result.error.message}`);
    const out = stdout.trim();
    const err = stderr.trim();
    if (result.status !== 0) {
        throw new Error(err || out || `dsh-pm: pm.py 退出码 ${result.status}`);
    }
    return out || err;
}


function clientConfig() {
    const home = process.env.PM_HOME || path.join(os.homedir(), '.pm');
    try {
        const file = path.join(home, 'client.json');
        if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        /* ignore */
    }
    return {};
}

function remoteBase(config = {}) {
    const client = clientConfig();
    let url = String(client.url || config.server || process.env.PM_URL || '').trim();
    if (!url) return null;
    if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
    url = url.replace(/\/+$/, '');
    const token = client.token
        || config.token
        || (config.tokenEnv ? process.env[config.tokenEnv] : '')
        || process.env.PM_TOKEN
        || '';
    return { url, token };
}

function sessionOf(exec) {
    return exec && exec.agent && exec.agent.id ? String(exec.agent.id) : 'remote';
}

async function remoteCall(base, method, routePath, body, sessionId) {
    const headers = { 'content-type': 'application/json' };
    if (base.token) headers.authorization = 'Bearer ' + base.token;
    const response = await fetch(base.url + routePath, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let data = {};
    try {
        data = text ? JSON.parse(text) : {};
    } catch {
        data = { ok: false, error: text };
    }
    if (!response.ok || data.ok === false) {
        throw new Error(`dsh-pm: 远程 ${response.status} ${data.error || text.slice(0, 300)}`);
    }
    return data;
}

const MIME_BY_EXT = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
    '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
    '.pdf': 'application/pdf', '.zip': 'application/zip',
    '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json',
};

function mimeForPath(file) {
    return MIME_BY_EXT[path.extname(String(file || '')).toLowerCase()]
        || 'application/octet-stream';
}

async function remoteUpload(base, routePath, buffer, mime) {
    const headers = { 'content-type': mime || 'application/octet-stream' };
    if (base.token) headers.authorization = 'Bearer ' + base.token;
    const response = await fetch(base.url + routePath, { method: 'POST', headers, body: buffer });
    const text = await response.text();
    let data = {};
    try {
        data = text ? JSON.parse(text) : {};
    } catch {
        data = { ok: false, error: text };
    }
    if (!response.ok || data.ok === false) {
        throw new Error(`dsh-pm: 远程 ${response.status} ${data.error || text.slice(0, 300)}`);
    }
    return data;
}

function parseTaskRef(task, lane) {
    let project = null;
    let ref = String(task || '');
    if (ref.includes('/')) {
        const cut = ref.indexOf('/');
        project = ref.slice(0, cut);
        ref = ref.slice(cut + 1);
    }
    let feature = ref;
    let laneId = lane;
    if (ref.includes(':')) {
        const cut = ref.indexOf(':');
        feature = ref.slice(0, cut);
        laneId = ref.slice(cut + 1);
    }
    return { project, feature, lane: laneId };
}

const TEXT_OUTPUT = {
    schema: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string' } },
        required: ['text'],
    },
    render: (_args, value) => [{ type: 'text', text: value.text }],
};

/** One text-output tool. `buildArgs(raw)` returns `{ argv, project }`. */
function textTool(config, { name: toolName, description, parameters, buildArgs }) {
    return {
        name: toolName,
        description,
        parameters,
        output: TEXT_OUTPUT,
        async execute(raw, exec) {
            const args = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
            const { argv, project } = buildArgs(args);
            return { text: runPm(config, argv, exec, project) };
        },
    };
}

const PROJECT_PARAM = {
    type: 'string',
    description: '项目 id（如 english-coach）；省略则用会话绑定/默认项目。',
};

function definitions(config) {

    const tool = (name, description, parameters, localArgs, remoteCall) => ({
        name,
        description,
        parameters,
        output: TEXT_OUTPUT,
        async execute(raw, exec) {
            const a = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
            const base = remoteBase(config);
            if (base) return { text: await remoteCall(base, a, exec) };
            return { text: runPm(config, localArgs(a), exec, a.project) };
        },
    });

    return [
        tool('pm_projects', '列出 pm roadmap 里的项目。只读。',
            { type: 'object', additionalProperties: false, properties: {} },
            () => ['projects'],
            async (base, _a, exec) => {
                const meta = await remoteCall(base, 'GET', '/api/meta?session=' + encodeURIComponent(sessionOf(exec)));
                const binding = meta.binding
                    ? meta.binding + (meta.binding_lane ? ':' + meta.binding_lane : '')
                    : '未绑定';
                const lines = [`远程: ${base.url}  会话: ${sessionOf(exec)}  绑定: ${binding}`];
                for (const [pid, info] of Object.entries(meta.projects || {})) {
                    lines.push(`  ${pid}  ${(info && info.name) || pid}`);
                }
                return lines.join('\n');
            }),
        tool('pm_project_add', '新增项目（roadmap 为空时自动建 hub）。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    id: { type: 'string', description: '项目 id，如 iteration-hub' },
                    name: { type: 'string' },
                    lanes: { type: 'string', description: '逗号分隔；省略则用默认全部泳道' },
                    repos: { type: 'string', description: 'name:仓库名:角色，逗号分隔' },
                    default: { type: 'boolean', description: '设为默认项目' },
                },
                required: ['id'],
            },
            (a) => {
                const argv = ['project', 'add', '--id', a.id];
                if (a.name) argv.push('--name', a.name);
                if (a.lanes) argv.push('--lanes', a.lanes);
                if (a.repos) argv.push('--repos', a.repos);
                if (a.default) argv.push('--default');
                return argv;
            },
            async (base, a) => {
                const data = await remoteCall(base, 'POST', '/api/project/add', {
                    id: a.id, name: a.name, lanes: a.lanes, repos: a.repos, default: !!a.default,
                });
                return data.output || `已添加项目: ${a.id}`;
            }),
        tool('pm_queue', '查看派工队列（已派工、等待 DSH 会话认领的任务）。',
            { type: 'object', additionalProperties: false, properties: { project: PROJECT_PARAM } },
            () => ['queue'],
            async (base, a, exec) => {
                const q = new URLSearchParams({ session: sessionOf(exec) });
                if (a.project) q.set('project', a.project);
                const data = await remoteCall(base, 'GET', '/api/queue?' + q.toString());
                const rows = data.rows || [];
                if (rows.length === 0) return '派工队列为空。';
                return rows.map((row) => `${row[0]}  ${row[1]}:${row[2]}  ${row[3]}  ${row[4]}`).join('\n');
            }),
        tool('pm_next', '领取任务：派工队列优先，其次最高优先级的可开工任务；领取后自动标进行中并记录会话。',
            { type: 'object', additionalProperties: false, properties: { project: PROJECT_PARAM } },
            () => ['next'],
            async (base, a, exec) => {
                const data = await remoteCall(base, 'POST', '/api/claim',
                    { project: a.project, session: sessionOf(exec), mode: 'next' });
                const source = data.source === 'queue' ? '[队列]' : '[可开工]';
                return `${source} 领取任务：${data.feature}:${data.lane}\n\n${data.brief}\n\n已领取：${data.feature}:${data.lane}`;
            }),
        tool('pm_task', '领取指定任务，返回任务简报（方案/规格/契约/验收/代码仓库）。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    task: { type: 'string', description: '任务引用：F-1:ios 或 english-coach/F-1:ios' },
                    lane: { type: 'string' },
                    project: PROJECT_PARAM,
                },
                required: ['task'],
            },
            (a) => ['task', a.task, ...(a.lane ? [a.lane] : [])],
            async (base, a, exec) => {
                const ref = parseTaskRef(a.task, a.lane);
                const data = await remoteCall(base, 'POST', '/api/claim', {
                    project: a.project || ref.project,
                    session: sessionOf(exec),
                    feature: ref.feature,
                    lane: ref.lane,
                });
                return `${data.brief}\n\n已领取：${data.feature}:${data.lane}`;
            }),
        tool('pm_report', '上报进度：状态 / revision / 备注；本会话只有一个任务时可省略 task。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    task: { type: 'string' },
                    lane: { type: 'string' },
                    status: { type: 'string', enum: ['todo', 'doing', 'blocked', 'review', 'done', 'na'] },
                    rev: { type: 'string' },
                    note: { type: 'string' },
                    blocked_by: { type: 'string' },
                    project: PROJECT_PARAM,
                },
            },
            (a) => {
                const argv = ['report'];
                if (a.task) argv.push(a.task);
                if (a.lane) argv.push(a.lane);
                if (a.status) argv.push('--status', a.status);
                if (a.rev) argv.push('--rev', a.rev);
                if (a.note) argv.push('--note', a.note);
                if (a.blocked_by) argv.push('--blocked-by', a.blocked_by);
                return argv;
            },
            async (base, a, exec) => {
                const ref = a.task ? parseTaskRef(a.task, a.lane) : { project: null, feature: null, lane: null };
                const data = await remoteCall(base, 'POST', '/api/report', {
                    project: a.project || ref.project,
                    session: sessionOf(exec),
                    feature: ref.feature,
                    lane: ref.lane,
                    status: a.status,
                    rev: a.rev,
                    note: a.note,
                    blocked_by: a.blocked_by,
                });
                return data.message || '已上报';
            }),
        tool('pm_dispatch', '派工：把任务放进队列，等待任意 DSH 会话认领。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    task: { type: 'string', description: '任务引用，如 F-1:ios' },
                    lane: { type: 'string' },
                    note: { type: 'string' },
                    project: PROJECT_PARAM,
                },
                required: ['task'],
            },
            (a) => ['dispatch', a.task, ...(a.lane ? [a.lane] : []), ...(a.note ? ['--note', a.note] : [])],
            async (base, a, exec) => {
                const ref = parseTaskRef(a.task, a.lane);
                await remoteCall(base, 'POST', '/api/dispatch', {
                    project: a.project || ref.project,
                    session: sessionOf(exec),
                    feature: ref.feature,
                    platform: ref.lane,
                    note: a.note,
                });
                return `已派工：${ref.feature}:${ref.lane}`;
            }),
        tool('pm_bind', '把当前 DSH 会话绑定到项目，或进一步绑定到具体泳道。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    project: { type: 'string', description: '项目 id，如 iteration-hub' },
                    lane: { type: 'string', description: '可选：泳道 id，如 dsh-pm；绑定后只能领取/上报该泳道' },
                },
                required: ['project'],
            },
            (a) => ['bind', a.project, ...(a.lane ? ['--lane', a.lane] : [])],
            async (base, a, exec) => {
                const data = await remoteCall(base, 'POST', '/api/bind',
                    { project: a.project, lane: a.lane, session: sessionOf(exec) });
                const label = data.project + (data.lane ? ':' + data.lane : '');
                return `本会话（${sessionOf(exec)}）已绑定: ${label}`;
            }),
        tool('pm_new', '新建需求。lanes 只传实际涉及的泳道；省略则项目全部泳道。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    id: { type: 'string', description: '需求 id，如 F-2026-11-02' },
                    title: { type: 'string' },
                    lanes: { type: 'string', description: '逗号分隔，例如 dsh-pm；省略=全部泳道' },
                    priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
                    iteration: { type: 'string' },
                    spec: { type: 'string' },
                    acceptance: { type: 'array', items: { type: 'string' } },
                    project: PROJECT_PARAM,
                },
                required: ['id', 'title'],
            },
            (a) => {
                const argv = ['new', '--id', a.id, '--title', a.title];
                if (a.lanes) argv.push('--platforms', a.lanes);
                if (a.priority) argv.push('--priority', a.priority);
                if (a.iteration) argv.push('--iter', a.iteration);
                if (a.spec) argv.push('--spec', a.spec);
                for (const item of a.acceptance || []) argv.push('--acceptance', item);
                return argv;
            },
            async (base, a) => {
                await remoteCall(base, 'POST', '/api/feature', {
                    project: a.project, id: a.id, title: a.title, lanes: a.lanes,
                    priority: a.priority, iteration: a.iteration, spec: a.spec,
                    acceptance: a.acceptance,
                });
                return `已创建需求: ${a.id} ${a.title}` + (a.lanes ? `（泳道: ${a.lanes}）` : '');
            }),
        tool('pm_set', '直接设置某需求某泳道的状态（不经过领取/上报）。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    feature: { type: 'string' },
                    lane: { type: 'string' },
                    status: { type: 'string', enum: ['todo', 'doing', 'blocked', 'review', 'done', 'na'] },
                    eta: { type: 'string' },
                    note: { type: 'string' },
                    blocked_by: { type: 'string' },
                    owner: { type: 'string' },
                    rev: { type: 'string' },
                    project: PROJECT_PARAM,
                },
                required: ['feature', 'lane', 'status'],
            },
            (a) => {
                const argv = ['set', a.feature, a.lane, a.status];
                if (a.eta) argv.push('--eta', a.eta);
                if (a.note) argv.push('--note', a.note);
                if (a.blocked_by) argv.push('--blocked-by', a.blocked_by);
                if (a.owner) argv.push('--owner', a.owner);
                if (a.rev) argv.push('--rev', a.rev);
                return argv;
            },
            async (base, a) => {
                const data = await remoteCall(base, 'POST', '/api/task', {
                    project: a.project, feature: a.feature, platform: a.lane,
                    status: a.status, eta: a.eta, note: a.note,
                    blocked_by: a.blocked_by, owner: a.owner, rev: a.rev,
                });
                return data.message || `已设置 ${a.feature}:${a.lane} → ${a.status}`;
            }),
        tool('pm_ask', 'worker 对任务发起反馈：需求不合理/信息不足时提问，可标记阻塞。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    task: { type: 'string', description: '任务引用：F-1:lane 或 project/F-1:lane' },
                    question: { type: 'string' },
                    blocking: { type: 'boolean', description: '是否阻塞当前任务' },
                    project: PROJECT_PARAM,
                },
                required: ['task', 'question'],
            },
            (a) => ['ask', a.task, a.question, ...(a.blocking ? ['--blocking'] : [])],
            async (base, a, exec) => {
                const ref = parseTaskRef(a.task);
                if (!ref.lane) throw new Error('task 需要带泳道，例如 F-1:web');
                const data = await remoteCall(base, 'POST', '/api/feedback', {
                    project: a.project || ref.project,
                    session: sessionOf(exec),
                    feature: ref.feature,
                    platform: ref.lane,
                    question: a.question,
                    blocking: !!a.blocking,
                });
                return `已提交反馈: ${data.feedback.id}\n${ref.feature}:${ref.lane}`
                    + (a.blocking ? ' [阻塞]' : '') + `\n${a.question}`;
            }),
        tool('pm_feedback_list', '查看反馈收件箱。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    feature: { type: 'string' },
                    lane: { type: 'string' },
                    status: { type: 'string', enum: ['open', 'resolved', 'all'] },
                    project: PROJECT_PARAM,
                },
            },
            (a) => ['inbox', ...(a.feature ? ['--feature', a.feature] : []),
                ...(a.lane ? ['--lane', a.lane] : []),
                ...(a.status ? ['--status', a.status] : [])],
            async (base, a, exec) => {
                const q = new URLSearchParams({ session: sessionOf(exec), status: a.status || 'open' });
                if (a.project) q.set('project', a.project);
                if (a.feature) q.set('feature', a.feature);
                if (a.lane) q.set('lane', a.lane);
                const data = await remoteCall(base, 'GET', '/api/feedback?' + q.toString());
                const rows = data.feedback || [];
                if (rows.length === 0) return '没有反馈。';
                return rows.map((t) => `${t.id}  ${t.feature}:${t.platform}  ${t.status}`
                    + (t.blocking ? '  [阻塞]' : '')
                    + `  ${t.question}  (${t.session || '-'})`).join('\n');
            }),
        tool('pm_reply', '回复某条反馈（PM 补充信息）。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    id: { type: 'string' },
                    text: { type: 'string' },
                    project: PROJECT_PARAM,
                },
                required: ['id', 'text'],
            },
            (a) => ['reply', a.id, a.text],
            async (base, a, exec) => {
                const data = await remoteCall(base, 'POST', '/api/feedback/reply', {
                    project: a.project, session: sessionOf(exec), id: a.id, text: a.text,
                });
                return `已回复 ${data.id}（${data.status}）`;
            }),
        tool('pm_close', '关闭某条反馈。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    id: { type: 'string' },
                    text: { type: 'string' },
                    project: PROJECT_PARAM,
                },
                required: ['id'],
            },
            (a) => ['close', a.id, ...(a.text ? ['--text', a.text] : [])],
            async (base, a, exec) => {
                const data = await remoteCall(base, 'POST', '/api/feedback/close', {
                    project: a.project, session: sessionOf(exec), id: a.id, text: a.text,
                });
                return `已关闭 ${data.id}`;
            }),
        tool('pm_asset_upload', '上传本地文件到 pm Asset Store，返回服务/CDN URL。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    path: { type: 'string', description: '本机文件绝对路径' },
                    feature: { type: 'string', description: '关联需求 id，如 F-2026-11-01' },
                    name: { type: 'string', description: '存储文件名，默认取 basename' },
                    project: PROJECT_PARAM,
                },
                required: ['path'],
            },
            (a) => ['asset', 'add', '--file', a.path,
                ...(a.feature ? ['--feature', a.feature] : []),
                ...(a.name ? ['--name', a.name] : [])],
            async (base, a, exec) => {
                if (!existsSync(a.path)) throw new Error(`文件不存在: ${a.path}`);
                const data = readFileSync(a.path);
                const name = a.name || path.basename(a.path);
                const q = new URLSearchParams({ name, session: sessionOf(exec) });
                if (a.project) q.set('project', a.project);
                if (a.feature) q.set('feature', a.feature);
                const result = await remoteUpload(base, '/api/assets?' + q.toString(), data,
                    mimeForPath(a.path));
                const url = String(result.url || '').startsWith('http')
                    ? result.url : base.url + result.url;
                return `已上传: ${result.id}\n${url}`;
            }),
        tool('pm_asset_list', '列出 pm Asset Store 中的资产。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    feature: { type: 'string', description: '只看某个需求' },
                    project: PROJECT_PARAM,
                },
            },
            (a) => ['asset', 'list', ...(a.feature ? ['--feature', a.feature] : [])],
            async (base, a, exec) => {
                const q = new URLSearchParams({ session: sessionOf(exec) });
                if (a.project) q.set('project', a.project);
                if (a.feature) q.set('feature', a.feature);
                const data = await remoteCall(base, 'GET', '/api/assets?' + q.toString());
                const rows = data.assets || [];
                if (rows.length === 0) return '没有资产。';
                return rows.map((x) => `${String(x.id).slice(0, 12)}  ${x.name}  ${x.size}  ${x.feature || '-'}  ${x.url}`).join('\n');
            }),
        tool('pm_asset_url', '获取某个资产 id 的下载 URL。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    id: { type: 'string', description: '资产的 sha256/id' },
                    project: PROJECT_PARAM,
                },
                required: ['id'],
            },
            (a) => ['asset', 'url', '--id', a.id],
            async (base, a, exec) => {
                const q = new URLSearchParams({ session: sessionOf(exec) });
                if (a.project) q.set('project', a.project);
                const data = await remoteCall(base, 'GET', '/api/assets?' + q.toString());
                const found = (data.assets || []).find((x) => x.id === a.id || x.sha256 === a.id);
                if (!found) throw new Error(`资产不存在: ${a.id}`);
                return String(found.url || '').startsWith('http')
                    ? found.url : base.url + found.url;
            }),
        tool('pm_ask', '对任务发起反馈；blocking=true 会阻止任务 done。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    task: { type: 'string', description: '任务引用：F-2026-11-07:iteration-hub' },
                    question: { type: 'string' },
                    blocking: { type: 'boolean', description: '阻塞反馈：未关闭前不能 done' },
                    project: PROJECT_PARAM,
                },
                required: ['task', 'question'],
            },
            (a) => ['ask', a.task, a.question, ...(a.blocking ? ['--blocking'] : [])],
            async (base, a, exec) => {
                const ref = parseTaskRef(a.task);
                const data = await remoteCall(base, 'POST', '/api/feedback', {
                    project: a.project || ref.project, session: sessionOf(exec),
                    feature: ref.feature, platform: ref.lane,
                    question: a.question, blocking: !!a.blocking,
                });
                const fb = data.feedback || {};
                return `已提交反馈: ${fb.id}\n  ${ref.feature}:${ref.lane}`
                    + `${fb.blocking ? ' [阻塞]' : ''} ${fb.question}`;
            }),
        tool('pm_feedback_list', '查看反馈收件箱。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    feature: { type: 'string' },
                    lane: { type: 'string' },
                    status: { type: 'string', enum: ['open', 'resolved', 'all'], description: '默认 open' },
                    blocking: { type: 'boolean', description: '只看阻塞反馈' },
                    project: PROJECT_PARAM,
                },
            },
            (a) => ['inbox', ...(a.feature ? ['--feature', a.feature] : []),
                ...(a.lane ? ['--lane', a.lane] : []),
                '--status', a.status || 'open'],
            async (base, a, exec) => {
                const q = new URLSearchParams({ session: sessionOf(exec), status: a.status || 'open' });
                if (a.project) q.set('project', a.project);
                if (a.feature) q.set('feature', a.feature);
                if (a.lane) q.set('lane', a.lane);
                if (a.blocking) q.set('blocking', '1');
                const data = await remoteCall(base, 'GET', '/api/feedback?' + q.toString());
                const rows = data.feedback || [];
                if (rows.length === 0) return '没有反馈。';
                return rows.map((t) => `${t.id}  ${t.feature}:${t.platform}  ${t.status}  `
                    + `${t.blocking ? '[阻塞] ' : ''}${t.question}  (${t.session || '-'})`).join('\n');
            }),
        tool('pm_reply', '回复某条反馈。',
            {
                type: 'object', additionalProperties: false,
                properties: { id: { type: 'string' }, text: { type: 'string' }, project: PROJECT_PARAM },
                required: ['id', 'text'],
            },
            (a) => ['reply', a.id, a.text],
            async (base, a, exec) => {
                const data = await remoteCall(base, 'POST', '/api/feedback/reply',
                    { project: a.project, session: sessionOf(exec), id: a.id, text: a.text });
                return `已回复 ${data.id}（${data.status}）`;
            }),
        tool('pm_close', '关闭某条反馈。',
            {
                type: 'object', additionalProperties: false,
                properties: {
                    id: { type: 'string' },
                    text: { type: 'string', description: '关闭说明' },
                    project: PROJECT_PARAM,
                },
                required: ['id'],
            },
            (a) => ['close', a.id, ...(a.text ? ['--text', a.text] : [])],
            async (base, a, exec) => {
                const data = await remoteCall(base, 'POST', '/api/feedback/close',
                    { project: a.project, session: sessionOf(exec), id: a.id, text: a.text || '' });
                return `已关闭 ${data.id}`;
            }),
        tool('pm_sync', '同步 roadmap 数据仓：pull → build → commit → push。',
            { type: 'object', additionalProperties: false, properties: {} },
            () => ['sync'],
            async (base) => {
                const data = await remoteCall(base, 'POST', '/api/sync', {});
                return data.message || '已同步';
            }),
        tool('pm_build', '重新生成面板（out/index.html 与各项目 dashboard）。',
            { type: 'object', additionalProperties: false, properties: {} },
            () => ['build'],
            async (base) => {
                await remoteCall(base, 'POST', '/api/build', {});
                return '已重新生成面板';
            }),
        tool('pm_list', '终端矩阵：需求 × 泳道 × revision × 契约。',
            {
                type: 'object', additionalProperties: false,
                properties: { project: PROJECT_PARAM, iter: { type: 'string' } },
            },
            (a) => ['list', ...(a.iter ? ['--iter', a.iter] : [])],
            async (base, a, exec) => {
                const q = new URLSearchParams({ session: sessionOf(exec) });
                if (a.project) q.set('project', a.project);
                const doc = await remoteCall(base, 'GET', '/api/state?' + q.toString());
                const cfg = doc.config || {};
                const labels = cfg.lane_labels || {};
                const lanes = cfg.platforms || [];
                const lines = [`### ${doc.meta.project} · ${doc.meta.name}`,
                    'ID  P  R  ' + lanes.map((p) => labels[p] || p).join('  ')];
                for (const feature of doc.features || []) {
                    if (a.iter && feature.iteration !== a.iter) continue;
                    const cells = lanes.map((p) => {
                        const cell = (feature.platforms || {})[p] || {};
                        return `${labels[p] || p}:${cell.status || 'na'}`;
                    });
                    lines.push(`${feature.id}  ${feature.priority || ''}  ${feature.revision || 'r1'}  ${cells.join(' ')}`);
                }
                return lines.join('\n');
            }),
    ];
}

const PROMPT_SECTION = {
    name: 'plugin:pm',
    order: 3_300,
    interpolate: false,
    text: 'This profile has the dsh-pm plugin (roadmap/task board backed by a pm git repo). '
        + 'Use pm_projects to list projects, pm_queue to see dispatched work, pm_next to claim the next task, '
        + 'pm_task <ID>:<lane> to claim a specific task, and pm_report to report status/revision. '
        + 'When creating a requirement, pass only the lanes it actually affects (pm_new lanes); a plugin-only task should not create service lanes. '
        + 'Use pm_bind with an optional lane to pin this session to one lane; a lane-bound session cannot claim or report another lane. '
        + 'Use pm_ask to raise a feedback thread when a requirement is unclear or unreasonable, pm_feedback_list/pm_reply/pm_close for the PM inbox. '
        + 'Use pm_ask to raise a blocking/non-blocking feedback thread; pm_feedback_list/pm_reply/pm_close manage the inbox. A blocking feedback must be closed before pm_report done. '
        + 'Use pm_asset_upload/pm_asset_list/pm_asset_url for media files; binaries go to the asset store, not git. '
        + 'Use pm_project_add to create projects and pm_set to update one lane directly. '
        + 'Claiming records the current session id automatically; prefer these tools over shell pm commands. '
        + 'A task brief returned by pm_next/pm_task contains spec, acceptance, contract and code repos — follow it. '
        + 'The human can open /plugins/pm/ in the web UI to see the board.',
};

function registerTools(ctx, config, logger) {
    try {
        ctx.inject(['tools'], (toolCtx) => {
            const tools = toolCtx.get('tools');
            if (!tools) return;
            for (const definition of definitions(config)) {
                try {
                    tools.register(definition);
                } catch (error) {
                    logger.error(`dsh-pm: failed to register ${definition.name}: ${String(error)}`);
                }
            }
        });
    } catch (error) {
        logger.error(`dsh-pm: tool registration failed: ${String(error)}`);
    }
}

function registerPrompt(ctx, logger) {
    try {
        ctx.inject(['systemPrompt'], (promptCtx) => {
            const prompt = promptCtx.get('systemPrompt');
            if (!prompt) return;
            try {
                const dispose = prompt.section(PROMPT_SECTION);
                if (typeof dispose === 'function') {
                    promptCtx.effect(() => dispose, 'dsh-pm: prompt section');
                }
            } catch (error) {
                logger.warn(`dsh-pm: prompt section failed: ${String(error)}`);
            }
        });
    } catch (error) {
        logger.warn(`dsh-pm: prompt registration failed: ${String(error)}`);
    }
}

function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(body);
}

function sendText(res, status, body, type = 'text/html; charset=utf-8') {
    res.statusCode = status;
    res.setHeader('content-type', type);
    res.setHeader('cache-control', 'no-store');
    res.end(body);
}

function buildAndRead(config, relative) {
    const roadmap = resolveRoadmap(config);
    const pm = resolvePm(config, roadmap);
    if (!pm) throw new Error('dsh-pm: 找不到 pm.py');
    const { result, stdout, stderr } = capture(resolvePython(config), [pm, '--roadmap', roadmap, 'build'], {
        cwd: roadmap,
        env: { ...process.env, PM_ROADMAP: roadmap },
        timeout: config.timeoutMs || DEFAULT_TIMEOUT_MS,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
        throw new Error((stderr || stdout || `pm.py 退出码 ${result.status}`).trim());
    }
    return readFileSync(path.join(roadmap, 'out', relative), 'utf8');
}

function pmClientDir() {
    return process.env.PM_HOME || path.join(os.homedir(), '.pm');
}

function readClientConfig() {
    try {
        const file = path.join(pmClientDir(), 'client.json');
        if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        /* ignore */
    }
    return {};
}

function writeClientConfig(cfg) {
    const dir = pmClientDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'client.json'), JSON.stringify(cfg, null, 2) + '\n', 'utf8');
}

async function readJsonBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > 1024 * 1024) throw new Error('request body too large');
        chunks.push(buffer);
    }
    const text = Buffer.concat(chunks).toString('utf8').trim();
    return text ? JSON.parse(text) : {};
}

function registerRoutes(ctx, config, logger) {
    try {
        ctx.inject(['webServer'], (webCtx) => {
            const webServer = webCtx.get('webServer');
            if (!webServer) return;
            const route = (routePath, handler, label) => {
                try {
                    ctx.effect(() => webServer.register({ kind: 'exact', path: routePath, handler }), `dsh-pm: ${label}`);
                } catch (error) {
                    logger.error(`dsh-pm: route ${routePath} failed: ${String(error)}`);
                }
            };
            const configHandler = async (req, res) => {
                try {
                    if (req.method === 'GET') {
                        const cfg = readClientConfig();
                        sendJson(res, 200, {
                            ok: true,
                            server: cfg.url || '',
                            hasToken: Boolean(cfg.token),
                            roadmap: cfg.roadmap || '',
                        });
                        return;
                    }
                    const body = await readJsonBody(req);
                    const cfg = readClientConfig();
                    if (body.server !== undefined) {
                        const server = String(body.server).trim();
                        if (server) cfg.url = server; else delete cfg.url;
                    }
                    if (body.token) cfg.token = String(body.token);
                    if (body.clearToken) delete cfg.token;
                    writeClientConfig(cfg);
                    sendJson(res, 200, { ok: true, server: cfg.url || '', hasToken: Boolean(cfg.token) });
                } catch (error) {
                    sendJson(res, 400, { ok: false, error: String(error && error.message || error) });
                }
            };
            route('/plugins/pm/config', configHandler, 'config');
            route('/plugins/pm/config/test', async (req, res) => {
                try {
                    const body = await readJsonBody(req);
                    const cfg = readClientConfig();
                    let url = String(body.server || cfg.url || '').trim();
                    if (!url) throw new Error('请先填写服务器地址');
                    if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
                    url = url.replace(/\/+$/, '');
                    const base = { url, token: body.token || cfg.token || '' };
                    const meta = await remoteCall(base, 'GET', '/api/meta');
                    sendJson(res, 200, {
                        ok: true,
                        projects: Object.keys(meta.projects || {}).length,
                        binding: meta.binding || null,
                    });
                } catch (error) {
                    sendJson(res, 400, { ok: false, error: String(error && error.message || error) });
                }
            }, 'config-test');
            route('/plugins/pm/health', (_req, res) => {
                const base = remoteBase(config);
                if (base) {
                    sendJson(res, 200, { ok: true, version: PLUGIN_VERSION, mode: 'remote', server: base.url });
                    return;
                }
                try {
                    sendJson(res, 200, {
                        ok: true,
                        version: PLUGIN_VERSION,
                        mode: 'local',
                        roadmap: resolveRoadmap(config),
                        projects: listProjects(config),
                    });
                } catch (error) {
                    sendJson(res, 500, { ok: false, error: String(error && error.message || error) });
                }
            }, 'health');
            const overview = (_req, res) => {
                const base = remoteBase(config);
                if (base) {
                    res.statusCode = 302;
                    res.setHeader('location', base.url + '/');
                    res.end();
                    return;
                }
                try {
                    const html = buildAndRead(config, 'index.html')
                        .replace(/href="\.\/([^"/]+)\/dashboard\.html"/g, 'href="/plugins/pm/p/$1"');
                    sendText(res, 200, html);
                } catch (error) {
                    sendText(res, 500, `dsh-pm: 生成面板失败\n${String(error && error.message || error)}`, 'text/plain; charset=utf-8');
                }
            };
            route('/plugins/pm/', overview, 'overview');
            route('/plugins/pm/index.html', overview, 'overview-index');
            for (const project of listProjects(config)) {
                route(`/plugins/pm/p/${project.id}`, (_req, res) => {
                    const base = remoteBase(config);
                    if (base) {
                        res.statusCode = 302;
                        res.setHeader('location', base.url + '/p/' + project.id);
                        res.end();
                        return;
                    }
                    try {
                        const html = buildAndRead(config, path.join(project.id, 'dashboard.html'))
                            .replace(/href="\.\.\/index\.html"/g, 'href="/plugins/pm/"');
                        sendText(res, 200, html);
                    } catch (error) {
                        sendText(res, 500, `dsh-pm: 生成面板失败\n${String(error && error.message || error)}`, 'text/plain; charset=utf-8');
                    }
                }, `project ${project.id}`);
            }
        });
    } catch (error) {
        logger.error(`dsh-pm: route registration failed: ${String(error)}`);
    }
}

/** Cordis entry: mount routes/tools/prompt; never throws. */
export function apply(ctx, config = {}) {
    const logger = ctx && ctx.logger ? ctx.logger : console;
    try {
        registerRoutes(ctx, config, logger);
    } catch (error) {
        logger.error(`dsh-pm: apply routes failed: ${String(error)}`);
    }
    try {
        registerTools(ctx, config, logger);
    } catch (error) {
        logger.error(`dsh-pm: apply tools failed: ${String(error)}`);
    }
    try {
        registerPrompt(ctx, logger);
    } catch (error) {
        logger.warn(`dsh-pm: apply prompt failed: ${String(error)}`);
    }
}
