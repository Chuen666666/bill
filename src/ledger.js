const maximumAmount = 99_999_999;
const centsPerDollar = 100;
export const number = new Intl.NumberFormat('zh-TW', {maximumFractionDigits: 2});
export const signedNumber = new Intl.NumberFormat('zh-TW', {maximumFractionDigits: 2, signDisplay: 'exceptZero'});

export function personName(value) {
    return value.trim().replace(/\s+/gu, ' ');
}

export async function personKey(name) {
    return makeKey(personName(name.normalize('NFKC')).toLowerCase());
}

export async function makeKey(value) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function googleEmail(value) {
    return value.trim().toLowerCase();
}

export function sortPeople(people, label = (entry) => entry.person) {
    return [...people].sort(
        (a, b) => Math.abs(b.amount) - Math.abs(a.amount) || label(a).localeCompare(label(b), 'zh-TW')
    );
}

export function isSharedByOther(entry, uid) {
    return entry.kind === 'shared' && entry.ownerUid !== uid;
}

// In storage, a shared balance is signed from the owner's perspective.
export function relativeAmount(entry, uid, amount = entry.amount) {
    return isSharedByOther(entry, uid) ? 0 - amount : amount;
}

export function sumAmounts(amounts) {
    return amounts.reduce((cents, amount) => cents + Math.round(amount * centsPerDollar), 0) / centsPerDollar;
}

export function validAmount(amount, {allowZero = true} = {}) {
    return (
        Number.isFinite(amount) &&
        Math.abs(amount) <= maximumAmount &&
        (allowZero || amount !== 0) &&
        Math.round(amount * centsPerDollar) / centsPerDollar === amount
    );
}

export function calculateAmount(value) {
    if (value.length > 120) return NaN;
    const expression = value.normalize('NFKC').replaceAll('×', '*').replaceAll('÷', '/').replaceAll('−', '-');
    const tokens = expression.match(/\d+\.?\d*|\.\d+|\S/gu) ?? [];
    let index = 0;

    function take(token) {
        if (tokens[index] !== token) return false;
        index++;
        return true;
    }

    // Keep intermediate values as fractions so decimal arithmetic stays exact.
    function factor() {
        if (take('+')) return factor();
        if (take('-')) {
            const [numerator, denominator] = factor();
            return [-numerator, denominator];
        }
        if (take('(')) {
            const value = sum();
            if (!take(')')) throw new SyntaxError();
            return value;
        }
        const token = tokens[index++];
        if (!/^(?:\d+\.?\d*|\.\d+)$/u.test(token ?? '')) throw new SyntaxError();
        const [whole, decimal = ''] = token.split('.');
        return [BigInt(whole + decimal), 10n ** BigInt(decimal.length)];
    }

    function product() {
        let [numerator, denominator] = factor();
        while (tokens[index] === '*' || tokens[index] === '/') {
            const operator = tokens[index++];
            const [rightNumerator, rightDenominator] = factor();
            if (operator === '*') {
                numerator *= rightNumerator;
                denominator *= rightDenominator;
            } else {
                if (rightNumerator === 0n) throw new SyntaxError();
                numerator *= rightDenominator;
                denominator *= rightNumerator;
            }
        }
        return [numerator, denominator];
    }

    function sum() {
        let [numerator, denominator] = product();
        while (tokens[index] === '+' || tokens[index] === '-') {
            const operator = tokens[index++];
            const [rightNumerator, rightDenominator] = product();
            const signed = operator === '+' ? rightNumerator : -rightNumerator;
            numerator = numerator * rightDenominator + signed * denominator;
            denominator *= rightDenominator;
        }
        return [numerator, denominator];
    }

    try {
        const [numerator, denominator] = sum();
        const cents = numerator * BigInt(centsPerDollar);
        if (index === tokens.length && cents % denominator === 0n) return Number(cents / denominator) / centsPerDollar;
    } catch {}
    return NaN;
}
