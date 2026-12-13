<script setup>
/** 山河图设置：标题栏地图开关，以及商店预览入口。 */
import { onBeforeUnmount, ref } from "vue";
import {
  SHANHETU_OPEN_SHOP_LABEL,
  SHANHETU_OPEN_SHOP_TOOLTIP,
  SHANHETU_SHOP_PREVIEW_EMPTY_HINT,
  SHANHETU_SHOP_PREVIEW_TOOLTIP,
  SHANHETU_MAP_SETTING,
} from "../../features/shanhetu/shanhetu-settings";

const props = defineProps({
  configStore: {
    type: Object,
    required: true,
  },
  openShop: {
    type: Function,
    required: true,
  },
  getShopPreview: {
    type: Function,
    default: null,
  },
  subscribeShopPreview: {
    type: Function,
    default: null,
  },
});

const mapEnabled = ref(props.configStore.get(SHANHETU_MAP_SETTING.key));
const unsubscribe = props.configStore.subscribe(SHANHETU_MAP_SETTING.key, ({ value }) => {
  mapEnabled.value = value;
});

const previewItems = ref(
  typeof props.getShopPreview === "function" ? [...props.getShopPreview()] : [],
);
const stopPreview =
  typeof props.subscribeShopPreview === "function"
    ? props.subscribeShopPreview((items) => {
        previewItems.value = Array.isArray(items) ? [...items] : [];
      })
    : null;

onBeforeUnmount(() => {
  unsubscribe();
  if (typeof stopPreview === "function") stopPreview();
});

function updateSetting(key, event) {
  props.configStore.set(key, event.currentTarget.checked);
}

function handleOpenShop() {
  props.openShop();
}
</script>

<template>
  <section
    class="xiaochao-settings-section xiaochao-others-settings-section xiaochao-shanhetu-section"
    aria-label="山河图"
  >
    <header class="xiaochao-settings-section__header">
      <h4 class="xiaochao-settings-section__title">{{ SHANHETU_MAP_SETTING.label }}</h4>
      <label
        class="xiaochao-block-switch__toggle"
        :data-tooltip="SHANHETU_MAP_SETTING.tooltip"
        :title="SHANHETU_MAP_SETTING.tooltip"
      >
        <input
          type="checkbox"
          :aria-label="SHANHETU_MAP_SETTING.label"
          :checked="mapEnabled"
          @change="updateSetting(SHANHETU_MAP_SETTING.key, $event)"
        />
        <span class="xiaochao-block-switch__slider" />
        <span class="xiaochao-block-switch__state" aria-hidden="true" />
      </label>
    </header>
    <div class="xiaochao-settings-section__body">
      <div
        class="xiaochao-shanhetu-shop-preview"
        :data-tooltip="SHANHETU_SHOP_PREVIEW_TOOLTIP"
        aria-label="集市透视"
      >
        <p
          v-if="!previewItems.length"
          class="xiaochao-shanhetu-shop-preview__empty"
        >
          {{ SHANHETU_SHOP_PREVIEW_EMPTY_HINT }}
        </p>
        <div
          v-else
          class="xiaochao-shanhetu-shop-preview__list"
          role="list"
        >
          <button
            v-for="item in previewItems"
            :key="item.id"
            type="button"
            class="xiaochao-shanhetu-shop-preview__item"
            :data-level="item.level >= 1 && item.level <= 4 ? item.level : 0"
            :title="item.title || item.label"
            role="listitem"
          >
            {{ item.label }}
          </button>
        </div>
      </div>
      <div class="xiaochao-shanhetu-shop-actions">
        <button
          type="button"
          class="xiaochao-shanhetu-shop-btn"
          :data-tooltip="SHANHETU_OPEN_SHOP_TOOLTIP"
          @click="handleOpenShop"
        >
          {{ SHANHETU_OPEN_SHOP_LABEL }}
        </button>
      </div>
    </div>
  </section>
</template>
