<script setup>
import { ref } from 'vue';
import { Head, router, useForm } from '@inertiajs/vue3';
import AuthenticatedLayout from '@/Layouts/AuthenticatedLayout.vue';
import DangerButton from '@/Components/DangerButton.vue';
import DynamicIcon from '@/Components/DynamicIcon.vue';
import InputError from '@/Components/InputError.vue';
import Modal from '@/Components/Modal.vue';
import PrimaryButton from '@/Components/PrimaryButton.vue';
import SecondaryButton from '@/Components/SecondaryButton.vue';
import { useFormat } from '@/composables/useFormat';
import { backup, restore, sample, transactions } from '@/routes/data-export';

// Phone-only page (the web app's "Export my data" placeholder): backups, CSV export, restore and sample data.
defineProps({
    stats: { type: Object, required: true },
    lastBackupAt: { type: String, default: null },
});

const format = useFormat();
const fileInput = ref(null);
const chosenFile = ref(null);
const restoreForm = useForm({ file: null });

const chooseFile = (event) => {
    chosenFile.value = event.target.files[0] ?? null;
};

const confirmRestore = () => {
    restoreForm.file = chosenFile.value;
    restoreForm.post(restore.url(), {
        forceFormData: true,
        onFinish: () => {
            chosenFile.value = null;
            if (fileInput.value) fileInput.value.value = '';
        },
    });
};

const loadSample = () => router.post(sample.url());
</script>

<template>
    <Head :title="$t('ui.mobile.backup.title')" />

    <AuthenticatedLayout>
        <template #header>
            <h2 class="text-xl font-semibold leading-tight text-gray-800 dark:text-gray-200">{{ $t('ui.mobile.backup.title') }}</h2>
        </template>

        <div class="mx-auto max-w-3xl space-y-4 px-4 py-6 sm:px-6 lg:px-8">
            <div class="rounded-xl border border-primary-200 bg-primary-50 p-4 text-sm text-primary-900 dark:border-primary-800 dark:bg-primary-900/20 dark:text-primary-200">
                <div class="flex gap-3">
                    <DynamicIcon name="device-phone-mobile" class="h-5 w-5 shrink-0" />
                    <div class="space-y-2">
                        <p>{{ $t('ui.mobile.backup.intro') }}</p>
                        <p class="font-medium">
                            {{ $t('ui.mobile.backup.summary', {
                                accounts: stats.accounts, transactions: stats.transactions, buckets: stats.buckets,
                                planned: stats.plannedEvents, wishlist: stats.wishlistItems,
                            }) }}
                        </p>
                        <p class="text-primary-700 dark:text-primary-300">
                            {{ lastBackupAt ? $t('ui.mobile.backup.last_backup', { date: format.dateTime(lastBackupAt, new Date(lastBackupAt)) }) : $t('ui.mobile.backup.never') }}
                        </p>
                    </div>
                </div>
            </div>

            <section class="rounded-xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
                <h3 class="text-base font-semibold text-gray-900 dark:text-white">{{ $t('ui.mobile.backup.download') }}</h3>
                <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">{{ $t('ui.mobile.backup.download_hint') }}</p>
                <a :href="backup.url()" class="mt-4 inline-flex items-center gap-2 rounded-lg bg-primary-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-primary-700">
                    <DynamicIcon name="cloud-arrow-up" class="h-5 w-5" />
                    {{ $t('ui.mobile.backup.download') }}
                </a>
            </section>

            <section class="rounded-xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
                <h3 class="text-base font-semibold text-gray-900 dark:text-white">{{ $t('ui.mobile.backup.transactions_csv') }}</h3>
                <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">{{ $t('ui.mobile.backup.transactions_csv_hint') }}</p>
                <a :href="transactions.url()" class="mt-4 inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 shadow-sm hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200">
                    <DynamicIcon name="arrow-down-tray" class="h-5 w-5" />
                    {{ $t('ui.mobile.backup.transactions_csv') }}
                </a>
            </section>

            <section class="rounded-xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
                <h3 class="text-base font-semibold text-gray-900 dark:text-white">{{ $t('ui.mobile.backup.restore') }}</h3>
                <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">{{ $t('ui.mobile.backup.restore_hint') }}</p>
                <label class="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 shadow-sm hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200">
                    <DynamicIcon name="arrow-up-tray" class="h-5 w-5" />
                    {{ $t('ui.mobile.backup.restore') }}
                    <input ref="fileInput" type="file" class="sr-only" accept=".sqlite,.db,application/octet-stream,application/vnd.sqlite3,application/x-sqlite3" @change="chooseFile" />
                </label>
                <InputError class="mt-2" :message="restoreForm.errors.file" />
            </section>

            <section class="rounded-xl border border-dashed border-gray-300 p-5 dark:border-gray-600">
                <h3 class="text-base font-semibold text-gray-900 dark:text-white">{{ $t('ui.mobile.sample.button') }}</h3>
                <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">{{ $t('ui.mobile.sample.hint') }}</p>
                <SecondaryButton class="mt-4" @click="loadSample">
                    <DynamicIcon name="sparkles" class="me-2 h-4 w-4" />
                    {{ $t('ui.mobile.sample.button') }}
                </SecondaryButton>
            </section>
        </div>

        <Modal :show="chosenFile !== null" max-width="md" @close="chosenFile = null">
            <div class="p-6">
                <p class="text-sm text-gray-700 dark:text-gray-300">{{ $t('ui.mobile.backup.restore_confirm') }}</p>
                <p class="mt-2 truncate text-xs text-gray-500">{{ chosenFile?.name }}</p>
                <div class="mt-6 flex justify-end gap-3">
                    <SecondaryButton @click="chosenFile = null">{{ $t('ui.common.cancel') }}</SecondaryButton>
                    <DangerButton :disabled="restoreForm.processing" @click="confirmRestore">
                        {{ restoreForm.processing ? $t('ui.mobile.backup.restoring') : $t('ui.mobile.backup.restore') }}
                    </DangerButton>
                </div>
            </div>
        </Modal>
    </AuthenticatedLayout>
</template>
