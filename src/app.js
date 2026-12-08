import './css/app.css';
import '@fontsource/roboto/300.css';
import '@fontsource/roboto/400.css';
import '@fontsource/roboto/400-italic.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/500-italic.css';
import '@fontsource/roboto/700.css';

import { createInertiaApp, router } from '@inertiajs/vue3';
import { initFlowbite } from 'flowbite';
import { createApp, h } from 'vue';
import { createI18n } from 'vue-i18n';
import VueApexCharts from 'vue3-apexcharts';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar, Style } from '@capacitor/status-bar';
import { bootDevice } from '@/bridge/device';
import { initialPage, inertiaHttpClient, installDownloadLinks, installFetch } from '@/bridge/server';
import { useToast } from '@/composables/useToast';

// Flowbite's data-attribute widgets only auto-init on DOMContentLoaded; re-run after each visit.
router.on('navigate', () => initFlowbite());

const pages = import.meta.glob('./Pages/**/*.vue');

async function start() {
    const device = await bootDevice();
    installFetch();
    installDownloadLinks(() => useToast().push({ type: 'error', message: 'Could not create the file.' }));

    const page = await initialPage();

    await createInertiaApp({
        page,
        http: inertiaHttpClient,
        title: (title) => (title ? `${title} - Jura` : 'Jura'),
        resolve: (name) => {
            const loader = pages[`./Pages/${name}.vue`];
            if (!loader) throw new Error(`Page not found: ${name}`);

            return loader();
        },
        setup({ el, App, props, plugin }) {
            // The strings come with every page (shared "i18n" prop), exactly like on the server.
            const { locale, messages } = props.initialPage.props.i18n;
            const i18n = createI18n({
                legacy: false,
                locale,
                fallbackLocale: 'en',
                messages: { [locale]: messages },
                missingWarn: import.meta.env.DEV,
                fallbackWarn: false,
            });

            const syncLanguage = (event) => {
                const next = event.detail.page.props.i18n;
                if (next && i18n.global.locale.value !== next.locale) {
                    i18n.global.setLocaleMessage(next.locale, next.messages);
                    i18n.global.locale.value = next.locale;
                    document.documentElement.lang = next.locale;
                }
            };
            router.on('navigate', syncLanguage);
            router.on('success', syncLanguage);
            document.documentElement.lang = locale;

            return createApp({ render: () => h(App, props) })
                .use(plugin)
                .use(i18n)
                .component('apexchart', VueApexCharts)
                .mount(el);
        },
        progress: { color: '#2563eb', delay: 400 },
    });

    initFlowbite();
    device.afterMount(router);
}

start().catch((error) => {
    console.error(error);
    document.getElementById('app').innerHTML = `<div style="padding:24px;font-family:sans-serif"><h1>Jura could not start</h1><pre style="white-space:pre-wrap">${String(error?.stack ?? error)}</pre></div>`;
}).finally(() => {
    if (Capacitor.isNativePlatform()) SplashScreen.hide().catch(() => {});
});

if (Capacitor.isNativePlatform()) {
    const applyStatusBar = () => StatusBar.setStyle({ style: document.documentElement.classList.contains('dark') ? Style.Dark : Style.Light }).catch(() => {});
    applyStatusBar();
    window.addEventListener('theme-changed', applyStatusBar);
}

export { CapacitorApp };
