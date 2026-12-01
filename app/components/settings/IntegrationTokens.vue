<template>
  <div class="rounded-xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-boxdark">
    <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-gray-100 pb-4 dark:border-gray-700">
      <div>
        <h3 class="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
          <KeyRound class="h-5 w-5 text-primary" />
          Токены для внешних систем (входящие запросы)
        </h3>
        <p class="text-sm text-gray-500 dark:text-gray-400">
          По этим токенам Course Planner и другие системы получают данные из ATC. Одна система — один токен.
        </p>
      </div>
      <div class="flex items-center gap-2">
        <UiButton variant="outline" icon aria-label="Обновить" title="Обновить" :disabled="loading" @click="refresh">
          <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': loading }" />
        </UiButton>
        <UiButton variant="primary" @click="openCreate">
          <Plus class="h-4 w-4" />
          Создать токен
        </UiButton>
      </div>
    </div>

    <div class="mt-4 inline-flex rounded-lg bg-gray-100 p-1 dark:bg-gray-800" role="tablist">
      <button
        v-for="t in TABS"
        :key="t.id"
        type="button"
        role="tab"
        :aria-selected="tab === t.id"
        class="rounded-md px-3 py-1.5 text-xs font-semibold transition-all"
        :class="tab === t.id ? 'bg-white text-primary shadow-xs dark:bg-gray-700 dark:text-white' : 'text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'"
        @click="tab = t.id"
      >
        {{ t.label }}<span v-if="t.id === 'tokens' && tokens.length" class="ml-1.5 text-gray-400">{{ tokens.length }}</span>
      </button>
    </div>

    <p v-if="loadError" class="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900/30 dark:bg-rose-900/20 dark:text-rose-400">
      {{ loadError }}
    </p>

    <!-- ТОКЕНЫ -->
    <template v-if="tab === 'tokens'">
      <div v-if="legacy?.configured" class="mt-4 flex flex-col md:flex-row md:items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/30 dark:bg-amber-900/10">
        <AlertTriangle class="h-5 w-5 shrink-0 text-amber-500" />
        <div class="min-w-0 flex-1 text-xs text-amber-900 dark:text-amber-200">
          <p class="font-semibold">Основной токен PLANNER_API_TOKEN · <span class="font-mono">{{ legacy.prefix }}••••••••</span></p>
          <p>
            Старый общий токен: открывает все разделы, без срока и ограничения по IP.
            {{ legacy.lastUsedAt ? `Последнее обращение: ${when(legacy.lastUsedAt)} (${legacy.lastUsedIp || '—'}).` : 'Обращений в журнале пока нет.' }}
            Создайте именованный токен, впишите его в ту систему и отключите этот.
          </p>
        </div>
        <UiButton variant="outline" size="sm" @click="ask('legacy')">Отключить</UiButton>
      </div>

      <div v-if="tokens.length" class="mt-4 overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
        <table class="w-full text-left text-xs">
          <thead class="bg-gray-50 text-[11px] uppercase tracking-wider text-gray-500 dark:bg-gray-800/60 dark:text-gray-400">
            <tr>
              <th class="px-3 py-2.5">Название</th>
              <th class="px-3 py-2.5">Токен</th>
              <th class="px-3 py-2.5">Доступ</th>
              <th class="px-3 py-2.5">Статус</th>
              <th class="px-3 py-2.5">Последнее использование</th>
              <th class="px-3 py-2.5 text-right">Действия</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100 dark:divide-gray-800">
            <tr v-for="item in tokens" :key="item.id" class="align-top">
              <td class="px-3 py-2.5">
                <p class="font-semibold text-gray-900 dark:text-white">{{ item.name }}</p>
                <p v-if="item.description" class="text-gray-500 dark:text-gray-400">{{ item.description }}</p>
              </td>
              <td class="px-3 py-2.5 font-mono text-gray-600 dark:text-gray-300">{{ item.prefix }}••••</td>
              <td class="px-3 py-2.5">
                <div class="flex flex-wrap gap-1">
                  <UiBadge v-for="s in item.scopes" :key="s" color="info" size="sm">{{ scopeLabel(s) }}</UiBadge>
                </div>
                <p class="mt-1 text-gray-400">{{ item.ipWhitelist ? `IP: ${item.ipWhitelist.split('\n').join(', ')}` : 'Любой IP' }}</p>
              </td>
              <td class="px-3 py-2.5">
                <UiBadge :color="status(item).color" size="sm">{{ status(item).label }}</UiBadge>
                <p class="mt-1 whitespace-nowrap text-gray-400">{{ item.expiresDay ? `до ${dmy(item.expiresDay)}` : 'бессрочно' }}</p>
              </td>
              <td class="px-3 py-2.5 text-gray-600 dark:text-gray-300">
                <template v-if="item.lastUsedAt">
                  <p class="whitespace-nowrap">{{ when(item.lastUsedAt) }}</p>
                  <p class="text-gray-400">{{ item.lastUsedIp }} · запросов: {{ item.useCount }}</p>
                </template>
                <span v-else class="text-gray-400">ещё не использовался</span>
              </td>
              <td class="px-3 py-2.5">
                <div class="flex justify-end gap-1">
                  <UiButton variant="ghost" size="sm" icon aria-label="Журнал" title="Журнал этого токена" @click="showLog(item.id)"><History class="h-4 w-4" /></UiButton>
                  <UiButton variant="ghost" size="sm" icon aria-label="Изменить" title="Изменить" @click="openEdit(item)"><Pencil class="h-4 w-4" /></UiButton>
                  <UiButton variant="ghost" size="sm" icon :aria-label="item.isActive ? 'Отключить' : 'Включить'" :title="item.isActive ? 'Отключить' : 'Включить'" @click="item.isActive ? ask('disable', item) : setActive(item, true)">
                    <component :is="item.isActive ? Power : PowerOff" class="h-4 w-4" :class="item.isActive ? 'text-emerald-500' : 'text-gray-400'" />
                  </UiButton>
                  <UiButton variant="ghost" size="sm" icon aria-label="Перевыпустить" title="Перевыпустить" @click="ask('regenerate', item)"><RotateCw class="h-4 w-4" /></UiButton>
                  <UiButton variant="ghost" size="sm" icon aria-label="Удалить" title="Удалить" @click="ask('delete', item)"><Trash2 class="h-4 w-4 text-rose-500" /></UiButton>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="!loading && !loadError" class="mt-4 rounded-lg border border-dashed border-gray-300 p-6 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
        Именованных токенов пока нет. Нажмите «Создать токен», например для Course Planner.
      </p>
    </template>

    <!-- ЖУРНАЛ -->
    <template v-else>
      <div class="mt-4 flex flex-wrap gap-2">
        <select v-model="logToken" aria-label="Токен" class="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white">
          <option value="">Все токены</option>
          <option value="legacy">Основной токен (PLANNER_API_TOKEN)</option>
          <option v-for="item in tokens" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select>
        <select v-model="logResult" aria-label="Результат" class="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white">
          <option value="">Все результаты</option>
          <option value="ok">Только успешные</option>
          <option value="failed">Только отказы</option>
        </select>
      </div>

      <div v-if="logs.length" class="mt-3 overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
        <table class="w-full text-left text-xs">
          <thead class="bg-gray-50 text-[11px] uppercase tracking-wider text-gray-500 dark:bg-gray-800/60 dark:text-gray-400">
            <tr>
              <th class="px-3 py-2.5">Когда</th>
              <th class="px-3 py-2.5">Токен</th>
              <th class="px-3 py-2.5">Запрос</th>
              <th class="px-3 py-2.5">IP</th>
              <th class="px-3 py-2.5">Результат</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100 dark:divide-gray-800">
            <tr v-for="entry in logs" :key="entry.id">
              <td class="whitespace-nowrap px-3 py-2 text-gray-600 dark:text-gray-300">{{ when(entry.at) }}</td>
              <td class="px-3 py-2 text-gray-900 dark:text-white">{{ entry.tokenName || 'неизвестный токен' }}</td>
              <td class="px-3 py-2 font-mono text-gray-500 dark:text-gray-400">{{ entry.method }} {{ entry.path }}</td>
              <td class="px-3 py-2 font-mono text-gray-500 dark:text-gray-400">{{ entry.ip || '—' }}</td>
              <td class="px-3 py-2"><UiBadge :color="entry.result === 'ok' ? 'success' : 'error'" size="sm">{{ RESULT_LABEL[entry.result] || entry.result }}</UiBadge></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="!logsLoading" class="mt-3 rounded-lg border border-dashed border-gray-300 p-6 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">Записей нет</p>

      <div v-if="logTotal > PAGE_SIZE" class="mt-3 flex items-center justify-end gap-2 text-xs text-gray-500">
        <UiButton variant="outline" size="sm" :disabled="logPage <= 1" @click="logPage--">Назад</UiButton>
        <span>{{ logPage }} / {{ Math.ceil(logTotal / PAGE_SIZE) }}</span>
        <UiButton variant="outline" size="sm" :disabled="logPage * PAGE_SIZE >= logTotal" @click="logPage++">Дальше</UiButton>
      </div>
    </template>

    <!-- Создание и изменение -->
    <UiModal :is-open="formOpen" :title="editing ? 'Изменить токен' : 'Новый токен'" size="sm" @close="formOpen = false">
      <form id="integration-token-form" class="space-y-4" @submit.prevent="submit">
        <div>
          <label class="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Для какой системы <span class="text-danger">*</span></label>
          <input v-model="form.name" type="text" maxlength="100" placeholder="Course Planner" :class="FIELD" />
        </div>
        <div>
          <label class="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Описание</label>
          <input v-model="form.description" type="text" maxlength="500" placeholder="Скачивание сертификатов" :class="FIELD" />
        </div>
        <fieldset>
          <legend class="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">Что разрешено получать <span class="text-danger">*</span></legend>
          <label v-for="s in SCOPES" :key="s.id" class="flex items-start gap-2 py-1 text-sm text-gray-700 dark:text-gray-300">
            <input v-model="form.scopes" type="checkbox" :value="s.id" class="mt-1" />
            <span>{{ s.label }}<span class="block text-xs text-gray-400">{{ s.hint }}</span></span>
          </label>
        </fieldset>
        <div>
          <label class="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Действует до</label>
          <input v-model="form.expiresAt" type="date" :class="FIELD" />
          <p class="mt-1 text-[11px] text-gray-400">Пусто — бессрочно.</p>
        </div>
        <div>
          <label class="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Разрешённые IP-адреса</label>
          <textarea v-model="form.ipWhitelist" rows="3" placeholder="195.158.10.20&#10;10.0.0.0/24" :class="[FIELD, 'font-mono']"></textarea>
          <p class="mt-1 text-[11px] text-gray-400">По одному в строке. Пусто — с любого адреса.</p>
        </div>
        <p v-if="formError" class="text-xs text-rose-600">{{ formError }}</p>
      </form>
      <template #footer>
        <div class="flex justify-end gap-2">
          <UiButton variant="outline" @click="formOpen = false">Отмена</UiButton>
          <UiButton variant="primary" type="submit" :loading="busy" @click="submit">{{ editing ? 'Сохранить' : 'Создать' }}</UiButton>
        </div>
      </template>
    </UiModal>

    <!-- Секрет показывается один раз -->
    <UiModal :is-open="!!secret" title="Скопируйте токен сейчас" size="sm" @close="secret = ''">
      <div class="space-y-3">
        <p class="text-sm text-gray-600 dark:text-gray-300">Полный токен показывается только один раз. После закрытия окна восстановить его нельзя — только перевыпустить.</p>
        <div class="flex gap-2">
          <input ref="secretInput" :value="secret" readonly :class="[FIELD, 'font-mono text-xs']" @focus="($event.target as HTMLInputElement).select()" />
          <UiButton variant="primary" @click="copy">
            <component :is="copied ? Check : Copy" class="h-4 w-4" />
            {{ copied ? 'Скопировано' : 'Копировать' }}
          </UiButton>
        </div>
        <p class="text-xs text-gray-500 dark:text-gray-400">Для сертификатов вставьте его в Course Planner: Настройки → Сертификаты ATC → «Токен ATC».</p>
      </div>
      <template #footer>
        <div class="flex justify-end"><UiButton variant="outline" @click="secret = ''">Готово</UiButton></div>
      </template>
    </UiModal>

    <UiConfirmModal
      :is-open="!!confirm"
      :title="confirmText.title"
      :message="confirmText.message"
      :item-name="confirm?.item?.name"
      :confirm-text="confirmText.button"
      :variant="confirm?.kind === 'delete' || confirm?.kind === 'legacy' ? 'danger' : 'warning'"
      :loading="busy"
      loading-text="Выполняется…"
      @confirm="runConfirm"
      @cancel="confirm = null"
    />
  </div>
