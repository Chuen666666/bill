export function setupAmountKeypads() {
    const template = document.getElementById('amount-keypad');
    const caretTemplate = document.getElementById('amount-caret');
    const compact = window.matchMedia('(max-width: 720px), (pointer: coarse)');

    for (const keypad of document.querySelectorAll('[data-amount-keypad]')) {
        const form = keypad.closest('form');
        const input = form.elements.amount;
        const caret = form.querySelector('[data-amount-caret]');
        const submit = form.querySelector('.amount-submit');
        keypad.append(template.content.cloneNode(true));
        caret.append(caretTemplate.content.cloneNode(true));

        function syncKeyboard() {
            const useKeypad = compact.matches;
            keypad.hidden = !useKeypad;
            caret.hidden = keypad.hidden;
            input.inputMode = useKeypad ? 'none' : 'text';
            // Use the same submit button in both layouts to preserve validation and pending state.
            const submitContainer = useKeypad ? keypad : form;
            if (submit.parentElement !== submitContainer) submitContainer.append(submit);
        }

        // Keep the caret in the expression when a pointer taps a key.
        form.addEventListener('pointerdown', (event) => {
            if (event.target.closest('[data-key]')) event.preventDefault();
        });
        form.addEventListener('click', (event) => {
            const key = event.target.closest('[data-key]')?.dataset.key;
            if (!key) return;
            input.focus({preventScroll: true});
            const start = input.selectionStart;
            const end = input.selectionEnd;
            if (key === 'left' || key === 'right') {
                let next = key === 'left' ? start : end;
                if (start === end) next += key === 'left' ? -1 : 1;
                const position = Math.max(0, Math.min(input.value.length, next));
                input.setSelectionRange(position, position);
                return;
            }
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
