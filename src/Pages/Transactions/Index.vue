<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { Head, router } from '@inertiajs/vue3';
import { useI18n } from 'vue-i18n';
import AuthenticatedLayout from '@/Layouts/AuthenticatedLayout.vue';
import CategoryIcon from '@/Components/CategoryIcon.vue';
import DynamicIcon from '@/Components/DynamicIcon.vue';
import EmptyState from '@/Components/EmptyState.vue';
import Money from '@/Components/Money.vue';
import Modal from '@/Components/Modal.vue';
import Pagination from '@/Components/Pagination.vue';
import PrimaryButton from '@/Components/PrimaryButton.vue';
import SecondaryButton from '@/Components/SecondaryButton.vue';
import DangerButton from '@/Components/DangerButton.vue';
import { useTransactionModal } from '@/composables/useTransactionModal';
import BulkActionBar from '@/Components/BulkActionBar.vue';
import { useBulkSelection } from '@/composables/useBulkSelection';
import { destroy, bulkDestroy, bulkUpdate } from '@/actions/App/Modules/Ledger/Http/Controllers/TransactionController';
import { useFormat } from '@/composables/useFormat';

const format = useFormat();
const { t } = useI18n();

const props = defineProps({
    typeFilter: { type: String, required: true },
    transactions: { type: Object, required: true },
    accounts: { type: Array, required: true },
    categories: { type: Array, required: true },
    filters: { type: Object, required: true },
});

const { open: openTransactionModal } = useTransactionModal();
const confirmingDeleteTransaction = ref(null);

const filters = reactive({
    q: props.filters.q ?? '',
    account: props.filters.account ?? '',
    category: props.filters.category ?? '',
    from: props.filters.from ?? '',
    to: props.filters.to ?? '',
});

const pageTitle = computed(() => ({
    income: t('ui.transactions.incomes'),
    expense: t('ui.transactions.expenses'),
    transfer: t('ui.transactions.transfers'),
}[props.typeFilter] ?? t('ui.transactions.title')));

let searchDebounce = null;

const applyFilters = () => {
    router.get(window.location.pathname, { ...filters }, { preserveState: true, preserveScroll: true, replace: true });
};

const onSearchInput = () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(applyFilters, 400);
};

const confirmDelete = (transaction) => {
    confirmingDeleteTransaction.value = transaction;
};

const deleteTransaction = () => {
    router.delete(destroy.url(confirmingDeleteTransaction.value.id), {
        preserveScroll: true,
        onFinish: () => (confirmingDeleteTransaction.value = null),
    });
};

const amountClass = (type) => ({
    income: 'text-green-600 dark:text-green-400',
    expense: 'text-red-600 dark:text-red-400',
}[type] ?? 'text-gray-500 dark:text-gray-400');

const amountSign = (type) => ({ income: '+', expense: '−' }[type] ?? '');

const formatDate = (date) => format.date(date);

// The phone list groups the page's rows by day (they already come newest first).
const days = computed(() => {
    const groups = [];
    props.transactions.data.forEach((transaction) => {
        const last = groups[groups.length - 1];
        if (last && last.date === transaction.date) last.items.push(transaction);
        else groups.push({ date: transaction.date, items: [transaction] });
    });

    return groups;
});

/* ---- bulk selection ---- */
const bulk = useBulkSelection(() => props.transactions.data);
watch(() => props.transactions.data, () => bulk.clear());

// "All matching" sends the current filters instead of ids, so it reaches past this page.
const bulkPayload = () => (bulk.allMatching.value
    ? { all_matching: true, type: props.typeFilter, filters: { ...filters } }
    : { ids: bulk.ids.value });

const confirmingBulkDelete = ref(false);
const bulkDelete = () => {
    router.post(bulkDestroy.url(), bulkPayload(), {
        preserveScroll: true,
        onFinish: () => (confirmingBulkDelete.value = false),
    });
};

const editingBulk = ref(false);
const bulkChanges = reactive({ category_id: '', account_id: '' });
const openBulkEdit = () => {
    bulkChanges.category_id = '';
    bulkChanges.account_id = '';
    editingBulk.value = true;
};
const bulkEdit = () => {
    router.post(bulkUpdate.url(), {
        ...bulkPayload(),
        category_id: bulkChanges.category_id || null,
        account_id: bulkChanges.account_id || null,
    }, { preserveScroll: true, onSuccess: () => (editingBulk.value = false) });
};
</script>

