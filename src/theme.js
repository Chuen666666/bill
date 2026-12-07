export function setupTheme() {
    const root = document.documentElement;
    const toggle = document.getElementById('theme-toggle');
    const sun = document.getElementById('theme-sun');
    const moon = document.getElementById('theme-moon');
    const themeColor = document.querySelector('meta[name="theme-color"]');
    const preferred = window.matchMedia('(prefers-color-scheme: dark)');

    function apply() {
        const choice = root.dataset.themeChoice;
        const dark = choice === 'dark' || (choice === 'system' && preferred.matches);
        root.dataset.theme = dark ? 'dark' : 'light';
        themeColor.content = getComputedStyle(root).getPropertyValue('--background').trim();
        sun.hidden = !dark;
        moon.hidden = dark;
        const label = dark ? '切換為淺色模式' : '切換為深色模式';
        toggle.setAttribute('aria-label', label);
        toggle.title = label;
    }

    toggle.addEventListener('click', () => {
        const choice = root.dataset.theme === 'dark' ? 'light' : 'dark';
        root.dataset.themeChoice = choice;
        apply();
        try {
            localStorage.setItem('bill-theme', choice);
        } catch {}
    });
    preferred.addEventListener?.('change', apply);
    apply();
}
