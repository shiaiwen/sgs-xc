<script setup>
/** 皮肤与背景设置：本地皮肤、官方壁纸、皮肤纸等。 */
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import BaseDialog from '../dialog/BaseDialog.vue'
import {
  ALL_SKIN_BACKGROUND_SETTINGS,
  BACKGROUND_SETTINGS,
  SKIN_SETTINGS,
} from '../../features/skin-background/skin-background-settings'

const props = defineProps({
  configStore: {
    type: Object,
    required: true,
  },
})

const groups = [
  { id: 'skin', title: '皮肤设置', settings: SKIN_SETTINGS },
  { id: 'background', title: '背景设置', settings: BACKGROUND_SETTINGS },
]

const isOpen = ref(false)
const values = reactive(
  Object.fromEntries(
    ALL_SKIN_BACKGROUND_SETTINGS.map(({ key }) => [
      key,
      props.configStore.get(key),
    ]),
  ),
)
const unsubscribe = ALL_SKIN_BACKGROUND_SETTINGS.map(({ key }) =>
  props.configStore.subscribe(key, ({ value }) => {
    values[key] = value
  }),
)
const enabledCount = computed(
  () =>
    ALL_SKIN_BACKGROUND_SETTINGS.filter(({ key }) => values[key] === true)
      .length,
)

onBeforeUnmount(() => unsubscribe.forEach((stop) => stop()))

function isVisible(setting) {
  return !setting.visibleWhen || values[setting.visibleWhen]
}

function visibleSettings(group) {
  return group.settings.filter(isVisible)
}

function groupEnabledCount(group) {
  return visibleSettings(group).filter(({ key }) => values[key] === true).length
}

function isGroupAllSelected(group) {
  const visible = visibleSettings(group)
  return visible.length > 0 && groupEnabledCount(group) === visible.length
}

function toggleGroup(group) {
  const next = !isGroupAllSelected(group)
  for (const { key } of group.settings) {
    values[key] = next
    props.configStore.set(key, next)
  }
}

function updateSetting(key, event) {
  const checked = event.currentTarget.checked === true
  values[key] = checked
  props.configStore.set(key, checked)
}
</script>

<template>
  <section class="xiaochao-settings-section" aria-label="皮肤与背景">
    <div class="xiaochao-settings-section__body">
      <button
        type="button"
        class="xiaochao-block-entry"
        data-tooltip="本地解锁自己与他人的武将皮肤&#10;本地解锁官方主题背景&#10;本地解锁将任意皮肤做背景"
        @click="isOpen = true"
      >
        <span>皮肤与背景</span>
        <span class="xiaochao-block-entry__count">
          {{ enabledCount }}/{{ ALL_SKIN_BACKGROUND_SETTINGS.length }}
        </span>
      </button>
    </div>
    <BaseDialog
      :open="isOpen"
      title="皮肤与背景"
      dialog-class="xiaochao-block-dialog xiaochao-skin-background-dialog"
      @close="isOpen = false"
    >
      <div class="xc-skin-groups">
        <section
          v-for="group in groups"
          :key="group.id"
          class="xc-skin-group"
          :aria-label="group.title"
        >
          <div class="xc-skin-group__bar">
            <div class="xc-skin-group__label">
              <span class="xc-skin-group__title">{{ group.title }}</span>
              <span class="xc-skin-group__count">
                {{ groupEnabledCount(group) }}/{{ visibleSettings(group).length }}
              </span>
            </div>
            <button
              type="button"
              class="xc-skin-group__toggle"
              :data-tooltip="
                isGroupAllSelected(group)
                  ? '清空本组全部开关'
                  : '开启本组全部开关'
              "
              @click="toggleGroup(group)"
            >
              {{ isGroupAllSelected(group) ? '清空' : '全选' }}
            </button>
          </div>
          <div
            class="xc-skin-group__grid"
            :class="{
              'xc-skin-group__grid--two': visibleSettings(group).length === 2,
            }"
          >
            <label
              v-for="setting in visibleSettings(group)"
              :key="setting.key"
              class="xiaochao-block-switch xc-skin-switch"
              :data-tooltip="setting.tooltip"
            >
              <span class="xiaochao-block-switch__label">
                {{ setting.label }}
              </span>
              <span
                class="xiaochao-block-switch__toggle"
                :title="setting.tooltip"
              >
                <input
                  type="checkbox"
                  :aria-label="setting.label"
                  :checked="values[setting.key] === true"
                  @change="updateSetting(setting.key, $event)"
                >
                <span class="xiaochao-block-switch__slider" />
                <span
                  class="xiaochao-block-switch__state"
                  aria-hidden="true"
                />
              </span>
            </label>
          </div>
        </section>
      </div>
    </BaseDialog>
  </section>
</template>

<style scoped>
.xc-skin-groups {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.xc-skin-group {
  box-sizing: border-box;
  padding: 0 2px;
}
.xc-skin-group__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid rgba(242, 222, 156, 0.12);
}
.xc-skin-group__label {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.xc-skin-group__title {
  color: #d6c59c;
  font-size: 12px;
  font-weight: 600;
}
.xc-skin-group__count {
  color: rgba(214, 197, 156, 0.72);
  font-size: 11px;
}
.xc-skin-group__toggle {
  min-height: 22px;
  padding: 0 8px;
  border: 1px solid rgba(242, 222, 156, 0.3);
  border-radius: 4px;
  background: rgba(57, 47, 34, 0.6);
  color: #e6d6a8;
  font-size: 11px;
  cursor: pointer;
}
.xc-skin-group__toggle:hover {
  border-color: rgba(242, 222, 156, 0.55);
  background: rgba(72, 58, 40, 0.8);
}
.xc-skin-group__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px 4px;
}
.xc-skin-group__grid--two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.xc-skin-switch {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 0;
  padding: 2px 0;
  cursor: pointer;
}
.xc-skin-switch .xiaochao-block-switch__label {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 28px;
  margin: 0 0 4px;
  text-align: center;
  white-space: normal;
  overflow-wrap: anywhere;
  color: #f2de9c;
  font-size: 12px;
  line-height: 1.25;
}
.xc-skin-switch .xiaochao-block-switch__toggle {
  flex: 0 0 auto;
  margin: 0 auto;
}
</style>
