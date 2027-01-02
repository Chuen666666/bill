import {signedNumber} from './ledger.js';

export const defaultRecordMode = 'standard';

export const recordModeHints = new Map([
    [defaultRecordMode, '正數我多欠對方，負數對方多欠我。'],
    ['reversed', '正數對方多欠我，負數我多欠對方。'],
    ['buttons', '請輸入正數，並選擇欠款方向。']
]);

const unsignedNumber = new Intl.NumberFormat('zh-TW', {maximumFractionDigits: 2, signDisplay: 'never'});

export function recordNumber(amount, mode) {
    if (mode === 'buttons') return unsignedNumber.format(amount);
    return signedNumber.format(mode === 'reversed' ? -amount : amount);
}

export function recordDirection(amount, adjustment = false) {
    if (amount > 0) return adjustment ? '我多欠對方' : '我欠對方';
    if (amount < 0) return adjustment ? '對方多欠我' : '對方欠我';
    return '';
}

export function recordMoney(amount, mode, adjustment = false) {
    const direction = mode === 'buttons' ? recordDirection(amount, adjustment) : '';
    return (direction ? direction + ' · ' : '') + 'NT$ ' + recordNumber(amount, mode);
}
