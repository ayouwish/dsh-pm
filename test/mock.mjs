/**
 * Mock harness for dsh-pm: mounts the plugin against a fake cordis context.
 *
 * Local mode:
 *   PM_PYTHON=/path/to/python node test/mock.mjs [roadmap] [pm.py]
 * Remote mode:
 *   PM_TEST_SERVER=http://127.0.0.1:8813 PM_TEST_TOKEN=tok node test/mock.mjs
 */
import assert from 'node:assert';
import path from 'node:path';
import { apply } from '../lib/index.js';

const SERVER = process.env.PM_TEST_SERVER;
const TOKEN = process.env.PM_TEST_TOKEN;
const ROADMAP = path.resolve(process.argv[2] || path.join(import.meta.dirname, '..', '..', 'iteration-hub'));
const PM = path.resolve(process.argv[3] || path.join(ROADMAP, 'pm.py'));
const config = SERVER ? { server: SERVER, token: TOKEN } : { roadmap: ROADMAP, pm: PM, python: process.env.PM_PYTHON };

const reg = { tools: [], routes: [], sections: [] };

function makeCtx() {
    const ctx = {
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        effect(fn) { return fn(); },
        inject(_names, cb) { cb(ctx); },
        get(service) {
            if (service === 'tools') {
                return { register(definition) { reg.tools.push(definition); } };
            }
            if (service === 'webServer') {
                return { register(route) { reg.routes.push(route); return () => {}; } };
            }
            if (service === 'systemPrompt') {
                return { section(section) { reg.sections.push(section); return () => {}; } };
            }
            return undefined;
        },
    };
    return ctx;
}

function callRoute(routePath) {
    const route = reg.routes.find((item) => item.path === routePath);
    assert(route, `route not registered: ${routePath}`);
    return new Promise((resolve) => {
        const res = {
            statusCode: 200,
            headers: {},
            setHeader(key, value) { this.headers[key] = value; },
            end(body) { resolve({ status: this.statusCode, body: String(body ?? ''), headers: this.headers }); },
        };
        route.handler({ url: routePath, method: 'GET' }, res);
    });
}

apply(makeCtx(), config);

assert(reg.tools.length >= 10, `expected tools, got ${reg.tools.length}`);
assert(reg.sections.length === 1, 'prompt section should mount once');
assert(reg.routes.some((r) => r.path === '/plugins/pm/health'));

const tool = (name) => {
    const found = reg.tools.find((item) => item.name === name);
    assert(found, `tool not registered: ${name}`);
    return found;
};
const exec = { agent: { id: 'session-mock-0001' } };

const projects = await tool('pm_projects').execute({}, exec);
assert(projects.text.includes('shop-demo'), projects.text);
console.log('pm_projects:', projects.text.split('\n')[0]);

const queue = await tool('pm_queue').execute({ project: 'shop-demo' }, exec);
console.log('pm_queue:', queue.text.split('\n')[0]);

const health = await callRoute('/plugins/pm/health');
assert(health.status === 200, `health ${health.status}`);
const healthBody = JSON.parse(health.body);
assert(healthBody.ok, health.body);
console.log('health:', healthBody.mode || 'local', healthBody.server || healthBody.roadmap || '');

if (SERVER) {
    const bind = await tool('pm_bind').execute({ project: 'shop-demo' }, exec);
    assert(bind.text.includes('已绑定'), bind.text);
    console.log('pm_bind:', bind.text);
    const next = await tool('pm_next').execute({}, exec);
    assert(next.text.includes('已领取'), next.text);
    console.log('pm_next:', next.text.split('\n')[0]);
    const report = await tool('pm_report').execute({ status: 'review', note: '远程 mock' }, exec);
    console.log('pm_report:', report.text);
    const overview = await callRoute('/plugins/pm/');
    assert(overview.status === 302, `overview should redirect, got ${overview.status}`);
    assert(String(overview.headers.location).startsWith(SERVER), 'redirect should point at the pm server');
    console.log('overview redirect ->', overview.headers.location);
} else {
    assert(reg.routes.some((r) => r.path === '/plugins/pm/p/shop-demo'));
    const overview = await callRoute('/plugins/pm/');
    assert(overview.status === 200, `overview ${overview.status}: ${overview.body.slice(0, 200)}`);
    assert(overview.body.includes('/plugins/pm/p/shop-demo'));
    const board = await callRoute('/plugins/pm/p/shop-demo');
    assert(board.status === 200 && board.body.includes('迭代面板'));
    console.log('local overview + board OK');
}

console.log(`OK: ${reg.tools.length} tools, ${reg.routes.length} routes, ${reg.sections.length} prompt section`);
