// Keeps the on-device SQLite database (sql.js, in memory) saved to storage:
// the app's private data directory on iOS/Android, IndexedDB in a browser.
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';

const FILE = 'jura.sqlite';
const TEMP = 'jura.sqlite.tmp';
const IDB_NAME = 'jura-mobile';
const IDB_STORE = 'files';

const isNative = () => Capacitor.isNativePlatform();

function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }

    return btoa(binary);
}

function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

    return bytes;
}

function openIndexedDb() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(IDB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(IDB_STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function idb(mode, action) {
    const db = await openIndexedDb();

    return new Promise((resolve, reject) => {
        const transaction = db.transaction(IDB_STORE, mode);
        const request = action(transaction.objectStore(IDB_STORE));
        transaction.oncomplete = () => resolve(request?.result);
        transaction.onerror = () => reject(transaction.error);
    });
}

export async function loadDatabaseBytes() {
    if (isNative()) {
        try {
            const file = await Filesystem.readFile({ path: FILE, directory: Directory.Data });

            return base64ToBytes(typeof file.data === 'string' ? file.data : await file.data.text());
        } catch {
            return null;
        }
    }

    try {
        const stored = await idb('readonly', (store) => store.get(FILE));

        return stored ? new Uint8Array(stored) : null;
    } catch {
        return null;
    }
}

export async function saveDatabaseBytes(bytes) {
    if (isNative()) {
        // Write to a temporary file first so a crash mid-write never corrupts the database.
        await Filesystem.writeFile({ path: TEMP, directory: Directory.Data, data: bytesToBase64(bytes) });
        await Filesystem.rename({ from: TEMP, to: FILE, directory: Directory.Data, toDirectory: Directory.Data });

        return;
    }

    await idb('readwrite', (store) => store.put(bytes, FILE));
}

/** Saves after changes settle; `flush()` saves right away (when the app goes to the background). */
export function createAutosave(exportBytes, delay = 400) {
    let timer = null;
    let saving = Promise.resolve();
    let dirty = false;

    const save = () => {
        clearTimeout(timer);
        timer = null;
        if (!dirty) return saving;
        dirty = false;
        const bytes = exportBytes();
        saving = saving.then(() => saveDatabaseBytes(bytes)).catch((error) => {
            dirty = true;
            console.error('Could not save the database', error);
        });

        return saving;
    };

    return {
        touch() {
            dirty = true;
            clearTimeout(timer);
            timer = setTimeout(save, delay);
        },
        flush: save,
    };
}
