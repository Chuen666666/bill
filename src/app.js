import {createIcons, Download, LogIn, PenLine, Plus, Users, Wallet, X} from 'lucide';
import {number, personName, samples, sortPeople, validAmount} from './ledger.js';
import {setupPwa} from './pwa.js';
import {setupSharing} from './sharing.js';
import './styles.css';

const config = {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    appId: import.meta.env.VITE_FIREBASE_APP_ID
};
const configured = Object.values(config).every((value) => value?.trim());
const byId = (id) => document.getElementById(id);
const addForm = byId('add-form');
const targetEmail = byId('target-email');
const editForm = byId('edit-form');
const editDialog = byId('edit');
const signInDialog = byId('sign-in');
const accountButton = byId('account-button');
const googleButton = byId('google-button');
const personList = byId('person-list');
const icons = () => createIcons({icons: {Download, LogIn, PenLine, Plus, Users, Wallet, X}});

let firebase;
let account;
let unsubscribe;
let people = samples;
let phase = configured ? 'connecting' : 'sample';
let notice = '';
let snapshotFromCache = false;
let sharedUnavailable = false;
let editing;
let toastTimer;

const connected = () => navigator.onLine && !snapshotFromCache && phase === 'ready';
const isIncoming = (entry) => entry.kind === 'shared' && entry.ownerUid !== account?.uid;
const labelFor = (entry) => (isIncoming(entry) ? entry.ownerName : entry.person);
const sharing = setupSharing({
    account: () => account,
    service: () => firebase,
    canManage: () => connected() && !sharedUnavailable,
    askToSignIn: () => openSignIn('請使用受邀的 Google 帳號登入。'),
    setError,
    toast,
    writeMessage
});

function setError(container, message = '') {
    const error = container.querySelector('.form-error');
    error.textContent = message;
    error.hidden = !message;
}

function toast(message) {
    const element = byId('toast');
    window.clearTimeout(toastTimer);
    element.textContent = message;
    element.hidden = false;
    toastTimer = window.setTimeout(() => (element.hidden = true), 4500);
}

function rowFor(entry, index) {
    const row = document.createElement('li');
    row.className = 'person-row';
    row.innerHTML =
        '<span class="person-identity"><span class="avatar" aria-hidden="true"></span><span class="person-info"><span class="person-name"></span><span class="entry-kind-label"></span></span></span><span class="row-amount"><span>NT$</span> <strong></strong></span>';
    const name = labelFor(entry);
    const avatar = row.querySelector('.avatar');
    avatar.textContent = Array.from(name)[0];
    avatar.dataset.color = String(index % 4);
    row.querySelector('.person-name').textContent = name;
    const typeLabel = row.querySelector('.entry-kind-label');
    const shared = entry.kind === 'shared';
    typeLabel.classList.toggle('shared-label', shared);
    typeLabel.textContent = shared ? (entry.members.length > 1 ? '共享' : '待接受邀請') : '虛擬人物';
    row.querySelector('strong').textContent = number.format(entry.amount);
    if (account) {
        const button = document.createElement('button');
        button.className = 'icon-button edit-button';
        button.type = 'button';
        button.disabled = !navigator.onLine || snapshotFromCache;
        button.setAttribute('aria-label', '修正 ' + name + ' 的金額');
        button.innerHTML = '<i data-lucide="pen-line"></i>';
        button.addEventListener('click', () => openEditor(entry));
        row.append(button);
    }
    return row;
}

function statusMessage() {
    if (!navigator.onLine) {
        if (!account) return '目前離線。恢復連線後即可使用 Google 登入。';
        if (phase === 'ready') return '目前離線，顯示本次已載入的帳本。恢復連線後即可儲存。';
        return '目前離線。恢復連線後即可載入你的帳本。';
    }
    if (snapshotFromCache) return '正在重新連線，暫時顯示本次已載入的帳本。';
    if (sharedUnavailable) return '共享帳本目前無法載入，總額暫時只包含虛擬人物。';
    return notice;
}

