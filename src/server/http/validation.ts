import * as D from '../support/date';
import { getLocale } from '../support/lang';

/**
 * A small port of Laravel's validator, covering the rules Jura's Form Requests use, with
 * Laravel's own English messages (and Spanish ones). Errors are keyed by field, first message wins
 * in the Inertia error bag exactly like Laravel's.
 */

export type RuleFn = (attribute: string, value: unknown, fail: (message: string) => void, data: Record<string, any>) => void;
export type Rule = string | RuleFn | ExistsRule | ConditionalRule;

export interface ExistsRule {
    kind: 'exists' | 'unique' | 'not_in_values';
    check: (value: unknown) => boolean;
}

export interface ConditionalRule {
    kind: 'required_if';
    when: () => boolean;
}

export const requiredIf = (when: boolean | (() => boolean)): ConditionalRule => ({
    kind: 'required_if',
    when: typeof when === 'function' ? when : () => when,
});

export const exists = (check: (value: unknown) => boolean): ExistsRule => ({ kind: 'exists', check });
export const unique = (check: (value: unknown) => boolean): ExistsRule => ({ kind: 'unique', check });
export const notIn = (values: unknown[]): ExistsRule => ({
    kind: 'not_in_values',
    check: (value) => !values.map(String).includes(String(value)),
});

export class ValidationError extends Error {
    constructor(readonly errors: Record<string, string[]>) {
        super(Object.values(errors)[0]?.[0] ?? 'The given data was invalid.');
    }
}

const MESSAGES: Record<string, Record<string, string>> = {
    en: {
        required: 'The :attribute field is required.',
        string: 'The :attribute field must be a string.',
        'max.string': 'The :attribute field must not be greater than :max characters.',
        'max.numeric': 'The :attribute field must not be greater than :max.',
        'max.array': 'The :attribute field must not have more than :max items.',
        'min.string': 'The :attribute field must be at least :min characters.',
        'min.numeric': 'The :attribute field must be at least :min.',
        'min.array': 'The :attribute field must have at least :min items.',
        'between.numeric': 'The :attribute field must be between :min and :max.',
        integer: 'The :attribute field must be an integer.',
        numeric: 'The :attribute field must be a number.',
        'gt.numeric': 'The :attribute field must be greater than :value.',
        'size.string': 'The :attribute field must be :size characters.',
        in: 'The selected :attribute is invalid.',
        not_in: 'The selected :attribute is invalid.',
        enum: 'The selected :attribute is invalid.',
        exists: 'The selected :attribute is invalid.',
        unique: 'The :attribute has already been taken.',
        date: 'The :attribute field must be a valid date.',
        date_format: 'The :attribute field must match the format :format.',
        after: 'The :attribute field must be a date after :date.',
        different: 'The :attribute field and :other must be different.',
        boolean: 'The :attribute field must be true or false.',
        array: 'The :attribute field must be an array.',
        email: 'The :attribute field must be a valid email address.',
        lowercase: 'The :attribute field must be lowercase.',
        url: 'The :attribute field must be a valid URL.',
        regex: 'The :attribute field format is invalid.',
        confirmed: 'The :attribute field confirmation does not match.',
        required_with: 'The :attribute field is required when :values is present.',
        required_without: 'The :attribute field is required when :values is not present.',
        current_password: 'The password is incorrect.',
        accepted: 'The :attribute field must be accepted.',
    },
    es: {
        required: 'El campo :attribute es obligatorio.',
        string: 'El campo :attribute debe ser un texto.',
        'max.string': 'El campo :attribute no debe tener más de :max caracteres.',
        'max.numeric': 'El campo :attribute no debe ser mayor que :max.',
        'max.array': 'El campo :attribute no debe tener más de :max elementos.',
        'min.string': 'El campo :attribute debe tener al menos :min caracteres.',
        'min.numeric': 'El campo :attribute debe ser al menos :min.',
        'min.array': 'El campo :attribute debe tener al menos :min elementos.',
        'between.numeric': 'El campo :attribute debe estar entre :min y :max.',
        integer: 'El campo :attribute debe ser un número entero.',
        numeric: 'El campo :attribute debe ser un número.',
        'gt.numeric': 'El campo :attribute debe ser mayor que :value.',
        'size.string': 'El campo :attribute debe tener :size caracteres.',
        in: 'El :attribute seleccionado no es válido.',
        not_in: 'El :attribute seleccionado no es válido.',
        enum: 'El :attribute seleccionado no es válido.',
        exists: 'El :attribute seleccionado no es válido.',
        unique: 'El :attribute ya está en uso.',
        date: 'El campo :attribute debe ser una fecha válida.',
        date_format: 'El campo :attribute debe tener el formato :format.',
        after: 'El campo :attribute debe ser una fecha posterior a :date.',
        different: 'Los campos :attribute y :other deben ser diferentes.',
        boolean: 'El campo :attribute debe ser verdadero o falso.',
        array: 'El campo :attribute debe ser una lista.',
        email: 'El campo :attribute debe ser un correo electrónico válido.',
        lowercase: 'El campo :attribute debe estar en minúsculas.',
        url: 'El campo :attribute debe ser una URL válida.',
        regex: 'El formato del campo :attribute no es válido.',
        confirmed: 'La confirmación del campo :attribute no coincide.',
        required_with: 'El campo :attribute es obligatorio cuando :values está presente.',
        required_without: 'El campo :attribute es obligatorio cuando :values no está presente.',
        current_password: 'La contraseña es incorrecta.',
        accepted: 'Debes aceptar el campo :attribute.',
    },
};

