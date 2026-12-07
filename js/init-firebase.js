// js/init-firebase.js
import { elements } from "./dom.js";
import { refreshStateAndUI, getDisplayUsername, showToast } from "./ui.js";

const firebaseConfig = {
    apiKey: "AIzaSyCPXMYnQufpyWx6zXznDpJtMukbtLA-Vfo",
    authDomain: "my-pushup-tracker-2367b.firebaseapp.com",
    projectId: "my-pushup-tracker-2367b",
    storageBucket: "my-pushup-tracker-2367b.firebasestorage.app",
    messagingSenderId: "76145599652",
    appId: "1:76145599652:web:c011f6b47120d4a986b231",
    measurementId: "G-R8L7NNJ79M",
};

let app = null;
let authInstance = null;
let authApi = null;
let firestoreApi = null;
let underlyingDb = null;
let currentMode = null;
let authLoadPromise = null;
let firestoreLoadPromise = null;
let dbInitializationPromise = null;

export const auth = {
    get currentUser() {
        return authInstance?.currentUser || null;
    },
    signOut() {
        return signOut();
    },
};

export let googleProvider = null;

async function ensureAuth() {
    if (authInstance) return authInstance;
    if (!authLoadPromise) {
        authLoadPromise = Promise.all([
            import("./vendor/firebase/firebase-app.js"),
            import("./vendor/firebase/firebase-auth.js"),
        ])
            .then(([appModule, authModule]) => {
                app = appModule.initializeApp(firebaseConfig);
                authApi = authModule;
                authInstance = authModule.getAuth(app);
                googleProvider = new authModule.GoogleAuthProvider();
                return authInstance;
            })
            .catch((error) => {
                authLoadPromise = null;
                throw error;
            });
    }
    return authLoadPromise;
}

async function ensureFirestoreApi() {
    if (firestoreApi) return firestoreApi;
    if (!firestoreLoadPromise) {
        firestoreLoadPromise = import("./vendor/firebase/firebase-firestore.js")
            .then((module) => {
                firestoreApi = module;
                return module;
            })
            .catch((error) => {
                firestoreLoadPromise = null;
                throw error;
            });
    }
    return firestoreLoadPromise;
}

export function getDb() {
    return underlyingDb;
}

export async function ensureDb() {
    if (!underlyingDb) await determineNetworkAndInit();
    return underlyingDb;
}

export async function determineNetworkAndInit(isWakeUp = false) {
    if (dbInitializationPromise) {
        await dbInitializationPromise;
        if (!isWakeUp) return underlyingDb;
    }

    const initialization = configureNetworkAndInit(isWakeUp);
    dbInitializationPromise = initialization;
    try {
        return await initialization;
    } finally {
        if (dbInitializationPromise === initialization) dbInitializationPromise = null;
    }
}

async function configureNetworkAndInit(isWakeUp) {
    await ensureAuth();
    const firestore = await ensureFirestoreApi();
    let forceLongPolling = false;
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 1500);

        const testUrl = "https://firestore.googleapis.com/v1/projects/my-pushup-tracker-2367b/databases";
        let response;
        try {
            response = await fetch(testUrl, { signal: controller.signal });
        } finally {
            clearTimeout(timeoutId);
        }

        if (response.status !== 401 && response.status !== 200) {
            throw new Error("Network hijacked");
        }
        console.log("🚀 Connection clear. Preferring WebSockets.");
    } catch (err) {
        forceLongPolling = true;
        console.warn("⚠️ Corporate network restriction detected. Preferring HTTPS long-polling.");
    }

    const targetMode = forceLongPolling ? "long-polling" : "websocket";

    // 🔄 First boot: create the DB instance with the detected network mode
    if (!underlyingDb) {
        console.log(`🔄 Configuring Firestore instance for environment: ${targetMode}`);
        underlyingDb = firestore.initializeFirestore(app, {
            localCache: firestore.persistentLocalCache(),
            ...(forceLongPolling && { experimentalForceLongPolling: true }),
        });
        currentMode = targetMode;
        return;
    }

    // 🔄 Only reconstruct the DB instance if our network environment actually CHANGED
    if (underlyingDb && currentMode !== targetMode) {
        console.log(`🔄 Reconfiguring Firestore instance for environment: ${targetMode}`);

        try {
            await firestore.terminate(underlyingDb);
        } catch (e) {
            console.warn("Error shutting down previous Firestore instance:", e);
        }

        underlyingDb = firestore.initializeFirestore(app, {
            localCache: firestore.persistentLocalCache(),
            ...(forceLongPolling && { experimentalForceLongPolling: true }),
        });
        currentMode = targetMode;

        if (isWakeUp) {
            await reconcileData();
        }
    }
}

