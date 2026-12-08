import en from '../../lang/en.json';
import es from '../../lang/es.json';
import mobile from '../../lang/mobile.json';

/**
 * Laravel's __() / trans_choice() over the same lang/{locale} files the web app uses
 * (converted to JSON by scripts/dump-lang.php).
 */

type Messages = Record<string, unknown>;

/** Jura's strings plus the phone-only ones under ui.mobile. */
function withMobile(base: Messages, extra: Messages): Messages {
    const ui = (base.ui ?? {}) as Messages;
    const shell = (ui.shell ?? {}) as Messages;
    // "Export my data" (a placeholder on the web) is the backup page on the phone.
    const nav = { ...((shell.nav ?? {}) as Messages), export_data: (extra.backup as Messages).title };

    return { ...base, ui: { ...ui, shell: { ...shell, nav }, mobile: extra } };
}

const catalogs: Record<string, Messages> = {
    en: withMobile(en as Messages, (mobile as Record<string, Messages>).en),
    es: withMobile(es as Messages, (mobile as Record<string, Messages>).es),
};

let currentLocale = 'en';

export function setLocale(locale: string | null | undefined): void {
    if (locale && catalogs[locale]) currentLocale = locale;
}

export function getLocale(): string {
    return currentLocale;
}

export function catalog(locale: string): Messages {
    return catalogs[locale] ?? catalogs.en;
}

function lookup(key: string, locale: string): unknown {
    let node: unknown = catalog(locale);
    for (const segment of key.split('.')) {
        if (node === null || typeof node !== 'object' || !(segment in (node as Messages))) return undefined;
        node = (node as Messages)[segment];
    }

    return node;
}

export type Replacements = Record<string, string | number | null | undefined>;

function replace(line: string, replacements: Replacements): string {
    const keys = Object.keys(replacements).sort((a, b) => b.length - a.length);
    let result = line;
    for (const key of keys) {
        const value = String(replacements[key] ?? '');
        result = result
            .split(`:${key.charAt(0).toUpperCase()}${key.slice(1)}`).join(value.charAt(0).toUpperCase() + value.slice(1))
            .split(`:${key.toUpperCase()}`).join(value.toUpperCase())
            .split(`:${key}`).join(value);
    }

    return result;
}

/** Translates a key such as "transactions.saved"; returns the key itself when it is missing. */
export function __(key: string, replacements: Replacements = {}, locale?: string): string {
    const lang = locale ?? currentLocale;
    let line = lookup(key, lang);
    if (typeof line !== 'string') line = lookup(key, 'en');
    if (typeof line !== 'string') return key;

    return replace(line, replacements);
}

/** A whole translated group, e.g. trans('messages.csv') returns the csv labels object. */
export function trans(key: string, locale?: string): unknown {
    const lang = locale ?? currentLocale;

    return lookup(key, lang) ?? lookup(key, 'en');
}

/** Laravel's pluralization: "{1} :count movement|[2,*] :count movements" or "one|many". */
export function transChoice(key: string, count: number, replacements: Replacements = {}, locale?: string): string {
    const line = __(key, {}, locale);
    const segments = line.split('|');
    let chosen: string | null = null;

    for (const segment of segments) {
        const exact = /^\s*\{(\d+)\}\s*(.*)$/s.exec(segment);
        if (exact) {
            if (Number(exact[1]) === count) chosen = exact[2];
            continue;
        }
        const range = /^\s*\[(\d+|\*),(\d+|\*)\]\s*(.*)$/s.exec(segment);
        if (range) {
            const low = range[1] === '*' ? -Infinity : Number(range[1]);
            const high = range[2] === '*' ? Infinity : Number(range[2]);
            if (count >= low && count <= high) chosen = range[3];
            continue;
        }
    }

    if (chosen === null) {
        const plain = segments.map((segment) => segment.replace(/^\s*(\{\d+\}|\[[^\]]+\])\s*/, ''));
        chosen = plain.length > 1 && count !== 1 ? plain[1] : plain[0];
    }

    return replace(chosen.trim(), { count, ...replacements });
}
