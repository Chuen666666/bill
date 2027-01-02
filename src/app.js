import {Bell, Calculator, createIcons, LogIn, LogOut, Moon, PenLine, Plus, Sun, UserRound, X} from 'lucide';
import {setupAmountKeypads} from './amount-keypad.js';
import {setupHistory} from './history.js';
import {
    calculateAmount,
    googleEmail,
    isSharedByOther,
    personName,
    relativeAmount,
    sortPeople,
    sumAmounts,
    validAmount
} from './ledger.js';
import {setupPwa} from './pwa.js';
import {defaultRecordMode, recordDirection, recordModeHints, recordMoney, recordNumber} from './record-mode.js';
import {setupSharing} from './sharing.js';
import {setupShortcuts} from './shortcuts.js';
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
const personForm = byId('person-form');
const personDialog = byId('person-dialog');
const targetEmail = byId('target-email');
const recentSection = byId('recent-people');
const recentList = byId('recent-people-list');
const personSettings = byId('person-settings');
const settingsSharing = byId('settings-sharing');
const renameForm = byId('rename-person-form');
const renameDialog = byId('rename-person');
const authView = byId('auth-view');
const appView = byId('app-view');
const toastElement = byId('toast');
const toastHost = byId('toast-host');
const toastAnnouncement = byId('toast-announcement');
const ledgerMain = byId('ledger-main');
const accountMenu = byId('account-menu');
const accountTrigger = byId('account-trigger');
const accountPhoto = byId('account-photo');
const fallbackPhoto = accountPhoto.getAttribute('src');
const recordModeDialog = byId('record-mode-dialog');
const recordModeForm = byId('record-mode-form');
const directionFields = byId('record-direction');
const notificationsButton = byId('notifications-button');
const notificationsDialog = byId('notifications-dialog');
const nicknameButton = byId('nickname-button');
const nicknameDialog = byId('nickname-dialog');
const nicknameForm = byId('nickname-form');
const nicknameInput = byId('nickname');
const signOutButton = byId('sign-out-button');
const googleButton = byId('google-button');
const personList = byId('person-list');
const historyView = byId('history-view');
const icons = () =>
    createIcons({
        icons: {
            Bell,
            Calculator,
            LogIn,
            LogOut,
            Moon,
            PenLine,
            Plus,
            Sun,
            UserRound,
            X
        }
    });

let firebase;
let account;
let recordMode = defaultRecordMode;
let unsubscribe;
let unsubscribeRecent;
let authState = configured ? 'checking' : 'unconfigured';
let signingIn = false;
let people = [];
let recentPeople = [];
let recentKey = '';
let phase = 'signed-out';
let notice = '';
let snapshotFromCache = false;
let sharedUnavailable = false;
let renaming;
let managedPersonId = '';
let selectedPersonId = '';
let toastTimer;
const adjustments = new Map();

const connected = () => navigator.onLine && !snapshotFromCache && phase === 'ready';
const canManageSharing = () => connected() && !sharedUnavailable;
const amountForViewer = (entry) => relativeAmount(entry, account?.uid);
const personById = (id) => people.find((person) => person.id === id);
const selectedPerson = () => personById(selectedPersonId);
const labelFor = (entry) =>
    isSharedByOther(entry, account?.uid) ? (entry.contactName ?? entry.ownerName) : entry.person;
const recordHistory = setupHistory(
    () => account,
    () => recordMode
);
const shortcutSettings = setupShortcuts({
    currentAccount: () => account,
    setError,
    toast
});
const sharing = setupSharing({
    account: () => account,
    service: () => firebase,
    canManage: canManageSharing,
    onBind: (original, entry) => followSelection(original.id, entry?.id),
    setError,
    toast,
    writeMessage
});

function setError(container, message = '') {
    const error = container.querySelector('.form-error');
    error.textContent = message;
    error.hidden = !message;
}

function clearToast() {
    window.clearTimeout(toastTimer);
    toastElement.hidden = true;
    toastElement.classList.remove('is-leaving');
    toastElement.textContent = '';
    toastAnnouncement.textContent = '';
}

function toast(message) {
    window.clearTimeout(toastTimer);
    const host = document.querySelector('dialog[open]') ?? appView;
    if (toastHost.parentElement !== host) host.append(toastHost);
    toastElement.classList.remove('is-leaving');
    toastElement.textContent = message;
    toastAnnouncement.textContent = message;
    toastElement.hidden = false;
    toastTimer = window.setTimeout(() => {
        toastElement.classList.add('is-leaving');
        toastTimer = window.setTimeout(clearToast, 350);
    }, 4150);
}