<template>
    <Head :title="pageTitle" />

    <AuthenticatedLayout>
        <template #header>
            <h2 class="text-xl font-semibold leading-tight text-gray-800 dark:text-gray-200">
                {{ pageTitle }}
            </h2>
        </template>

        <div class="mx-auto max-w-7xl px-4 py-5 sm:px-6 sm:py-8 lg:px-8">
            <div class="mb-4 grid grid-cols-2 gap-3 rounded-xl border border-gray-200 bg-white p-4 sm:grid-cols-3 lg:grid-cols-6 dark:border-gray-700 dark:bg-gray-800">
                <div class="col-span-2 sm:col-span-1 lg:col-span-2">
                    <input
                        v-model="filters.q"
                        type="text"
                        :placeholder="$t('ui.transactions.search')"
                        class="block w-full rounded-lg border-gray-300 text-sm shadow-sm focus:border-primary-500 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200"
                        @input="onSearchInput"
                    />
                </div>

                <select
                    v-model="filters.account"
                    class="block w-full rounded-lg border-gray-300 text-sm shadow-sm focus:border-primary-500 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200"
                    @change="applyFilters"
                >
                    <option value="">{{ $t('ui.transactions.all_accounts') }}</option>
                    <option v-for="account in accounts" :key="account.id" :value="account.id">{{ account.name }}</option>
                </select>

                <select
                    v-model="filters.category"
                    class="block w-full rounded-lg border-gray-300 text-sm shadow-sm focus:border-primary-500 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200"
                    @change="applyFilters"
                >
                    <option value="">{{ $t('ui.transactions.all_categories') }}</option>
                    <option v-for="category in categories" :key="category.id" :value="category.id">{{ category.name }}</option>
                </select>

                <input
                    v-model="filters.from"
                    type="date"
                    class="block w-full rounded-lg border-gray-300 text-sm shadow-sm focus:border-primary-500 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200"
                    @change="applyFilters"
                />
                <input
                    v-model="filters.to"
                    type="date"
                    class="block w-full rounded-lg border-gray-300 text-sm shadow-sm focus:border-primary-500 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200"
                    @change="applyFilters"
                />
            </div>

            <EmptyState
                v-if="transactions.data.length === 0"
                icon="list-bullet"
                :title="$t('ui.transactions.empty_title')"
                :description="$t('ui.transactions.empty_hint')"
            >
                <template #action>
                    <PrimaryButton type="button" @click="openTransactionModal(null, 'expense')">
                        <DynamicIcon name="plus" class="mr-1.5 h-4 w-4" />
                        {{ $t('ui.transactions.new') }}
                    </PrimaryButton>
                </template>
            </EmptyState>

            <template v-else>
                <BulkActionBar
                    :count="bulk.count.value"
                    :matching-total="transactions.total"
                    :all-matching="bulk.allMatching.value"
                    @clear="bulk.clear()"
                    @select-all-matching="bulk.allMatching.value = true"
                >
                    <SecondaryButton type="button" @click="openBulkEdit">{{ $t('ui.transactions.change_bulk') }}</SecondaryButton>
                    <DangerButton type="button" @click="confirmingBulkDelete = true">{{ $t('ui.common.delete') }}</DangerButton>
                </BulkActionBar>

                <!-- Phone: a list grouped by day; tap a row to edit it. -->
                <div class="sm:hidden">
                    <label class="mb-2 flex items-center gap-2 px-1 text-sm text-gray-500 dark:text-gray-400">
                        <input type="checkbox" class="rounded border-gray-300 text-primary-600 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700" :checked="bulk.allOnPageSelected.value" @change="bulk.togglePage()" />
                        {{ $t('ui.transactions.select_page') }}
                    </label>
                    <div v-for="day in days" :key="day.date" class="mb-3">
                        <p class="px-1 pb-1 text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">{{ formatDate(day.date) }}</p>
                        <ul class="divide-y divide-gray-100 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm dark:divide-gray-700 dark:border-gray-700 dark:bg-gray-800">
                            <li
                                v-for="transaction in day.items"
                                :key="transaction.id"
                                class="flex items-center gap-3 px-3 py-3 active:bg-gray-50 dark:active:bg-gray-700/40"
                                :class="{ 'bg-primary-50/60 dark:bg-primary-500/5': bulk.isSelected(transaction.id) || bulk.allMatching.value }"
                            >
                                <input type="checkbox" class="rounded border-gray-300 text-primary-600 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700" :aria-label="$t('ui.transactions.select_row', { name: transaction.description || $t('ui.transactions.row_fallback') })" :checked="bulk.isSelected(transaction.id) || bulk.allMatching.value" @change="bulk.toggle(transaction.id)" />
                                <button type="button" class="flex min-w-0 flex-1 items-center gap-3 text-left" @click="openTransactionModal(transaction.id)">
                                    <CategoryIcon v-if="transaction.category" :category="transaction.category" size="h-9 w-9" />
                                    <span v-else class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-500/10 dark:text-blue-400">
                                        <DynamicIcon name="arrows-right-left" class="h-4 w-4" />
                                    </span>
                                    <span class="min-w-0 flex-1">
                                        <span class="block truncate text-sm font-medium text-gray-900 dark:text-white">
                                            {{ transaction.description || transaction.category?.name || $t('ui.transactions.transfer') }}
                                        </span>
                                        <span class="block truncate text-xs text-gray-500 dark:text-gray-400">
                                            <template v-if="transaction.type === 'transfer_out'">{{ $t('ui.transactions.transfer_out') }}<template v-if="transaction.counterpartAccount"> &rarr; {{ transaction.counterpartAccount }}</template></template>
                                            <template v-else-if="transaction.type === 'transfer_in'">{{ $t('ui.transactions.transfer_in') }}<template v-if="transaction.counterpartAccount"> &larr; {{ transaction.counterpartAccount }}</template></template>
                                            <template v-else>{{ transaction.category?.name }} · {{ transaction.account.name }}</template>
                                            <template v-if="transaction.time"> · {{ format.time(transaction.time) }}</template>
                                        </span>
                                    </span>
                                    <span class="shrink-0 text-right text-sm font-semibold tabular-nums" :class="amountClass(transaction.type)">
                                        {{ amountSign(transaction.type) }}<Money :amount="transaction.amount" :currency="transaction.account.currency" />
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    class="shrink-0 rounded-lg p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10"
                                    :aria-label="$t('ui.common.delete')"
                                    @click="confirmDelete(transaction)"
                                >
                                    <DynamicIcon name="trash" class="h-4 w-4" />
                                </button>
                            </li>
                        </ul>
                    </div>
                </div>

                <div class="hidden overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm sm:block dark:border-gray-700 dark:bg-gray-800">
                    <div class="overflow-x-auto">
                        <table class="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                            <thead class="bg-gray-50 dark:bg-gray-900/40">
                                <tr>
                                    <th class="w-10 px-4 py-3">
                                        <input type="checkbox" class="rounded border-gray-300 text-primary-600 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700" :aria-label="$t('ui.transactions.select_page')" :checked="bulk.allOnPageSelected.value" @change="bulk.togglePage()" />
                                    </th>
                                    <th class="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{{ $t('ui.transactions.date') }}</th>
                                    <th class="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{{ $t('ui.transactions.description') }}</th>
                                    <th class="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{{ $t('ui.transactions.account') }}</th>
                                    <th class="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{{ $t('ui.transactions.amount') }}</th>
                                    <th class="px-4 py-3"></th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-gray-100 dark:divide-gray-700">
                                <tr v-for="transaction in transactions.data" :key="transaction.id" class="hover:bg-gray-50 dark:hover:bg-gray-700/40" :class="{ 'bg-primary-50/60 dark:bg-primary-500/5': bulk.isSelected(transaction.id) || bulk.allMatching.value }">
                                    <td class="w-10 px-4 py-3">
                                        <input type="checkbox" class="rounded border-gray-300 text-primary-600 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700" :aria-label="$t('ui.transactions.select_row', { name: transaction.description || $t('ui.transactions.row_fallback') })" :checked="bulk.isSelected(transaction.id) || bulk.allMatching.value" @change="bulk.toggle(transaction.id)" />
                                    </td>
                                    <td class="whitespace-nowrap px-4 py-3 text-sm text-gray-500 dark:text-gray-400">
                                        {{ formatDate(transaction.date) }}
                                        <span v-if="transaction.time" class="block text-xs text-gray-400">{{ format.time(transaction.time) }}</span>
                                    </td>
                                    <td class="px-4 py-3">
                                        <div class="flex items-center gap-2">
                                            <CategoryIcon v-if="transaction.category" :category="transaction.category" size="h-7 w-7" />
                                            <span v-else class="flex h-7 w-7 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-500/10 dark:text-blue-400">
                                                <DynamicIcon name="arrows-right-left" class="h-3.5 w-3.5" />
                                            </span>
                                            <div>
                                                <p class="text-sm font-medium text-gray-900 dark:text-white">
                                                    {{ transaction.description || transaction.category?.name || $t('ui.transactions.transfer') }}
                                                </p>
                                                <p class="text-xs text-gray-400">
                                                    <template v-if="transaction.type === 'transfer_out'">{{ $t('ui.transactions.transfer_out') }}<template v-if="transaction.counterpartAccount"> &rarr; {{ transaction.counterpartAccount }}</template></template>
                                                    <template v-else-if="transaction.type === 'transfer_in'">{{ $t('ui.transactions.transfer_in') }}<template v-if="transaction.counterpartAccount"> &larr; {{ transaction.counterpartAccount }}</template></template>
                                                    <template v-else>{{ transaction.category?.name }}</template>
                                                </p>
                                            </div>
                                        </div>
                                    </td>
                                    <td class="whitespace-nowrap px-4 py-3 text-sm text-gray-600 dark:text-gray-300">
                                        {{ transaction.account.name }}
                                    </td>
                                    <td class="whitespace-nowrap px-4 py-3 text-right text-sm font-semibold tabular-nums" :class="amountClass(transaction.type)">
                                        {{ amountSign(transaction.type) }}
                                        <Money :amount="transaction.amount" :currency="transaction.account.currency" />
                                    </td>
                                    <td class="whitespace-nowrap px-4 py-3 text-right">
                                        <div class="flex items-center justify-end gap-1">
                                            <button
                                                type="button"
                                                class="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-700"
                                                @click="openTransactionModal(transaction.id)"
                                            >
                                                <DynamicIcon name="pencil" class="h-4 w-4" />
                                            </button>
                                            <button
                                                type="button"
                                                class="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10"
                                                @click="confirmDelete(transaction)"
                                            >
                                                <DynamicIcon name="trash" class="h-4 w-4" />
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>

                <div class="mt-4">
                    <Pagination :links="transactions.links" />
                </div>
            </template>
        </div>

        <Modal :show="confirmingBulkDelete" @close="confirmingBulkDelete = false">
            <div class="p-6">
                <h2 class="text-lg font-medium text-gray-900 dark:text-gray-100">
                    {{ $t('ui.transactions.delete_many', { count: bulk.allMatching.value ? transactions.total : bulk.count.value }) }}
                </h2>
                <p class="mt-1 text-sm text-gray-600 dark:text-gray-400">
                    {{ $t('ui.transactions.delete_many_hint') }}
                </p>
                <div class="mt-6 flex justify-end gap-3">
                    <SecondaryButton type="button" @click="confirmingBulkDelete = false">{{ $t('ui.common.cancel') }}</SecondaryButton>
                    <DangerButton type="button" @click="bulkDelete">{{ $t('ui.common.delete') }}</DangerButton>
                </div>
            </div>
        </Modal>

        <Modal :show="editingBulk" @close="editingBulk = false">
            <div class="p-6">
                <h2 class="text-lg font-medium text-gray-900 dark:text-gray-100">{{ $t('ui.transactions.change_many', { count: bulk.allMatching.value ? transactions.total : bulk.count.value }) }}</h2>
                <p class="mt-1 text-sm text-gray-600 dark:text-gray-400">{{ $t('ui.transactions.change_many_hint') }}</p>
                <div class="mt-4 space-y-3">
                    <select v-model="bulkChanges.category_id" class="block w-full rounded-lg border-gray-300 text-sm shadow-sm focus:border-primary-500 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200">
                        <option value="">{{ $t('ui.transactions.keep_category') }}</option>
                        <option v-for="category in categories" :key="category.id" :value="category.id">{{ category.name }} ({{ $t(`ui.transactions.${category.type}`) }})</option>
                    </select>
                    <select v-model="bulkChanges.account_id" class="block w-full rounded-lg border-gray-300 text-sm shadow-sm focus:border-primary-500 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200">
                        <option value="">{{ $t('ui.transactions.keep_account') }}</option>
                        <option v-for="account in accounts" :key="account.id" :value="account.id">{{ account.name }}</option>
                    </select>
                </div>
                <div class="mt-6 flex justify-end gap-3">
                    <SecondaryButton type="button" @click="editingBulk = false">{{ $t('ui.common.cancel') }}</SecondaryButton>
                    <PrimaryButton type="button" :disabled="!bulkChanges.category_id && !bulkChanges.account_id" @click="bulkEdit">{{ $t('ui.transactions.apply') }}</PrimaryButton>
                </div>
            </div>
        </Modal>

        <Modal :show="confirmingDeleteTransaction !== null" @close="confirmingDeleteTransaction = null">
            <div class="p-6">
                <h2 class="text-lg font-medium text-gray-900 dark:text-gray-100">{{ $t('ui.transactions.delete_one') }}</h2>
                <p class="mt-1 text-sm text-gray-600 dark:text-gray-400">
                    {{ $t('ui.transactions.delete_one_hint') }}
                </p>

                <div class="mt-6 flex justify-end gap-3">
                    <SecondaryButton type="button" @click="confirmingDeleteTransaction = null">{{ $t('ui.common.cancel') }}</SecondaryButton>
                    <DangerButton type="button" @click="deleteTransaction">{{ $t('ui.common.delete') }}</DangerButton>
                </div>
            </div>
        </Modal>
    </AuthenticatedLayout>
</template>
