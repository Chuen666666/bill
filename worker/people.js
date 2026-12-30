import {googleEmail, makeKey, personKey, personName, sumAmounts, validAmount} from '../src/ledger.js';
import {HttpError} from './errors.js';

const hasPerson = (person) => Boolean(person && (person.amount !== 0 || person.awaitingFirstRecord === true));
const ownPath = (uid, collection, id) => `users/${uid}/${collection}/${id}`;
const sharePath = (id) => `sharedDebts/${id}`;
const invitePath = (id) => `shareInvitations/${id}`;
const isShareId = (id) => typeof id === 'string' && /^[A-Za-z0-9]{20}$/u.test(id);
const isPersonId = (id) => typeof id === 'string' && /^[a-f0-9]{64}$/u.test(id);

function generatedId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(10)), (byte) => byte.toString(16).padStart(2, '0')).join(
        ''
    );
}

function nameOf(value) {
    return typeof value === 'string' ? personName(value) : '';
}

function validName(name) {
    return name.length > 0 && name.length <= 40;
}

function requireAmount(amount) {
    if (!validAmount(amount)) throw new HttpError(409, 'amount-limit');
}

function checkRecipient(entry, targetEmail) {
    if (entry.targetEmail !== targetEmail) throw new HttpError(409, 'recipient-changed');
}

function mayReadShare(entry, user) {
    return entry.ownerUid === user.uid || entry.members?.includes(user.uid) || entry.targetEmail === user.email;
}

function renameShare(tx, id, current, uid, person) {
    if (current.ownerUid === uid) {
        tx.set(sharePath(id), {...current, person});
        return {...current, person};
    }
    tx.set(ownPath(uid, 'contactNames', current.ownerUid), {person});
    return {...current, contactName: person};
}

function removeShare(tx, id, entry, emailKey, archive) {
    if (archive) {
        tx.set(ownPath(entry.ownerUid, 'recentPeople', emailKey), {
            shareId: id,
            person: entry.person,
            targetEmail: entry.targetEmail,
            settledAt: new Date()
        });
    }
    tx.remove(sharePath(id));
    tx.remove(invitePath(id));
    tx.remove(ownPath(entry.ownerUid, 'sharedPeople', emailKey));
}

function withAmount(person, amount, awaitingFirstRecord) {
    const next = {...person, amount};
    if (awaitingFirstRecord) next.awaitingFirstRecord = true;
    else delete next.awaitingFirstRecord;
    return next;
}

function saveSharedBalance(tx, id, entry, key, amount, awaitingFirstRecord) {
    const next = withAmount(entry, amount, awaitingFirstRecord);
    if (hasPerson(next)) tx.set(sharePath(id), next);
    else removeShare(tx, id, entry, key, !entry.awaitingFirstRecord);
    return next;
}

async function rename(tx, user, input) {
    const {id, kind, targetEmail} = input;
    const person = nameOf(input.person);
    if (!validName(person) || !(kind === 'shared' ? isShareId(id) : kind === 'virtual' && isPersonId(id)))
        throw new HttpError(400, 'invalid-entry');
    if (kind === 'shared') {
        const current = await tx.get(sharePath(id));
        if (!hasPerson(current) || !mayReadShare(current, user)) throw new HttpError(409, 'amount-changed');
        checkRecipient(current, targetEmail);
        renameShare(tx, id, current, user.uid, person);
        return {id};
    }

    const previous = ownPath(user.uid, 'people', id);
    const replacement = await personKey(person);
    const next = ownPath(user.uid, 'people', replacement);
    const documents = await tx.getMany([previous, next]);
    const current = documents.get(previous);
    if (!hasPerson(current)) throw new HttpError(409, 'amount-changed');
    if (previous !== next && hasPerson(documents.get(next))) throw new HttpError(409, 'person-exists');
    tx.set(next, {...current, person});
    if (previous !== next) tx.remove(previous);
    return {id: replacement};
}

async function bind(tx, user, input) {
    const {uid, email} = user;
    const targetEmail = typeof input.email === 'string' ? googleEmail(input.email) : '';
    const virtualId = input.virtualId;
    const ownerName = (nameOf(input.displayName) || email).slice(0, 100);
    if (targetEmail === email) throw new HttpError(400, 'invite-self');
    if (!/^[^@\s]+@[^@\s]+$/u.test(targetEmail) || targetEmail.length > 254 || (virtualId && !isPersonId(virtualId)))
        throw new HttpError(400, 'invalid-entry');
    const targetKey = await makeKey(targetEmail);
    const [first, second] = [user.key, targetKey].sort();
    const pair = `sharingPairs/${first}/peers/${second}`;
    const binding = ownPath(uid, 'sharedPeople', targetKey);
    const virtual = virtualId ? ownPath(uid, 'people', virtualId) : null;
    const documents = await tx.getMany(virtual ? [pair, binding, virtual] : [pair, binding]);
    const mapping = documents.get(binding);
    const original = documents.get(virtual);
    if (virtual && !hasPerson(original)) throw new HttpError(409, 'amount-changed');
    const person = original?.person ?? nameOf(input.person);
    if (!validName(person)) throw new HttpError(400, 'invalid-entry');

    let result;
    if (mapping) {
        const current = await tx.get(sharePath(mapping.shareId));
        if (!current || current.ownerUid !== uid || current.targetEmail !== targetEmail)
            throw new HttpError(409, 'share-missing');
        result = mergeShare(tx, user, mapping.shareId, current, original, person, targetKey);
    } else {
        const incoming = await tx.findEqual('sharedDebts', {targetEmail: email, ownerEmail: targetEmail});
        const reverse = incoming.find((entry) => entry.ownerUid !== uid && hasPerson(entry));
        if (reverse) {
            const {path, ...current} = reverse;
            const id = path.split('/').at(-1);
            const alias = ownPath(uid, 'contactNames', current.ownerUid);
            const contactName = original ? (await tx.get(alias))?.person : undefined;
            result = mergeShare(tx, user, id, current, original, person, user.key, contactName);
        } else {
            const id = generatedId();
            if (await tx.get(sharePath(id))) throw new HttpError(409, 'binding-changed');
            const identity = {ownerUid: uid, ownerName, ownerEmail: email, targetEmail};
            const amount = original?.amount ?? 0;
            const next = withAmount({...identity, person, members: [uid]}, amount, amount === 0);
            tx.set(invitePath(id), {...identity, acceptedBy: ''});
            tx.set(sharePath(id), next);
            tx.set(binding, {shareId: id});
            result = {...next, id, kind: 'shared'};
        }
    }
    if (virtual) tx.remove(virtual);
    if (result && result.ownerUid === uid && !result.renamed) tx.remove(ownPath(uid, 'recentPeople', targetKey));
    tx.set(pair, {revision: generatedId()});
    return {entry: result};
}

