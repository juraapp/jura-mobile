// Delivers files the app produces (PDF and CSV reports, the import template, backups):
// on a phone they are written to the cache and handed to the share sheet ("Save to Files",
// Drive, email...); in a browser they download.
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

function toBase64(data) {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));

    return btoa(binary);
}

export async function deliverFile({ filename, mime, data }) {
    if (Capacitor.isNativePlatform()) {
        const written = await Filesystem.writeFile({ path: filename, directory: Directory.Cache, data: toBase64(data) });
        await Share.share({ title: filename, files: [written.uri], dialogTitle: filename }).catch((error) => {
            // Closing the share sheet without choosing anything is not an error.
            if (!/cancel/i.test(String(error?.message ?? error))) throw error;
        });

        return;
    }

    const blob = new Blob([data], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
