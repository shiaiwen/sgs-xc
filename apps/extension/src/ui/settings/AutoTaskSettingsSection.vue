<script setup>
/** 自动领取设置：总开关控制下面的领取项。勾选表示要领，写入配置时取反为 skip。 */
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import BlockCheck from '../BlockCheck.vue'
import BaseDialog from '../dialog/BaseDialog.vue'
import {
  AUTO_TASK_ENABLED_KEY,
  AUTO_TASK_ENABLED_TOOLTIP,
  AUTO_TASK_RECRUIT_WARNING,
  AUTO_TASK_SKIP_SETTINGS,
} from '../../features/auto-task/auto-task-settings'

const props = defineProps({
  configStore: {
    type: Object,
    required: true,
  },
})

const isOpen = ref(false)
const enabled = ref(props.configStore.get(AUTO_TASK_ENABLED_KEY))
/** 界面勾选态：true = 要领 = 配置 skip 为 false */
const claimValues = reactive(
  Object.fromEntries(
    AUTO_TASK_SKIP_SETTINGS.map(({ key }) => [
      key,
      !props.configStore.get(key),
    ]),
  ),
)

const unsubscribe = [
  props.configStore.subscribe(AUTO_TASK_ENABLED_KEY, ({ value }) => {
    enabled.value = value
  }),
  ...AUTO_TASK_SKIP_SETTINGS.map(({ key }) =>
    props.configStore.subscribe(key, ({ value }) => {
      claimValues[key] = !value
    }),
  ),
]

const claimCount = computed(
  () => AUTO_TASK_SKIP_SETTINGS.filter(({ key }) => claimValues[key]).length,
)
const allClaimsSelected = computed(
  () => claimCount.value === AUTO_TASK_SKIP_SETTINGS.length,
)
const entryText = computed(() => {
  if (!enabled.value) return '关'
  return `${claimCount.value}/${AUTO_TASK_SKIP_SETTINGS.length}`
})

onBeforeUnmount(() => unsubscribe.forEach((stop) => stop()))

function updateEnabled(event) {
  enabled.value = event.currentTarget.checked === true
  props.configStore.set(AUTO_TASK_ENABLED_KEY, enabled.value)
}

function updateClaim(key, event) {
  const claim = event.currentTarget.checked === true
  claimValues[key] = claim
  props.configStore.set(key, !claim)
}

