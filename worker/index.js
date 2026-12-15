import {authenticate, firestoreToken, serviceAccount} from './auth.js';
import {HttpError} from './errors.js';
import {createStore} from './firestore.js';
import {expireHistory, readHistory, recordAdjustment} from './history.js';
import {deliverPush, manageDevice, retryPush} from './push.js';

function json(body, status = 200) {
    return Response.json(body, {status, headers: {'Cache-Control': 'no-store'}});
}

async function readBody(request) {
    if (Number(request.headers.get('Content-Length')) > 4096) throw new HttpError(413, 'invalid-entry');
    try {
        const text = await request.text();
        if (text.length > 4096) throw new Error();
        const input = JSON.parse(text);
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
        return input;
    } catch {
        throw new HttpError(400, 'invalid-entry');
    }
}

async function handleApi(request, path, env, ctx) {
    const account = serviceAccount(env.FIREBASE_SERVICE_ACCOUNT);
    const user = await authenticate(request, account.project_id);
    if (path === '/api/history/config' && request.method === 'GET') {
        return json({publicKey: env.VAPID_PRIVATE_KEY ? (env.VAPID_PUBLIC_KEY ?? null) : null});
    }
    const store = createStore(account.project_id, await firestoreToken(account));
    if (path === '/api/history') {
        if (request.method === 'GET') return json({records: await readHistory(store, user)});
        if (request.method === 'POST') {
            const result = await recordAdjustment(store, user, await readBody(request));
            if (result.push) {
                ctx.waitUntil(deliverPush(store, result.id, env).catch(() => console.warn('Ledger push will retry')));
            }
            return json({settled: result.settled});
        }
    }
    if (path === '/api/history/push' && ['POST', 'DELETE'].includes(request.method)) {
        if (request.method === 'POST' && (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY))
            throw new HttpError(503, 'push-unavailable');
        await manageDevice(store, user, await readBody(request), request.method === 'DELETE');
        return json({ok: true});
    }
    return json({error: 'not-found'}, 404);
}

export default {
    async fetch(request, env, ctx) {
        const path = new URL(request.url).pathname;
        if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);
        try {
            return await handleApi(request, path, env, ctx);
        } catch (error) {
            if (error instanceof HttpError) return json({error: error.message}, error.status);
            console.error('Ledger API request failed', error.code ?? error.name);
            return json({error: 'history-unavailable'}, 503);
        }
    },
    async scheduled(_event, env) {
        const account = serviceAccount(env.FIREBASE_SERVICE_ACCOUNT);
        const store = createStore(account.project_id, await firestoreToken(account));
        await Promise.all([expireHistory(store), retryPush(store, env)]);
    }
};
