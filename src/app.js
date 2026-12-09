import {createIcons, LogIn, LogOut, Moon, PenLine, Plus, Sun, UserRound, X} from 'lucide';
import {setupAmountKeypads} from './amount-keypad.js';
import {
    calculateAmount,
    googleEmail,
    isSharedByOther,
    number,
    personName,
    relativeAmount,
    signedNumber,
    sortPeople,
    sumAmounts,
    validAmount
} from './ledger.js';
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
const entryRenameButton = byId('entry-rename');
const entrySharingButton = byId('entry-sharing');
const personStrip = byId('person-strip');
const personScroll = byId('person-scroll');
const personChoices = byId('person-choices');
const mobilePicker = window.matchMedia('(max-width: 720px), (pointer: coarse)');
const personForm = byId('person-form');
const personDialog = byId('person-dialog');
const targetEmail = byId('target-email');
const recentSection = byId('recent-people');
const recentList = byId('recent-people-list');
const editForm = byId('edit-form');
const editDialog = byId('edit');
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
const nicknameButton = byId('nickname-button');
const nicknameDialog = byId('nickname-dialog');
const nicknameForm = byId('nickname-form');
const nicknameInput = byId('nickname');
const signOutButton = byId('sign-out-button');
const googleButton = byId('google-button');
const personList = byId('person-list');
const icons = () =>
    createIcons({
        icons: {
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
let editing;
let renaming;
let selectedPersonId = '';
let rosterKey = '';
let toastTimer;

const connected = () => navigator.onLine && !snapshotFromCache && phase === 'ready';
const canManageSharing = () => connected() && !sharedUnavailable;
const amountForViewer = (entry) => relativeAmount(entry, account?.uid);
const selectedPerson = () => people.find(({id}) => id === selectedPersonId);
const labelFor = (entry) =>
    isSharedByOther(entry, account?.uid) ? (entry.contactName ?? entry.ownerName) : entry.person;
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
        '<span class="person-identity"><span class="avatar" aria-hidden="true"></span><span class="person-info"><span class="person-name"></span><span class="entry-kind-label"></span></span></span><span class="row-amount"><span>NT$</span> <strong></strong></span>';
    const name = labelFor(entry);
    labelAvatar(row.querySelector('.avatar'), name, index);
    row.querySelector('.person-name').textContent = name;
    const typeLabel = row.querySelector('.entry-kind-label');
    const shared = entry.kind === 'shared';
    typeLabel.classList.toggle('shared-label', shared);
    typeLabel.textContent = shared ? '共享' : '虛擬人物';
    const amount = amountForViewer(entry);
    row.dataset.valueSign = String(Math.sign(amount));
    row.querySelector('strong').textContent = signedNumber.format(amount);
    if (account) {
        const button = document.createElement('button');
        button.className = 'icon-button edit-button';
        button.type = 'button';
        button.disabled = !navigator.onLine || snapshotFromCache;
        button.setAttribute('aria-label', '編輯 ' + name);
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

function renderPersonScroll() {
    const distance = personStrip.scrollWidth - personStrip.clientWidth;
    const atEnd = distance - personStrip.scrollLeft <= 1;
    personScroll.hidden = !mobilePicker.matches || !personStrip.clientWidth || distance <= 1;
    personScroll.dataset.atEnd = String(atEnd);
    byId('person-scroll-label').textContent = atEnd ? '回到最前面' : '向右滑看更多人物';
}

function renderPersonSelection() {
    const entry = phase === 'ready' ? selectedPerson() : undefined;
    addForm.hidden = !entry;
    const prompt = byId('person-prompt');
    prompt.hidden = Boolean(entry) || phase !== 'ready';
    prompt.textContent = people.length ? '點選上方的人物即可查看金額或新增記錄。' : '請先新增人物。';
    byId('selected-person-name').textContent = entry ? labelFor(entry) : '所選人物';
    const meta = byId('selected-person-meta');
    const email = entry ? otherEmailFor(entry) : '';
    meta.textContent = email ?? '';
    meta.hidden = !email;
    byId('selected-balance').textContent = entry ? 'NT$ ' + signedNumber.format(amountForViewer(entry)) : '';
    entryRenameButton.disabled = !connected();
    entrySharingButton.hidden = !entry || isSharedByOther(entry, account?.uid);
    entrySharingButton.disabled = !canManageSharing();
    entrySharingButton.textContent = entry?.kind === 'shared' ? '更換 Google 帳號' : '綁定 Google 帳號';
    for (const button of personChoices.children) {
        button.setAttribute('aria-pressed', String(button.dataset.personId === entry?.id));
    }
}

function renderPersonPicker(sorted) {
    const entries = phase === 'ready' ? sorted : [];
    const roster = entries.map((entry) => ({id: entry.id, name: labelFor(entry), email: otherEmailFor(entry)}));
    const key = JSON.stringify(roster);
    if (key !== rosterKey) {
        rosterKey = key;
        personChoices.replaceChildren(
            ...roster.map(({id, name, email}, index) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'person-choice';
                button.dataset.personId = id;
                button.setAttribute('aria-controls', 'add-form');
                if (email) button.setAttribute('aria-label', name + '（' + email + '）');
                const avatar = document.createElement('span');
                avatar.className = 'avatar';
                avatar.setAttribute('aria-hidden', 'true');
                labelAvatar(avatar, name, index);
                const label = document.createElement('span');
                label.className = 'person-choice-name';
                label.textContent = name;
                button.append(avatar, label);
                return button;
            })
        );
    }
    renderPersonSelection();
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
                personForm.elements.amount.focus();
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

function render() {
    authView.hidden = Boolean(account);
    appView.hidden = !account;
    ledgerMain.hidden = !account;
    renderAuth();
    const sorted = sortPeople(people, labelFor);
    const waiting = !account || phase !== 'ready';
    const net = waiting ? 0 : sumAmounts(people.map(amountForViewer));
    byId('total').textContent = waiting ? '—' : signedNumber.format(net);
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
    renderPersonPicker(sorted);
    renderRecentPeople();
    icons();
}

function openEditor(entry) {
    editing = entry;
    byId('edit-person').textContent = labelFor(entry);
    editForm.elements.amount.value = amountForViewer(entry);
    renderAmountPreview(editForm);
    const shared = entry.kind === 'shared';
    byId('edit-sharing').hidden = isSharedByOther(entry, account.uid) || sharedUnavailable;
    byId('edit-sharing').textContent = shared ? '共享設定' : '綁定 Google 帳號';
    setError(editForm);
    editDialog.showModal();
    byId('new-amount').select();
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
        appView.hidden = true;
        accountMenu.open = false;
        nicknameDialog.close();
        nicknameForm.reset();
        setError(nicknameForm);
        editDialog.close();
        renameDialog.close();
        renameForm.reset();
        setError(renameForm);
        personDialog.close();
        personForm.reset();
        renderAmountPreview(personForm);
        syncEntryKind();
        setError(personForm);
        sharing.reset();
        editing = undefined;
        renaming = undefined;
        selectedPersonId = '';
        editForm.reset();
        renderAmountPreview(editForm);
        setError(editForm);
        byId('edit-person').textContent = '';
        addForm.reset();
        renderAmountPreview(addForm);
        setError(addForm);
        clearToast();
    }
    account = user;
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
    unsubscribe = firebase.watch(
        user,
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
}

function loginMessage(error) {
    if (error.code === 'auth/unauthorized-domain') return '此網域尚未加入 Firebase 的授權網域。';
    if (error.code === 'auth/popup-blocked') return '瀏覽器封鎖了登入視窗。允許彈出式視窗後再試一次。';
    return 'Google 登入未成功，請稍後再試。';
}

function writeMessage(error) {
    if (error.message === 'amount-limit') return '這位對象累計金額的絕對值超過 NT$ 99,999,999。';
    if (error.message === 'amount-changed') return '金額已在別處更新，請關閉視窗後依最新金額再調整。';
    if (error.message === 'invite-self') return '請輸入對方的 Google 信箱。';
    if (error.message === 'person-exists') return '這位人物已存在，請直接從新增記錄的清單選擇。';
    if (error.message === 'same-recipient') return '請輸入不同的 Google 信箱。';
    if (error.message === 'recipient-changed') return '共享帳號已更新，請重新開啟共享設定。';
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

function renderAmountPreview(form) {
    const output = form.elements.result;
    const amount = calculateAmount(form.elements.amount.value);
    const isCorrection = form === editForm;
    const preview = isCorrection ? '＝ NT$ ' + number.format(amount) : 'NT$ ' + signedNumber.format(amount);
    output.value = validAmount(amount, {allowZero: isCorrection}) ? preview : '';
    output.hidden = !output.value;
}

addForm.elements.amount.addEventListener('input', () => renderAmountPreview(addForm));
editForm.elements.amount.addEventListener('input', () => renderAmountPreview(editForm));
personForm.elements.amount.addEventListener('input', () => renderAmountPreview(personForm));
personForm.addEventListener('change', syncEntryKind);
function selectPerson(id) {
    if (id !== selectedPersonId) {
        selectedPersonId = id;
        addForm.elements.amount.value = '';
        renderAmountPreview(addForm);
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

personChoices.addEventListener('click', (event) => {
    const id = event.target.closest('[data-person-id]')?.dataset.personId;
    if (id) selectPerson(id);
});
personStrip.addEventListener('scroll', renderPersonScroll, {passive: true});
mobilePicker.addEventListener('change', renderPersonScroll);
const personStripObserver = new ResizeObserver(renderPersonScroll);
personStripObserver.observe(personStrip);
personStripObserver.observe(personChoices);
personScroll.addEventListener('click', () => {
    const atEnd = personScroll.dataset.atEnd === 'true';
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    personStrip.scrollTo({
        left: atEnd ? 0 : personStrip.scrollLeft + personStrip.clientWidth * 0.8,
        behavior: reducedMotion ? 'instant' : 'smooth'
    });
});
entrySharingButton.addEventListener('click', () => {
    const entry = selectedPerson();
    if (!entry || !canManageSharing() || isSharedByOther(entry, account?.uid)) return;
    sharing.show(entry, {changeRecipient: entry.kind === 'shared'});
});
entryRenameButton.addEventListener('click', () => openRename(selectedPerson()));
syncEntryKind();

byId('new-person-button').addEventListener('click', () => {
    if (!account) return;
    const user = account;
    const ownEmail = googleEmail(user.email ?? '');
    stopRecentPeople();
    personForm.reset();
    renderAmountPreview(personForm);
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
    const initialAmount = calculateAmount(personForm.elements.amount.value);
    if (!validAmount(initialAmount, {allowZero: false})) {
        setError(personForm, '請輸入非 0 的金額或算式，最多兩位小數，絕對值不得超過 NT$ 99,999,999。');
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
        const shared = wantsSharing
            ? await firebase.bindPerson(user, {person, email: targetEmail.value, initialAmount})
            : null;
        const id = shared?.id ?? (await firebase.createPerson(user.uid, person, initialAmount));
        if (account?.uid !== user.uid) return;
        selectPerson(id);
        personDialog.close();
        returnToOverview();
        toast('已新增 ' + person + '。');
    } catch (error) {
        if (account?.uid === user.uid && personDialog.open) setError(personForm, writeMessage(error));
    } finally {
        button.disabled = false;
    }
});

addForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!account) return;
    setError(addForm);
    const entry = selectedPerson();
    const input = addForm.elements.amount;
    const expression = input.value;
    const amount = calculateAmount(expression);
    if (!entry) {
        setError(addForm, '請先選擇人物。');
        return;
    }
    if (!validAmount(amount, {allowZero: false})) {
        setError(addForm, '請輸入非 0 的金額或算式，最多兩位小數，絕對值不得超過 NT$ 99,999,999。');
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
    const button = event.submitter;
    if (button.disabled) return;
    button.disabled = true;
    const uid = account.uid;
    try {
        const balance = await firebase.adjustAmount(uid, entry, amount);
        if (account?.uid !== uid) return;
        if (balance === 0) {
            if (selectedPersonId === entry.id) selectPerson('');
            returnToOverview();
            toast('已結清 ' + labelFor(entry) + ' 的欠款，人物已移除。');
            return;
        }
        if (selectedPersonId === entry.id && input.value === expression) {
            input.value = '';
            renderAmountPreview(addForm);
        }
        returnToOverview();
        toast('已新增 ' + labelFor(entry) + ' 的記錄。');
    } catch (error) {
        if (account?.uid === uid) setError(addForm, writeMessage(error));
    } finally {
        button.disabled = false;
    }
});

byId('edit-sharing').addEventListener('click', () => {
    if (!account || !editing || isSharedByOther(editing, account.uid)) return;
    editDialog.close();
    sharing.show(editing);
});

byId('edit-rename').addEventListener('click', () => {
    if (!account || !editing) return;
    editDialog.close();
    openRename(editing);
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

editForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!account || !editing) return;
    setError(editForm);
    const amount = calculateAmount(editForm.elements.amount.value);
    if (!validAmount(amount)) {
        setError(editForm, '請輸入有效金額或算式，最多兩位小數，絕對值不得超過 NT$ 99,999,999。');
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
        const entry = editing;
        const balance = await firebase.correctAmount(uid, entry, amount);
        if (account?.uid !== uid) return;
        editDialog.close();
        if (balance === 0 && selectedPersonId === entry.id) selectPerson('');
        toast(balance === 0 ? '已結清 ' + labelFor(entry) + ' 的欠款，人物已移除。' : '已更新欠款金額。');
    } catch (error) {
        if (account?.uid === uid) setError(editForm, writeMessage(error));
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
    const addView = byId('add-view');
    const changed = addView.hidden === adding;
    addView.hidden = !adding;
    byId('overview-view').hidden = adding;
    if (changed && !appView.hidden) {
        window.scrollTo(0, 0);
        byId(adding ? 'add-title' : 'open-add').focus({preventScroll: true});
    }
}

function returnToOverview() {
    if (window.location.hash !== '#add') return;
    window.history.replaceState(window.history.state, '', '#overview');
    syncNavigation();
}

window.addEventListener('hashchange', syncNavigation);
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
