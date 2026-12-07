import {createIcons, LogIn, LogOut, Moon, PenLine, Plus, Sun, UserRound, Users, Wallet, X} from 'lucide';
import {calculateAmount, number, personName, sortPeople, validAmount} from './ledger.js';
import {setupPwa} from './pwa.js';
import {setupSharing} from './sharing.js';
import {setupTheme} from './theme.js';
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
const authView = byId('auth-view');
const appView = byId('app-view');
const accountMenu = byId('account-menu');
const accountTrigger = byId('account-trigger');
const accountPhoto = byId('account-photo');
const nicknameButton = byId('nickname-button');
const nicknameDialog = byId('nickname-dialog');
const nicknameForm = byId('nickname-form');
const nicknameInput = byId('nickname');
const signOutButton = byId('sign-out-button');
const googleButton = byId('google-button');
const personList = byId('person-list');
const icons = () => createIcons({icons: {LogIn, LogOut, Moon, PenLine, Plus, Sun, UserRound, Users, Wallet, X}});

let firebase;
let account;
let unsubscribe;
let authState = configured ? 'checking' : 'unconfigured';
let signingIn = false;
let invitationSignIn = false;
let people = [];
let phase = 'signed-out';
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
    askToSignIn: (invited) => {
        invitationSignIn = invited;
        renderAuth();
    },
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
        if (phase === 'ready') return '目前離線，顯示本次已載入的帳本。恢復連線後即可儲存。';
        return '目前離線。恢復連線後即可載入你的帳本。';
    }
    if (snapshotFromCache) return '正在重新連線，暫時顯示本次已載入的帳本。';
    if (sharedUnavailable) return '共享帳本目前無法載入，總額暫時只包含虛擬人物。';
    return notice;
}

function authMessage() {
    if (authState === 'checking') return '正在確認登入狀態…';
    if (!navigator.onLine) return '恢復連線後即可使用 Google 登入。';
    if (authState === 'unconfigured') return '此站尚未啟用 Google 登入。';
    if (authState === 'error') return 'Google 登入暫時無法使用，請重新載入後再試。';
    if (signingIn) return '正在登入…';
    return invitationSignIn ? '請使用受邀的 Google 帳號登入。' : '';
}

function renderAuth() {
    if (account) return;
    googleButton.disabled = authState !== 'ready' || signingIn || !navigator.onLine;
    const status = byId('auth-status');
    const message = authMessage();
    status.textContent = message;
    status.hidden = !message;
}

function render() {
    authView.hidden = Boolean(account);
    appView.hidden = !account;
    renderAuth();
    const sorted = sortPeople(people.filter((entry) => !isIncoming(entry)));
    const incoming = sortPeople(people.filter(isIncoming));
    const total = sorted.reduce((sum, entry) => sum + entry.amount, 0);
    const waiting = !account || phase !== 'ready';
    byId('total').textContent = waiting ? '—' : number.format(total);
    byId('people-count').textContent = waiting
        ? '欠款對象'
        : sorted.filter((entry) => entry.amount > 0).length + ' 位欠款對象';
    byId('list-count').textContent = waiting ? '' : '共 ' + sorted.length + ' 位';
    byId('list-header').hidden = !sorted.length || waiting;
    byId('empty').hidden = Boolean(sorted.length) || waiting;
    const message = statusMessage();
    byId('data-notice').textContent = message;
    byId('data-notice').hidden = !message;
    personList.classList.toggle('editable', Boolean(account));
    byId('list-header').classList.toggle('editable', Boolean(account));
    personList.replaceChildren(...(waiting ? [] : sorted.map(rowFor)));
    byId('incoming-card').hidden = waiting || !incoming.length;
    byId('incoming-list').replaceChildren(...(waiting ? [] : incoming.map(rowFor)));
    const owned = waiting ? [] : sorted;
    byId('people').replaceChildren(...owned.map((entry) => new Option(entry.person)));
    byId('shared-emails').replaceChildren(
        ...owned.filter((entry) => entry.kind === 'shared').map((entry) => new Option(entry.targetEmail))
    );
    icons();
}

