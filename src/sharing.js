const byId = (id) => document.getElementById(id);
const manage = byId('sharing');
const bind = byId('bind-form');
const shareStatus = byId('sharing-status');
const changeForm = byId('change-recipient-form');
const newRecipientEmail = byId('new-recipient-email');
const changeButton = byId('change-recipient-button');
const unlink = byId('unlink-button');
const onlineMessage = '帳本恢復連線後即可管理共享。';

export function setupSharing({account, service, canManage, onBind, setError, toast, writeMessage}) {
    let selected;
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
            byId('sharing-title').textContent = '共享設定';
            byId('sharing-description').textContent = '對方用 ' + entry.targetEmail + ' 登入，就能查看及修改這筆金額。';
        } else {
            bind.reset();
            byId('sharing-title').textContent = '綁定 Google 帳號';
            byId('bind-description').textContent =
                '綁定後，對方用指定的 Google 帳號登入即可查看及編輯「' + entry.person + '」的欠款。';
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
            const entry = await service().bindPerson(user, {entry: original, email: byId('bind-email').value});
            if (account()?.uid === user.uid) {
                onBind(original, entry);
                if (manage.open && selected === original) {
                    if (entry) show(entry);
                    else manage.close();
                }
                toast(entry ? '已綁定 Google 帳號。' : '合併後的欠款已結清，人物已移除。');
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
                toast('已更換 Google 帳號。');
            }
        } catch (error) {
            if (account()?.uid === user.uid && manage.open && selected === original && !changeForm.hidden)
                setError(changeForm, writeMessage(error));
        } finally {
            button.disabled = false;
        }
    });

    unlink.addEventListener('click', async () => {
        setError(shareStatus);
        const user = account();
        if (!user || !selected || !canManage()) return setError(shareStatus, onlineMessage);
        const entry = selected;
        if (!window.confirm('解除與對方的共享？未結清金額會回到你的私人帳本。')) return;
        unlink.disabled = true;
        try {
            const balance = await service().unlink(user.uid, entry);
            if (account()?.uid === user.uid) {
                if (manage.open && selected === entry) manage.close();
                toast(balance === 0 ? '已結清欠款，人物已移除。' : '已結束共享，未結清金額已回到私人帳本。');
            }
        } catch (error) {
            if (account()?.uid === user.uid && manage.open && selected === entry)
                setError(shareStatus, writeMessage(error));
        } finally {
            unlink.disabled = false;
        }
    });

    function reset() {
        selected = undefined;
        manage.close();
        bind.reset();
        changeForm.reset();
        byId('bind-description').textContent = '';
        byId('sharing-description').textContent = '';
        for (const element of [bind, shareStatus, changeForm]) setError(element);
    }

    return {show, reset};
}