function firestoreMethod(name, ...args) {
    if (!firestoreApi) throw new Error(`Firestore is not initialized before calling ${name}().`);
    return firestoreApi[name](...args);
}

export async function signInWithPopup(_auth, provider) {
    await ensureAuth();
    return authApi.signInWithPopup(authInstance, provider);
}

export async function signInWithEmailAndPassword(_auth, email, password) {
    await ensureAuth();
    return authApi.signInWithEmailAndPassword(authInstance, email, password);
}

export async function updateProfile(user, profile) {
    await ensureAuth();
    return authApi.updateProfile(user, profile);
}

export async function onAuthStateChanged(_auth, callback) {
    await ensureAuth();
    return authApi.onAuthStateChanged(authInstance, callback);
}

export async function signOut() {
    await ensureAuth();
    return authApi.signOut(authInstance);
}

export const doc = (...args) => firestoreMethod("doc", ...args);
export const setDoc = (...args) => firestoreMethod("setDoc", ...args);
export const getDoc = (...args) => firestoreMethod("getDoc", ...args);
export const runTransaction = (...args) => firestoreMethod("runTransaction", ...args);
export const deleteDoc = (...args) => firestoreMethod("deleteDoc", ...args);
export const writeBatch = (...args) => firestoreMethod("writeBatch", ...args);
export const collection = (...args) => firestoreMethod("collection", ...args);
export const query = (...args) => firestoreMethod("query", ...args);
export const orderBy = (...args) => firestoreMethod("orderBy", ...args);
export const limit = (...args) => firestoreMethod("limit", ...args);
export const getDocs = (...args) => firestoreMethod("getDocs", ...args);
export const getDocsFromServer = (...args) => firestoreMethod("getDocsFromServer", ...args);
export const where = (...args) => firestoreMethod("where", ...args);

console.log("Firebase module initialized.");

/*************************************************
 * DATA & CLOUD SYNC
 *************************************************/
export async function initAuthListener() {
    if (elements.ui?.authBtn) elements.ui.authBtn.onclick = startCloudSync;
    try {
        await ensureAuth();
        authApi.onAuthStateChanged(authInstance, async (user) => {
            if (!elements.ui?.authBtn) return;

            if (user) {
                elements.ui.authBtn.classList.add("logged-in");
                elements.settings.emailLoginBtn.hidden = true;
                elements.ui.authBtn.title = "Sign out";
                elements.ui.authBtn.setAttribute("aria-label", "Sign out");

                const accountInitial = elements.ui.authBtn.querySelector(".account-initial");
                const hasProfilePhoto = Boolean(user.photoURL);
                elements.ui.authBtn.classList.toggle("has-photo", hasProfilePhoto);
                elements.ui.authBtn.style.backgroundImage = hasProfilePhoto ? `url('${user.photoURL}')` : "none";
                if (accountInitial) {
                    accountInitial.textContent = (user.displayName || user.email || "U").charAt(0).toUpperCase();
                }
                elements.ui.authBtn.onclick = () => {
                    if (confirm("Sign out?")) auth.signOut();
                };

                const storeModule = await import("./store.js");
                const localData = storeModule.loadData();
                const hasLocalWorkouts = Object.keys(localData).some((key) => /^\d{4}-\d{2}-\d{2}$/.test(key));

                if (!hasLocalWorkouts && !localData.lastUpdated) {
                    try {
                        const db = await ensureDb();
                        const userRef = doc(db, "users", user.uid);
                        const userSnap = await getDoc(userRef);

                        if (userSnap.exists() && userSnap.data().workouts) {
                            storeModule.writeStoredValue(
                                storeModule.STORAGE_KEY,
                                JSON.stringify(userSnap.data().workouts),
                            );
                        }
                    } catch (error) {
                        console.warn(
                            "⚠️ Could not fetch cloud workout data; falling back to local cached data.",
                            error,
                        );
                        if (error.name === "StorageWriteError") showToast(error.message);
                    }
                }

                if (typeof refreshStateAndUI === "function") {
                    refreshStateAndUI();
                }
            } else {
                elements.ui.authBtn.classList.remove("logged-in");
                elements.ui.authBtn.classList.remove("has-photo");
                elements.ui.authBtn.style.backgroundImage = "none";
                elements.ui.authBtn.title = "Log in with Google";
                elements.ui.authBtn.setAttribute("aria-label", "Log in with Google");
                elements.settings.emailLoginBtn.hidden = false;
                elements.ui.authBtn.onclick = startCloudSync;
            }
        });
    } catch (error) {
        console.error("Firebase auth initialization failed.", error);
    }
}

