import {calculateAmount, isSharedByOther, makeKey, sortPeople, validAmount} from '../src/ledger.js';
import {HttpError} from './errors.js';
import {canAdjustShare, writeAdjustment} from './history.js';

const pairings = 'shortcutPairings';
const devices = 'shortcutDevices';
const pairingLifetime = 10 * 60_000;
const draftLifetime = 15 * 60_000;
const idOf = (path) => path.split('/').at(-1);
const labelFor = (entry, uid, alias) =>
    isSharedByOther(entry, uid) ? (alias?.person ?? entry.ownerName) : entry.person;
const aliasPath = (uid, ownerUid) => 'users/' + uid + '/contactNames/' + ownerUid;
const visible = (entry) => entry && (entry.amount !== 0 || entry.awaitingFirstRecord === true);
const userFor = async ({uid, email}) => ({uid, email, key: await makeKey(email)});

function randomHex(bytes) {
    return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, '0')).join(
        ''
    );
}

export async function issuePairing(store, user, now = Date.now()) {
    const code = randomHex(10).toUpperCase();
    const path = pairings + '/' + (await makeKey(code));
    await store.transact((tx) => tx.set(path, {uid: user.uid, email: user.email, expiresAt: now + pairingLifetime}));
    return {code: code.match(/.{4}/gu).join('-')};
}

export async function redeemPairing(store, input, now = Date.now()) {
    const code = typeof input.code === 'string' ? input.code.trim().replaceAll('-', '').toUpperCase() : '';
    if (!/^[\dA-F]{20}$/u.test(code)) throw new HttpError(400, 'invalid-pairing');
    const path = pairings + '/' + (await makeKey(code));
    const token = 'bill_sc_' + randomHex(32);
    const device = devices + '/' + (await makeKey(token));
    await store.transact(async (tx) => {
        const pairing = await tx.get(path);
        if (!pairing || pairing.expiresAt <= now) throw new HttpError(400, 'invalid-pairing');
        tx.remove(path);
        tx.set(device, {uid: pairing.uid, email: pairing.email, createdAt: now});
    });
    return {token};
}

export async function listAuthorizations(store, user) {
    const rows = await store.query(devices, '', 'uid', {op: 'EQUAL', value: user.uid});
    return {
        devices: rows
            .sort((a, b) => b.createdAt - a.createdAt)
            .map(({path, createdAt}) => ({id: idOf(path), createdAt}))
    };
}

export async function revokeAuthorization(store, user, input) {
    if (typeof input.id !== 'string' || !/^[\da-f]{64}$/u.test(input.id)) throw new HttpError(400, 'invalid-entry');
    const path = devices + '/' + input.id;
    await store.transact(async (tx) => {
        if ((await tx.get(path))?.uid === user.uid) tx.remove(path);
    });
    return {ok: true};
}

export async function shortcutDevicePath(request) {
    const match = /^Bearer (bill_sc_[\da-f]{64})$/u.exec(request.headers.get('Authorization') ?? '');
    if (!match) throw new HttpError(401, 'shortcut-auth-required');
    return devices + '/' + (await makeKey(match[1]));
}

async function authorizedDevice(reader, path) {
    const device = await reader.get(path);
    if (!device) throw new HttpError(401, 'shortcut-auth-required');
    return device;
}

export async function shortcutState(store, path, now = Date.now()) {
    const {uid, email, draft, receipt} = await authorizedDevice(store, path);
    const pending = draft?.expiresAt > now ? draft : null;
    const [own, member, addressed] = await Promise.all([
        store.query('people', 'users/' + uid),
        store.query('sharedDebts', '', 'members', {op: 'ARRAY_CONTAINS', value: uid}),
        store.query('sharedDebts', '', 'targetEmail', {op: 'EQUAL', value: email})
    ]);
    const shared = [...new Map([...member, ...addressed].map((entry) => [entry.path, entry])).values()];
    const aliases = await store.getMany(shared.map(({ownerUid}) => aliasPath(uid, ownerUid)));
    const people = [
        ...own.map((entry) => ({...entry, kind: 'virtual'})),
        ...shared.map((entry) => ({...entry, kind: 'shared'}))
    ].filter(visible);
    const label = (entry) => labelFor(entry, uid, aliases.get(aliasPath(uid, entry.ownerUid)));
    const choices = sortPeople(people, label).map((entry, index) => [
        index + 1 + '. ' + label(entry) + (entry.kind === 'shared' ? '（共享）' : '（私人）'),
        entry.kind + ':' + idOf(entry.path)
    ]);
    return {
        people: choices.map(([name]) => name),
        personIDs: Object.fromEntries(choices),
        personIDsByPosition: choices.map(([, id]) => id),
        draftState: pending ? 'pending' : 'none',
        pendingID: pending?.requestId ?? '',
        pendingMessage: pending?.message ?? '',
        lastMessage: receipt ? (receipt.settled ? '上次已記帳，並已結清。' : '上次已記帳。') : ''
    };
}