function openEditor(entry) {
    editing = entry;
    byId('edit-person').textContent = labelFor(entry);
    editForm.elements.amount.value = entry.amount;
    renderAmountPreview(editForm, 0);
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

function renderAccountName() {
    byId('account-name').textContent = account?.displayName || account?.email || '';
}

function accountChanged(user) {
    unsubscribe?.();
    if (account && user?.uid !== account.uid) {
        appView.hidden = true;
        accountMenu.open = false;
        nicknameDialog.close();
        nicknameForm.reset();
        setError(nicknameForm);
        editDialog.close();
        sharing.reset();
        editing = undefined;
        editForm.reset();
        renderAmountPreview(editForm, 0);
        setError(editForm);
        byId('edit-person').textContent = '';
        addForm.reset();
        renderAmountPreview(addForm);
        syncEntryKind();
        setError(addForm);
        window.clearTimeout(toastTimer);
        byId('toast').textContent = '';
        byId('toast').hidden = true;
    }
    account = user;
    renderAccountName();
    const googlePhoto = user?.providerData.find(({providerId}) => providerId === 'google.com')?.photoURL;
    accountPhoto.hidden = true;
    if (/^https:\/\/[\w-]+\.googleusercontent\.com\//u.test(googlePhoto ?? '')) accountPhoto.src = googlePhoto;
    else accountPhoto.removeAttribute('src');
    authState = 'ready';
    setError(authView);
    people = [];
    snapshotFromCache = false;
    sharedUnavailable = false;
    if (!user) {
        phase = 'signed-out';
        notice = '';
        render();
        sharing.syncInvite();
        return;
    }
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

function renderAmountPreview(form, minimum = 1) {
    const output = form.elements.result;
    const amount = calculateAmount(form.elements.amount.value);
    output.value = validAmount(amount, minimum) ? '＝ NT$ ' + number.format(amount) : '';
    output.hidden = !output.value;
}

addForm.elements.amount.addEventListener('input', () => renderAmountPreview(addForm));
editForm.elements.amount.addEventListener('input', () => renderAmountPreview(editForm, 0));
addForm.addEventListener('change', syncEntryKind);
syncEntryKind();

addForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!account) return;
    setError(addForm);
    const person = personName(byId('person').value);
    const amount = calculateAmount(addForm.elements.amount.value);
    if (!person) {
        setError(addForm, '請輸入欠款對象的名稱。');
        return;
    }
    if (!validAmount(amount)) {
        setError(addForm, '請輸入有效金額或算式，結果須為 1 到 99,999,999 的整數。');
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
        renderAmountPreview(addForm);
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
    if (!account || !editing) return;
    setError(editForm);
    const amount = calculateAmount(editForm.elements.amount.value);
    if (!validAmount(amount, 0)) {
        setError(editForm, '請輸入有效金額或算式，結果須為 0 到 99,999,999 的整數。');
        return;
    }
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

accountPhoto.addEventListener('load', () => {
    accountPhoto.hidden = !accountPhoto.naturalWidth;
});
accountPhoto.addEventListener('error', () => {
    accountPhoto.hidden = true;
});

document.addEventListener('click', (event) => {
    if (accountMenu.open && !accountMenu.contains(event.target)) accountMenu.open = false;
});
accountMenu.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !accountMenu.contains(event.relatedTarget)) accountMenu.open = false;
});
accountMenu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && accountMenu.open) {
        accountMenu.open = false;
        accountTrigger.focus();
    }
});

nicknameButton.addEventListener('click', () => {
    if (!account) return;
    accountMenu.open = false;
    accountTrigger.focus();
    nicknameInput.value = account.displayName ?? '';
    setError(nicknameForm);
    nicknameDialog.showModal();
    nicknameInput.focus();
    nicknameInput.select();
});

nicknameForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const user = account;
    const button = event.submitter;
    if (!user || button.disabled) return;
    const nickname = personName(nicknameInput.value);
    if (!nickname || nickname.length > 40) {
        setError(nicknameForm, '請輸入 1 到 40 個字元的暱稱。');
        return;
    }
    if (!navigator.onLine) {
        setError(nicknameForm, '恢復連線後即可儲存暱稱。');
        return;
    }
    setError(nicknameForm);
    button.disabled = true;
    nicknameButton.disabled = true;
    try {
        await firebase.updateNickname(user, nickname);
        if (account !== user) return;
        renderAccountName();
        nicknameDialog.close();
        toast('已更新帳本暱稱。');
    } catch {
        if (account === user && nicknameDialog.open) setError(nicknameForm, '無法儲存暱稱，請稍後再試。');
    } finally {
        button.disabled = false;
        nicknameButton.disabled = false;
    }
});

signOutButton.addEventListener('click', async () => {
    const user = account;
    if (!user) return;
    accountMenu.open = false;
    accountTrigger.focus();
    signOutButton.disabled = true;
    try {
        await firebase.signOut();
    } catch {
        if (account === user) toast('登出失敗，請稍後再試。');
    } finally {
        signOutButton.disabled = false;
    }
});

googleButton.addEventListener('click', async () => {
    if (googleButton.disabled || account || !firebase) return;
    signingIn = true;
    setError(authView);
    renderAuth();
    try {
        await firebase.signIn();
    } catch (error) {
        if (!account && error.code !== 'auth/popup-closed-by-user') setError(authView, loginMessage(error));
    } finally {
        signingIn = false;
        renderAuth();
    }
});

document.querySelectorAll('[data-close]').forEach((button) => {
    button.addEventListener('click', () => button.closest('dialog').close());
});

function syncNavigation() {
    const adding = window.location.hash === '#add';
    const addView = byId('add-view');
    const changed = addView.hidden === adding;
    addView.hidden = !adding;
    byId('overview-view').hidden = adding;
    byId(adding ? 'overview-link' : 'add-link').removeAttribute('aria-current');
    byId(adding ? 'add-link' : 'overview-link').setAttribute('aria-current', 'page');
    if (changed && !appView.hidden) window.scrollTo(0, 0);
}

window.addEventListener('hashchange', syncNavigation);
window.addEventListener('online', render);
window.addEventListener('offline', render);
syncNavigation();
setupTheme();
setupPwa();
render();
if (configured) {
    import('./firebase.js')
        .then(async ({connectFirebase}) => {
            firebase = await connectFirebase(config);
            firebase.onAccount(accountChanged);
        })
        .catch(() => {
            authState = 'error';
            render();
            sharing.syncInvite();
        });
} else sharing.syncInvite();