function toggleClaims() {
  const next = !allClaimsSelected.value
  for (const { key } of AUTO_TASK_SKIP_SETTINGS) {
    claimValues[key] = next
    props.configStore.set(key, !next)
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
      title="自动领取"
      :max-width="280"
      dialog-class="xiaochao-block-dialog xiaochao-auto-task-dialog"
      @close="isOpen = false"
    >
      <template #header-actions>
        <div
          class="xc-auto-task-master"
          :data-tooltip="AUTO_TASK_ENABLED_TOOLTIP"
        >
          <span class="xc-auto-task-master__label">总开关</span>
          <label
            class="xiaochao-block-switch__toggle xc-auto-task-master__toggle"
          >
            <input
              type="checkbox"
              aria-label="自动领取总开关"
              :checked="enabled"
              @change="updateEnabled"
            >
            <span class="xiaochao-block-switch__slider" />
            <span class="xiaochao-block-switch__state" aria-hidden="true" />
          </label>
        </div>
      </template>
      <section class="xc-auto-task-group" aria-label="领取项">
        <div class="xc-auto-task-group__bar">
          <div class="xc-auto-task-group__label">
            <span class="xc-auto-task-group__title">领取项</span>
            <span class="xc-auto-task-group__count">
              {{ claimCount }}/{{ AUTO_TASK_SKIP_SETTINGS.length }}
            </span>
          </div>
          <button
            type="button"
            class="xc-auto-task-group__toggle"
            :disabled="!enabled"
            :data-tooltip="
              allClaimsSelected ? '清空全部领取项' : '开启全部领取项'
            "
            @click="toggleClaims"
          >
            {{ allClaimsSelected ? '清空' : '全选' }}
          </button>
        </div>
        <p v-if="!enabled" class="xc-auto-task-hint">
          总开关未开启，开启后按勾选项自动领取
        </p>
        <div
          class="xc-auto-task-grid"
          :class="{ 'xc-auto-task-grid--disabled': !enabled }"
        >
          <BlockCheck
            v-for="setting in AUTO_TASK_SKIP_SETTINGS"
            :key="setting.key"
            class="xc-auto-task-row"
            :class="{ 'xiaochao-block-check--disabled': !enabled }"
            :label="setting.label"
            :tooltip="setting.tooltip"
            :checked="claimValues[setting.key]"
            :disabled="!enabled"
            @change="updateClaim(setting.key, $event)"
          />
        </div>
        <p class="xc-auto-task-warning">{{ AUTO_TASK_RECRUIT_WARNING }}</p>
      </section>
    </BaseDialog>
  </section>
</template>

<style scoped>
.xc-auto-task-master {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
}
.xc-auto-task-master__label {
  color: rgba(214, 197, 156, 0.82);
  font-size: 11px;
}
.xc-auto-task-master__toggle {
  width: 46px;
  height: 22px;
  margin: 0;
}
.xc-auto-task-master__toggle .xiaochao-block-switch__slider::before {
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
}
.xc-auto-task-master__toggle
  input:checked
  + .xiaochao-block-switch__slider::before {
  transform: translateX(24px);
}
.xc-auto-task-master__toggle .xiaochao-block-switch__state {
  right: 5px;
  font-size: 9px;
}
.xc-auto-task-master__toggle
  input:checked
  + .xiaochao-block-switch__slider
  + .xiaochao-block-switch__state {
  left: 5px;
}
.xc-auto-task-group__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid rgba(242, 222, 156, 0.12);
}
.xc-auto-task-group__label {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.xc-auto-task-group__title {
  color: #d6c59c;
  font-size: 12px;
  font-weight: 600;
}
.xc-auto-task-group__count {
  color: rgba(214, 197, 156, 0.72);
  font-size: 11px;
}
.xc-auto-task-group__toggle {
  min-height: 22px;
  padding: 0 8px;
  border: 1px solid rgba(242, 222, 156, 0.3);
  border-radius: 4px;
  background: rgba(57, 47, 34, 0.6);
  color: #e6d6a8;
  font-size: 11px;
  cursor: pointer;
}
.xc-auto-task-group__toggle:hover:not(:disabled) {
  border-color: rgba(242, 222, 156, 0.55);
  background: rgba(72, 58, 40, 0.8);
}
.xc-auto-task-group__toggle:disabled {
  opacity: 0.45;
  cursor: default;
}
.xc-auto-task-hint {
  margin: 0 0 6px;
  padding: 4px 6px;
  border-radius: 4px;
  background: rgba(242, 222, 156, 0.05);
  color: rgba(214, 197, 156, 0.78);
  font-size: 11px;
  line-height: 1.4;
}
.xc-auto-task-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 8px;
  row-gap: 2px;
}
.xc-auto-task-row {
  min-height: 28px;
  padding: 0 4px;
  border-radius: 4px;
  transition: background 0.15s ease;
}
.xc-auto-task-row:hover {
  background: rgba(242, 222, 156, 0.05);
}
.xc-auto-task-row :deep(.xiaochao-block-check__box) {
  margin-left: 0;
}
.xc-auto-task-row :deep(.xiaochao-block-check__label) {
  min-width: 0;
  margin-left: 6px;
  white-space: normal;
  overflow-wrap: anywhere;
  color: #e6d6a8;
  font-size: 12px;
  line-height: 1.3;
}
.xc-auto-task-warning {
  margin: 8px 0 0;
  padding-top: 6px;
  border-top: 1px solid rgba(242, 222, 156, 0.08);
  color: rgba(224, 168, 120, 0.88);
  font-size: 11px;
  line-height: 1.45;
}
</style>
