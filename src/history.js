import {defaultRecordMode, recordMoney} from './record-mode.js';

const byId = (id) => document.getElementById(id);
const time = new Intl.DateTimeFormat('zh-TW', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
});
const subscriptionAccount = 'bill-push-account';

async function request(user, path = '', method = 'GET', data, headers = {}) {
    const response = await fetch('/api/history' + path, {
        method,
        headers: {...headers, Authorization: 'Bearer ' + (await user.getIdToken()), 'Content-Type': 'application/json'},
        body: data === undefined ? undefined : JSON.stringify(data),
        cache: 'no-store',
        keepalive: Boolean(data?.requestId),
        signal: AbortSignal.timeout(20000)
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) {
        const error = new Error(result?.error ?? 'history-unavailable');
        error.failureNotified = response.headers.has('X-Bill-Failure-Notified');
        throw error;
    }
    return result;
}

export function setupHistory(currentAccount, currentMode = () => defaultRecordMode) {
    const view = byId('history-view');
    const list = byId('history-list');
    const status = byId('history-status');
    const emailButton = byId('notification-email-button');
    const emailStatus = byId('notification-email-status');
    const pushButton = byId('notification-push-button');
    const pushStatus = byId('notification-push-status');
    let generation = 0;
    let records = [];
    let email;
    let push;
    let savingPush = false;

    function renderAmounts() {
        const mode = currentMode();
        list.replaceChildren(
            ...records.map((record) => {
                const row = document.createElement('li');
                row.className = 'history-row';
                const date = document.createElement('time');
                date.dateTime = new Date(record.createdAt).toISOString();
                date.textContent = time.format(record.createdAt);
                const who = document.createElement('span');
                who.textContent = record.person;
                const change = document.createElement('strong');
                change.className = 'history-amount';
                change.dataset.valueSign = String(Math.sign(record.delta));
                change.textContent = recordMoney(record.delta, mode, true);
                const note = document.createElement('span');
                note.className = 'field-hint';
                note.textContent =
                    (record.own ? '我新增' : '對方新增') + ' · 餘額 ' + recordMoney(record.balance, mode);
                row.append(date, who, change, note);
                return row;
            })
        );
    }

    async function refresh() {
        const user = currentAccount();
        if (!user || view.hidden) return;
        const attempt = ++generation;
        if (!list.children.length) status.textContent = '正在載入紀錄…';
        try {
            const result = await request(user);
            if (attempt !== generation || currentAccount() !== user) return;
            records = result.records;
            renderAmounts();
            status.textContent = records.length ? '' : '最近七天沒有新增紀錄。';
        } catch {
            if (attempt !== generation || currentAccount() !== user) return;
            records = [];
            renderAmounts();
            status.textContent = '目前無法載入紀錄，請確認連線後再試。';
        }
    }

    function renderEmail(settings) {
        email = settings;
        emailButton.textContent = settings.enabled ? '關閉 Email 通知' : '開啟 Email 通知';
        emailButton.disabled = !settings.enabled && !settings.available;
        emailStatus.textContent = settings.available ? '寄到登入用的 Google 信箱。' : 'Email 通知目前尚未啟用。';
    }

    async function refreshEmail() {
        const user = currentAccount();
        if (!user || email?.loading || email?.saving) return;
        const loading = {loading: true};
        email = loading;
        emailButton.disabled = true;
        emailStatus.textContent = '正在載入 Email 通知設定…';
        try {
            const settings = await request(user, '/email', 'POST');
            if (currentAccount() === user && email === loading) renderEmail(settings);
        } catch {
            if (currentAccount() === user && email === loading) {
                email = undefined;
                emailStatus.textContent = '目前無法載入 Email 通知設定。';
            }
        }
    }

    emailButton.addEventListener('click', async () => {
        const user = currentAccount();
        const previous = email;
        if (!user || emailButton.disabled) return;
        const saving = {...previous, saving: true};
        email = saving;
        emailButton.disabled = true;
        try {
            const settings = await request(user, '/email', 'PUT', {enabled: !previous.enabled});
            if (currentAccount() === user && email === saving) renderEmail(settings);
        } catch {
            if (currentAccount() !== user || email !== saving) return;
            renderEmail(previous);
            emailStatus.textContent = '目前無法儲存 Email 通知設定，請稍後再試。';
        }
    });

    async function refreshPush() {
        const user = currentAccount();
        if (!user) return;
        push = undefined;
        pushButton.disabled = true;
        pushStatus.textContent = '';
        if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
            pushStatus.textContent = '此瀏覽器無法接收推播。iPhone 和 iPad 請先將帳本加入主畫面。';
            return;
        }
        try {
            const [{publicKey}, registration] = await Promise.all([
                request(user, '/config'),
                navigator.serviceWorker.getRegistration()
            ]);
            if (currentAccount() !== user) return;
            if (!registration?.active) {
                pushStatus.textContent = '推播目前無法開啟。';
                return;
            }
            const subscription = await registration.pushManager.getSubscription();
            if (currentAccount() !== user) return;
            const enabled = Boolean(subscription && localStorage.getItem(subscriptionAccount) === user.uid);
            push = {publicKey, registration, subscription, enabled};
            pushButton.textContent = enabled ? '關閉 PWA 推播' : '開啟 PWA 推播';
            pushButton.disabled = !enabled && !publicKey;
            pushStatus.textContent = enabled
                ? '此裝置已開啟 PWA 推播。'
                : publicKey
                  ? '首次開啟時，請允許瀏覽器通知。'
                  : '推播目前無法開啟。';
        } catch {
            if (currentAccount() === user) pushStatus.textContent = '目前無法載入推播設定。';
        }
    }

    async function removeSubscription(user, registration) {
        const subscription = await registration?.pushManager.getSubscription();
        if (subscription) {
            await subscription.unsubscribe();
            request(user, '/push', 'DELETE', {endpoint: subscription.endpoint}).catch(() => {});
        }
        localStorage.removeItem(subscriptionAccount);
    }

    pushButton.addEventListener('click', async () => {
        const user = currentAccount();
        const config = push;
        if (!user || !config || savingPush) return;
        savingPush = true;
        pushButton.disabled = true;
        try {
            if (config.enabled) {
                await removeSubscription(user, config.registration);
            } else {
                let subscription = config.subscription;
                if (!subscription) {
                    const key = config.publicKey.replaceAll('-', '+').replaceAll('_', '/');
                    const applicationServerKey = Uint8Array.from(
                        atob(key.padEnd(Math.ceil(key.length / 4) * 4, '=')),
                        (c) => c.charCodeAt(0)
                    );
                    subscription = await config.registration.pushManager.subscribe({
                        userVisibleOnly: true,
                        applicationServerKey
                    });
                }
                if (currentAccount() !== user) {
                    await subscription.unsubscribe();
                    return;
                }
                await request(user, '/push', 'POST', subscription.toJSON());
                if (currentAccount() !== user) {
                    await subscription.unsubscribe();
                    return;
                }
                localStorage.setItem(subscriptionAccount, user.uid);
            }
            await refreshPush();
        } catch (error) {
            if (currentAccount() === user)
                pushStatus.textContent =
                    error.name === 'NotAllowedError'
                        ? '請在瀏覽器的網站設定允許通知。'
                        : '目前無法儲存推播設定，請稍後再試。';
        } finally {
            if (currentAccount() === user) {
                savingPush = false;
                if (push) pushButton.disabled = !push.enabled && !push.publicKey;
            }
        }
    });

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) refresh();
    });
    window.addEventListener('online', () => {
        refresh();
        refreshEmail();
    });
    window.setInterval(() => {
        if (!document.hidden && navigator.onLine) refresh();
    }, 30000);

    return {
        initializeEmail: refreshEmail,
        renderAmounts,
        refreshNotifications() {
            refreshEmail();
            if (!savingPush) refreshPush();
        },
        reset() {
            generation++;
            email = undefined;
            push = undefined;
            savingPush = false;
            records = [];
            list.replaceChildren();
            status.textContent = '';
            emailStatus.textContent = '';
            emailButton.textContent = '開啟 Email 通知';
            emailButton.disabled = true;
            pushStatus.textContent = '';
            pushButton.textContent = '開啟 PWA 推播';
            pushButton.disabled = true;
        },
        async signOut(user) {
            if (!('serviceWorker' in navigator) || localStorage.getItem(subscriptionAccount) !== user.uid) return;
            await removeSubscription(user, await navigator.serviceWorker.getRegistration());
        },
        refresh,
        async adjust(user, payload) {
            const notify =
                'serviceWorker' in navigator &&
                window.Notification?.permission === 'granted' &&
                localStorage.getItem(subscriptionAccount) === user.uid;
            try {
                const headers = notify ? {'X-Bill-Failure-Notice': payload.requestId} : {};
                const response = await request(user, '', 'POST', payload, headers);
                if (typeof response.settled !== 'boolean') throw new Error('history-unavailable');
                return response.settled;
            } catch (error) {
                if (notify && !error.failureNotified && currentAccount()?.uid === user.uid) {
                    navigator.serviceWorker
                        .getRegistration()
                        .then((registration) =>
                            registration?.active?.postMessage({type: 'record-save-failed', id: payload.requestId})
                        )
                        .catch(() => {});
                }
                throw error;
            }
        }
    };
}