function render() {
    const sorted = sortPeople(people.filter((entry) => !isIncoming(entry)));
    const incoming = sortPeople(people.filter(isIncoming));
    const total = sorted.reduce((sum, entry) => sum + entry.amount, 0);
    const waiting = ['loading', 'connecting', 'error'].includes(phase);
    byId('total').textContent = waiting ? '—' : number.format(total);
    byId('people-count').textContent = waiting
        ? '欠款對象'
        : sorted.filter((entry) => entry.amount > 0).length + ' 位欠款對象';
    byId('list-count').textContent = waiting ? '' : '共 ' + sorted.length + ' 位';
    byId('sample-badge').hidden = phase !== 'sample';
    byId('list-header').hidden = !sorted.length || waiting;
    byId('empty').hidden = Boolean(sorted.length) || waiting;
    const message = statusMessage();
    byId('data-notice').textContent = message;
    byId('data-notice').hidden = !message;
    byId('account-name').textContent = account?.displayName || account?.email || '';
    byId('account-name').hidden = !account;
    byId('account-label').textContent = account ? '登出' : '使用 Google 登入';
    personList.classList.toggle('editable', Boolean(account));
    byId('list-header').classList.toggle('editable', Boolean(account));
    personList.replaceChildren(...(waiting ? [] : sorted.map(rowFor)));
    byId('incoming-card').hidden = waiting || !incoming.length;
    byId('incoming-list').replaceChildren(...(waiting ? [] : incoming.map(rowFor)));
    const owned = account && !waiting ? sorted : [];
    byId('people').replaceChildren(...owned.map((entry) => new Option(entry.person)));
    byId('shared-emails').replaceChildren(
        ...owned.filter((entry) => entry.kind === 'shared').map((entry) => new Option(entry.targetEmail))
    );
    icons();
}

function openSignIn(description = '使用 Google 登入後即可儲存自己的欠款。') {
    setError(signInDialog);
    if (!signInDialog.open) signInDialog.showModal();
    if (!navigator.onLine) {
        googleButton.hidden = true;
        byId('sign-in-description').textContent = '恢復連線後即可使用 Google 登入。';
    } else if (firebase) {
        googleButton.hidden = false;
        byId('sign-in-description').textContent = description;
    } else {
        googleButton.hidden = true;
        byId('sign-in-description').textContent = configured
            ? 'Google 登入目前無法連線，請重新載入後再試。'
            : '此環境尚未設定 Firebase，現在可查看範例資料。';
    }
}

function openEditor(entry) {
    editing = entry;
    byId('edit-person').textContent = labelFor(entry);
    byId('new-amount').value = entry.amount;
    const shared = entry.kind === 'shared';
    byId('edit-hint').textContent = shared
        ? '金額設為 0 代表結清，兩邊仍可查看並更新。'
        : '金額設為 0 時，這位對象會從帳本移除。';
    byId('edit-sharing').hidden = isIncoming(entry) || sharedUnavailable;
    byId('edit-sharing').textContent = shared ? '共享設定' : '綁定 Google 帳號';
    setError(editForm);
    editDialog.showModal();
    byId('new-amount').select();
}

function accountChanged(user) {
    unsubscribe?.();
    if (account && user?.uid !== account.uid) {
        editDialog.close();
        sharing.close();
        addForm.reset();
        syncEntryKind();
        setError(addForm);
        byId('toast').hidden = true;
    }
    account = user;
    snapshotFromCache = false;
    sharedUnavailable = false;
    if (!user) {
        people = samples;
        phase = 'sample';
        notice = '';
        render();
        sharing.syncInvite();
        return;
    }
    signInDialog.close();
    people = [];
    phase = 'loading';
    notice = '正在載入你的帳本…';
    render();
    unsubscribe = firebase.watch(
        user.uid,
        (entries, fromCache, unavailable) => {
            if (account?.uid !== user.uid || (fromCache && phase !== 'ready')) return;
            people = entries;
            snapshotFromCache = fromCache;
            sharedUnavailable = Boolean(unavailable);
            phase = 'ready';
            notice = '';
            render();
        },
        () => {
            if (account?.uid !== user.uid) return;
            snapshotFromCache = false;
            phase = 'error';
            notice = '目前無法讀取帳本，請確認連線或重新載入。';
            render();
        }
    );
    sharing.syncInvite();
}

function loginMessage(error) {
    if (error.code === 'auth/unauthorized-domain') return '此網域尚未加入 Firebase 的授權網域。';
    if (error.code === 'auth/popup-blocked') return '瀏覽器封鎖了登入視窗。允許彈出式視窗後再試一次。';
    return 'Google 登入未成功，請稍後再試。';
}