async function startCloudSync() {
    try {
        await ensureAuth();
        const result = await signInWithPopup(auth, googleProvider);
        const user = result.user;
        const db = await ensureDb();
        const userRef = doc(db, "users", user.uid);
        const userSnap = await getDoc(userRef);

        if (!userSnap.exists()) {
            const alias = prompt("Pick a username:", user.displayName);
            const finalAlias = alias || user.displayName || "Anonymous";

            const storeModule = await import("./store.js");
            const localData = storeModule.loadData();

            if (!localData.settings) localData.settings = {};
            localData.settings.username = finalAlias;
            localData.lastUpdated = new Date().toISOString();
            storeModule.writeStoredValue(storeModule.STORAGE_KEY, JSON.stringify(localData));

            const activeExerciseId = storeModule.state.currentExercise || "pushups";
            const compiledStats = storeModule.computeStats(activeExerciseId);

            await syncLocalToCloud(
                user.uid,
                compiledStats,
                localData,
                {
                    username: finalAlias,
                    createdAt: new Date().toISOString(),
                    isInitialSetup: true,
                },
                activeExerciseId,
            );
        }

        await reconcileData();

        if (typeof refreshStateAndUI === "function") {
            refreshStateAndUI();
        }
    } catch (error) {
        console.error("Login failed:", error);
        showToast("Login or cloud initialization failed. Check your connection and try again.");
    }
}

export async function syncLocalToCloud(
    userId,
    compiledStats,
    localData,
    extraData = {},
    targetExerciseId = null,
    syncOptions = {},
) {
    if (!userId) return;

    const { deleteExerciseId = null, persistMergedLocally = true } = syncOptions;
    const db = await ensureDb();
    const storeModule = await import("./store.js");
    const exerciseId = targetExerciseId || storeModule.state.currentExercise || "pushups";
    const data = localData && Object.keys(localData).length > 0 ? localData : storeModule.loadData();
    if (!data.lastUpdated && !extraData.isInitialSetup && !deleteExerciseId) return;

    const fallbackUsername = data.settings?.username || getDisplayUsername(extraData);
    const userRef = doc(db, "users", userId);
    const syncedData = await runTransaction(db, async (transaction) => {
        const cloudSnap = await transaction.get(userRef);
        let mergedData = data;
        let cloudUser = {};

        if (cloudSnap.exists()) {
            cloudUser = cloudSnap.data();
            const cloudWorkouts = storeModule.normalizeStoredData(
                cloudUser.workouts && typeof cloudUser.workouts === "object" && !Array.isArray(cloudUser.workouts)
                    ? cloudUser.workouts
                    : {},
            );
            mergedData = mergeWorkouts(data, cloudWorkouts, cloudUser.lastUpdated);
            const cloudSettings =
                cloudUser.settings && typeof cloudUser.settings === "object" && !Array.isArray(cloudUser.settings)
                    ? storeModule.normalizeStoredData({ settings: cloudUser.settings }).settings
                    : cloudWorkouts.settings;
            const cloudGoals = cloudSettings?.goals || {};
            const localGoals = data.settings?.goals || {};
            mergedData.settings = {
                ...(cloudSettings || {}),
                ...(data.settings || {}),
                goals: { ...cloudGoals, ...localGoals },
            };
        }

        if (deleteExerciseId) {
            mergedData = storeModule.createExerciseDeletionSnapshot(mergedData, deleteExerciseId);
        }

        const workoutDataChanged =
            !cloudSnap.exists() || stableStringify(mergedData) !== stableStringify(
                storeModule.normalizeStoredData(
                    cloudUser.workouts && typeof cloudUser.workouts === "object" && !Array.isArray(cloudUser.workouts)
                        ? cloudUser.workouts
                        : {},
                ),
            );
        mergedData.lastUpdated = workoutDataChanged
            ? new Date().toISOString()
            : cloudUser.lastUpdated || mergedData.lastUpdated || data.lastUpdated || new Date().toISOString();

        transaction.set(
            userRef,
            {
                uid: userId,
                username: mergedData.settings?.username || fallbackUsername,
                workouts: mergedData,
                lastUpdated: mergedData.lastUpdated,
                ...extraData,
            },
            { merge: true },
        );
        return mergedData;
    });

    if (persistMergedLocally && stableStringify(syncedData) !== stableStringify(data)) {
        try {
            storeModule.writeStoredValue(storeModule.STORAGE_KEY, JSON.stringify(syncedData));
            refreshStateAndUI();
        } catch (error) {
            showToast(error.message);
            throw error;
        }
    }

    const confirmedUsername = syncedData.settings?.username || fallbackUsername;
    const stats = storeModule.computeStats(exerciseId, syncedData) || compiledStats || {};
    const batch = writeBatch(db);

    const localTodayStr = storeModule.getTodayId();
    const localYesterdayStr = storeModule.getYesterdayId();

    // 1. Define all tracking periods
    const allPeriods = [
        {
            id: stats.todayTotal ? localTodayStr : "",
            score: stats.todayTotal,
            type: "daily",
            sid: `daily_${exerciseId}_${userId}`,
        },
        {
            id: stats.weekId,
            score: stats.calendarWeeklyTotal,
            type: "weekly",
            sid: `${stats.weekId}_${exerciseId}_${userId}`,
        },
        {
            id: stats.monthId,
            score: stats.monthlyTotal,
            type: "monthly",
            sid: `${stats.monthId}_${exerciseId}_${userId}`,
        },
        {
            id: stats.yearId,
            score: stats.ytdTotal,
            type: "yearly",
            sid: `${stats.yearId}_${exerciseId}_${userId}`,
        },
    ];

    // 2. Process each period with custom rules for Daily vs. Historical ranges
    allPeriods.forEach((p) => {
        const ref = doc(db, "standings", p.sid);

        if (p.score && p.score > 0) {
            // --- CASE 1: HAS A SCORE -> UPDATE/CREATE STANDING ---
            const standingsPayload = {
                uid: userId,
                username: confirmedUsername,
                score: p.score,
                periodId: p.id,
                exerciseId,
                type: p.type,
                lastUpdated: new Date().toISOString(),
                unit: storeModule.EXERCISE_LIB[exerciseId]?.unit || "reps",
            };
            if (p.type === "daily") {
                standingsPayload.yestScore = stats.yesterdayTotal || 0;
                standingsPayload.yestId = localYesterdayStr;
            }
            batch.set(ref, standingsPayload, { merge: true });
        } else {
            // --- CASE 2: SCORE IS 0 OR EMPTY ---
            if (p.type === "daily") {
                // ⚠️ CRITICAL: Do NOT delete the daily document if today's score is 0.
                // Leaving it alone allows yesterday's record to remain active in the database
                // so fetchLeaderboard() can still query it for yesterday's standings!
                console.log("ℹ️ Skipping daily write (0 score today) to preserve yesterday's standings.");
            } else {
                // For weekly/monthly/yearly, we can safely delete them if they are 0
                batch.delete(ref);
            }
        }
    });

    try {
        await batch.commit();
        console.log(`✅ Cloud Synced Coreboard (Batch): ${exerciseId}`);
    } catch (err) {
        console.error("❌ Sync Error:", err);
    }
    return syncedData;
}

