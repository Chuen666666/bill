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

export async function connectFirebase(config) {
    const {
        collection,
        doc,
        getDocFromServer,
        getFirestore,
        onSnapshot,
        onSnapshotsInSync,
        query,
        runTransaction,
        where
    } = await import('firebase/firestore');
    const app = initializeApp(config);
    const auth = initializeAuth(app, {
        persistence: [indexedDBLocalPersistence, browserLocalPersistence],
        popupRedirectResolver: browserPopupRedirectResolver
    });
    const db = getFirestore(app);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({prompt: 'select_account'});
    auth.languageCode = 'zh-TW';

    const people = (uid) => collection(db, 'users', uid, 'people');
    const bindings = (uid) => collection(db, 'users', uid, 'sharedPeople');
    const shares = collection(db, 'sharedDebts');
    const invitation = (id) => doc(db, 'shareInvitations', id);

    function watch(uid, callback, onError) {
        let own;
        let shared;
        let sharedUnavailable = false;
        const options = {includeMetadataChanges: true};
        const notify = () => {
            if (!own || (!shared && !sharedUnavailable)) return;
            const entries = own.docs.map((item) => ({...item.data(), id: item.id, kind: 'virtual'}));
            if (shared) entries.push(...shared.docs.map((item) => ({...item.data(), id: item.id, kind: 'shared'})));
            callback(entries, own.metadata.fromCache || Boolean(shared?.metadata.fromCache), sharedUnavailable);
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
            query(shares, where('members', 'array-contains', uid)),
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
        const stopSync = onSnapshotsInSync(db, notify);
        return () => {
            stopSync();
            stopOwn();
            stopShared();
        };
    }

    async function createPerson(uid, person) {
        const name = personName(person);
        if (!name || name.length > 40) throw new Error('invalid-entry');
        const reference = doc(people(uid), await personKey(name));
        return runTransaction(db, async (transaction) => {
            if ((await transaction.get(reference)).exists()) throw new Error('person-exists');
            transaction.set(reference, {person: name, amount: 0});
            return reference.id;
        });
    }

    async function invitePerson(account, {person, email, entry}) {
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

        return runTransaction(db, async (transaction) => {
            const mapping = (await transaction.get(binding)).data();
            const original = virtual ? (await transaction.get(virtual)).data() : undefined;
            if (virtual && !original) throw new Error('amount-changed');

            const reference = mapping ? doc(shares, mapping.shareId) : doc(shares);
            const current = mapping ? (await transaction.get(reference)).data() : undefined;
            if (mapping && (!current || current.targetEmail !== targetEmail)) throw new Error('share-missing');
            if (current && !original) throw new Error('person-exists');
            const amount = sumAmounts([current?.amount ?? 0, original?.amount ?? 0]);
            if (!validAmount(amount)) throw new Error('amount-limit');
            const identity = {ownerUid, ownerName, ownerEmail, targetEmail};
            const record = current
                ? {...current, amount}
                : {...identity, person: original?.person ?? name, members: [ownerUid], amount};

            if (current) transaction.update(reference, {amount});
            else {
                transaction.set(invitation(reference.id), {...identity, acceptedBy: ''});
                transaction.set(reference, record);
                transaction.set(binding, {shareId: reference.id});
            }
            if (virtual) transaction.delete(virtual);
            return {...record, id: reference.id, kind: 'shared'};
        });
    }

    function adjustAmount(uid, entry, increment) {
        if (!validAmount(increment, {allowZero: false})) throw new Error('invalid-entry');
        const reference = doc(entry.kind === 'shared' ? shares : people(uid), entry.id);
        return runTransaction(db, async (transaction) => {
            const snapshot = await transaction.get(reference);
            if (!snapshot.exists()) throw new Error('amount-changed');
            const amount = sumAmounts([snapshot.data().amount, relativeAmount(entry, uid, increment)]);
            if (!validAmount(amount)) throw new Error('amount-limit');
            transaction.update(reference, {amount});
        });
    }

    function correctAmount(uid, entry, amount) {
        if (!validAmount(amount)) throw new Error('invalid-entry');
        const shared = entry.kind === 'shared';
        const reference = doc(shared ? shares : people(uid), entry.id);
        return runTransaction(db, async (transaction) => {
            const snapshot = await transaction.get(reference);
            if (!snapshot.exists() || snapshot.data().amount !== entry.amount) throw new Error('amount-changed');
            transaction.update(reference, {amount: relativeAmount(entry, uid, amount)});
        });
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
        const virtual = doc(people(uid), await personKey(entry.person));
        return runTransaction(db, async (transaction) => {
            const current = (await transaction.get(reference)).data();
            if (!current || current.ownerUid !== uid) throw new Error('share-missing');
            if (current.targetEmail !== entry.targetEmail) throw new Error('recipient-changed');
            const privateEntry = (await transaction.get(virtual)).data();
            const amount = sumAmounts([privateEntry?.amount ?? 0, current.amount]);
            if (!validAmount(amount)) throw new Error('amount-limit');
            transaction.set(virtual, {person: privateEntry?.person ?? current.person, amount});
            transaction.delete(reference);
            transaction.delete(invitation(entry.id));
            transaction.delete(binding);
        });
    }

    async function getInvite(id) {
        const snapshot = await getDocFromServer(invitation(id));
        if (!snapshot.exists()) throw new Error('share-missing');
        return snapshot.data();
    }

    function acceptInvite(uid, id) {
        return runTransaction(db, async (transaction) => {
            const reference = invitation(id);
            const invite = (await transaction.get(reference)).data();
            if (!invite || invite.ownerUid === uid || (invite.acceptedBy && invite.acceptedBy !== uid)) {
                throw new Error('share-missing');
            }
            if (invite.acceptedBy === uid) return;
            transaction.update(reference, {acceptedBy: uid});
            transaction.update(doc(shares, id), {members: [invite.ownerUid, uid]});
        });
    }

    return {
        onAccount: (callback) => onAuthStateChanged(auth, callback),
        signIn: () => signInWithPopup(auth, provider),
        signOut: () => signOut(auth),
        updateNickname: (user, displayName) => updateProfile(user, {displayName}),
        watch,
        createPerson,
        invitePerson,
        adjustAmount,
        correctAmount,
        changeRecipient,
        unlink,
        getInvite,
        acceptInvite
    };
}
