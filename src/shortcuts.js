const byId = (id) => document.getElementById(id);
const date = new Intl.DateTimeFormat('zh-TW', {dateStyle: 'medium', timeStyle: 'short'});

async function request(user, method, body) {
    const response = await fetch('/api/shortcuts/manage', {
        method,
        headers: {Authorization: 'Bearer ' + (await user.getIdToken()), 'Content-Type': 'application/json'},
        body: body && JSON.stringify(body),
        cache: 'no-store',
        signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) throw new Error('shortcut-settings-unavailable');
    return response.json();
}

export function setupShortcuts({currentAccount, setError, toast}) {
    const trigger = byId('shortcuts-button');
    const dialog = byId('shortcuts-dialog');
    const pairing = byId('shortcuts-pairing');
    const code = byId('shortcuts-code');
    const pair = byId('shortcuts-pair');
    const copy = byId('shortcuts-copy');
    const launch = byId('shortcuts-launch');
    const openShortcut = byId('shortcuts-open');
    const launchFallback = byId('shortcuts-launch-fallback');
    const status = byId('shortcuts-status');
    const list = byId('shortcuts-devices');
    let generation = 0;

    function clearCode() {
        pairing.hidden = copy.hidden = launch.hidden = launchFallback.hidden = true;
        code.value = '';
    }

    function renderDevices(devices) {
        list.replaceChildren(
            ...devices.map(({id, createdAt}) => {
                const row = document.createElement('li');
                const label = document.createElement('time');
                const revoke = document.createElement('button');
                label.dateTime = new Date(createdAt).toISOString();
                label.textContent = date.format(createdAt);
                revoke.type = 'button';
                revoke.className = 'button secondary';
                revoke.textContent = '撤銷';
                revoke.setAttribute('aria-label', '撤銷 ' + label.textContent + ' 的捷徑授權');
                revoke.addEventListener('click', () => {
                    run(async (user, active) => {
                        await request(user, 'DELETE', {id});
                        if (active()) {
                            row.remove();
                            status.textContent = list.children.length ? '' : '尚未授權捷徑。';
                            toast('已撤銷捷徑授權。');
                        }
                    });
                });
                row.append(label, revoke);
                return row;
            })
        );
        status.textContent = devices.length ? '' : '尚未授權捷徑。';
    }

    async function run(operation) {
        const user = currentAccount();
        if (!user || !dialog.open || pair.disabled) return;
        const attempt = ++generation;
        const active = () => currentAccount() === user && dialog.open && generation === attempt;
        const buttons = [pair, ...list.querySelectorAll('button')];
        buttons.forEach((button) => (button.disabled = true));
        setError(dialog);
        try {
            await operation(user, active);
        } catch {
            if (active()) {
                if (!list.children.length) status.textContent = '';
                setError(dialog, '目前無法更新捷徑設定，請稍後再試。');
            }
        } finally {
            if (active()) buttons.forEach((button) => (button.disabled = false));
        }
    }

    trigger.addEventListener('click', () => {
        if (!currentAccount()) return;
        trigger.focus({preventScroll: true});
        clearCode();
        list.replaceChildren();
        pair.disabled = false;
        status.textContent = '正在讀取授權…';
        dialog.showModal();
        run(async (user, active) => {
            const {devices} = await request(user, 'GET');
            if (active()) renderDevices(devices);
        });
    });
    pair.addEventListener('click', () => {
        run(async (user, active) => {
            clearCode();
            const result = await request(user, 'POST');
            if (active()) {
                code.value = result.code;
                pairing.hidden = copy.hidden = launch.hidden = false;
            }
        });
    });
    async function copyCode(button) {
        const attempt = generation;
        const value = code.value;
        if (!value) return;
        setError(dialog);
        code.focus({preventScroll: true});
        code.setSelectionRange(0, value.length);

        // Attempt the selected-input copy while Safari still has the original user gesture.
        let copied = false;
        try {
            copied = document.execCommand('copy');
        } catch {
            // The async clipboard may still be available.
        }
        if (!copied && navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(value);
                copied = true;
            } catch {
                // Leave the code selected so the system's Copy action can be used.
            }
        }
        if (generation !== attempt || !dialog.open) return;
        if (!copied) {
            toast('請長按配對碼並選「拷貝」。');
            return;
        }
        button.focus({preventScroll: true});
        if (button === launch) {
            launchFallback.hidden = false;
            window.location.assign(openShortcut.href);
        } else {
            toast('已複製配對碼，請貼到捷徑的第 4 個「文字」動作。');
        }
    }
    launch.addEventListener('click', () => copyCode(launch));
    copy.addEventListener('click', () => copyCode(copy));
    dialog.addEventListener('close', () => {
        if (dialog.open) return;
        generation++;
        clearCode();
    });
    return {
        close() {
            generation++;
            clearCode();
            dialog.close();
        }
    };
}