</template>

<script setup lang="ts">
// Токены внешних систем: создание, права, срок, IP, отключение, перевыпуск и журнал обращений.
// Сервер: server/utils/integrationTokens.ts, /api/admin/integration-tokens.
import { computed, onMounted, reactive, ref, watch } from 'vue';
import {
  KeyRound, Plus, RefreshCw, Pencil, Trash2, Power, PowerOff, RotateCw, History, Copy, Check, AlertTriangle,
} from 'lucide-vue-next';

interface Token {
  id: string;
  name: string;
  description: string | null;
  prefix: string;
  scopes: string[];
  isActive: boolean;
  expiresAt: string | null;
  expiresDay: string | null;
  ipWhitelist: string | null;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  useCount: number;
}

interface LogEntry {
  id: number;
  tokenName: string | null;
  method: string;
  path: string;
  ip: string | null;
  result: string;
  at: string;
}

type ConfirmKind = 'delete' | 'disable' | 'regenerate' | 'legacy';

const TABS = [{ id: 'tokens', label: 'Токены' }, { id: 'log', label: 'Журнал обращений' }] as const;
const SCOPES = [
  { id: 'certificates', label: 'Сертификаты', hint: 'Список, просмотр, скачивание и архивы (для Course Planner)' },
  { id: 'courses', label: 'Курсы', hint: 'Справочник курсов' },
  { id: 'instructors', label: 'Инструкторы', hint: 'Список инструкторов с паспортными данными' },
];
const RESULT_LABEL: Record<string, string> = {
  ok: 'Успешно', invalid: 'Неверный токен', inactive: 'Токен отключён', expired: 'Срок истёк', ip: 'IP не разрешён', scope: 'Нет права на раздел',
};
const PAGE_SIZE = 25;
const FIELD = 'w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-primary focus:ring-2 focus:ring-primary/20 dark:border-gray-600 dark:bg-gray-900 dark:text-white';

