import {generateRequestDetails} from 'web-push';
import {makeKey} from '../src/ledger.js';
import {HttpError} from './errors.js';
import {pushQueue} from './history.js';

const devices = 'ledgerPushDevices';

function endpointUrl(endpoint) {
    try {
        if (typeof endpoint !== 'string' || endpoint.length > 2048) return null;
        const url = new URL(endpoint);
        const host = url.hostname;
        const pushHost =
            host === 'fcm.googleapis.com' ||
            host === 'updates.push.services.mozilla.com' ||
            host === 'push.services.mozilla.com' ||
            host === 'web.push.apple.com' ||
            host.endsWith('.push.apple.com') ||
            host.endsWith('.notify.windows.com');
        return url.protocol === 'https:' && !url.port && !url.username && !url.password && pushHost ? url : null;
    } catch {
        return null;
    }
}

export async function manageDevice(store, user, subscription, remove) {
    const endpoint = endpointUrl(subscription.endpoint)?.href;
    if (!endpoint) throw new HttpError(400, 'invalid-subscription');
    const path = devices + '/' + (await makeKey(endpoint));
    if (remove) {
        await store.transact(async (tx) => {
            if ((await tx.get(path))?.userKey === user.key) tx.remove(path);
        });
        return;
    }
    const {p256dh, auth} = subscription.keys ?? {};
    if (
        typeof p256dh !== 'string' ||
        !/^[\w-]{87}=?$/u.test(p256dh) ||
        typeof auth !== 'string' ||
        !/^[\w-]{22}(==)?$/u.test(auth)
    )
        throw new HttpError(400, 'invalid-subscription');
    await store.transact(async (tx) => {
        const existing = await tx.get(path);
        if (existing && existing.userKey !== user.key) throw new HttpError(409, 'subscription-owner-mismatch');
        tx.set(path, {userKey: user.key, endpoint, keys: {p256dh, auth}});
    });
}

async function send(device, id, env) {
    const endpoint = endpointUrl(device.endpoint);
    if (!endpoint) return 'expired';
    const message = generateRequestDetails(device, JSON.stringify({id}), {
        TTL: 3600,
        vapidDetails: {
            subject: 'https://bill.chuen666666.com/',
            publicKey: env.VAPID_PUBLIC_KEY,
            privateKey: env.VAPID_PRIVATE_KEY
        }
    });
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: message.headers,
        body: new Uint8Array(message.body),
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
    });
    if ([400, 404, 410].includes(response.status)) return 'expired';
    if (!response.ok) throw new Error('push-delivery-failed');
    return 'sent';
}

export async function deliverPush(store, id, env, now = Date.now()) {
    const path = pushQueue + '/' + id;
    const job = await store.transact(async (tx) => {
        const current = await tx.get(path);
        if (!current || current.dueAt > now) return null;
        if (current.expiresAt <= now || !env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) {
            tx.remove(path);
            return null;
        }
        tx.set(path, {...current, dueAt: now + 2 * 60 * 1000});
        return current;
    });
    if (!job) return;
    const subscriptions = await store.query(devices, '', 'userKey', {op: 'EQUAL', value: job.recipient}, false, 20);
    const results = await Promise.allSettled(subscriptions.map((device) => send(device, id, env)));
    const expired = subscriptions
        .filter((_, index) => results[index].status === 'fulfilled' && results[index].value === 'expired')
        .map((device) => device.path);
    if (expired.length) {
        await store.transact(async (tx) => {
            const current = await tx.getMany(expired);
            for (const member of expired) {
                if (current.get(member)?.userKey === job.recipient) tx.remove(member);
            }
        });
    }
    if (results.every((result) => result.status === 'fulfilled')) await store.commit([store.remove(path)]);
}

export async function retryPush(store, env, now = Date.now()) {
    const waiting = await store.query(pushQueue, '', 'dueAt', {op: 'LESS_THAN_OR_EQUAL', value: now}, false, 1);
    for (const {path} of waiting) await deliverPush(store, path.split('/').at(-1), env, now);
}
