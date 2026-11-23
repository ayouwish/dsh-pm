/**
 * Config-page API test for dsh-pm (no browser needed).
 *
 *   PM_HOME=/tmp/pm-home PM_TEST_SERVER=http://127.0.0.1:8818 PM_TEST_TOKEN=tok \
 *     node test/config.mjs
 */
import assert from 'node:assert';
import path from 'node:path';
import { apply } from '../lib/index.js';

const SERVER = process.env.PM_TEST_SERVER || 'http://127.0.0.1:8818';
const TOKEN = process.env.PM_TEST_TOKEN || 'tok';

const reg = { tools: [], routes: [], sections: [] };
const ctx = {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    effect(fn) { return fn(); },
    inject(_names, cb) { cb(ctx); },
    get(service) {
        if (service === 'tools') return { register(d) { reg.tools.push(d); } };
        if (service === 'webServer') return { register(r) { reg.routes.push(r); return () => {}; } };
        if (service === 'systemPrompt') return { section(s) { reg.sections.push(s); return () => {}; } };
        return undefined;
    },
};

apply(ctx, {});

function req(method, body) {
    return {
        method,
        async *[Symbol.asyncIterator]() {
            if (body !== undefined) yield Buffer.from(JSON.stringify(body));
        },
    };
}

async function call(routePath, method = 'GET', body) {
    const route = reg.routes.find((item) => item.path === routePath);
    assert(route, `route missing: ${routePath}`);
    return new Promise((resolve) => {
        const res = {
            statusCode: 200,
            headers: {},
            setHeader(k, v) { this.headers[k] = v; },
            end(value) { resolve({ status: this.statusCode, body: String(value ?? ''), headers: this.headers }); },
        };
        Promise.resolve(route.handler(req(method, body), res)).catch((error) => {
            resolve({ status: 500, body: String(error), headers: {} });
        });
    });
}

const initial = JSON.parse((await call('/plugins/pm/config')).body);
assert(initial.ok, initial);
console.log('initial:', initial.server || '(empty)', 'token:', initial.hasToken);

const saved = JSON.parse((await call('/plugins/pm/config', 'POST', { server: SERVER, token: TOKEN })).body);
assert(saved.ok && saved.server === SERVER && saved.hasToken, saved);
console.log('saved:', saved.server);

const tested = JSON.parse((await call('/plugins/pm/config/test', 'POST', {})).body);
assert(tested.ok && tested.projects >= 2, tested);
console.log('test connection:', tested.projects, 'projects');

const tool = reg.tools.find((item) => item.name === 'pm_projects');
assert(tool, 'pm_projects tool missing');
const projects = await tool.execute({}, { agent: { id: 'session-config-0001' } });
assert(projects.text.includes('远程: ' + SERVER), projects.text);
console.log('tool uses saved config:', projects.text.split('\n')[0]);

const cleared = JSON.parse((await call('/plugins/pm/config', 'POST', { clearToken: true })).body);
assert(cleared.ok && !cleared.hasToken, cleared);
console.log('token cleared');

console.log('OK: config page API + dynamic client.json');
