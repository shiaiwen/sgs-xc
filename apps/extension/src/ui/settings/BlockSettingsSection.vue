<script setup>
/** 屏蔽设置：广告/MVP/特效/红点/阵营口号等开关列表。 */
import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import BaseDialog from '../dialog/BaseDialog.vue';
import SettingsGroupTitle from './SettingsGroupTitle.vue';
import {
  ALL_BLOCK_SETTINGS,
  BLOCK_EFFECT_SETTINGS,
  BLOCK_OTHER_SETTINGS,
} from '../../features/block-effects/block-effect-settings';

const props = defineProps({
  configStore: {
    type: Object,
    required: true,
  },
});

const groups = [
  { id: 'effect', title: '特效屏蔽', settings: BLOCK_EFFECT_SETTINGS },
  { id: 'other', title: '其他屏蔽', settings: BLOCK_OTHER_SETTINGS },
];

const isOpen = ref(false);
const values = reactive(Object.fromEntries(
  ALL_BLOCK_SETTINGS.map(({ key }) => [key, props.configStore.get(key)])
));
const unsubscribe = ALL_BLOCK_SETTINGS.map(({ key }) => props.configStore.subscribe(key, ({ value }) => {
  values[key] = value;
}));
const enabledCount = computed(() => ALL_BLOCK_SETTINGS.filter(({ key }) => values[key] === true).length);
const allSelected = computed(() => enabledCount.value === ALL_BLOCK_SETTINGS.length);

onBeforeUnmount(() => unsubscribe.forEach((stop) => stop()));

function updateSetting(key, event) {
  const checked = event.currentTarget.checked === true;
  values[key] = checked;
  props.configStore.set(key, checked);
}

function writeAll(resolveNext) {
  const next = {};
  for (const { key } of ALL_BLOCK_SETTINGS) next[key] = resolveNext(key) === true;
  for (const { key } of ALL_BLOCK_SETTINGS) values[key] = next[key];
  for (const { key } of ALL_BLOCK_SETTINGS) {
    try {
      props.configStore.set(key, next[key]);
    } catch {
      // 某一项的后续处理失败时，剩下的开关继续写。
    }
  }
}

function toggleAll() {
  const enable = !allSelected.value;
  writeAll(() => enable);
}
</script>

<template>
  <section class="xiaochao-settings-section" aria-label="屏蔽设置">
    <div class="xiaochao-settings-section__body">
      <button
        type="button"
        class="xiaochao-block-entry"
        data-tooltip="屏蔽各种恼人的元素"
        @click="isOpen = true"
      >
        <span>屏蔽设置</span>
        <span class="xiaochao-block-entry__count">{{ enabledCount }}/{{ ALL_BLOCK_SETTINGS.length }}</span>
      </button>
    </div>
    <BaseDialog
      :open="isOpen"
      title="屏蔽设置"
      dialog-class="xiaochao-block-dialog"
      @close="isOpen = false"
    >
      <template #header-actions>
        <button
          type="button"
          class="xiaochao-block-select-btn"
          :data-tooltip="allSelected ? '关闭全部屏蔽项' : '开启全部屏蔽项'"
          @click="toggleAll"
        >
          {{ allSelected ? '一键关闭' : '一键开启' }}
        </button>
      </template>
      <section
        v-for="group in groups"
        :key="group.id"
        class="xiaochao-block-group"
      >
        <SettingsGroupTitle :title="group.title" />
        <div class="xiaochao-block-group__grid">
          <div
            v-for="setting in group.settings"
            :key="setting.key"
            class="xiaochao-block-switch"
            :data-tooltip="setting.tooltip"
          >
            <span class="xiaochao-block-switch__label">{{ setting.label }}</span>
            <label
              class="xiaochao-block-switch__toggle"
              :data-tooltip="setting.tooltip"
              :title="setting.tooltip"
            >
              <input
                type="checkbox"
                :aria-label="setting.label"
                :checked="values[setting.key] === true"
                @change="updateSetting(setting.key, $event)"
              >
              <span class="xiaochao-block-switch__slider" />
              <span class="xiaochao-block-switch__state" aria-hidden="true" />
            </label>
          </div>
        </div>
      </section>
    </BaseDialog>
  </section>
</template>