function message(key: string, replacements: Record<string, string | number>): string {
    const catalog = MESSAGES[getLocale()] ?? MESSAGES.en;
    let line = catalog[key] ?? MESSAGES.en[key] ?? key;
    for (const [name, value] of Object.entries(replacements).sort(([a], [b]) => b.length - a.length)) {
        line = line.split(`:${name}`).join(String(value));
    }

    return line;
}

/** Laravel's display name for an attribute: "account_id" -> "account id". */
function attributeName(attribute: string): string {
    return attribute.replaceAll('_', ' ');
}

const isNumericValue = (value: unknown) => typeof value === 'number'
    ? Number.isFinite(value)
    : typeof value === 'string' && /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(value);

const isIntegerValue = (value: unknown) => typeof value === 'number'
    ? Number.isInteger(value)
    : typeof value === 'string' && /^\s*[+-]?\d+\s*$/.test(value);

const isEmptyValue = (value: unknown) => value === null || value === undefined
    || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);

/** ConvertEmptyStringsToNull + TrimStrings, applied to every request like Laravel's global middleware. */
export function sanitize(input: unknown, key = ''): unknown {
    if (typeof input === 'string') {
        // Passwords are never trimmed; a space is a valid thousands separator (the web app's TrimStrings loses it).
        if (['password', 'password_confirmation', 'current_password', 'thousands_separator'].includes(key)) return input === '' ? null : input;
        const trimmed = input.trim();

        return trimmed === '' ? null : trimmed;
    }
    if (Array.isArray(input)) return input.map((item) => sanitize(item));
    if (input && typeof input === 'object' && !(input instanceof Blob)) {
        return Object.fromEntries(Object.entries(input).map(([name, value]) => [name, sanitize(value, name)]));
    }

    return input;
}

function getPath(data: Record<string, any>, path: string): { present: boolean; value: unknown } {
    let node: any = data;
    for (const segment of path.split('.')) {
        if (node === null || typeof node !== 'object' || !(segment in node)) return { present: false, value: undefined };
        node = node[segment];
    }

    return { present: true, value: node };
}

/** Expands "lines.*.item_id" into the concrete paths present in the data. */
function expand(pattern: string, data: Record<string, any>): string[] {
    if (!pattern.includes('*')) return [pattern];
    const [head, ...rest] = pattern.split('.*');
    const container = getPath(data, head).value;
    if (!Array.isArray(container) && (container === null || typeof container !== 'object')) return [];
    const keys = Array.isArray(container) ? container.map((_, index) => String(index)) : Object.keys(container);

    return keys.flatMap((key) => expand(`${head}.${key}${rest.join('.*')}`, data));
}

