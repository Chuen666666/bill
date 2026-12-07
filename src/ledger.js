export const maximumAmount = 99_999_999;
export const number = new Intl.NumberFormat('zh-TW');

export const samples = [
    {id: 'sample-lin', person: '林怡君', amount: 4160},
    {id: 'sample-chen', person: '陳柏宇', amount: 2450},
    {id: 'sample-wang', person: '王小晴', amount: 1280}
];

export function personName(value) {
    return value.trim().replace(/\s+/gu, ' ');
}

export async function personKey(name) {
    const normalized = personName(name.normalize('NFKC')).toLowerCase();
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
    return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function sortPeople(people) {
    return [...people].sort((a, b) => b.amount - a.amount || a.person.localeCompare(b.person, 'zh-TW'));
}

export function validAmount(amount, minimum = 1) {
    return Number.isSafeInteger(amount) && amount >= minimum && amount <= maximumAmount;
}
