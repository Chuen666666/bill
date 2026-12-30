(() => {
    const root = document.documentElement;
    let choice = 'system';
    try {
        const saved = localStorage.getItem('bill-theme');
        if (saved === 'light' || saved === 'dark') choice = saved;
    } catch {}
    const dark = choice === 'dark' || (choice === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    root.dataset.themeChoice = choice;
    root.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]').content = dark ? '#17201d' : '#f3f1e9';
})();