function writeMessage(error) {
    if (error.message === 'amount-limit') return '這位對象累計的金額超過 NT$ 99,999,999。';
    if (error.message === 'amount-changed') return '金額已在別處更新，請關閉視窗後依最新金額再調整。';
    if (error.message === 'invite-self') return '請輸入對方的 Google 信箱。';
    if (error.message === 'share-missing') return '這筆共享欠款或邀請已失效。';
    if (error.code === 'permission-denied') return '目前無法存取這筆共享欠款或邀請。';
    return '儲存失敗，請確認連線後再試。';
}

function syncEntryKind() {
    const shared = addForm.elements.kind.value === 'shared';
    byId('google-fields').hidden = !shared;
    targetEmail.required = shared;
    targetEmail.disabled = !shared;
}

addForm.addEventListener('change', syncEntryKind);
syncEntryKind();

addForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    setError(addForm);
    const person = personName(byId('person').value);
    const amount = byId('amount').valueAsNumber;
    if (!person || !validAmount(amount)) {
        setError(addForm, '請輸入人名與有效的整數金額。');
        return;
    }
    if (!account) {
        openSignIn();
        return;
    }
    if (!navigator.onLine || snapshotFromCache) {
        setError(addForm, '恢復連線後即可儲存欠款。');
        return;
    }
    if (phase !== 'ready') {
        setError(addForm, '帳本載入後即可加入欠款。');
        return;
    }
    const wantsSharing = addForm.elements.kind.value === 'shared';
    if (wantsSharing && sharedUnavailable) {
        setError(addForm, '共享功能目前無法使用。');
        return;
    }
    const button = event.submitter;
    if (button.disabled) return;
    button.disabled = true;
    const uid = account.uid;
    try {
        const shared = wantsSharing
            ? await firebase.shareAmount(account, {person, amount, email: targetEmail.value})
            : await firebase.addAmount(uid, person, amount);
        if (account?.uid !== uid) return;
        addForm.reset();
        syncEntryKind();
        byId('person').focus();
        toast('已加入 ' + person + ' 的欠款。');
        if (wantsSharing && shared.members.length === 1) sharing.show(shared);
    } catch (error) {
        if (account?.uid === uid) setError(addForm, writeMessage(error));
    } finally {
        button.disabled = false;
    }
});

byId('edit-sharing').addEventListener('click', () => {
    if (!account || !editing || isIncoming(editing)) return;
    editDialog.close();
    sharing.show(editing);
});

editForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    setError(editForm);
    const amount = byId('new-amount').valueAsNumber;
    if (!account || !editing || !validAmount(amount, 0)) return;
    if (!navigator.onLine || snapshotFromCache) {
        setError(editForm, '恢復連線後即可儲存欠款。');
        return;
    }
    const button = event.submitter;
    if (button.disabled) return;
    button.disabled = true;
    const uid = account.uid;
    try {
        await firebase.correctAmount(uid, editing, amount);
        if (account?.uid !== uid) return;
        editDialog.close();
        toast('已更新欠款金額。');
    } catch (error) {
        if (account?.uid === uid) setError(editForm, writeMessage(error));
    } finally {
        button.disabled = false;
    }
});

accountButton.addEventListener('click', async () => {
    if (!account) {
        openSignIn();
        return;
    }
    accountButton.disabled = true;
    try {
        await firebase.signOut();
    } catch {
        toast('登出失敗，請稍後再試。');
    } finally {
        accountButton.disabled = false;
    }
});

googleButton.addEventListener('click', async () => {
    googleButton.disabled = true;
    setError(signInDialog);
    try {
        await firebase.signIn();
    } catch (error) {
        if (error.code !== 'auth/popup-closed-by-user') setError(signInDialog, loginMessage(error));
    } finally {
        googleButton.disabled = false;
    }
});

document.querySelectorAll('[data-close]').forEach((button) => {
    button.addEventListener('click', () => button.closest('dialog').close());
});

function connectionChanged() {
    render();
    if (signInDialog.open) openSignIn();
}

window.addEventListener('online', connectionChanged);
window.addEventListener('offline', connectionChanged);
setupPwa();
render();
if (configured) {
    import('./firebase.js')
        .then(async ({connectFirebase}) => {
            firebase = await connectFirebase(config);
            firebase.onAccount(accountChanged);
            if (signInDialog.open) openSignIn();
        })
        .catch(() => {
            phase = 'sample';
            notice = '目前無法初始化 Google 登入。';
            render();
            sharing.syncInvite();
        });
} else sharing.syncInvite();