export async function reconcileData() {
    await ensureDb();
    const user = auth.currentUser;
    if (!user) return;

    const storeModule = await import("./store.js");
    if (storeModule.state.isReconciling) return;

    storeModule.state.isReconciling = true;
    console.log("🔄 Reconciling local and cloud data...");

    try {
        const userRef = doc(getDb(), "users", user.uid);
        const cloudSnap = await getDoc(userRef);
        const local = storeModule.loadData();
        const storageKey = storeModule.STORAGE_KEY || "workout-data";

        if (cloudSnap.exists()) {
            const cloud = cloudSnap.data();
            const cloudWorkouts = storeModule.normalizeStoredData(
                cloud.workouts && typeof cloud.workouts === "object" && !Array.isArray(cloud.workouts)
                    ? cloud.workouts
                    : {},
            );
            const merged = mergeWorkouts(local, cloudWorkouts, cloud.lastUpdated);
            const cloudSettings =
                cloud.settings && typeof cloud.settings === "object" && !Array.isArray(cloud.settings)
                    ? storeModule.normalizeStoredData({ settings: cloud.settings }).settings
                    : cloudWorkouts.settings;
            merged.settings = { ...(local.settings || {}), ...(cloudSettings || {}) };

            const cloudComparison = { ...merged, lastUpdated: cloudWorkouts.lastUpdated || cloud.lastUpdated || "" };
            const cloudNeedsUpdate = stableStringify(cloudComparison) !== stableStringify(cloudWorkouts);
            merged.lastUpdated = cloudNeedsUpdate
                ? new Date().toISOString()
                : cloud.lastUpdated || cloudWorkouts.lastUpdated || local.lastUpdated || "";

            const localNeedsUpdate = stableStringify(merged) !== stableStringify(local);
            if (localNeedsUpdate) {
                try {
                    storeModule.writeStoredValue(storageKey, JSON.stringify(merged));
                } catch (error) {
                    showToast(error.message);
                    throw error;
                }
                refreshStateAndUI();
            }
            if (cloudNeedsUpdate) {
                const currentExerciseId = storeModule.state.currentExercise || "pushups";
                const compiledStats = storeModule.computeStats(currentExerciseId);
                await syncLocalToCloud(user.uid, compiledStats, merged, {}, currentExerciseId);
            }
        } else {
            console.log("🆕 Initializing cloud for new account...");
            const currentExerciseId = storeModule.state.currentExercise || "pushups";
            const compiledStats = storeModule.computeStats(currentExerciseId);
            await syncLocalToCloud(user.uid, compiledStats, local, { isInitialSetup: true }, currentExerciseId);
        }
    } catch (err) {
        console.error("❌ Reconciliation failed:", err);
    } finally {
        storeModule.state.isReconciling = false;
    }
}

