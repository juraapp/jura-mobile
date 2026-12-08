<script setup>
import { computed } from 'vue';
import { Link, usePage } from '@inertiajs/vue3';
import DynamicIcon from '@/Components/DynamicIcon.vue';
import { useSidebar } from '@/composables/useSidebar';
import { useTransactionModal } from '@/composables/useTransactionModal';
import { dashboard } from '@/routes';
import { index as transactionsIndex } from '@/routes/transactions';
import { index as bucketsIndex } from '@/routes/buckets';

// Phone-only tab bar: the everyday screens, a big "add" button and the full menu.
const page = usePage();
const { toggle: toggleMenu, isOpen } = useSidebar();
const { open: openTransactionModal } = useTransactionModal();

const path = computed(() => page.url.split('?')[0]);
const tabs = [
    { label: 'ui.mobile.nav.home', href: dashboard.url(), icon: 'home', match: (url) => url === '/dashboard' },
    { label: 'ui.mobile.nav.transactions', href: transactionsIndex.url(), icon: 'list-bullet', match: (url) => url.startsWith('/finances') },
];
const right = [
    { label: 'ui.mobile.nav.buckets', href: bucketsIndex.url(), icon: 'chart-pie', match: (url) => url.startsWith('/planning/buckets') },
];
</script>

<template>
    <nav
        class="fixed inset-x-0 bottom-0 z-30 border-t border-gray-200 bg-white/95 pb-safe-bottom backdrop-blur lg:hidden dark:border-gray-700 dark:bg-gray-800/95"
        :aria-label="$t('ui.mobile.nav.menu')"
    >
        <div class="mx-auto grid h-16 max-w-md grid-cols-5">
            <Link
                v-for="tab in tabs"
                :key="tab.label"
                :href="tab.href"
                class="flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium"
                :class="tab.match(path) && !isOpen ? 'text-primary-600 dark:text-primary-400' : 'text-gray-500 dark:text-gray-400'"
            >
                <DynamicIcon :name="tab.icon" class="h-6 w-6" />
                {{ $t(tab.label) }}
            </Link>

            <div class="flex items-center justify-center">
                <button
                    type="button"
                    class="-mt-6 flex h-14 w-14 items-center justify-center rounded-full bg-primary-600 text-white shadow-lg ring-4 ring-white active:bg-primary-700 dark:ring-gray-800"
                    @click="openTransactionModal(null, 'expense')"
                >
                    <DynamicIcon name="plus" class="h-7 w-7" />
                    <span class="sr-only">{{ $t('ui.mobile.nav.add') }}</span>
                </button>
            </div>

            <Link
                v-for="tab in right"
                :key="tab.label"
                :href="tab.href"
                class="flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium"
                :class="tab.match(path) && !isOpen ? 'text-primary-600 dark:text-primary-400' : 'text-gray-500 dark:text-gray-400'"
            >
                <DynamicIcon :name="tab.icon" class="h-6 w-6" />
                {{ $t(tab.label) }}
            </Link>

            <button
                type="button"
                class="flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium"
                :class="isOpen ? 'text-primary-600 dark:text-primary-400' : 'text-gray-500 dark:text-gray-400'"
                @click="toggleMenu"
            >
                <DynamicIcon name="squares-2x2" class="h-6 w-6" />
                {{ $t('ui.mobile.nav.menu') }}
            </button>
        </div>
    </nav>
</template>