function mergeShare(tx, user, id, current, original, person, key, contactName) {
    if (!original && hasPerson(current)) {
        return {...renameShare(tx, id, current, user.uid, person), id, kind: 'shared', renamed: true};
    }
    const incoming = current.ownerUid !== user.uid;
    const balance = sumAmounts([current.amount, (incoming ? -1 : 1) * (original?.amount ?? 0)]);
    requireAmount(balance);
    const stillNew = incoming
        ? current.awaitingFirstRecord && balance === 0
        : current.amount === 0 && !original?.amount;
    const next = saveSharedBalance(tx, id, current, key, balance, stillNew);
    if (!hasPerson(next)) return null;
    if (incoming && !contactName) tx.set(ownPath(user.uid, 'contactNames', current.ownerUid), {person});
    return {...next, contactName: incoming ? (contactName ?? person) : null, id, kind: 'shared'};
}

async function unlink(tx, user, {id, targetEmail}) {
    if (!isShareId(id)) throw new HttpError(400, 'invalid-entry');
    const current = await tx.get(sharePath(id));
    if (!current || current.ownerUid !== user.uid) throw new HttpError(409, 'share-missing');
    checkRecipient(current, targetEmail);
    const virtual = ownPath(user.uid, 'people', await personKey(current.person));
    const previous = await tx.get(virtual);
    const amount = sumAmounts([previous?.amount ?? 0, current.amount]);
    requireAmount(amount);
    const settled = amount === 0 && !current.awaitingFirstRecord;
    if (settled) {
        if (previous && !previous.awaitingFirstRecord) tx.remove(virtual);
    } else {
        tx.set(virtual, withAmount({person: previous?.person ?? current.person}, amount, amount === 0));
    }
    removeShare(tx, id, current, await makeKey(current.targetEmail), settled);
    return {settled};
}

async function changeRecipient(tx, user, {id, targetEmail, email}) {
    const nextEmail = typeof email === 'string' ? googleEmail(email) : '';
    if (!isShareId(id) || !/^[^@\s]+@[^@\s]+$/u.test(nextEmail) || nextEmail.length > 254)
        throw new HttpError(400, 'invalid-entry');
    if (nextEmail === user.email) throw new HttpError(400, 'invite-self');
    if (nextEmail === targetEmail) throw new HttpError(400, 'same-recipient');
    const path = sharePath(id);
    const invitation = invitePath(id);
    const nextBinding = ownPath(user.uid, 'sharedPeople', await makeKey(nextEmail));
    const documents = await tx.getMany([path, invitation, nextBinding]);
    const current = documents.get(path);
    const invite = documents.get(invitation);
    if (!current || current.ownerUid !== user.uid || !invite || invite.ownerUid !== user.uid)
        throw new HttpError(409, 'share-missing');
    checkRecipient(current, targetEmail);
    if (documents.has(nextBinding)) throw new HttpError(409, 'person-exists');
    const next = {...current, targetEmail: nextEmail, members: [user.uid]};
    tx.set(path, next);
    tx.set(invitation, {...invite, targetEmail: nextEmail, acceptedBy: ''});
    tx.remove(ownPath(user.uid, 'sharedPeople', await makeKey(current.targetEmail)));
    tx.set(nextBinding, {shareId: id});
    return {entry: {...next, id, kind: 'shared'}};
}

async function retireZero(tx, user, {id, kind}) {
    if (kind === 'virtual' && isPersonId(id)) {
        const path = ownPath(user.uid, 'people', id);
        const current = await tx.get(path);
        if (current?.amount === 0 && !hasPerson(current)) tx.remove(path);
    } else if (kind === 'shared' && isShareId(id)) {
        const current = await tx.get(sharePath(id));
        if (current?.amount === 0 && !hasPerson(current) && mayReadShare(current, user)) {
            removeShare(tx, id, current, await makeKey(current.targetEmail), true);
        }
    } else throw new HttpError(400, 'invalid-entry');
    return {ok: true};
}

const operations = new Map([
    ['rename', rename],
    ['bind', bind],
    ['change-recipient', changeRecipient],
    ['unlink', unlink],
    ['retire-zero', retireZero]
]);

export function managePerson(store, user, action, input) {
    const run = operations.get(action);
    if (!run) throw new HttpError(404, 'not-found');
    return store.transact((transaction) => run(transaction, user, input));
}