const { authFetch } = useAuthFetch();
const { show: notify } = useNotification();

const tab = ref<'tokens' | 'log'>('tokens');
const tokens = ref<Token[]>([]);
const legacy = ref<{ configured: boolean; prefix: string | null; lastUsedAt: string | null; lastUsedIp: string | null } | null>(null);
const loading = ref(false);
const loadError = ref('');
const busy = ref(false);

const errorText = (e: any, fallback: string) => e?.data?.message || e?.message || fallback;
const fail = (title: string, e: any) => notify({ type: 'error', title, message: errorText(e, title) });

const load = async () => {
  loading.value = true;
  loadError.value = '';
  try {
    const res = await authFetch<any>('/api/admin/integration-tokens');
    tokens.value = res.tokens;
    legacy.value = res.legacy;
  } catch (e) {
    loadError.value = errorText(e, 'Не удалось загрузить токены');
  } finally {
    loading.value = false;
  }
};

// ─── Журнал ─────────────────────────────────────────────────────────────────
const logs = ref<LogEntry[]>([]);
const logsLoading = ref(false);
const logTotal = ref(0);
const logPage = ref(1);
const logToken = ref('');
const logResult = ref('');

let logRequest = 0;
const loadLogs = async () => {
  const id = ++logRequest;
  logsLoading.value = true;
  try {
    const res = await authFetch<any>('/api/admin/integration-tokens/logs', {
      query: { tokenId: logToken.value || undefined, result: logResult.value || undefined, page: logPage.value, pageSize: PAGE_SIZE },
    });
    if (id !== logRequest) return;
    logs.value = res.entries;
    logTotal.value = res.total;
  } catch (e) {
    fail('Не удалось загрузить журнал', e);
  } finally {
    if (id === logRequest) logsLoading.value = false;
  }
};
watch([logToken, logResult], () => {
  if (logPage.value !== 1) logPage.value = 1;
  else if (tab.value === 'log') loadLogs();
});
watch(logPage, loadLogs);
watch(tab, (v) => v === 'log' && loadLogs());

