<script setup>
/** 自动领取设置：总开关控制下面的领取项。勾选表示要领，写入配置时取反为 skip。 */
import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import BlockCheck from '../BlockCheck.vue';
import BaseDialog from '../dialog/BaseDialog.vue';
import SettingsGroupTitle from './SettingsGroupTitle.vue';
import {
  AUTO_TASK_ENABLED_KEY,
  AUTO_TASK_ENABLED_TOOLTIP,
  AUTO_TASK_SKIP_SETTINGS,
} from '../../features/auto-task/auto-task-settings';

const props = defineProps({
  configStore: {
    type: Object,
    required: true,
  },
});

const isOpen = ref(false);
const enabled = ref(props.configStore.get(AUTO_TASK_ENABLED_KEY));
/** 界面勾选态：true = 要领 = 配置 skip 为 false */
const claimValues = reactive(Object.fromEntries(
  AUTO_TASK_SKIP_SETTINGS.map(({ key }) => [key, !props.configStore.get(key)])
));

const unsubscribe = [
  props.configStore.subscribe(AUTO_TASK_ENABLED_KEY, ({ value }) => {
    enabled.value = value;
  }),
  ...AUTO_TASK_SKIP_SETTINGS.map(({ key }) => props.configStore.subscribe(key, ({ value }) => {
    claimValues[key] = !value;
  })),
];

const claimCount = computed(() => AUTO_TASK_SKIP_SETTINGS.filter(({ key }) => claimValues[key]).length);
const allClaimsSelected = computed(() => claimCount.value === AUTO_TASK_SKIP_SETTINGS.length);
const entryText = computed(() => {
  if (!enabled.value) return '关';
  return `${claimCount.value}/${AUTO_TASK_SKIP_SETTINGS.length}`;
});

onBeforeUnmount(() => unsubscribe.forEach((stop) => stop()));

function updateEnabled(event) {
  props.configStore.set(AUTO_TASK_ENABLED_KEY, event.currentTarget.checked);
}

function updateClaim(key, event) {
  props.configStore.set(key, !event.currentTarget.checked);
}

function toggleClaims() {
  const selectAll = !allClaimsSelected.value;
  for (const { key } of AUTO_TASK_SKIP_SETTINGS) {
    const claim = selectAll ? true : !claimValues[key];
    props.configStore.set(key, !claim);
  }
}
</script>

<template>
  <section class="xiaochao-settings-section" aria-label="自动领取">
    <div class="xiaochao-settings-section__body">
      <button
        type="button"
        class="xiaochao-block-entry"
        :data-tooltip="AUTO_TASK_ENABLED_TOOLTIP"
        @click="isOpen = true"
      >
        <span>自动领取</span>
        <span class="xiaochao-block-entry__count">{{ entryText }}</span>
      </button>
    </div>
    <BaseDialog
      :open="isOpen"
      title="领取设置"
      :max-width="220"
      dialog-class="xiaochao-block-dialog xiaochao-auto-task-dialog"
      @close="isOpen = false"
    >
      <template #header-actions>
        <div
          class="xiaochao-auto-task-header-switch"
          :data-tooltip="AUTO_TASK_ENABLED_TOOLTIP"
        >
          <label class="xiaochao-block-switch__toggle">
            <input
              type="checkbox"
              aria-label="总开关"
              :checked="enabled"
              @change="updateEnabled"
            >
            <span class="xiaochao-block-switch__slider" />
            <span class="xiaochao-block-switch__state" />
          </label>
        </div>
      </template>
      <section class="xiaochao-block-group">
        <SettingsGroupTitle title="领取项">
          <button
            type="button"
            class="xiaochao-block-select-btn"
            :disabled="!enabled"
            @click="toggleClaims"
          >
            {{ allClaimsSelected ? '反选' : '全选' }}
          </button>
        </SettingsGroupTitle>
        <div class="xiaochao-auto-task-claims-grid">
          <BlockCheck
            v-for="setting in AUTO_TASK_SKIP_SETTINGS"
            :key="setting.key"
            class="xiaochao-auto-task-row"
            :class="{ 'xiaochao-block-check--disabled': !enabled }"
            :label="setting.label"
            :tooltip="setting.tooltip"
            :checked="claimValues[setting.key]"
            :disabled="!enabled"
            @change="updateClaim(setting.key, $event)"
          />
        </div>
      </section>
    </BaseDialog>
  </section>
</template>

<style scoped>
/* 领取项固定两列；写在组件内避免被全局 block-dialog 三列规则盖住。 */
.xiaochao-auto-task-claims-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 8px;
  row-gap: 4px;
}
</style>
