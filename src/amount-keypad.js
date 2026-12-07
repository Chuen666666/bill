export function setupAmountKeypads() {
    const template = document.getElementById('amount-keypad');
    const compact = window.matchMedia('(max-width: 720px), (pointer: coarse)');

    for (const keypad of document.querySelectorAll('[data-amount-keypad]')) {
        const input = keypad.closest('form').elements.amount;
        keypad.append(template.content.cloneNode(true));

        function syncKeyboard() {
            keypad.hidden = !compact.matches;
            input.inputMode = compact.matches ? 'none' : 'text';
        }

        // Keep the caret in the expression when a pointer taps a key.
        keypad.addEventListener('pointerdown', (event) => {
            if (event.target.closest('[data-key]')) event.preventDefault();
        });
        keypad.addEventListener('click', (event) => {
            const key = event.target.closest('[data-key]')?.dataset.key;
            if (!key) return;
            input.focus({preventScroll: true});
            const start = input.selectionStart;
            const end = input.selectionEnd;
            if (key === 'clear') input.setRangeText('', 0, input.value.length, 'end');
            else if (key === 'delete')
                input.setRangeText('', start === end ? Math.max(0, start - 1) : start, end, 'end');
            else if (input.value.length - (end - start) < input.maxLength) input.setRangeText(key, start, end, 'end');
            input.dispatchEvent(new Event('input', {bubbles: true}));
        });
        compact.addEventListener('change', syncKeyboard);
        syncKeyboard();
    }
}