const showLog = (id: string) => {
  logToken.value = id;
  tab.value = 'log';
};
const refresh = () => (tab.value === 'log' ? Promise.all([load(), loadLogs()]) : load());

// ─── Форма ──────────────────────────────────────────────────────────────────
const formOpen = ref(false);
const editing = ref<Token | null>(null);
const formError = ref('');
const form = reactive({ name: '', description: '', scopes: ['certificates'] as string[], expiresAt: '', ipWhitelist: '' });

const openCreate = () => {
  editing.value = null;
  formError.value = '';
  Object.assign(form, { name: '', description: '', scopes: ['certificates'], expiresAt: '', ipWhitelist: '' });
  formOpen.value = true;
};
const openEdit = (item: Token) => {
  editing.value = item;
  formError.value = '';
  Object.assign(form, {
    name: item.name, description: item.description || '', scopes: [...item.scopes],
    expiresAt: item.expiresDay || '', ipWhitelist: item.ipWhitelist || '',
  });
  formOpen.value = true;
};

const secret = ref('');
const secretInput = ref<HTMLInputElement | null>(null);
const copied = ref(false);
const showSecret = (value: string) => {
  copied.value = false;
  secret.value = value;
};
const copy = async () => {
  try {
    await navigator.clipboard.writeText(secret.value);
    copied.value = true;
  } catch {
    // Без https буфер обмена недоступен — выделяем текст для ручного копирования
    secretInput.value?.focus();
    secretInput.value?.select();
    notify({ type: 'warning', title: 'Скопируйте вручную', message: 'Токен выделен — нажмите Ctrl+C' });
  }
};

