import {HttpError} from './errors.js';

const preferences = (key) => 'ledgerEmailPreferences/' + key;
const queue = 'ledgerEmailQueue';
const jobPath = (id) => queue + '/' + id;
const lifetime = 60 * 60 * 1000;
const retryDelay = 5 * 60 * 1000;

export function emailAvailable(env) {
    return Boolean(env.RESEND_API_KEY?.trim() && env.LEDGER_EMAIL_FROM?.trim());
}

export async function emailSettings(store, user, env) {
    return {
        available: emailAvailable(env),
        enabled: Boolean((await store.get(preferences(user.key)))?.subscription)
    };
}

function enabledPreference(user) {
    return {address: user.email, subscription: crypto.randomUUID()};
}

export async function initializeEmailSettings(store, user, env) {
    if (!emailAvailable(env)) return emailSettings(store, user, env);
    const path = preferences(user.key);
    const existing = await store.get(path);
    if (existing) return {available: true, enabled: Boolean(existing.subscription)};
    return store.transact(async (tx) => {
        const current = await tx.get(path);
        if (!current) tx.set(path, enabledPreference(user));
        return {available: true, enabled: !current || Boolean(current.subscription)};
    });
}

export async function changeEmailSettings(store, user, env, {enabled}) {
    if (typeof enabled !== 'boolean') throw new HttpError(400, 'invalid-email-setting');
    const available = emailAvailable(env);
    if (enabled && !available) throw new HttpError(503, 'email-unavailable');
    const path = preferences(user.key);
    await store.transact(async (tx) => {
        const current = await tx.get(path);
        if (enabled && !current?.subscription) {
            tx.set(path, enabledPreference(user));
        }
        if (!enabled && current?.enabled !== false) tx.set(path, {enabled: false});
    });
    return {available, enabled};
}

export async function queueEmail(tx, id, recipient, now) {
    const preference = await tx.get(preferences(recipient));
    if (!preference?.subscription) return false;
    tx.set(jobPath(id), {
        recipient,
        subscription: preference.subscription,
        dueAt: now,
        expiresAt: now + lifetime
    });
    return true;
}

async function sendEmail(env, id, address) {
    const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
            Authorization: 'Bearer ' + env.RESEND_API_KEY.trim(),
            'Content-Type': 'application/json',
            'Idempotency-Key': 'bill-ledger/' + id
        },
        body: JSON.stringify({
            from: '欠款帳本 <' + env.LEDGER_EMAIL_FROM.trim() + '>',
            to: [address],
            subject: '欠款帳本有新的共享紀錄',
            text:
                '你有一筆新的共享紀錄。登入欠款帳本查看詳情。\n\n' +
                'https://bill.chuen666666.com/#history\n\n' +
                '如果不想再收到這類 Email，請登入欠款帳本網站，在左上角點頭像 →「通知設定」→「關閉 Email 通知」。'
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
    });
    if (response.ok) return;
    const error = await response.json().catch(() => null);
    if (
        response.status >= 500 ||
        error?.name === 'concurrent_idempotent_requests' ||
        (response.status === 429 && !['daily_quota_exceeded', 'monthly_quota_exceeded'].includes(error?.name))
    ) {
        throw new Error('email-delivery-retry');
    }
    console.warn('Ledger email rejected', response.status);
}

export async function deliverEmail(store, id, env, now = Date.now()) {
    const path = jobPath(id);
    const address = await store.transact(async (tx) => {
        const job = await tx.get(path);
        if (!job || job.dueAt > now) return null;
        if (job.expiresAt <= now || !emailAvailable(env)) {
            tx.remove(path);
            return null;
        }
        const preference = await tx.get(preferences(job.recipient));
        if (!preference?.subscription || preference.subscription !== job.subscription) {
            tx.remove(path);
            return null;
        }
        tx.set(path, {...job, dueAt: now + retryDelay});
        return preference.address;
    });
    if (!address) return;
    await sendEmail(env, id, address);
    await store.commit([store.remove(path)]);
}

export async function retryEmail(store, env, now = Date.now()) {
    const waiting = await store.query(queue, '', 'dueAt', {op: 'LESS_THAN_OR_EQUAL', value: now}, false, 10);
    await Promise.allSettled(waiting.map(({path}) => deliverEmail(store, path.split('/').at(-1), env, now)));
}
