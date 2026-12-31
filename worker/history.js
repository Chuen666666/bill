import {googleEmail, makeKey, relativeAmount, sumAmounts, validAmount} from '../src/ledger.js';
import {queueEmail} from './email.js';
import {HttpError} from './errors.js';

export const retention = 7 * 24 * 60 * 60 * 1000;
const requestWindow = 15 * 60 * 1000;
const records = 'ledgerRecords';
export const pushQueue = 'ledgerPushQueue';
const feedFor = (key) => 'ledgerFeeds/' + key;
const feedEntry = (key, id) => feedFor(key) + '/entries/' + id;
const recordPath = (id) => records + '/' + id;
const idOf = (path) => path.split('/').at(-1);
export const canAdjustShare = (entry, user) => entry.members?.includes(user.uid) || entry.targetEmail === user.email;

export async function writeAdjustment(tx, user, input, now, sendEmail = false) {
    const {requestId, requestedAt, id, kind, amount, targetEmail = ''} = input;
    const shared = kind === 'shared';
    if (
        !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u.test(requestId) ||
        !Number.isSafeInteger(requestedAt) ||
        requestedAt < now - requestWindow ||
        requestedAt > now + 60_000 ||
        !(shared ? /^[A-Za-z0-9]{20}$/u.test(id) : kind === 'virtual' && /^[\da-f]{64}$/u.test(id)) ||
        typeof targetEmail !== 'string' ||
        targetEmail.length > 254 ||
        !validAmount(amount, {allowZero: false})
    )
        throw new HttpError(400, 'invalid-entry');

    const eventId = await makeKey(user.uid + '/' + requestId);
    const signature = await makeKey(JSON.stringify([id, kind, amount, targetEmail]));
    const path = shared ? 'sharedDebts/' + id : 'users/' + user.uid + '/people/' + id;
    const previous = await tx.get(recordPath(eventId));
    if (previous) {
        if (previous.signature !== signature) throw new HttpError(409, 'amount-changed');
        return {id: eventId, settled: previous.balance === 0, push: false};
    }
    const entry = await tx.get(path);
    if (!entry) throw new HttpError(409, 'amount-changed');
    if (shared) {
        if (!canAdjustShare(entry, user)) throw new HttpError(403, 'permission-denied');
        if (entry.targetEmail !== targetEmail) throw new HttpError(409, 'recipient-changed');
    }

    const delta = relativeAmount({...entry, kind}, user.uid, amount);
    const balance = sumAmounts([entry.amount, delta]);
    if (!validAmount(balance)) throw new HttpError(409, 'amount-limit');

    const incoming = shared && entry.ownerUid !== user.uid;
    const ownerKey = incoming ? await makeKey(googleEmail(entry.ownerEmail)) : user.key;
    const recipientKey = shared ? (incoming ? user.key : await makeKey(entry.targetEmail)) : null;
    const otherKey = shared && (incoming ? ownerKey : recipientKey);
    const push = Boolean(otherKey && otherKey !== user.key);
    const email = sendEmail && push && (await queueEmail(tx, eventId, otherKey, now));
    const createdAt = now;
    const expiresAt = createdAt + retention;
    tx.set(recordPath(eventId), {
        signature,
        createdAt,
        expiresAt,
        ownerKey,
        recipientKey,
        ownerPerson: entry.person,
        recipientPerson: shared ? entry.ownerName : null,
        ownerUid: shared ? entry.ownerUid : null,
        actorKey: user.key,
        delta,
        balance
    });
    tx.set(feedEntry(ownerKey, eventId), {expiresAt});
    if (recipientKey && recipientKey !== ownerKey) tx.set(feedEntry(recipientKey, eventId), {expiresAt});

    if (balance === 0) {
        if (shared) {
            const key = await makeKey(entry.targetEmail);
            const owner = 'users/' + entry.ownerUid;
            tx.set(owner + '/recentPeople/' + key, {
                shareId: id,
                person: entry.person,
                targetEmail: entry.targetEmail,
                settledAt: new Date(now)
            });
            tx.remove('shareInvitations/' + id);
            tx.remove(owner + '/sharedPeople/' + key);
        }
        tx.remove(path);
    } else {
        const next = {...entry, amount: balance};
        delete next.awaitingFirstRecord;
        tx.set(path, next);
    }

    if (push) tx.set(pushQueue + '/' + eventId, {recipient: otherKey, dueAt: now, expiresAt: now + 60 * 60 * 1000});
    return {id: eventId, settled: balance === 0, push, ...(email && {email})};
}

export function recordAdjustment(store, user, input, now = Date.now(), sendEmail = false) {
    return store.transact((tx) => writeAdjustment(tx, user, input, now, sendEmail));
}

export async function readHistory(store, user, now = Date.now()) {
    const feed = await store.query(
        'entries',
        feedFor(user.key),
        'expiresAt',
        {op: 'GREATER_THAN', value: now},
        true,
        100
    );
    const entries = await store.getMany(feed.map(({path}) => recordPath(idOf(path))));
    const visible = [...entries.values()].filter(
        (record) => record.expiresAt > now && (record.ownerKey === user.key || record.recipientKey === user.key)
    );
    const visibleRecords = new Set(visible);
    const aliases = await store.getMany(
        visible
            .filter((record) => record.ownerKey !== user.key && record.ownerUid)
            .map((record) => 'users/' + user.uid + '/contactNames/' + record.ownerUid)
    );
    return feed.flatMap(({path}) => {
        const id = idOf(path);
        const record = entries.get(recordPath(id));
        if (!visibleRecords.has(record)) return [];
        const incoming = record.ownerKey !== user.key;
        const alias = aliases.get('users/' + user.uid + '/contactNames/' + record.ownerUid)?.person;
        return [
            {
                id,
                person: incoming ? (alias ?? record.recipientPerson) : record.ownerPerson,
                createdAt: record.createdAt,
                delta: incoming ? 0 - record.delta : record.delta,
                balance: incoming ? 0 - record.balance : record.balance,
                shared: Boolean(record.recipientKey),
                own: record.actorKey === user.key
            }
        ];
    });
}

export async function expireHistory(store, now = Date.now()) {
    const size = 100;
    for (let batch = 0; batch < 3; batch++) {
        const expired = await store.query(
            records,
            '',
            'expiresAt',
            {op: 'LESS_THAN_OR_EQUAL', value: now},
            false,
            size
        );
        if (!expired.length) return;
        const writes = [];
        for (const {path, ownerKey, recipientKey} of expired) {
            const id = idOf(path);
            writes.push(store.remove(path), store.remove(feedEntry(ownerKey, id)));
            if (recipientKey && recipientKey !== ownerKey) writes.push(store.remove(feedEntry(recipientKey, id)));
        }
        await store.commit(writes);
        if (expired.length < size) return;
    }
}
