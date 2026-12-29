function enableCaretDrag(pad, input) {
    const caret = input.parentElement.querySelector('.amount-caret');
    const measure = document.createElement('canvas').getContext('2d');
    let pointerId = null;
    let anchorX;

    function stop() {
        const id = pointerId;
        pointerId = null;
        if (id !== null && pad.hasPointerCapture(id)) pad.releasePointerCapture(id);
        pad.classList.remove('is-tracking');
        input.classList.remove('is-tracking');
        caret.hidden = true;
    }

    function showCaret() {
        const style = getComputedStyle(input);
        measure.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
        const x = measure.measureText(input.value.slice(0, input.selectionStart)).width;
        const right = input.clientWidth - parseFloat(style.paddingRight);
        if (x < input.scrollLeft) input.scrollLeft = x;
        if (x > input.scrollLeft + right) input.scrollLeft = x - right;
        caret.style.left = Math.round(x - input.scrollLeft) + 'px';
        caret.hidden = false;
        input.classList.add('is-tracking');
    }

    pad.addEventListener('pointerdown', (event) => {
        if (!event.isPrimary || event.button !== 0 || pointerId !== null) return;
        event.preventDefault();
        pointerId = event.pointerId;
        anchorX = event.clientX;
        pad.setPointerCapture(pointerId);
        pad.classList.add('is-tracking');
        input.focus({preventScroll: true});
        input.setSelectionRange(input.selectionStart, input.selectionStart);
        if (measure) showCaret();
    });
    pad.addEventListener('pointermove', (event) => {
        if (pointerId !== event.pointerId) return;
        const stepWidth = 12;
        const steps = Math.trunc((event.clientX - anchorX) / stepWidth);
        if (!steps) return;
        const next = Math.max(0, Math.min(input.value.length, input.selectionStart + steps));
        input.setSelectionRange(next, next);
        anchorX += steps * stepWidth;
        if (measure) showCaret();
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        pad.addEventListener(type, (event) => {
            if (event.pointerId === pointerId) stop();
        });
    }
    // Keep the drag out of the browser's swipe gesture handling so the next keypad tap can click immediately.
    pad.addEventListener('touchstart', (event) => event.preventDefault(), {passive: false});
    pad.addEventListener('contextmenu', (event) => event.preventDefault());
    input.addEventListener('blur', stop);
    input.addEventListener('input', stop);
    return stop;
}

export function setupAmountKeypads() {
    const template = document.getElementById('amount-keypad');
    const compact = window.matchMedia('(max-width: 720px), (pointer: coarse)');

    for (const keypad of document.querySelectorAll('[data-amount-keypad]')) {
        const form = keypad.closest('form');
        const input = form.elements.amount;
        const submit = form.querySelector('.amount-submit');
        keypad.append(template.content.cloneNode(true));
        const stopCaretDrag = enableCaretDrag(keypad.querySelector('.caret-pad'), input);

        function syncKeyboard() {
            const useKeypad = compact.matches;
            if (!useKeypad) stopCaretDrag();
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
