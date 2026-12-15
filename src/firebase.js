import {initializeApp} from 'firebase/app';
import {
    browserLocalPersistence,
    browserPopupRedirectResolver,
    GoogleAuthProvider,
    indexedDBLocalPersistence,
    initializeAuth,
    onAuthStateChanged,
    signInWithPopup,
    signOut,
    updateProfile
} from 'firebase/auth';
import {googleEmail, makeKey, personKey, personName, relativeAmount, sumAmounts, validAmount} from './ledger.js';

const hasPerson = (entry) => entry.amount !== 0 || entry.awaitingFirstRecord === true;

export async function connectFirebase(config) {
    const app = initializeApp(config);
    const auth = initializeAuth(app, {
        persistence: [indexedDBLocalPersistence, browserLocalPersistence]
    });
    auth.languageCode = 'zh-TW';
    const {
        collection,
        deleteField,
        doc,
        getDocFromServer,
        getDocsFromServer,
        getFirestore,
        limit,
        onSnapshot,
        onSnapshotsInSync,
        or,
        orderBy,
        query,
        runTransaction,
        serverTimestamp,
        where
    } = await import('firebase/firestore');
    const db = getFirestore(app);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({prompt: 'select_account'});

    const people = (uid) => collection(db, 'users', uid, 'people');
    const bindings = (uid) => collection(db, 'users', uid, 'sharedPeople');
    const recentPeople = (uid) => collection(db, 'users', uid, 'recentPeople');
    const contactNames = (uid) => collection(db, 'users', uid, 'contactNames');
    const shares = collection(db, 'sharedDebts');
    const invitation = (id) => doc(db, 'shareInvitations', id);

    function watch(user, callback, onError) {
        const {uid, email, emailVerified} = user;
        const members = where('members', 'array-contains', uid);
        const sharing = emailVerified && email ? or(members, where('targetEmail', '==', googleEmail(email))) : members;
        let own;
        let shared;
        let contacts;
        let sharedUnavailable = false;
        const retiring = new Set();
        let watching = true;
        const options = {includeMetadataChanges: true};
        const notify = () => {
            if (!own || contacts === undefined || (!shared && !sharedUnavailable)) return;
            const entries = own.docs.map((item) => ({...item.data(), id: item.id, kind: 'virtual'}));
            if (shared) {
                const names = new Map(contacts?.docs.map((item) => [item.id, item.data().person]));
                for (const item of shared.docs) {
                    const entry = item.data();
                    entries.push({...entry, id: item.id, kind: 'shared', contactName: names.get(entry.ownerUid)});
                }
            }
            const fromCache =
                own.metadata.fromCache || Boolean(shared?.metadata.fromCache || contacts?.metadata.fromCache);
            callback(entries.filter(hasPerson), fromCache, sharedUnavailable);
            if (fromCache || own.metadata.hasPendingWrites || shared?.metadata.hasPendingWrites) return;
            for (const entry of entries) {
                if (hasPerson(entry) || retiring.has(entry.id)) continue;
                retiring.add(entry.id);
                updateAmount(
                    uid,
                    entry,
                    (current) => (hasPerson(current) ? undefined : 0),
                    () => watching
                )
                    .catch(() => {
                        // Leave old zero balances hidden if their cleanup cannot be committed.
                    })
                    .finally(() => retiring.delete(entry.id));
            }
        };
        const stopOwn = onSnapshot(
            people(uid),
            options,
            (snapshot) => {
                own = snapshot;
            },
            onError
        );
        const stopShared = onSnapshot(
            query(shares, sharing),
            options,
            (snapshot) => {
                shared = snapshot;
            },
            () => {
                shared = undefined;
                sharedUnavailable = true;
                notify();
            }
        );
        const stopContacts = onSnapshot(
            contactNames(uid),
            options,
            (snapshot) => {
                contacts = snapshot;
            },
            () => {
                contacts = null;
                notify();
            }
        );
        const stopSync = onSnapshotsInSync(db, notify);
        return () => {
            watching = false;
            stopSync();
            stopOwn();
            stopShared();
            stopContacts();
        };
    }

    async function removeExpiredRecentPeople(roster, cutoff) {
        const batchSize = 100;
        const expired = query(roster, where('settledAt', '<=', cutoff), limit(batchSize));
        const cutoffTime = cutoff.getTime();
        let batch;
        do {
            batch = await getDocsFromServer(expired);
            if (batch.empty) return;
            await runTransaction(db, async (transaction) => {
                // A person can be added and settled again under the same document ID.
                const current = await Promise.all(batch.docs.map(({ref}) => transaction.get(ref)));
                for (const record of current) {
                    if (record.get('settledAt')?.toMillis() <= cutoffTime) transaction.delete(record.ref);
                }
            });
        } while (batch.size === batchSize);
    }

    function watchRecent(uid, callback, onError) {
        const cutoff = new Date();
        const day = cutoff.getDate();
        cutoff.setDate(1);
        cutoff.setMonth(cutoff.getMonth() - 6);
        const lastDay = new Date(cutoff.getFullYear(), cutoff.getMonth() + 1, 0).getDate();
        cutoff.setDate(Math.min(day, lastDay));
        const roster = recentPeople(uid);
        const recent = query(roster, where('settledAt', '>', cutoff), orderBy('settledAt', 'desc'));
        let cleanupStarted = false;
        return onSnapshot(
            recent,
            {includeMetadataChanges: true},
            (snapshot) => {
                if (snapshot.metadata.fromCache) return;
                callback(snapshot.docs.map((item) => item.data()));
                if (cleanupStarted) return;
                cleanupStarted = true;
                removeExpiredRecentPeople(roster, cutoff).catch(() => {
                    cleanupStarted = false;
                });
            },
            onError
        );
    }

    async function createPerson(uid, person) {
        const name = personName(person);
        if (!name || name.length > 40) throw new Error('invalid-entry');
        const reference = doc(people(uid), await personKey(name));
        return runTransaction(db, async (transaction) => {
            const current = (await transaction.get(reference)).data();
            if (current && hasPerson(current)) throw new Error('person-exists');
            transaction.set(reference, {person: name, amount: 0, awaitingFirstRecord: true});
            return reference.id;
        });
    }

    async function renamePerson(uid, entry, name) {
        const person = personName(name);
        if (!person || person.length > 40) throw new Error('invalid-entry');
        const shared = entry.kind === 'shared';
        const reference = doc(shared ? shares : people(uid), entry.id);
        const replacement = shared ? reference : doc(people(uid), await personKey(person));
        return runTransaction(db, async (transaction) => {
            const current = (await transaction.get(reference)).data();
            if (!current || !hasPerson(current)) throw new Error('amount-changed');

            if (shared) {
                if (current.targetEmail !== entry.targetEmail) throw new Error('recipient-changed');
                renameSharedPerson(transaction, reference, current, uid, person);
            } else if (replacement.id === reference.id) {
                transaction.update(reference, {person});
            } else {
                const duplicate = (await transaction.get(replacement)).data();
                if (duplicate && hasPerson(duplicate)) throw new Error('person-exists');
                transaction.set(replacement, {...current, person});
                removeVirtualPerson(transaction, reference, current);
            }
            return replacement.id;
        });
    }

    function renameSharedPerson(transaction, reference, current, uid, person) {
        if (current.ownerUid === uid) {
            transaction.update(reference, {person});
            return {...current, person};
        }
        transaction.set(doc(contactNames(uid), current.ownerUid), {person});
        return {...current, contactName: person};
    }

    async function withBindingPair(uid, email, target, bind) {
        const [first, second] = (await Promise.all([makeKey(email), makeKey(target)])).sort();
        const pair = doc(db, 'sharingPairs', first, 'peers', second);
        for (let attempt = 0; ; attempt++) {
            // The web SDK cannot query inside a transaction. Recheck the pair revision after querying.
            const revision = (await getDocFromServer(pair)).data()?.revision;
            const incoming = await getDocsFromServer(
                query(shares, where('targetEmail', '==', email), where('ownerEmail', '==', target))
            );
            const match = incoming.docs.find((item) => {
                const entry = item.data();
                return entry.ownerUid !== uid && hasPerson(entry);
            })?.ref;
            try {
                return await runTransaction(db, async (transaction) => {
                    const currentRevision = (await transaction.get(pair)).data()?.revision;
                    if (currentRevision !== revision) throw new Error('binding-changed');
                    const result = await bind(transaction, match);
                    transaction.set(pair, {revision: doc(shares).id});
                    return result;
                });
            } catch (error) {
                const retry = error.message === 'binding-changed' || (match && error.code === 'permission-denied');
                if (!retry || attempt >= 2) throw error;
            }
        }
    }

    async function bindPerson(account, {person, email, entry}) {
        const ownerUid = account.uid;
        const ownerEmail = googleEmail(account.email ?? '');
        const targetEmail = googleEmail(email);
        const ownerName = personName(account.displayName || ownerEmail).slice(0, 100);
        const name = personName(entry?.person ?? person);
        if (targetEmail === ownerEmail) throw new Error('invite-self');
        if (!ownerEmail || !targetEmail || targetEmail.length > 254 || !name || name.length > 40)
            throw new Error('invalid-entry');
        const binding = doc(bindings(ownerUid), await makeKey(targetEmail));
        const virtual = entry ? doc(people(ownerUid), entry.id) : null;

        return withBindingPair(ownerUid, ownerEmail, targetEmail, async (transaction, incoming) => {
            const mapping = (await transaction.get(binding)).data();
            const original = virtual ? (await transaction.get(virtual)).data() : undefined;
            if (virtual && (!original || !hasPerson(original))) throw new Error('amount-changed');
            if (!mapping && incoming) {
                const reverse = (await transaction.get(incoming)).data();
                if (!reverse || reverse.ownerEmail !== targetEmail || reverse.targetEmail !== ownerEmail)
                    throw new Error('binding-changed');
                if (hasPerson(reverse)) {
                    if (!original) {
                        const renamed = renameSharedPerson(transaction, incoming, reverse, ownerUid, name);
                        return {...renamed, id: incoming.id, kind: 'shared', renamed: true};
                    }
                    return mergeIncomingShare(transaction, incoming, reverse, ownerUid, virtual, original);
                }
            }

            const reference = mapping ? doc(shares, mapping.shareId) : doc(shares);
            const current = mapping ? (await transaction.get(reference)).data() : undefined;
            if (mapping && (!current || current.targetEmail !== targetEmail)) throw new Error('share-missing');
            if (current && hasPerson(current) && !original) {
                const renamed = renameSharedPerson(transaction, reference, current, ownerUid, name);
                return {...renamed, id: reference.id, kind: 'shared', renamed: true};
            }
            const currentAmount = current?.amount ?? 0;
            const originalAmount = original?.amount ?? 0;
            const amount = sumAmounts([currentAmount, originalAmount]);
            if (!validAmount(amount)) throw new Error('amount-limit');
            const awaitingFirstRecord = currentAmount === 0 && originalAmount === 0;
            const identity = {ownerUid, ownerName, ownerEmail, targetEmail};
            const record = {
                ...(current ?? {...identity, person: original?.person ?? name, members: [ownerUid]}),
                amount
            };
            if (awaitingFirstRecord) record.awaitingFirstRecord = true;
            else delete record.awaitingFirstRecord;

            if (!current) {
                transaction.set(invitation(reference.id), {...identity, acceptedBy: ''});
                transaction.set(reference, record);
                transaction.set(binding, {shareId: reference.id});
            } else if (awaitingFirstRecord) {
                if (!current.awaitingFirstRecord) transaction.update(reference, {awaitingFirstRecord: true});
            } else {
                saveAmount(transaction, reference, current, amount, binding);
            }
            if (virtual) removeVirtualPerson(transaction, virtual, original);
            if (!hasPerson(record)) return null;
            transaction.delete(doc(recentPeople(ownerUid), binding.id));
            return {...record, id: reference.id, kind: 'shared'};
        });
    }

    async function mergeIncomingShare(transaction, reference, current, uid, virtual, original) {
        const alias = doc(contactNames(uid), current.ownerUid);
        const contactName = (await transaction.get(alias)).data()?.person;
        const binding = doc(bindings(current.ownerUid), await makeKey(current.targetEmail));
        // The existing owner and the person binding the virtual record see opposite signs.
        const amount = sumAmounts([current.amount, -original.amount]);
        const stillNew = current.awaitingFirstRecord && amount === 0;
        if (!stillNew) saveAmount(transaction, reference, current, amount, binding);
        removeVirtualPerson(transaction, virtual, original);
        if (amount === 0 && !stillNew) return null;
        if (!contactName) transaction.set(alias, {person: original.person});
        const result = {
            ...current,
            amount,
            contactName: contactName ?? original.person,
            id: reference.id,
            kind: 'shared'
        };
        if (!stillNew) delete result.awaitingFirstRecord;
        return result;
    }

    function removeVirtualPerson(transaction, reference, entry) {
        // Release the pending record for zero-balance cleanup after moving or binding it.
        if (entry.awaitingFirstRecord) transaction.update(reference, {awaitingFirstRecord: deleteField()});
        else transaction.delete(reference);
    }

    function removeShare(transaction, reference, binding) {
        transaction.delete(reference);
        transaction.delete(invitation(reference.id));
        transaction.delete(binding);
    }

    function settleShare(transaction, reference, entry, binding) {
        transaction.set(doc(recentPeople(entry.ownerUid), binding.id), {
            shareId: reference.id,
            person: entry.person,
            targetEmail: entry.targetEmail,
            settledAt: serverTimestamp()
        });
        removeShare(transaction, reference, binding);
    }

    function saveAmount(transaction, reference, current, amount, binding) {
        if (!validAmount(amount)) throw new Error('amount-limit');
        if (amount !== 0) transaction.update(reference, {amount, awaitingFirstRecord: deleteField()});
        else if (binding) settleShare(transaction, reference, current, binding);
        else transaction.delete(reference);
    }

    async function updateAmount(uid, entry, nextAmount, active = () => true) {
        const shared = entry.kind === 'shared';
        const reference = doc(shared ? shares : people(uid), entry.id);
        const binding = shared ? doc(bindings(entry.ownerUid), await makeKey(entry.targetEmail)) : null;
        return runTransaction(db, async (transaction) => {
            if (!active()) return;
            const current = (await transaction.get(reference)).data();
            if (!active()) return;
            if (!current) throw new Error('amount-changed');
            if (shared && current.targetEmail !== entry.targetEmail) throw new Error('recipient-changed');
            const amount = nextAmount(current);
            if (amount === undefined) return;
            saveAmount(transaction, reference, current, amount, binding);
            return amount;
        });
    }

    function adjustAmount(uid, entry, increment) {
        if (!validAmount(increment, {allowZero: false})) throw new Error('invalid-entry');
        return updateAmount(uid, entry, (current) =>
            sumAmounts([current.amount, relativeAmount(entry, uid, increment)])
        );
    }

    async function changeRecipient(uid, entry, email) {
        const targetEmail = googleEmail(email);
        if (!targetEmail || targetEmail.length > 254) throw new Error('invalid-entry');
        if (targetEmail === entry.ownerEmail) throw new Error('invite-self');
        if (targetEmail === entry.targetEmail) throw new Error('same-recipient');
        const previousBinding = doc(bindings(uid), await makeKey(entry.targetEmail));
        const nextBinding = doc(bindings(uid), await makeKey(targetEmail));
        const reference = doc(shares, entry.id);
        return runTransaction(db, async (transaction) => {
            const current = (await transaction.get(reference)).data();
            if (!current || current.ownerUid !== uid) throw new Error('share-missing');
            if (current.targetEmail !== entry.targetEmail) throw new Error('recipient-changed');
            if ((await transaction.get(nextBinding)).exists()) throw new Error('person-exists');
            const membership = {targetEmail, members: [uid]};
            transaction.update(reference, membership);
            transaction.update(invitation(entry.id), {targetEmail, acceptedBy: ''});
            transaction.delete(previousBinding);
            transaction.set(nextBinding, {shareId: entry.id});
            return {...current, ...membership, id: entry.id, kind: 'shared'};
        });
    }

    async function unlink(uid, entry) {
        const reference = doc(shares, entry.id);
        const binding = doc(bindings(uid), await makeKey(entry.targetEmail));
        return runTransaction(db, async (transaction) => {
            const current = (await transaction.get(reference)).data();
            if (!current || current.ownerUid !== uid) throw new Error('share-missing');
            if (current.targetEmail !== entry.targetEmail) throw new Error('recipient-changed');
            const virtual = doc(people(uid), await personKey(current.person));
            const privateEntry = (await transaction.get(virtual)).data();
            const amount = sumAmounts([privateEntry?.amount ?? 0, current.amount]);
            if (!validAmount(amount)) throw new Error('amount-limit');
            const settled = amount === 0 && !current.awaitingFirstRecord;
            if (settled) {
                if (privateEntry && !privateEntry.awaitingFirstRecord) transaction.delete(virtual);
                settleShare(transaction, reference, current, binding);
            } else {
                const privatePerson = {person: privateEntry?.person ?? current.person, amount};
                if (amount === 0) privatePerson.awaitingFirstRecord = true;
                transaction.set(virtual, privatePerson);
                removeShare(transaction, reference, binding);
            }
            return settled;
        });
    }

    return {
        onAccount: (callback) => onAuthStateChanged(auth, callback),
        signIn: () => signInWithPopup(auth, provider, browserPopupRedirectResolver),
        signOut: () => signOut(auth),
        updateNickname: (user, displayName) => updateProfile(user, {displayName}),
        watch,
        watchRecent,
        createPerson,
        renamePerson,
        bindPerson,
        adjustAmount,
        changeRecipient,
        unlink
    };
}