function labelAvatar(avatar, name, index) {
    avatar.textContent = Array.from(name)[0] ?? '';
    avatar.dataset.color = String(index % 4);
}

function rowFor(entry, index) {
    const row = document.createElement('li');
    row.className = 'person-row';
    row.innerHTML =
        '<button class="person-identity" type="button" aria-haspopup="dialog"><span class="avatar" aria-hidden="true"></span><span class="person-info"><span class="person-name"></span><span class="person-details"><span class="entry-kind-label"></span><span class="person-settings-label">設定</span></span></span></button><span class="row-amount"><small class="row-direction" hidden></small><span>NT$</span> <strong></strong></span>';
    const name = labelFor(entry);
    const identity = row.querySelector('.person-identity');
    identity.setAttribute('aria-label', '「' + name + '」的人物設定');
    identity.disabled = !connected() || adjustments.has(entry.id);
    identity.addEventListener('click', () => openPersonSettings(entry));
    labelAvatar(row.querySelector('.avatar'), name, index);
    row.querySelector('.person-name').textContent = name;
    const typeLabel = row.querySelector('.entry-kind-label');
    const shared = entry.kind === 'shared';
    typeLabel.classList.toggle('shared-label', shared);
    typeLabel.textContent = shared ? '共享' : '虛擬人物';
    const amount = amountForViewer(entry);
    row.dataset.valueSign = String(Math.sign(amount));
    row.querySelector('strong').textContent = recordNumber(amount, recordMode);
    const direction = row.querySelector('.row-direction');
    direction.textContent = recordMode === 'buttons' ? recordDirection(amount) : '';
    direction.hidden = !direction.textContent;
    if (account) {
        const button = document.createElement('button');
        button.className = 'icon-button record-button';
        button.type = 'button';
        button.disabled = !connected() || adjustments.has(entry.id);
        button.setAttribute('aria-label', '新增「' + name + '」的記錄');
        button.title = '新增記錄';
        button.innerHTML = '<i data-lucide="plus" aria-hidden="true"></i>';
        button.addEventListener('click', () => {
            selectPerson(entry.id);
            window.location.hash = '#add';
            // Focus the amount field within the same tap or click.
            syncNavigation();
        });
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
    return '';
}

function renderAuth() {
    if (account) return;
    googleButton.disabled = authState !== 'ready' || signingIn || !navigator.onLine;
    const status = byId('auth-status');
    const message = authMessage();
    status.textContent = message;
    status.hidden = !message;
}

function otherEmailFor(entry) {
    return isSharedByOther(entry, account?.uid) ? entry.ownerEmail : entry.targetEmail;
}

function sharingLabel(entry) {
    return entry?.kind === 'shared' ? 'Google 帳號設定' : '綁定 Google 帳號';
}

function renderPersonSelection() {
    const entry = phase === 'ready' ? selectedPerson() : undefined;
    addForm.hidden = !entry;
    const prompt = byId('person-prompt');
    prompt.hidden = Boolean(entry) || phase !== 'ready';
    prompt.textContent = people.length ? '請回總覽點選人物旁的「＋」。' : '請回總覽新增人物。';
    byId('selected-person-name').textContent = entry ? labelFor(entry) : '所選人物';
    const meta = byId('selected-person-meta');
    const email = entry ? otherEmailFor(entry) : '';
    meta.textContent = email ?? '';
    meta.hidden = !email;
    byId('selected-balance').textContent = entry ? recordMoney(amountForViewer(entry), recordMode) : '';
}

function renderRecentPeople() {
    const activeEmails = new Set(
        people.filter((entry) => entry.ownerUid === account?.uid).map(({targetEmail}) => targetEmail)
    );
    const available = recentPeople.filter(({targetEmail}) => !activeEmails.has(targetEmail));
    const key = JSON.stringify(available.map(({person, targetEmail}) => [person, targetEmail]));
    if (key === recentKey) return;
    recentKey = key;
    recentSection.hidden = !available.length;
    recentList.replaceChildren(
        ...available.map(({person, targetEmail}) => {
            const item = document.createElement('li');
            const button = document.createElement('button');
            const email = document.createElement('small');
            button.type = 'button';
            button.className = 'recent-person';
            email.textContent = targetEmail;
            button.append(person, email);
            button.addEventListener('click', () => {
                personForm.elements.kind.value = 'shared';
                personForm.elements.person.value = person;
                personForm.elements.email.value = targetEmail;
                syncEntryKind();
                setError(personForm);
                personForm.querySelector('[type="submit"]').focus();
            });
            item.append(button);
            return item;
        })
    );
}

function stopRecentPeople() {
    unsubscribeRecent?.();
    unsubscribeRecent = undefined;
    recentPeople = [];
    renderRecentPeople();
}

function renderSaveStatus() {
    const status = byId('save-status');
    status.hidden = !adjustments.size;
    status.replaceChildren();
    for (const attempt of adjustments.values()) {
        const line = document.createElement('div');
        line.textContent = attempt.name + ' · ' + (attempt.error || '同步中…');
        if (attempt.error) {
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'button secondary';
            retry.textContent = '重試';
            retry.disabled = !connected() || attempt.expired;
            retry.addEventListener('click', () => sendAdjustment(attempt));
            const dismiss = document.createElement('button');
            dismiss.type = 'button';
            dismiss.className = 'button secondary';
            dismiss.textContent = '關閉提示';
            dismiss.addEventListener('click', () => {
                adjustments.delete(attempt.payload.id);
                render();
            });
            line.append('（' + attempt.expression + '） ', retry, ' ', dismiss);
        }
        status.append(line);
    }
}

function render() {
    authView.hidden = Boolean(account);
    appView.hidden = !account;
    ledgerMain.hidden = !account;
    renderAuth();
    const projected = people.flatMap((entry) => {
        const attempt = adjustments.get(entry.id);
        if (!attempt?.project) return [entry];
        return attempt.balance === 0 ? [] : [{...entry, amount: attempt.balance}];
    });
    const sorted = sortPeople(projected, labelFor);
    const waiting = !account || phase !== 'ready';
    const net = waiting ? 0 : sumAmounts(projected.map(amountForViewer));
    byId('total').textContent = waiting ? '—' : recordNumber(net, recordMode);
    byId('net-balance-card').dataset.valueSign = String(Math.sign(net));
    const netStatus = byId('net-balance-status');
    netStatus.textContent = net > 0 ? '應付金額較高' : net < 0 ? '對方欠我較多' : '目前無淨欠款';
    netStatus.hidden = waiting;
    byId('list-count').textContent = waiting ? '' : '共 ' + sorted.length + ' 位';
    byId('list-header').hidden = !sorted.length || waiting;
    byId('empty').hidden = Boolean(sorted.length) || waiting;
    const message = statusMessage();
    byId('data-notice').textContent = message;
    byId('data-notice').hidden = !message;
    personList.replaceChildren(...(waiting ? [] : sorted.map(rowFor)));
    renderSaveStatus();
    renderPersonSelection();
    renderRecentPeople();
    icons();
}

function openPersonSettings(entry) {
    managedPersonId = entry.id;
    byId('person-settings-name').textContent = labelFor(entry);
    settingsSharing.hidden = isSharedByOther(entry, account?.uid);
    settingsSharing.disabled = !canManageSharing();
    settingsSharing.textContent = sharingLabel(entry);
    personSettings.showModal();
}

function openRename(entry) {
    if (!entry || !account) return;
    renaming = entry;
    const input = renameForm.elements.person;
    input.value = labelFor(entry);
    setError(renameForm);
    renameDialog.showModal();
    input.select();
}

function renderAccountName() {
    byId('account-name').textContent = account?.displayName || account?.email || '';
}

function accountChanged(user) {
    unsubscribe?.();
    stopRecentPeople();
    if (account && user?.uid !== account.uid) {
        shortcutSettings.close();
        adjustments.clear();
        recordHistory.signOut(account).catch(() => {});
        recordHistory.reset();
        appView.hidden = true;
        accountMenu.open = false;
        recordModeDialog.close();
        notificationsDialog.close();
        nicknameDialog.close();
        nicknameForm.reset();
        setError(nicknameForm);
        renameDialog.close();
        renameForm.reset();
        setError(renameForm);
        personSettings.close();
        byId('person-settings-name').textContent = '';
        managedPersonId = '';
        personDialog.close();
        personForm.reset();
        syncEntryKind();
        setError(personForm);
        sharing.reset();
        renaming = undefined;
        selectedPersonId = '';
        addForm.reset();
        setError(addForm);
        clearToast();
    }
    account = user;
    recordMode = readRecordMode(user?.uid);
    syncRecordMode();
    renderAccountName();
    const googlePhoto = user?.providerData.find(({providerId}) => providerId === 'google.com')?.photoURL;
    accountPhoto.hidden = true;
    if (/^https:\/\/[\w-]+\.googleusercontent\.com\//u.test(googlePhoto ?? '')) accountPhoto.src = googlePhoto;
    else accountPhoto.src = fallbackPhoto;
    authState = 'ready';
    setError(authView);
    people = [];
    snapshotFromCache = false;
    sharedUnavailable = false;
    if (!user) {
        phase = 'signed-out';
        notice = '';
        render();
        return;
    }
    phase = 'loading';
    notice = '正在載入你的帳本…';
    render();
    recordHistory.initializeEmail();
    recordHistory.refresh();
    unsubscribe = firebase.watch(
        user,
        (entries, fromCache, unavailable) => {
            if (account?.uid !== user.uid || (fromCache && phase !== 'ready')) return;
            people = entries;
            for (const attempt of adjustments.values()) {
                const current = personById(attempt.payload.id);
                if (current?.amount !== attempt.entry.amount || current?.targetEmail !== attempt.payload.targetEmail)
                    attempt.project = false;
            }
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
}

function loginMessage(error) {
    if (error.code === 'auth/unauthorized-domain') return '此網域尚未加入 Firebase 的授權網域。';
    if (error.code === 'auth/popup-blocked') return '瀏覽器封鎖了登入視窗。允許彈出式視窗後再試一次。';
    return 'Google 登入未成功，請稍後再試。';
}

function writeMessage(error) {
    if (error.message === 'history-unavailable') return '暫時無法儲存紀錄，請稍後再試。';
    if (error.message === 'auth-required') return '登入已失效，請重新登入。';
    if (error.message === 'permission-denied') return '目前無法存取這筆共享欠款。';
    if (error.message === 'amount-limit') return '這位對象累計金額的絕對值超過 NT$ 99,999,999。';
    if (error.message === 'amount-changed') return '這筆欠款已更新或移除，請重新選擇人物。';
    if (error.message === 'invite-self') return '請輸入對方的 Google 信箱。';
    if (error.message === 'person-exists') return '這位人物已存在，請確認名稱或 Google 帳號。';
    if (error.message === 'same-recipient') return '請輸入不同的 Google 信箱。';
    if (error.message === 'recipient-changed') return '共享帳號已更新，請重新開啟共享設定。';
    if (error.message === 'binding-changed') return '共享欠款剛更新，請再試一次。';
    if (error.message === 'share-missing') return '這筆共享欠款已失效。';
    if (error.code === 'permission-denied') return '目前無法存取這筆共享欠款。';
    return '儲存失敗，請確認連線後再試。';
}

function syncEntryKind() {
    const shared = personForm.elements.kind.value === 'shared';
    byId('google-fields').hidden = !shared;
    targetEmail.required = shared;
    targetEmail.disabled = !shared;
}

const recordModeKey = (uid) => 'bill-record-mode:' + uid;

function readRecordMode(uid) {
    if (uid) {
        try {
            const saved = localStorage.getItem(recordModeKey(uid));
            if (recordModeHints.has(saved)) return saved;
        } catch {}
    }
    return defaultRecordMode;
}

function syncRecordMode() {
    directionFields.hidden = directionFields.disabled = recordMode !== 'buttons';
    byId('amount-hint').textContent = recordModeHints.get(recordMode);
    renderAmountPreview();
}

function adjustmentAmount(entered) {
    if (recordMode === 'reversed') return -entered;
    if (recordMode === 'buttons') return entered > 0 ? entered * Number(addForm.elements.direction.value) : NaN;
    return entered;
}

function renderAmountPreview() {
    const amount = adjustmentAmount(calculateAmount(addForm.elements.amount.value));
    addForm.elements.result.value = recordMoney(validAmount(amount) ? amount : 0, recordMode, true);
}

addForm.elements.amount.addEventListener('input', () => {
    setError(addForm);
    renderAmountPreview();
});
directionFields.addEventListener('change', () => {
    setError(addForm);
    renderAmountPreview();
});
personForm.addEventListener('change', syncEntryKind);
function selectPerson(id) {
    if (id !== selectedPersonId) {
        selectedPersonId = id;
        addForm.reset();
        renderAmountPreview();
        setError(addForm);
    }
    renderPersonSelection();
}

function followSelection(previousId, nextId) {
    if (selectedPersonId !== previousId) return;
    if (!nextId) selectPerson('');
    else {
        selectedPersonId = nextId;
        renderPersonSelection();
    }
}

function openSharing(entry) {
    if (!entry || !canManageSharing() || isSharedByOther(entry, account?.uid)) return;
    sharing.show(entry);
}

byId('settings-rename').addEventListener('click', () => {
    personSettings.close();
    openRename(personById(managedPersonId));
});
settingsSharing.addEventListener('click', () => {
    personSettings.close();
    openSharing(personById(managedPersonId));
});
syncEntryKind();

byId('new-person-button').addEventListener('click', () => {
    if (!account) return;
    const user = account;
    const ownEmail = googleEmail(user.email ?? '');
    stopRecentPeople();
    personForm.reset();
    syncEntryKind();
    setError(personForm);
    personDialog.showModal();
    unsubscribeRecent = firebase.watchRecent(
        user.uid,
        (entries) => {
            if (account !== user || !personDialog.open) return;
            recentPeople = entries.filter(({targetEmail}) => targetEmail !== ownEmail);
            renderRecentPeople();
        },
        stopRecentPeople
    );
});
personDialog.addEventListener('close', () => {
    if (!personDialog.open) stopRecentPeople();
});

personForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const user = account;
    const button = event.submitter;
    if (!user || button.disabled) return;
    setError(personForm);
    const person = personName(personForm.elements.person.value);
    if (!person) {
        setError(personForm, '請輸入人物名稱。');
        return;
    }
    if (!connected()) {
        setError(personForm, '帳本完成載入並恢復連線後即可新增人物。');
        return;
    }
    const wantsSharing = personForm.elements.kind.value === 'shared';
    if (wantsSharing && sharedUnavailable) {
        setError(personForm, '共享功能目前無法使用。');
        return;
    }
    button.disabled = true;
    try {
        const result = wantsSharing
            ? await firebase.bindPerson(user, {person, email: targetEmail.value})
            : {id: await firebase.createPerson(user.uid, person)};
        if (account?.uid !== user.uid) return;
        selectPerson(result.id);
        personDialog.close();
        returnToOverview();
        toast(result.renamed ? '已有相同 Google 帳號，名稱已更新為「' + person + '」。' : '已新增 ' + person + '。');
    } catch (error) {
        if (account?.uid === user.uid && personDialog.open) setError(personForm, writeMessage(error));
    } finally {
        button.disabled = false;
    }
});

async function sendAdjustment(attempt) {
    const {entry, payload, name} = attempt;
    if (attempt.sending || adjustments.get(entry.id) !== attempt) return;
    attempt.sending = true;
    attempt.error = '';
    render();
    const user = account;
    try {
        const settled = await recordHistory.adjust(user, payload);
        if (adjustments.get(entry.id) !== attempt) return;
        // The HTTP acknowledgement can arrive before Firestore's listener sees the commit.
        if (attempt.project) await firebase.syncPerson(user.uid, entry).catch(() => {});
        if (adjustments.get(entry.id) !== attempt) return;
        adjustments.delete(entry.id);
        toast(settled ? '已結清 ' + name + ' 的欠款。' : '已新增 ' + name + ' 的記錄。');
        recordHistory.refresh();
    } catch (error) {
        if (adjustments.get(entry.id) !== attempt) return;
        attempt.project = false;
        attempt.expired = error.message === 'invalid-entry';
        attempt.error = attempt.expired
            ? '這筆請求已失效，請查看紀錄後再新增。'
            : ['TypeError', 'TimeoutError', 'AbortError'].includes(error.name) ||
                error.message === 'history-unavailable'
              ? '尚未確認是否儲存，可安全重試。'
              : writeMessage(error);
        toast(name + ' · ' + attempt.error);
    } finally {
        attempt.sending = false;
        if (account?.uid === user.uid) render();
    }
}

addForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!account) return;
    setError(addForm);
    const entry = selectedPerson();
    const input = addForm.elements.amount;
    const expression = input.value;
    const entered = calculateAmount(expression);
    const amount = adjustmentAmount(entered);
    if (!entry) {
        setError(addForm, '請先選擇人物。');
        return;
    }
    if (!validAmount(entered, {allowZero: false}) || (recordMode === 'buttons' && entered < 0)) {
        setError(
            addForm,
            recordMode === 'buttons'
                ? '請輸入正數金額或算式，最多兩位小數，不得超過 NT$ 99,999,999。'
                : '請輸入非 0 的金額或算式，最多兩位小數，絕對值不得超過 NT$ 99,999,999。'
        );
        return;
    }
    if (recordMode === 'buttons' && !addForm.elements.direction.value) {
        setError(addForm, '請選擇欠款方向。');
        directionFields.querySelector('input').focus({preventScroll: true});
        return;
    }
    if (!navigator.onLine || snapshotFromCache) {
        setError(addForm, '恢復連線後即可儲存欠款。');
        return;
    }
    if (phase !== 'ready') {
        setError(addForm, '帳本載入後即可新增記錄。');
        return;
    }
    if (adjustments.has(entry.id)) return;
    const balance = sumAmounts([entry.amount, relativeAmount(entry, account.uid, amount)]);
    if (!validAmount(balance)) return setError(addForm, writeMessage(new Error('amount-limit')));
    const payload = {
        requestId: crypto.randomUUID(),
        requestedAt: Date.now(),
        id: entry.id,
        kind: entry.kind,
        targetEmail: entry.targetEmail,
        amount
    };
    const attempt = {entry, payload, balance, expression, name: labelFor(entry), project: true};
    adjustments.set(entry.id, attempt);
    selectPerson('');
    returnToOverview();
    sendAdjustment(attempt);
});

renameForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const user = account;
    const entry = renaming;
    const button = event.submitter;
    if (!user || !entry || button.disabled) return;
    const name = personName(renameForm.elements.person.value);
    if (!name || name.length > 40) return setError(renameForm, '請輸入 1 到 40 個字元的名稱。');
    if (!connected()) return setError(renameForm, '恢復連線後即可儲存人物名稱。');
    setError(renameForm);
    button.disabled = true;
    try {
        const id = await firebase.renamePerson(user.uid, entry, name);
        if (account !== user) return;
        followSelection(entry.id, id);
        if (renaming === entry) renameDialog.close();
        toast('已將人物改名為 ' + name + '。');
    } catch (error) {
        if (account === user && renaming === entry && renameDialog.open) setError(renameForm, writeMessage(error));
    } finally {
        button.disabled = false;
    }
});

accountPhoto.addEventListener('load', () => {
    accountPhoto.hidden = accountPhoto.getAttribute('src') === fallbackPhoto || !accountPhoto.naturalWidth;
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

notificationsButton.addEventListener('click', () => {
    if (!account) return;
    accountMenu.open = false;
    accountTrigger.focus();
    notificationsDialog.showModal();
    recordHistory.refreshNotifications();
});

byId('record-mode-button').addEventListener('click', () => {
    if (!account) return;
    accountMenu.open = false;
    accountTrigger.focus();
    recordModeForm.elements.mode.value = recordMode;
    setError(recordModeForm);
    recordModeDialog.showModal();
});

recordModeForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const mode = recordModeForm.elements.mode.value;
    if (!account || !recordModeHints.has(mode)) return;
    try {
        localStorage.setItem(recordModeKey(account.uid), mode);
    } catch {
        setError(recordModeForm, '這個瀏覽器目前無法儲存記帳方式。');
        return;
    }
    recordMode = mode;
    syncRecordMode();
    setError(addForm);
    render();
    recordHistory.renderAmounts();
    recordModeDialog.close();
    toast('已更新記帳方式。');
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
document.addEventListener(
    'close',
    (event) => {
        if (toastHost.parentElement === event.target) appView.append(toastHost);
    },
    true
);

function syncNavigation() {
    const adding = window.location.hash === '#add';
    const viewingHistory = window.location.hash === '#history';
    const addView = byId('add-view');
    const changed = addView.hidden === adding || historyView.hidden === viewingHistory;
    appView.classList.toggle('record-open', adding);
    addView.hidden = !adding;
    historyView.hidden = !viewingHistory;
    byId('overview-view').hidden = adding || viewingHistory;
    if (changed && !appView.hidden) {
        window.scrollTo(0, 0);
        const title = byId(viewingHistory ? 'history-title' : adding ? 'add-title' : 'overview-title');
        const focusTarget = adding && !addForm.hidden ? addForm.elements.amount : title;
        focusTarget.focus({preventScroll: true});
        if (viewingHistory) recordHistory.refresh();
    }
}

function returnToOverview() {
    if (window.location.hash !== '#add') return;
    window.history.replaceState(window.history.state, '', '#overview');
    syncNavigation();
}

window.addEventListener('hashchange', syncNavigation);
navigator.serviceWorker?.addEventListener('message', (event) => {
    if (event.data?.type === 'open-save-failures') window.location.hash = adjustments.size ? '#overview' : '#history';
});
window.addEventListener('online', render);
window.addEventListener('offline', render);
syncNavigation();
setupTheme();
setupAmountKeypads();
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
        });
}
