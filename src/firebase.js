import {initializeApp} from 'firebase/app';
import {getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut} from 'firebase/auth';
import {personKey, validAmount} from './ledger.js';

export async function connectFirebase(config) {
    const {collection, doc, getFirestore, onSnapshot, runTransaction} = await import('firebase/firestore');
    const app = initializeApp(config);
    const auth = getAuth(app);
    const db = getFirestore(app);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({prompt: 'select_account'});
    auth.languageCode = 'zh-TW';

    const people = (uid) => collection(db, 'users', uid, 'people');

    return {
        onAccount: (callback) => onAuthStateChanged(auth, callback),
        signIn: () => signInWithPopup(auth, provider),
        signOut: () => signOut(auth),
        watch: (uid, callback, onError) =>
            onSnapshot(
                people(uid),
                (snapshot) => callback(snapshot.docs.map((item) => ({...item.data(), id: item.id}))),
                onError
            ),
        async addAmount(uid, person, increment) {
            const reference = doc(people(uid), await personKey(person));
            return runTransaction(db, async (transaction) => {
                const snapshot = await transaction.get(reference);
                const current = snapshot.data();
                const amount = (current?.amount ?? 0) + increment;
                if (!validAmount(amount)) throw new Error('amount-limit');
                transaction.set(reference, {person: current?.person ?? person, amount});
            });
        },
        correctAmount(uid, entry, amount) {
            const reference = doc(people(uid), entry.id);
            return runTransaction(db, async (transaction) => {
                const snapshot = await transaction.get(reference);
                if (!snapshot.exists() || snapshot.data().amount !== entry.amount) throw new Error('amount-changed');
                if (amount === 0) transaction.delete(reference);
                else transaction.update(reference, {amount});
            });
        }
    };
}