const submit = async () => {
  if (busy.value) return;
  busy.value = true;
  formError.value = '';
  const body = {
    name: form.name, description: form.description || null, scopes: form.scopes,
    expiresAt: form.expiresAt || null, ipWhitelist: form.ipWhitelist || null,
  };
  try {
    if (editing.value) {
      await authFetch(`/api/admin/integration-tokens/${editing.value.id}`, { method: 'PATCH', body });
      notify({ type: 'success', title: 'Сохранено', message: 'Настройки токена обновлены' });
    } else {
      const res = await authFetch<{ token: string }>('/api/admin/integration-tokens', { method: 'POST', body });
      showSecret(res.token);
    }
    formOpen.value = false;
    await load();
  } catch (e) {
    formError.value = errorText(e, 'Не удалось сохранить токен');
  } finally {
    busy.value = false;
  }
};

// ─── Действия с подтверждением ──────────────────────────────────────────────
const confirm = ref<{ kind: ConfirmKind; item?: Token } | null>(null);
const ask = (kind: ConfirmKind, item?: Token) => (confirm.value = { kind, item });
const confirmText = computed(() => {
  switch (confirm.value?.kind) {
    case 'delete': return { title: 'Удалить токен?', message: 'Система с этим токеном сразу потеряет доступ. Восстановить токен нельзя.', button: 'Удалить' };
    case 'disable': return { title: 'Отключить токен?', message: 'Система с этим токеном потеряет доступ, пока вы не включите его снова.', button: 'Отключить' };
    case 'regenerate': return { title: 'Перевыпустить токен?', message: 'Старый токен перестанет действовать сразу. Новый нужно вписать в ту систему.', button: 'Перевыпустить' };
    case 'legacy': return { title: 'Отключить основной токен?', message: 'Все системы, которые ещё используют PLANNER_API_TOKEN, потеряют доступ. Убедитесь, что они переведены на новые токены.', button: 'Отключить' };
    default: return { title: '', message: '', button: '' };
  }
});

const setActive = async (item: Token, isActive: boolean) => {
  try {
    await authFetch(`/api/admin/integration-tokens/${item.id}`, { method: 'PATCH', body: { isActive } });
    await load();
  } catch (e) {
    fail('Не удалось изменить токен', e);
  }
};

const runConfirm = async () => {
  const action = confirm.value;
  if (!action || busy.value) return;
  busy.value = true;
  try {
    const base = '/api/admin/integration-tokens';
    if (action.kind === 'legacy') await authFetch(`${base}/legacy`, { method: 'DELETE' });
    else if (action.kind === 'delete') await authFetch(`${base}/${action.item!.id}`, { method: 'DELETE' });
    else if (action.kind === 'disable') await authFetch(`${base}/${action.item!.id}`, { method: 'PATCH', body: { isActive: false } });
    else showSecret((await authFetch<{ token: string }>(`${base}/${action.item!.id}/regenerate`, { method: 'POST' })).token);
    confirm.value = null;
    await load();
  } catch (e) {
    fail('Действие не выполнено', e);
  } finally {
    busy.value = false;
  }
};

// ─── Подписи ────────────────────────────────────────────────────────────────
const scopeLabel = (id: string) => SCOPES.find((s) => s.id === id)?.label || id;
const status = (item: Token) => {
  if (!item.isActive) return { label: 'Отключён', color: 'light' as const };
  if (item.expiresAt && new Date(item.expiresAt).getTime() <= Date.now()) return { label: 'Истёк', color: 'error' as const };
  return { label: 'Активен', color: 'success' as const };
};
const dmy = (day: string) => day.split('-').reverse().join('.');
const when = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

onMounted(load);
</script>
