<script setup>
import GuestLayout from '@/Layouts/GuestLayout.vue';
import Checkbox from '@/Components/Checkbox.vue';
import DangerButton from '@/Components/DangerButton.vue';
import InputError from '@/Components/InputError.vue';
import InputLabel from '@/Components/InputLabel.vue';
import TextInput from '@/Components/TextInput.vue';
import { email } from '@/routes/password';
import { login } from '@/routes';
import { Head, Link, useForm } from '@inertiajs/vue3';

// Jura on a phone has no mail server, so a forgotten password cannot be reset by email:
// the profile can be erased (and a backup restored afterwards) instead.
defineProps({
    status: {
        type: String,
    },
});

const form = useForm({
    email: '',
    confirm: false,
});

const submit = () => {
    form.submit(email());
};
</script>

<template>
    <GuestLayout>
        <Head :title="$t('ui.auth.forgot.title')" />

        <div class="mb-4 text-sm text-gray-600 dark:text-gray-400">
            {{ $t('ui.mobile.forgot.text') }}
        </div>

        <div
            v-if="status"
            class="mb-4 text-sm font-medium text-green-600 dark:text-green-400"
        >
            {{ status }}
        </div>

        <form @submit.prevent="submit">
            <div>
                <InputLabel for="email" :value="$t('ui.auth.email')" />

                <TextInput
                    id="email"
                    type="email"
                    class="mt-1 block w-full"
                    v-model="form.email"
                    required
                    autocomplete="username"
                />

                <InputError class="mt-2" :message="form.errors.email" />
            </div>

            <label class="mt-4 flex items-start gap-2">
                <Checkbox name="confirm" v-model:checked="form.confirm" class="mt-0.5" />
                <span class="text-sm text-gray-600 dark:text-gray-400">{{ $t('ui.mobile.forgot.confirm') }}</span>
            </label>
            <InputError class="mt-2" :message="form.errors.confirm" />

            <div class="mt-6 flex items-center justify-between gap-4">
                <Link :href="login()" class="text-sm text-gray-600 underline hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100">
                    {{ $t('ui.auth.login.title') }}
                </Link>
                <DangerButton :class="{ 'opacity-25': form.processing }" :disabled="form.processing || !form.confirm">
                    {{ $t('ui.mobile.forgot.button') }}
                </DangerButton>
            </div>
        </form>
    </GuestLayout>
</template>
