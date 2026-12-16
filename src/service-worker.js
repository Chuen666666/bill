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

self.addEventListener('fetch', (event) => {
    const {request} = event;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== homeUrl.origin) return;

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
