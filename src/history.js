import {signedNumber} from './ledger.js';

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

export function setupHistory(currentAccount) {
    const view = byId('history-view');
    const list = byId('history-list');
    const status = byId('history-status');
    const pushButton = byId('history-push-button');
    const pushStatus = byId('history-push-status');
    let generation = 0;
    let push;

    function render(records) {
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
                change.textContent = 'NT$ ' + signedNumber.format(record.delta);
                const note = document.createElement('span');
                note.className = 'field-hint';
                note.textContent =
                    (record.own ? '我新增' : '對方新增') + ' · 餘額 NT$ ' + signedNumber.format(record.balance);
                row.append(date, who, change, note);
                return row;
            })
        );
        status.textContent = records.length ? '' : '最近七天沒有新增紀錄。';
    }

    async function refresh() {
        const user = currentAccount();
        if (!user || view.hidden) return;
        const attempt = ++generation;
        if (!list.children.length) status.textContent = '正在載入紀錄…';
        try {
            const {records} = await request(user);
            if (attempt === generation && currentAccount() === user) render(records);
        } catch {
            if (attempt !== generation || currentAccount() !== user) return;
            list.replaceChildren();
            status.textContent = '目前無法載入紀錄，請確認連線後再試。';
        }
    }

    async function refreshPush() {
        const user = currentAccount();
        if (!user || view.hidden) return;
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
            if (!publicKey || !registration?.active) {
                pushStatus.textContent = '推播目前無法開啟。';
                return;
            }
            const subscription = await registration.pushManager.getSubscription();
            if (currentAccount() !== user) return;
            const enabled = Boolean(subscription && localStorage.getItem(subscriptionAccount) === user.uid);
            push = {publicKey, registration, subscription, enabled};
            pushButton.textContent = enabled ? '關閉推播' : '開啟推播';
            pushButton.disabled = false;
            pushStatus.textContent = enabled ? '已在此裝置開啟共享紀錄推播。' : '';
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
        if (!user || !config) return;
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
            if (currentAccount() === user && push) pushButton.disabled = false;
        }
    });

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) refresh();
    });
    window.addEventListener('online', refresh);
    window.setInterval(() => {
        if (!document.hidden && navigator.onLine) refresh();
    }, 30000);

    return {
        open() {
            refresh();
            refreshPush();
        },
        reset() {
            generation++;
            push = undefined;
            list.replaceChildren();
            status.textContent = '';
            pushStatus.textContent = '';
            pushButton.textContent = '開啟推播';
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