function setPath(target: Record<string, any>, path: string, val: unknown): void {
    const segments = path.split('.');
    let node = target;
    segments.forEach((segment, index) => {
        if (index === segments.length - 1) {
            node[segment] = val;

            return;
        }
        const nextIsIndex = /^\d+$/.test(segments[index + 1]);
        node[segment] ??= nextIsIndex ? [] : {};
        node = node[segment];
    });
}

export type Rules = Record<string, Rule[]>;

/**
 * Validates and returns only the validated keys (like $request->validated()).
 * Throws ValidationError with every failing field.
 */
export function validate(input: Record<string, any>, rules: Rules): Record<string, any> {
    const data = input ?? {};
    const errors: Record<string, string[]> = {};
    const validated: Record<string, any> = {};

    for (const [pattern, ruleList] of Object.entries(rules)) {
        for (const attribute of expand(pattern, data)) {
            const { present, value } = getPath(data, attribute);
            const fail = (text: string) => {
                errors[attribute] ??= [];
                errors[attribute].push(text);
            };
            const strings = ruleList.filter((rule): rule is string => typeof rule === 'string');
            const names = strings.map((rule) => rule.split(':')[0]);
            const nullable = names.includes('nullable');
            const numeric = names.includes('numeric') || names.includes('integer');
            const isArray = names.includes('array');
            const label = attributeName(attribute);

            // Implicit rules: run even when the field is missing or empty.
            let required = names.includes('required');
            for (const rule of ruleList) {
                if (typeof rule === 'object' && rule.kind === 'required_if' && rule.when()) required = true;
            }
            for (const rule of strings) {
                const [name, parameter = ''] = rule.split(':');
                if (name === 'required_with' && parameter.split(',').some((other) => !isEmptyValue(getPath(data, other).value))) required = true;
                if (name === 'required_without' && parameter.split(',').some((other) => isEmptyValue(getPath(data, other).value))) required = true;
            }

            if (isEmptyValue(value)) {
                if (required) {
                    const conditional = strings.find((rule) => rule.startsWith('required_with:') || rule.startsWith('required_without:'));
                    if (conditional && !names.includes('required')) {
                        const [name, parameter] = conditional.split(':');
                        fail(message(name, { attribute: label, values: parameter.split(',').map(attributeName).join(' / ') }));
                    } else {
                        fail(message('required', { attribute: label }));
                    }
                    continue;
                }
                if (present) setPath(validated, attribute, value ?? null);
                if (value === null || value === undefined || nullable || !present) continue;
                if (typeof value === 'string' && value.trim() === '') continue;
                if (Array.isArray(value) && value.length === 0) {
                    if (!isArray && !nullable) continue;
                }
            }

            let failed = false;
            const failOnce = (text: string) => {
                if (!failed) fail(text);
                failed = true;
            };

            for (const rule of ruleList) {
                if (failed) break;
                if (typeof rule === 'function') {
                    rule(attribute, value, failOnce, data);
                    continue;
                }
                if (typeof rule === 'object') {
                    if (rule.kind === 'exists' && !rule.check(value)) failOnce(message('exists', { attribute: label }));
                    if (rule.kind === 'unique' && !rule.check(value)) failOnce(message('unique', { attribute: label }));
                    if (rule.kind === 'not_in_values' && !rule.check(value)) failOnce(message('not_in', { attribute: label }));
                    continue;
                }

                const [name, parameter = ''] = rule.split(/:(.*)/s);
                const params = parameter.split(',');
                switch (name) {
                    case 'string':
                        if (typeof value !== 'string') failOnce(message('string', { attribute: label }));
                        break;
                    case 'integer':
                        if (!isIntegerValue(value)) failOnce(message('integer', { attribute: label }));
                        break;
                    case 'numeric':
                        if (!isNumericValue(value)) failOnce(message('numeric', { attribute: label }));
                        break;
                    case 'boolean':
                        if (![true, false, 0, 1, '0', '1'].includes(value as never)) failOnce(message('boolean', { attribute: label }));
                        break;
                    case 'array':
                        if (!Array.isArray(value) && (value === null || typeof value !== 'object')) failOnce(message('array', { attribute: label }));
                        break;
                    case 'max': {
                        const limit = Number(params[0]);
                        if (Array.isArray(value)) {
                            if (value.length > limit) failOnce(message('max.array', { attribute: label, max: limit }));
                        } else if (numeric) {
                            if (Number(value) > limit) failOnce(message('max.numeric', { attribute: label, max: limit }));
                        } else if ([...String(value)].length > limit) {
                            failOnce(message('max.string', { attribute: label, max: limit }));
                        }
                        break;
                    }
                    case 'min': {
                        const limit = Number(params[0]);
                        if (Array.isArray(value)) {
                            if (value.length < limit) failOnce(message('min.array', { attribute: label, min: limit }));
                        } else if (numeric) {
                            if (Number(value) < limit) failOnce(message('min.numeric', { attribute: label, min: limit }));
                        } else if ([...String(value)].length < limit) {
                            failOnce(message('min.string', { attribute: label, min: limit }));
                        }
                        break;
                    }
                    case 'between':
                        if (Number(value) < Number(params[0]) || Number(value) > Number(params[1])) {
                            failOnce(message('between.numeric', { attribute: label, min: params[0], max: params[1] }));
                        }
                        break;
                    case 'gt':
                        if (!(isNumericValue(value) && Number(value) > Number(params[0]))) failOnce(message('gt.numeric', { attribute: label, value: params[0] }));
                        break;
                    case 'size':
                        if ([...String(value)].length !== Number(params[0])) failOnce(message('size.string', { attribute: label, size: params[0] }));
                        break;
                    case 'in':
                        if (!params.includes(String(value))) failOnce(message('in', { attribute: label }));
                        break;
                    case 'not_in':
                        if (params.includes(String(value))) failOnce(message('not_in', { attribute: label }));
                        break;
                    case 'date':
                        if (!D.isValidDate(value)) failOnce(message('date', { attribute: label }));
                        break;
                    case 'date_format':
                        if (parameter === 'H:i' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(value))) failOnce(message('date_format', { attribute: label, format: parameter }));
                        break;
                    case 'after': {
                        const other = params[0] === 'today' ? D.today() : D.parseDate(getPath(data, params[0]).value) ?? D.parseDate(params[0]);
                        const date = D.parseDate(value);
                        if (!date || !other || !(date > other)) failOnce(message('after', { attribute: label, date: params[0] === 'today' ? 'today' : attributeName(params[0]) }));
                        break;
                    }
                    case 'different':
                        if (String(getPath(data, params[0]).value) === String(value)) failOnce(message('different', { attribute: label, other: attributeName(params[0]) }));
                        break;
                    case 'email':
                        if (!/^[^\s@]+@[^\s@]+$/.test(String(value))) failOnce(message('email', { attribute: label }));
                        break;
                    case 'lowercase':
                        if (String(value) !== String(value).toLowerCase()) failOnce(message('lowercase', { attribute: label }));
                        break;
                    case 'url':
                        try {
                            const url = new URL(String(value));
                            if (!/^https?:$|^ftp:$|^mailto:$/.test(url.protocol)) failOnce(message('url', { attribute: label }));
                        } catch {
                            failOnce(message('url', { attribute: label }));
                        }
                        break;
                    case 'regex': {
                        const match = /^\/(.*)\/([a-z]*)$/s.exec(parameter);
                        if (match && !new RegExp(match[1], match[2]).test(String(value))) failOnce(message('regex', { attribute: label }));
                        break;
                    }
                    case 'confirmed':
                        if (getPath(data, `${attribute}_confirmation`).value !== value) failOnce(message('confirmed', { attribute: label }));
                        break;
                    case 'accepted':
                        if (![true, 1, '1', 'yes', 'on', 'true'].includes(value as never)) failOnce(message('accepted', { attribute: label }));
                        break;
                    case 'enum':
                        if (!params.includes(String(value))) failOnce(message('enum', { attribute: label }));
                        break;
                    default:
                        break;
                }
            }

            if (!failed && present) setPath(validated, attribute, value);
        }
    }

    if (Object.keys(errors).length) throw new ValidationError(errors);

    return validated;
}

/** Rule.enum(...) as a rule string. */
export function enumRule(values: readonly string[]): string {
    return `enum:${values.join(',')}`;
}

/** Throws a single-field validation error (like back()->withErrors()). */
export function fail(field: string, text: string): never {
    throw new ValidationError({ [field]: [text] });
}