export async function prepareShortcut(store, path, input, now = Date.now()) {
    const {personID, expression, direction} = input;
    const [kind, id, extra] = typeof personID === 'string' ? personID.split(':') : [];
    const shared = kind === 'shared';
    const amount = typeof expression === 'string' ? calculateAmount(expression) : NaN;
    if (
        extra !== undefined ||
        !(shared ? /^[A-Za-z0-9]{20}$/u.test(id) : kind === 'virtual' && /^[\da-f]{64}$/u.test(id)) ||
        !['owe', 'owed'].includes(direction) ||
        amount <= 0 ||
        !validAmount(amount)
    )
        throw new HttpError(400, 'invalid-entry');

    const requestId = crypto.randomUUID();
    return store.transact(async (tx) => {
        const device = await authorizedDevice(tx, path);
        if (device.draft?.expiresAt > now) throw new HttpError(409, 'shortcut-draft-pending');
        const entry = await tx.get(shared ? 'sharedDebts/' + id : 'users/' + device.uid + '/people/' + id);
        if (!visible(entry)) throw new HttpError(409, 'amount-changed');
        if (shared && !canAdjustShare(entry, device)) throw new HttpError(403, 'permission-denied');
        const alias =
            shared && entry.ownerUid !== device.uid ? await tx.get(aliasPath(device.uid, entry.ownerUid)) : null;
        const name = labelFor({...entry, kind}, device.uid, alias);
        const message =
            (direction === 'owe' ? '你多欠「' + name + '」' : '「' + name + '」多欠你') +
            ' NT$ ' +
            amount.toLocaleString('zh-TW', {maximumFractionDigits: 2});
        tx.set(path, {
            ...device,
            draft: {
                requestId,
                requestedAt: now,
                expiresAt: now + draftLifetime,
                kind,
                id,
                message,
                amount: direction === 'owe' ? amount : 0 - amount,
                targetEmail: shared ? entry.targetEmail : ''
            }
        });
        return {draftState: 'pending', pendingID: requestId, pendingMessage: message};
    });
}

export async function resolveShortcut(store, path, input, now = Date.now(), sendEmail = false) {
    const {pendingID, action} = input;
    if (typeof pendingID !== 'string' || !/^[\da-f-]{36}$/u.test(pendingID) || !['save', 'discard'].includes(action))
        throw new HttpError(400, 'invalid-entry');
    return store.transact(async (tx) => {
        const {draft, receipt, ...device} = await authorizedDevice(tx, path);
        if (receipt?.requestId === pendingID) {
            return {outcome: 'saved', message: receipt.settled ? '已記帳，並已結清。' : '已記帳。'};
        }
        if (draft?.requestId !== pendingID || draft.expiresAt <= now)
            throw new HttpError(409, 'shortcut-draft-unavailable');
        if (action === 'discard') {
            tx.set(path, receipt ? {...device, receipt} : device);
            return {outcome: 'discarded', message: '已放棄，未新增記錄。'};
        }
        const result = await writeAdjustment(tx, await userFor(device), draft, now, sendEmail);
        tx.set(path, {...device, receipt: {requestId: pendingID, settled: result.settled}});
        return {...result, outcome: 'saved', message: result.settled ? '已記帳，並已結清。' : '已記帳。'};
    });
}

export async function expireShortcutData(store, now = Date.now()) {
    const [codes, drafts] = await Promise.all([
        store.query(pairings, '', 'expiresAt', {op: 'LESS_THAN_OR_EQUAL', value: now}, false, 20),
        store.query(devices, '', 'draft.expiresAt', {op: 'LESS_THAN_OR_EQUAL', value: now}, false, 20)
    ]);
    if (codes.length) await store.commit(codes.map(({path}) => store.remove(path)));
    if (!drafts.length) return;
    await store.transact(async (tx) => {
        const current = await tx.getMany(drafts.map(({path}) => path));
        for (const [path, {draft, ...device}] of current) {
            if (draft?.expiresAt <= now) tx.set(path, device);
        }
    });
}
