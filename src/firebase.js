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
import {googleEmail, personKey, personName} from './ledger.js';

const hasPerson = (entry) => entry.amount !== 0 || entry.awaitingFirstRecord === true;

export async function connectFirebase(config) {
    const app = initializeApp(config);
    const auth = initializeAuth(app, {
        persistence: [indexedDBLocalPersistence, browserLocalPersistence]
    });
    auth.languageCode = 'zh-TW';
    const {
        collection,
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
        where
    } = await import('firebase/firestore');
    const db = getFirestore(app);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({prompt: 'select_account'});

    const people = (uid) => collection(db, 'users', uid, 'people');
    const recentPeople = (uid) => collection(db, 'users', uid, 'recentPeople');
    const contactNames = (uid) => collection(db, 'users', uid, 'contactNames');
    const shares = collection(db, 'sharedDebts');

    function watch(user, callback, onError) {
        const {uid, email, emailVerified} = user;
        const members = where('members', 'array-contains', uid);
        const sharing = emailVerified && email ? or(members, where('targetEmail', '==', googleEmail(email))) : members;
        let own;
        let shared;
        let contacts;
        let sharedUnavailable = false;
        const retiring = new Set();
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
                requestPerson(uid, 'retire-zero', {id: entry.id, kind: entry.kind})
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

    async function requestPerson(uid, operation, payload) {
        const user = auth.currentUser;
        if (!user || user.uid !== uid) throw new Error('auth-required');
        const response = await fetch('/api/people/' + operation, {
            method: 'POST',
            headers: {Authorization: 'Bearer ' + (await user.getIdToken()), 'Content-Type': 'application/json'},
            body: JSON.stringify(payload),
            cache: 'no-store',
            signal: AbortSignal.timeout(20000)
        });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data) throw new Error(data?.error ?? 'history-unavailable');
        return data;
    }

    const identity = ({id, kind, targetEmail}) => ({id, kind, targetEmail});

    async function renamePerson(uid, entry, person) {
        return (await requestPerson(uid, 'rename', {...identity(entry), person})).id;
    }

    async function bindPerson(account, {person, email, entry}) {
        return (
            await requestPerson(account.uid, 'bind', {
                person,
                email,
                virtualId: entry?.id,
                displayName: account.displayName
            })
        ).entry;
    }

    async function changeRecipient(uid, entry, email) {
        return (await requestPerson(uid, 'change-recipient', {...identity(entry), email})).entry;
    }

    async function unlink(uid, entry) {
        return (await requestPerson(uid, 'unlink', identity(entry))).settled;
    }

    return {
        onAccount: (callback) => onAuthStateChanged(auth, callback),
        signIn: () => signInWithPopup(auth, provider, browserPopupRedirectResolver),
        signOut: () => signOut(auth),
        updateNickname: (user, displayName) => updateProfile(user, {displayName}),
        syncPerson: (uid, entry) => getDocFromServer(doc(entry.kind === 'shared' ? shares : people(uid), entry.id)),
        watch,
        watchRecent,
        createPerson,
        renamePerson,
        bindPerson,
        changeRecipient,
        unlink
    };
}
