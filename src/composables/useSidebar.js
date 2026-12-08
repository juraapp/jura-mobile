import { ref, watch } from 'vue';

const isOpen = ref(false);

// The phone's back button closes the menu first (see bridge/device.js).
watch(isOpen, (open) => {
    document.documentElement.dataset.sidebarOpen = open ? 'true' : 'false';
});
window.addEventListener('jura:close-sidebar', () => {
    isOpen.value = false;
});

export function useSidebar() {
    const toggle = () => {
        isOpen.value = !isOpen.value;
    };

    const close = () => {
        isOpen.value = false;
    };

    return { isOpen, toggle, close };
}
