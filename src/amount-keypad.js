function enableCaretDrag(zero, input) {
    let pointerId = null;
    let anchorX;
    let anchorY;
    let holdTimer;
    let skipZero = false;

    function finish(event) {
        if (pointerId !== event.pointerId) return;
        clearTimeout(holdTimer);
        zero.classList.remove('is-tracking');
        pointerId = null;
    }

    zero.addEventListener('pointerdown', (event) => {
        if (!event.isPrimary || event.button !== 0) return;
        pointerId = event.pointerId;
        anchorX = event.clientX;
        anchorY = event.clientY;
        skipZero = false;
        zero.setPointerCapture(pointerId);
        holdTimer = setTimeout(() => {
            skipZero = true;
            zero.classList.add('is-tracking');
            input.focus({preventScroll: true});
        }, 350);
    });
    zero.addEventListener('pointermove', (event) => {
        if (pointerId !== event.pointerId) return;
        const distance = event.clientX - anchorX;
        if (!zero.classList.contains('is-tracking')) {
            if (Math.hypot(distance, event.clientY - anchorY) > 8) {
                clearTimeout(holdTimer);
                skipZero = true;
            }
            return;
        }
        const stepWidth = 12;
        const steps = Math.trunc(distance / stepWidth);
        if (!steps) return;
        const start = steps < 0 ? input.selectionStart : input.selectionEnd;
        const next = Math.max(0, Math.min(input.value.length, start + steps));
        input.setSelectionRange(next, next);
        anchorX += steps * stepWidth;
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) zero.addEventListener(type, finish);
    zero.addEventListener('contextmenu', (event) => event.preventDefault());
    zero.addEventListener('click', (event) => {
        // A completed hold can still produce a native click. Keyboard clicks should always type zero.
        if (skipZero && event.detail !== 0) event.stopPropagation();
    });
}

export function setupAmountKeypads() {
    const template = document.getElementById('amount-keypad');
    const compact = window.matchMedia('(max-width: 720px), (pointer: coarse)');

    for (const keypad of document.querySelectorAll('[data-amount-keypad]')) {
        const form = keypad.closest('form');
        const input = form.elements.amount;
        const submit = form.querySelector('.amount-submit');
        keypad.append(template.content.cloneNode(true));
        enableCaretDrag(keypad.querySelector('.key-zero'), input);

        function syncKeyboard() {
            const useKeypad = compact.matches;
            keypad.hidden = !useKeypad;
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
