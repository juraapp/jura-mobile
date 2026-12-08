<script setup>
import { Head, Link, router } from '@inertiajs/vue3';
import { useI18n } from 'vue-i18n';
import AuthenticatedLayout from '@/Layouts/AuthenticatedLayout.vue';
import EmptyState from '@/Components/EmptyState.vue';
import Money from '@/Components/Money.vue';
import SegmentedControl from '@/Components/SegmentedControl.vue';
import { index as wishlistIndex } from '@/routes/wishlist';
import { projects as projectsReport } from '@/routes/reports';
import { useFormat } from '@/composables/useFormat';

const format = useFormat();
const { t } = useI18n();

defineProps({
    projects: { type: Array, required: true },
    view: { type: String, required: true },
    views: { type: Array, required: true },
});

const changeView = (value) => {
    router.get(projectsReport.url({ query: { view: value } }), {}, { preserveScroll: true, preserveState: true });
};

const viewHints = {
    conservative: t('ui.reports_projects.hint_conservative'),
    expected: t('ui.reports_projects.hint_expected'),
    optimistic: t('ui.reports_projects.hint_optimistic'),
};

const formatMonth = (date) => format.month(date);
</script>

<template>
    <Head :title="$t('ui.reports_projects.title')" />

    <AuthenticatedLayout>
        <template #header>
            <h2 class="text-xl font-semibold leading-tight text-gray-800 dark:text-gray-200">{{ $t('ui.reports_projects.title') }}</h2>
        </template>

        <div class="mx-auto max-w-5xl space-y-6 px-4 py-5 sm:px-6 sm:py-8 lg:px-8">
            <EmptyState
                v-if="projects.length === 0"
                icon="flag"
                :title="$t('ui.reports_projects.empty_title')"
                :description="$t('ui.reports_projects.empty_hint')"
            >
                <template #action>
                    <Link :href="wishlistIndex.url()" class="text-sm font-semibold text-primary-600 hover:underline">{{ $t('ui.reports_projects.go') }}</Link>
                </template>
            </EmptyState>

            <template v-else>
                <div>
                    <SegmentedControl :model-value="view" :options="views" @update:model-value="changeView" />
                    <p class="mt-1.5 text-xs text-gray-500 dark:text-gray-400">{{ viewHints[view] }} {{ $t('ui.reports_projects.completion_note') }}</p>
                </div>

                <article v-for="project in projects" :key="project.id ?? 'none'" class="rounded-xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex items-center gap-2">
                            <span class="h-3 w-3 rounded-full" :style="{ backgroundColor: project.color ?? '#9ca3af' }"></span>
                            <h3 class="text-base font-semibold text-gray-900 dark:text-white">{{ project.name ?? $t('ui.reports_projects.no_project') }}</h3>
                            <span v-if="project.kindLabel" class="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-500 dark:bg-gray-700 dark:text-gray-300">{{ project.kindLabel }}</span>
                        </div>
                        <p class="text-xs text-gray-400">
                            {{ $t('ui.reports_projects.counts', { wanted: project.counts.wanted, purchased: project.counts.purchased, dropped: project.counts.dropped }) }}
                        </p>
                    </div>

                    <div class="mt-4 space-y-4">
                        <div v-for="total in project.totals" :key="total.currency">
                            <div class="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                                <span class="text-gray-500 dark:text-gray-400">
                                    {{ $t('ui.reports_projects.still_wanted') }} <span class="font-semibold text-gray-900 dark:text-white"><Money :amount="total.wanted" :currency="total.currency" /></span>
                                </span>
                                <span class="text-gray-500 dark:text-gray-400">
                                    {{ $t('ui.reports_projects.already_bought') }} <span class="font-semibold text-gray-900 dark:text-white"><Money :amount="total.purchased" :currency="total.currency" /></span>
                                </span>
                            </div>
                            <div v-if="total.wanted > 0" class="mt-2">
                                <div class="h-2 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-gray-700">
                                    <div class="h-full bg-green-500" :style="{ width: total.fundedPercent + '%' }"></div>
                                </div>
                                <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
                                    {{ $t('ui.reports_projects.funded', { percent: format.number(total.fundedPercent, 0) }) }}
                                    <template v-if="total.completion">{{ $t('ui.reports_projects.by') }} <strong>{{ formatMonth(total.completion) }}</strong>.</template>
                                    <template v-else>{{ $t('ui.reports_projects.not_all') }}</template>
                                </p>
                            </div>
                        </div>
                    </div>
                </article>
            </template>
        </div>
    </AuthenticatedLayout>
</template>
