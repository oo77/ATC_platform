<template>
  <fieldset class="text-left">
    <legend class="mb-2 text-sm font-medium text-gray-700 dark:text-gray-300">
      Нумерация
    </legend>
    <p class="mb-2 text-xs text-gray-500 dark:text-gray-400">
      Шаблоны с одинаковым форматом номера нумеруются подряд.
    </p>
    <div class="space-y-2">
      <label
        v-for="option in options"
        :key="option.value"
        class="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2"
        :class="
          model === option.value
            ? 'border-primary bg-primary/5'
            : 'border-gray-200 dark:border-gray-700'
        "
      >
        <input
          v-model="model"
          type="radio"
          :name="name"
          :value="option.value"
          class="mt-0.5 h-4 w-4 border-gray-300 text-primary focus:ring-primary/20 dark:border-gray-600 dark:bg-gray-800"
        />
        <span>
          <span class="block text-sm text-gray-900 dark:text-white">{{ option.label }}</span>
          <span class="block text-xs text-gray-500 dark:text-gray-400">{{ option.hint }}</span>
        </span>
      </label>
    </div>
  </fieldset>
</template>

<script setup lang="ts">
import type { CertificateNumberingMode } from "~/types/certificate";

const model = defineModel<CertificateNumberingMode>({ required: true });
const name = useId();

const options: { value: CertificateNumberingMode; label: string; hint: string }[] = [
  {
    value: "continue",
    label: "С последнего номера",
    hint: "Есть 0001, 0002, 0004 — следующий 0005",
  },
  {
    value: "fill_gaps",
    label: "Заполнить пропуски",
    hint: "Есть 0001, 0002, 0004 — следующий 0003. Когда пропусков нет, нумерация продолжается с последнего",
  },
];
</script>
