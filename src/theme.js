export function setupTheme() {
    const root = document.documentElement;
    const choice = document.getElementById('theme-choice');
    const themeColor = document.querySelector('meta[name="theme-color"]');
    const preferred = window.matchMedia('(prefers-color-scheme: dark)');
    choice.value = root.dataset.themeChoice ?? 'system';

    function apply() {
        const dark = choice.value === 'dark' || (choice.value === 'system' && preferred.matches);
        root.dataset.theme = dark ? 'dark' : 'light';
        themeColor.content = getComputedStyle(root).getPropertyValue('--background').trim();
    }

    choice.addEventListener('change', () => {
        root.dataset.themeChoice = choice.value;
        apply();
        try {
            if (choice.value === 'system') localStorage.removeItem('bill-theme');
            else localStorage.setItem('bill-theme', choice.value);
        } catch {}
    });
    preferred.addEventListener?.('change', apply);
    apply();
}
