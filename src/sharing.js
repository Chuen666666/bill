const byId = (id) => document.getElementById(id);
const manage = byId('sharing');
const bind = byId('bind-form');
const shareStatus = byId('sharing-status');
const changeForm = byId('change-recipient-form');
const newRecipientEmail = byId('new-recipient-email');
const changeButton = byId('change-recipient-button');
const receive = byId('receive-invite');
const accept = byId('accept-invite');
const copy = byId('copy-invite');
const unlink = byId('unlink-button');
const inviteUrl = byId('invite-url');
const onlineMessage = '帳本恢復連線後即可管理共享。';

function getInviteId() {
    const id = new URLSearchParams(window.location.hash.slice(1)).get('invite');
    return /^[a-zA-Z0-9]{20}$/u.test(id ?? '') ? id : null;
}

export function setupSharing({account, service, canManage, onBind, askToSignIn, setError, toast, writeMessage}) {
    let selected;
    let receiving;
    let request = 0;
    let directChange = false;

    function show(entry, {changeRecipient = false} = {}) {
        selected = entry;
        directChange = changeRecipient;
        setError(bind);
        setError(shareStatus);
        changeForm.hidden = true;
        bind.hidden = entry.kind === 'shared';
        shareStatus.hidden = !bind.hidden;

        if (bind.hidden) {
            const pending = entry.members.length === 1;
            byId('sharing-title').textContent = pending ? 'Google 共享邀請' : '共享設定';
            byId('sharing-description').textContent = pending
                ? '把連結傳給 ' + entry.targetEmail + '。對方用這個 Google 帳號接受後，即可共同編輯。'
                : '你和 ' + entry.targetEmail + ' 都可以查看及修改這筆金額。';
            byId('sharing-url').hidden = !pending;
            copy.hidden = !pending;
            const link = new URL('/', window.location.origin);
            link.hash = 'invite=' + entry.id;
            inviteUrl.value = pending ? link.href : '';
            unlink.textContent = pending ? '取消邀請' : '解除共享';
        } else {
            bind.reset();
            byId('sharing-title').textContent = '綁定 Google 帳號';
            byId('bind-description').textContent = '將「' + entry.person + '」的欠款轉成共享，並建立邀請連結。';
        }
        if (!manage.open) manage.showModal();
        if (directChange) openChangeForm();
    }

    bind.addEventListener('submit', async (event) => {
        event.preventDefault();
        setError(bind);
        const user = account();
        if (!user || !selected || !canManage()) return setError(bind, onlineMessage);
        const original = selected;
        const button = event.submitter;
        if (button.disabled) return;
        button.disabled = true;
        try {
            const entry = await service().invitePerson(user, {entry: original, email: byId('bind-email').value});
            if (account()?.uid === user.uid) {
                onBind(original, entry);
                if (manage.open && selected === original) show(entry);
            }
        } catch (error) {
            if (account()?.uid === user.uid && manage.open && selected === original)
                setError(bind, writeMessage(error));
        } finally {
            button.disabled = false;
        }
    });

    function openChangeForm() {
        changeForm.reset();
        setError(changeForm);
        shareStatus.hidden = true;
        changeForm.hidden = false;
        byId('sharing-title').textContent = '更換 Google 帳號';
        newRecipientEmail.focus();
    }
    changeButton.addEventListener('click', openChangeForm);

    byId('cancel-recipient-change').addEventListener('click', () => {
        if (!selected) return;
        if (directChange) return manage.close();
        show(selected);
        changeButton.focus();
    });

    changeForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        setError(changeForm);
        const user = account();
        const original = selected;
        if (!user || !original || !canManage()) return setError(changeForm, onlineMessage);
        const button = event.submitter;
        if (button.disabled) return;
        button.disabled = true;
        try {
            const entry = await service().changeRecipient(user.uid, original, newRecipientEmail.value);
            if (account()?.uid === user.uid && manage.open && selected === original) {
                show(entry);
                toast('已更換 Google 帳號。請將邀請連結傳給新帳號。');
            }
        } catch (error) {
            if (account()?.uid === user.uid && manage.open && selected === original && !changeForm.hidden)
                setError(changeForm, writeMessage(error));
        } finally {
            button.disabled = false;
        }
    });

    copy.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(inviteUrl.value);
            toast('已複製邀請連結。');
        } catch {
            inviteUrl.select();
            setError(shareStatus, '已選取邀請連結，可手動複製。');
        }
    });

    unlink.addEventListener('click', async () => {
        setError(shareStatus);
        const user = account();
        if (!user || !selected || !canManage()) return setError(shareStatus, onlineMessage);
        const entry = selected;
        const message = entry.members.length === 1 ? '取消這個邀請？' : '解除與對方的共享？';
        if (!window.confirm(message + ' 未結清金額會回到你的私人帳本。')) return;
        unlink.disabled = true;
        try {
            await service().unlink(user.uid, entry);
            if (account()?.uid === user.uid) {
                if (manage.open && selected === entry) manage.close();
                toast('已結束共享，未結清金額已回到私人帳本。');
            }
        } catch (error) {
            if (account()?.uid === user.uid && manage.open && selected === entry)
                setError(shareStatus, writeMessage(error));
        } finally {
            unlink.disabled = false;
        }
    });

    async function syncInvite() {
        const id = getInviteId();
        const currentRequest = ++request;
        const user = account();
        receiving = undefined;
        accept.hidden = true;
        if (!user) {
            receive.close();
            askToSignIn(Boolean(id));
            return;
        }
        if (!id) return receive.close();
        const description = byId('receive-description');
        description.textContent = '正在確認邀請…';
        setError(receive);
        if (!receive.open) receive.showModal();
        try {
            const invite = await service().getInvite(id);
            if (currentRequest !== request || !receive.open) return;
            if (invite.ownerUid === user.uid) {
                description.textContent = '這是你建立的邀請。請將連結傳給 ' + invite.targetEmail + '。';
            } else if (invite.acceptedBy === user.uid) {
                description.textContent = '你已加入這筆共享欠款，可以在「總覽」查看。';
            } else {
                description.textContent =
                    invite.ownerName +
                    '（' +
                    invite.ownerEmail +
                    '）邀請你共同管理一筆欠款。接受後，你們都能查看和修改金額。';
                receiving = {id, uid: user.uid};
                accept.hidden = false;
            }
        } catch (error) {
            if (currentRequest !== request || !receive.open) return;
            description.textContent =
                error.code === 'unavailable'
                    ? '恢復連線後，請重新開啟邀請連結。'
                    : '此邀請已失效，或你目前登入的 Google 帳號與邀請不符。';
        }
    }

    accept.addEventListener('click', async () => {
        setError(receive);
        if (!receiving || receiving.uid !== account()?.uid || accept.disabled) return;
        if (!navigator.onLine) return setError(receive, onlineMessage);
        const {id, uid} = receiving;
        accept.disabled = true;
        try {
            await service().acceptInvite(uid, id);
            if (account()?.uid === uid && getInviteId() === id) {
                window.history.replaceState(null, '', window.location.pathname + window.location.search);
                receive.close();
                toast('已接受邀請。共享欠款會出現在「總覽」。');
            }
        } catch (error) {
            if (account()?.uid === uid && receive.open) setError(receive, writeMessage(error));
        } finally {
            accept.disabled = false;
        }
    });

    function reset() {
        request += 1;
        selected = undefined;
        receiving = undefined;
        manage.close();
        receive.close();
        bind.reset();
        changeForm.reset();
        inviteUrl.value = '';
        accept.hidden = true;
        for (const id of ['bind-description', 'sharing-description', 'receive-description']) byId(id).textContent = '';
        for (const element of [bind, shareStatus, changeForm, receive]) setError(element);
    }

    window.addEventListener('hashchange', syncInvite);
    return {show, syncInvite, reset};
}
