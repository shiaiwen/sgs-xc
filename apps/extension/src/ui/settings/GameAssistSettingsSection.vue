<script setup>
/** 游戏辅助开关：进阶辅助、自动换将、百胜。 */
import { onBeforeUnmount, reactive } from 'vue';
import {
  AUTO_HG_ENABLED_KEY,
  BAI_SHENG_ENABLED_KEY,
  EXTRA_ASSIST_CHARACTER_SETTINGS,
} from '../../features/extra-assist/extra-assist-settings';

const props = defineProps({
  configStore: {
    type: Object,
    required: true,
  },
});

const values = reactive(Object.fromEntries(
  EXTRA_ASSIST_CHARACTER_SETTINGS.map(({ key }) => [key, props.configStore.get(key)])
));
const unsubscribe = EXTRA_ASSIST_CHARACTER_SETTINGS.map(({ key }) =>
  props.configStore.subscribe(key, ({ value }) => {
    values[key] = value;
  })
);

// 自动化入口已下线；同步关闭历史遗留的开启状态，避免功能隐藏后仍在后台运行。
for (const key of [AUTO_HG_ENABLED_KEY, BAI_SHENG_ENABLED_KEY]) {
  if (props.configStore.get(key) === true) props.configStore.set(key, false);
}

onBeforeUnmount(() => unsubscribe.forEach((stop) => stop()));

function updateSetting(key, event) {
  props.configStore.set(key, event.currentTarget.checked);
}

</script>

<template>
  <section
    class="xiaochao-settings-section xiaochao-game-assist-section"
    aria-label="武将辅助"
  >
    <div class="xiaochao-settings-section__body">
      <div class="xiaochao-settings-grid xiaochao-display-switch-grid">
        <div
          v-for="setting in EXTRA_ASSIST_CHARACTER_SETTINGS"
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
    </div>
  </section>
</template>
