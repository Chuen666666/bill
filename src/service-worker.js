const prefix = 'bill-app-';
const cacheName = prefix + VERSION;
const home = self.registration.scope;
const homeUrl = new URL(home);
const appAssets = new Set(FILES.map((file) => new URL(file, home).href));

self.addEventListener('install', (event) => {
    const requests = [...appAssets].map((url) => new Request(url, {cache: 'reload', credentials: 'omit'}));
    event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(requests)));
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        (async () => {
            const keys = await caches.keys();
            await Promise.all(
                keys.filter((key) => key.startsWith(prefix) && key !== cacheName).map((key) => caches.delete(key))
            );
            await self.clients.claim();
        })()
    );
});

async function loadPage(request) {
    try {
        return await fetch(request);
    } catch {
        return (await caches.match(home, {cacheName})) ?? Response.error();
    }
}

const failureType = 'record-save-failed';

async function notifySaveFailure(id, clientId) {
    if (!/^[a-f0-9-]{36}$/u.test(id)) return;
    await self.registration.showNotification('欠款帳本', {
        body: '有一筆記錄無法確認儲存，請開啟帳本查看。',
        tag: 'bill-save-failed-' + id,
        icon: new URL('icons/icon-192.png', home).href,
        data: {type: failureType, clientId}
    });
}

self.addEventListener('message', (event) => {
    if (event.data?.type === failureType && event.source?.url && new URL(event.source.url).origin === homeUrl.origin)
        event.waitUntil(notifySaveFailure(event.data.id, event.source.id));
});

async function sendAdjustment(request, clientId) {
    let response;
    try {
        response = await fetch(request);
        if (response.ok && typeof (await response.clone().json()).settled === 'boolean') return response;
    } catch {
        // A lost reply can follow a successful commit. The UI retries with the original request ID.
    }
    if (!response || response.ok) response = Response.json({error: 'history-unavailable'}, {status: 503});
    try {
        await notifySaveFailure(request.headers.get('X-Bill-Failure-Notice'), clientId);
    } catch {
        return response;
    }
    const headers = new Headers(response.headers);
    headers.set('X-Bill-Failure-Notified', '1');
    return new Response(response.body, {status: response.status, headers});
}

self.addEventListener('fetch', (event) => {
    const {request} = event;
    const url = new URL(request.url);
    if (url.origin !== homeUrl.origin) return;
    if (request.method === 'POST' && url.pathname === '/api/history' && request.headers.has('X-Bill-Failure-Notice')) {
        event.respondWith(sendAdjustment(request, event.clientId));
        return;
    }
    if (request.method !== 'GET') return;

    if (request.mode === 'navigate' && url.pathname === homeUrl.pathname) {
        event.respondWith(loadPage(request));
    } else if (appAssets.has(url.href)) {
        // The allowlisted static files are identical for each request header set.
        event.respondWith(
            caches.match(url.href, {cacheName, ignoreVary: true}).then((cached) => cached ?? fetch(request))
        );
    }
});

self.addEventListener('push', (event) => {
    let id;
    try {
        id = event.data?.json().id;
    } catch {
        id = undefined;
    }
    event.waitUntil(
        self.registration.showNotification('欠款帳本', {
            body: '你有一筆新的共享欠款紀錄。',
            icon: new URL('icons/icon-192.png', home).href,
            tag: typeof id === 'string' ? 'bill-record-' + id : 'bill-record'
        })
    );
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const target = new URL('#history', home).href;
    event.waitUntil(
        (async () => {
            if (event.notification.data?.type === failureType) {
                const source = await self.clients.get(event.notification.data.clientId);
                if (source) {
                    source.postMessage({type: 'open-save-failures'});
                    return source.focus();
                }
            }
            const windows = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
            const existing = windows.find(({url}) => url.startsWith(home));
            if (existing) {
                const client = await existing.navigate(target);
                if (client) return client.focus();
            }
            return self.clients.openWindow(target);
        })()
    );
});
