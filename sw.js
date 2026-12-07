const VERSION = "v5.0.7.4"; // Increment this to update the app
const CACHE_NAME = `DailyGrind-${VERSION}`;
const INSTALL_FETCH_TIMEOUT_MS = 5000;

const ASSETS = [
    "./",
    "index.html",
    // --- CSS Architecture ---
    "css/variables.css",
    "css/base.css",
    "css/layout.css",
    "css/components.css",
    // --- JS Architecture --
    "js/init-firebase.js",
    "js/dom.js",
    "js/store.js",
    "js/ui.js",
    "js/main.js",
    "js/vendor/chart.js",
    "js/vendor/firebase/firebase-app.js",
    "js/vendor/firebase/firebase-auth.js",
    "js/vendor/firebase/firebase-firestore.js",
    // --- Manifest & Icons ---
    "webmanifest.json",
    "favicon-16x16.png",
    "favicon-32x32.png",
    "img/Google_G_logo.png",
    "img/dailygrind-icon.PNG",
    "img/screenshot-mobile.png",
    // --- Background Images ---
    "img/bg/bg-pushups.webp",
    "img/bg/bg-pullups.webp",
    "img/bg/bg-situps.webp",
    "img/bg/bg-squats.webp",
    "img/bg/bg-plank.webp",
    "img/bg/bg-lunges.webp",
    "img/bg/bg-dips.webp",
];

const REQUIRED_ASSETS = new Set([
    "./",
    "index.html",
    "css/variables.css",
    "css/base.css",
    "css/layout.css",
    "css/components.css",
    "js/init-firebase.js",
    "js/dom.js",
    "js/store.js",
    "js/ui.js",
    "js/main.js",
    "js/vendor/chart.js",
    "js/vendor/firebase/firebase-app.js",
    "js/vendor/firebase/firebase-auth.js",
    "js/vendor/firebase/firebase-firestore.js",
    "webmanifest.json",
    "favicon-16x16.png",
    "favicon-32x32.png",
]);

async function cacheAsset(cache, assetUrl) {
    const url = new URL(assetUrl, self.registration.scope);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), INSTALL_FETCH_TIMEOUT_MS);

    try {
        const response = await fetch(new Request(url, { cache: "reload", signal: controller.signal }));
        if (!response.ok) throw new Error(`Unexpected status ${response.status}`);
        await cache.put(url.href, response);
    } finally {
        clearTimeout(timeoutId);
    }
}

// 1. Install
self.addEventListener("install", (event) => {
    event.waitUntil(
        Promise.all([
            self.skipWaiting(),
            caches.open(CACHE_NAME).then((cache) =>
                Promise.all(
                    ASSETS.map((url) => {
                        return cacheAsset(cache, url).catch((err) => {
                            console.error(`PWA: Failed to cache file: ${url}`, err);
                            if (REQUIRED_ASSETS.has(url)) throw err;
                        });
                    }),
                ),
            ),
        ]),
    );
});

// 2. Activate: CLEAN UP OLD CACHES
self.addEventListener("activate", (event) => {
    event.waitUntil(
        Promise.all([
            // NEW: Claim all open tabs (clients) immediately so they use the new SW
            self.clients.claim(),

            caches.keys().then((cacheNames) => {
                return Promise.all(
                    cacheNames.map((cache) => {
                        if (cache.startsWith("DailyGrind-") && cache !== CACHE_NAME) {
                            console.log("Service Worker: Clearing Old Cache");
                            return caches.delete(cache);
                        }
                    }),
                );
            }),
        ]),
    );
});

// 3. Fetch
self.addEventListener("fetch", (event) => {
    // Only handle GET requests
    if (event.request.method !== "GET") return;

    const requestUrl = new URL(event.request.url);
    const scopeUrl = new URL(self.registration.scope);
    if (requestUrl.origin !== scopeUrl.origin || !requestUrl.pathname.startsWith(scopeUrl.pathname)) return;

    event.respondWith(
        (async () => {
            const cache = await caches.open(CACHE_NAME);
            const cachedResponse = await cache.match(event.request, { ignoreSearch: true });
            if (cachedResponse) return cachedResponse;

            try {
                const networkResponse = await fetch(event.request);
                if (networkResponse.ok && networkResponse.type === "basic") {
                    await cache.put(event.request, networkResponse.clone());
                }
                return networkResponse;
            } catch (error) {
                if (event.request.mode === "navigate") {
                    const indexUrl = new URL("index.html", scopeUrl);
                    const indexResponse = await cache.match(indexUrl.href);
                    if (indexResponse) return indexResponse;
                }

                return new Response("This resource is unavailable while offline.", {
                    status: 503,
                    statusText: "Service Unavailable",
                    headers: { "Content-Type": "text/plain; charset=utf-8" },
                });
            }
        })(),
    );
});

// 4. Message Listener
self.addEventListener("message", (event) => {
    if (event.data.type === "GET_VERSION") {
        event.ports[0].postMessage({ version: VERSION });
    }
    if (event.data.type === "SKIP_WAITING") {
        self.skipWaiting();
    }
});
