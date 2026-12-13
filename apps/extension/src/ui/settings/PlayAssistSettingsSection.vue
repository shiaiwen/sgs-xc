<script setup>
/** 出牌辅助：常规页入口，点开弹框选择对局内自动处理的项目。 */
import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import BaseDialog from '../dialog/BaseDialog.vue';
import { PLAY_ASSIST_SWITCH_SETTINGS } from '../../features/play-assist/play-assist-settings';

const props = defineProps({
  configStore: {
    type: Object,
    required: true,
  },
});

const isOpen = ref(false);
const values = reactive(Object.fromEntries(
  PLAY_ASSIST_SWITCH_SETTINGS.map(({ key }) => [key, props.configStore.get(key)])
));
const unsubscribe = PLAY_ASSIST_SWITCH_SETTINGS.map(({ key }) =>
  props.configStore.subscribe(key, ({ value }) => {
    values[key] = value;
  })
);

const enabledCount = computed(
  () => PLAY_ASSIST_SWITCH_SETTINGS.filter(({ key }) => values[key] === true).length
);
const entryText = computed(() => (
  enabledCount.value ? `${enabledCount.value}/${PLAY_ASSIST_SWITCH_SETTINGS.length}` : '关'
));

onBeforeUnmount(() => unsubscribe.forEach((stop) => stop()));

function updateSetting(key, event) {
  props.configStore.set(key, event.currentTarget.checked);
}
</script>

<template>
  <section class="xiaochao-settings-section" aria-label="出牌辅助">
    <div class="xiaochao-settings-section__body">
      <button
        type="button"
        class="xiaochao-block-entry"
        data-tooltip="打开出牌辅助设置"
        @click="isOpen = true"
      >
        <span>出牌辅助</span>
        <span class="xiaochao-block-entry__count">{{ entryText }}</span>
      </button>
    </div>
    <BaseDialog
      :open="isOpen"
      title="出牌辅助"
      dialog-class="xiaochao-block-dialog xiaochao-play-assist-dialog"
      @close="isOpen = false"
    >
      <section class="xiaochao-block-group">
        <div class="xiaochao-block-group__grid">
          <div
            v-for="setting in PLAY_ASSIST_SWITCH_SETTINGS"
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
                :checked="values[setting.key]"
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
