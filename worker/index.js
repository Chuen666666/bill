import {authenticate, firestoreToken, serviceAccount} from './auth.js';
import {
    changeEmailSettings,
    deliverEmail,
    emailAvailable,
    emailSettings,
    initializeEmailSettings,
    retryEmail
} from './email.js';
import {HttpError} from './errors.js';
import {createStore} from './firestore.js';
import {expireHistory, readHistory, recordAdjustment} from './history.js';
import {deliverPush, manageDevice, retryPush} from './push.js';
import {
    expireShortcutData,
    issuePairing,
    listAuthorizations,
    prepareShortcut,
    redeemPairing,
    resolveShortcut,
    revokeAuthorization,
    shortcutDevicePath,
    shortcutState
} from './shortcuts.js';

function json(body, status = 200) {
    return Response.json(body, {status, headers: {'Cache-Control': 'no-store'}});
}

async function readBody(request) {
    if (Number(request.headers.get('Content-Length')) > 4096) throw new HttpError(413, 'invalid-entry');
    if (!request.body) throw new HttpError(400, 'invalid-entry');
    const reader = request.body.getReader();
    try {
        const decoder = new TextDecoder('utf-8', {fatal: true});
        let bytes = 0;
        let text = '';
        for (;;) {
            const {value, done} = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > 4096) throw new HttpError(413, 'invalid-entry');
            text += decoder.decode(value, {stream: true});
        }
        text += decoder.decode();
        const input = JSON.parse(text);
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
        return input;
    } catch (error) {
        await reader.cancel().catch(() => {});
        if (error instanceof HttpError) throw error;
        throw new HttpError(400, 'invalid-entry');
    } finally {
        reader.releaseLock();
    }
}

function notify(store, result, env, ctx) {
    if (result.push)
        ctx.waitUntil(deliverPush(store, result.id, env).catch(() => console.warn('Ledger push will retry')));
    if (result.email)
        ctx.waitUntil(deliverEmail(store, result.id, env).catch(() => console.warn('Ledger email will retry')));
}

async function handleShortcut(request, path, account, env, ctx) {
    const {method} = request;
    if (path === '/api/shortcuts/manage' && ['GET', 'POST', 'DELETE'].includes(method)) {
        const user = await authenticate(request, account.project_id);
        const store = createStore(account.project_id, await firestoreToken(account));
        if (method === 'GET') return json(await listAuthorizations(store, user));
        if (method === 'POST') return json(await issuePairing(store, user));
        return json(await revokeAuthorization(store, user, await readBody(request)));
    }
    if (path === '/api/shortcuts/pair' && method === 'POST') {
        const input = await readBody(request);
        const store = createStore(account.project_id, await firestoreToken(account));
        return json(await redeemPairing(store, input));
    }
    if (path === '/api/shortcuts' && ['GET', 'POST'].includes(method)) {
        const device = await shortcutDevicePath(request);
        const store = createStore(account.project_id, await firestoreToken(account));
        if (method === 'GET') return json(await shortcutState(store, device));
        return json(await prepareShortcut(store, device, await readBody(request)));
    }
    if (path === '/api/shortcuts/confirm' && method === 'POST') {
        const device = await shortcutDevicePath(request);
        const store = createStore(account.project_id, await firestoreToken(account));
        const input = await readBody(request);
        const result = await resolveShortcut(store, device, input, Date.now(), emailAvailable(env));
        notify(store, result, env, ctx);
        return json({outcome: result.outcome, message: result.message});
    }
    return json({error: 'not-found'}, 404);
}

async function handleApi(request, path, env, ctx) {
    const account = serviceAccount(env.FIREBASE_SERVICE_ACCOUNT);
    if (path === '/api/shortcuts' || path.startsWith('/api/shortcuts/'))
        return handleShortcut(request, path, account, env, ctx);
    const user = await authenticate(request, account.project_id);
    if (path === '/api/history/config' && request.method === 'GET') {
        return json({publicKey: env.VAPID_PRIVATE_KEY ? (env.VAPID_PUBLIC_KEY ?? null) : null});
    }
    const store = createStore(account.project_id, await firestoreToken(account));
    if (path === '/api/history') {
        if (request.method === 'GET') return json({records: await readHistory(store, user)});
        if (request.method === 'POST') {
            const input = await readBody(request);
            const result = await recordAdjustment(store, user, input, Date.now(), emailAvailable(env));
            notify(store, result, env, ctx);
            return json({settled: result.settled});
        }
    }
    if (path === '/api/history/email') {
        if (request.method === 'GET') return json(await emailSettings(store, user, env));
        if (request.method === 'POST') return json(await initializeEmailSettings(store, user, env));
        if (request.method === 'PUT') return json(await changeEmailSettings(store, user, env, await readBody(request)));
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
        await Promise.all([
            expireHistory(store),
            retryPush(store, env),
            retryEmail(store, env),
            expireShortcutData(store)
        ]);
    }
};
