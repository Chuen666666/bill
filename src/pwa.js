export function setupPwa() {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;

    const installButton = document.getElementById('install-button');
    const installHelp = document.getElementById('install-help');
    const standalone = window.matchMedia('(display-mode: standalone)');
    const appleMobile =
        /iPhone|iPad|iPod/u.test(navigator.userAgent) ||
        (/Macintosh/u.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    let promptEvent;
    let installed = false;

    function updateInstallButton() {
        installButton.hidden = installed || standalone.matches || navigator.standalone || !(promptEvent || appleMobile);
    }

    window.addEventListener('beforeinstallprompt', (event) => {
        event.preventDefault();
        promptEvent = event;
        updateInstallButton();
    });
    window.addEventListener('appinstalled', () => {
        installed = true;
        updateInstallButton();
    });
    standalone.addEventListener?.('change', updateInstallButton);
    installButton.addEventListener('click', async () => {
        if (!promptEvent) {
            installHelp.showModal();
            return;
        }
        const prompt = promptEvent;
        promptEvent = undefined;
        updateInstallButton();
        try {
            const {outcome} = await prompt.prompt();
            installed = outcome === 'accepted';
        } catch {
            document.getElementById('install-description').textContent = '請在瀏覽器選單中選擇安裝此網站。';
            installHelp.showModal();
        }
    });

    updateInstallButton();
    navigator.serviceWorker.register('/sw.js').catch((error) => {
        console.warn('Service worker registration failed', error);
    });
}
