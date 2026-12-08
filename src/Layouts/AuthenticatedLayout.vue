<script setup>
import Sidebar from '@/Components/Sidebar.vue';
import Topbar from '@/Components/Topbar.vue';
import BottomNav from '@/Components/BottomNav.vue';
import ToastContainer from '@/Components/ToastContainer.vue';
import GlobalTransactionModal from '@/Components/GlobalTransactionModal.vue';
</script>

<template>
    <div class="flex h-[100dvh] overflow-hidden bg-gray-50 dark:bg-gray-900">
        <Sidebar />

        <div class="flex min-w-0 flex-1 flex-col">
            <Topbar />

            <main class="flex-1 overflow-y-auto overscroll-contain pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-0" scroll-region>
                <header v-if="$slots.header" class="border-b border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800">
                    <div class="mx-auto max-w-7xl px-4 py-4 sm:px-6 sm:py-6 lg:px-8">
                        <slot name="header" />
                    </div>
                </header>

                <slot />
            </main>
        </div>
    </div>

    <BottomNav />
    <ToastContainer />
    <GlobalTransactionModal />
</template>