function mergeWorkouts(local, cloud, cloudUpdatedAt = cloud.lastUpdated) {
    const merged = { ...local, ...cloud };
    const revisions = { ...(local.syncRevisions || {}), ...(cloud.syncRevisions || {}) };
    const dates = new Set([
        ...Object.keys(local).filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key)),
        ...Object.keys(cloud).filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key)),
        ...Object.keys(local.syncRevisions || {}),
        ...Object.keys(cloud.syncRevisions || {}),
    ]);

    dates.forEach((date) => {
        const localDay = local[date] || {};
        const cloudDay = cloud[date] || {};
        const exercises = new Set([
            ...Object.keys(localDay),
            ...Object.keys(cloudDay),
            ...Object.keys(local.syncRevisions?.[date] || {}),
            ...Object.keys(cloud.syncRevisions?.[date] || {}),
        ]);
        const mergedDay = {};
        revisions[date] = { ...(local.syncRevisions?.[date] || {}), ...(cloud.syncRevisions?.[date] || {}) };

        exercises.forEach((exerciseId) => {
            const localSets = Array.isArray(localDay[exerciseId]) ? localDay[exerciseId] : null;
            const cloudSets = Array.isArray(cloudDay[exerciseId]) ? cloudDay[exerciseId] : null;
            const localRevision =
                local.syncRevisions?.[date]?.[exerciseId] ||
                (localSets ? { updatedAt: local.lastUpdated, clientId: "legacy", deleted: false } : null);
            const cloudRevision =
                cloud.syncRevisions?.[date]?.[exerciseId] ||
                (cloudSets ? { updatedAt: cloudUpdatedAt, clientId: "legacy", deleted: false } : null);

            let winner;
            let winnerRevision;
            if (!localRevision) {
                winner = cloudSets;
                winnerRevision = cloudRevision;
            } else if (!cloudRevision) {
                winner = localSets;
                winnerRevision = localRevision;
            } else if (compareRevisions(localRevision, cloudRevision) >= 0) {
                winner = localSets;
                winnerRevision = localRevision;
            } else {
                winner = cloudSets;
                winnerRevision = cloudRevision;
            }

            if (winner && !winnerRevision?.deleted) mergedDay[exerciseId] = [...winner];
            if (winnerRevision) revisions[date][exerciseId] = winnerRevision;
        });

        if (Object.keys(mergedDay).length) merged[date] = mergedDay;
        else delete merged[date];
    });

    Object.keys(revisions).forEach((date) => {
        if (!Object.keys(revisions[date] || {}).length) delete revisions[date];
    });
    merged.syncRevisions = revisions;
    return merged;
}

function compareRevisions(left, right) {
    const leftTime = Date.parse(left.updatedAt || "");
    const rightTime = Date.parse(right.updatedAt || "");
    const timeDifference = (Number.isNaN(leftTime) ? 0 : leftTime) - (Number.isNaN(rightTime) ? 0 : rightTime);
    if (timeDifference !== 0) return timeDifference;
    const clientOrder = String(left.clientId || "").localeCompare(String(right.clientId || ""));
    if (clientOrder !== 0) return clientOrder;
    return (left.sequence || 0) - (right.sequence || 0);
}

function stableStringify(value) {
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
    if (value && typeof value === "object") {
        return `{${Object.keys(value)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
            .join(",")}}`;
    }
    return JSON.stringify(value);
}
