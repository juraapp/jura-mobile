// Starts the on-device server: opens (or creates) the SQLite database, keeps it saved, restores
// the signed-in session, runs the daily jobs and wires the phone's lifecycle (background,
// back button, notification taps).
import initSqlJs from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { all, exportDatabase, migrate, onDatabaseChange, useDatabase } from '@/server/db/connection';
import { find, tables } from '@/server/db/model';
import { bootServer } from '@/server/app';
import { session, usePersistentStore } from '@/server/http/kernel';
import { onRestore } from '@/server/http/controllers/mobile';
import { onNotificationCreated } from '@/server/notifications/notifications';
import { runScheduledJobs } from '@/server/scheduler';
import { setTimezone } from '@/server/support/date';
import { createAutosave, loadDatabaseBytes, saveDatabaseBytes } from '@/bridge/persistence';
import { onNotificationTap, scheduleRecurringReminders, showAlert } from '@/bridge/notifications';

const SCHEDULER_INTERVAL = 15 * 60 * 1000;

function localStore() {
    return {
        get: (key) => {
            try {
                return window.localStorage.getItem(key);
            } catch {
                return null;
            }
        },
        set: (key, value) => {
            try {
                window.localStorage.setItem(key, value);
            } catch {
                // private mode: the session simply does not survive a restart
            }
        },
        remove: (key) => {
            try {
                window.localStorage.removeItem(key);
            } catch {
                // ignore
            }
        },
    };
}

function signedInUser() {
    return session.userId === null ? null : find(tables.users, session.userId);
}

function runJobs() {
    const user = signedInUser();
    setTimezone(user?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
    try {
        runScheduledJobs();
    } catch (error) {
        console.error('Scheduled jobs failed', error);
    }
    scheduleRecurringReminders(signedInUser()).catch(() => {});
}

export async function bootDevice() {
    const SQL = await initSqlJs({ locateFile: () => wasmUrl });
    const stored = await loadDatabaseBytes();

    let database;
    try {
        database = stored ? new SQL.Database(stored) : new SQL.Database();
    } catch (error) {
        console.error('The saved database could not be opened; starting a new one.', error);
        database = new SQL.Database();
    }

    useDatabase(database);
    migrate();
    bootServer();

    const autosave = createAutosave(exportDatabase);
    onDatabaseChange(() => autosave.touch());
    if (!stored) await saveDatabaseBytes(exportDatabase());

    usePersistentStore(localStore());
    session.restore();

    onRestore(async (bytes) => {
        const candidate = new SQL.Database(bytes);
        candidate.exec('SELECT COUNT(*) FROM users');
        await autosave.flush();
        useDatabase(candidate);
        migrate();
        bootServer();
        await saveDatabaseBytes(exportDatabase());
    });

    onNotificationCreated((_user, data) => {
        showAlert(data).catch(() => {});
    });

    runJobs();

    return {
        afterMount(router) {
            setInterval(() => {
                runJobs();
            }, SCHEDULER_INTERVAL);

            onNotificationTap((url) => router.visit(url));

            if (!Capacitor.isNativePlatform()) {
                window.addEventListener('pagehide', () => autosave.flush());
                document.addEventListener('visibilitychange', () => {
                    if (document.visibilityState === 'hidden') autosave.flush();
                });

                return;
            }

            App.addListener('appStateChange', ({ isActive }) => {
                if (!isActive) {
                    autosave.flush();

                    return;
                }
                const before = all('SELECT COUNT(*) AS n FROM transactions')[0]?.n;
                runJobs();
                const after = all('SELECT COUNT(*) AS n FROM transactions')[0]?.n;
                if (before !== after) router.reload();
            });

            App.addListener('backButton', ({ canGoBack }) => {
                const openDialog = document.querySelector('dialog[open]');
                if (openDialog) {
                    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

                    return;
                }
                if (document.documentElement.dataset.sidebarOpen === 'true') {
                    window.dispatchEvent(new CustomEvent('jura:close-sidebar'));

                    return;
                }
                if (canGoBack && window.history.length > 1) window.history.back();
                else App.minimizeApp().catch(() => App.exitApp());
            });
        },
    };
}
