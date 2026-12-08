<script setup>
import ApplicationLogo from '@/Components/ApplicationLogo.vue';
import { Link } from '@inertiajs/vue3';
</script>

<template>
    <div
        class="flex min-h-[100dvh] flex-col items-center bg-gray-100 pb-safe-bottom pt-[calc(2.5rem+env(safe-area-inset-top))] sm:justify-center sm:pt-0 dark:bg-gray-900"
    >
        <div>
            <Link href="/">
                <ApplicationLogo class="h-16 w-16 fill-current text-primary-600 dark:text-primary-400" />
            </Link>
        </div>

        <p class="mt-3 text-2xl font-semibold text-gray-900 dark:text-white">Jura</p>

        <div
            class="mt-6 w-full overflow-hidden bg-white px-6 py-6 shadow-md sm:max-w-md sm:rounded-lg dark:bg-gray-800"
        >
            <slot />
        </div>
    </div>
</template>
