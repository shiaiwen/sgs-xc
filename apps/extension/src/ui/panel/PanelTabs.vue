<script setup>
/**
 * 主面板一级 Tab：明牌 / 设置 / 其他。
 * “其他”页在有版本更新时可显示高亮（othersHasUpdate）。
 */
import { XIAOCHAO_PANEL_TABS } from './panel-model';

const props = defineProps({
  activeTabId: {
    type: String,
    required: true,
  },
  othersHasUpdate: {
    type: Boolean,
    default: false,
  },
});

const emit = defineEmits(['select']);

function handleKeydown(event) {
  const tabs = XIAOCHAO_PANEL_TABS;
  const index = tabs.findIndex((tab) => tab.id === props.activeTabId);
  let next;
  switch (event.key) {
    case 'ArrowRight': next = (index + 1) % tabs.length; break;
    case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
    case 'Home': next = 0; break;
    case 'End': next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  emit('select', tabs[next].id);
  event.currentTarget.parentElement.querySelectorAll('[role="tab"]')[next]?.focus();
}
</script>

<template>
  <nav
    class="xc-main-tabs xiaochao-panel__tabs"
    style="pointer-events: auto; flex: 0 0 auto"
    aria-label="小抄功能分类"
  >
    <div class="xiaochao-panel__tab-group" role="tablist" aria-label="小抄功能分类">
    <button
      v-for="tab in XIAOCHAO_PANEL_TABS"
      :id="`xiaochao-main-tab-${tab.id}`"
      :key="tab.id"
      type="button"
      role="tab"
      :aria-controls="`xiaochao-main-panel-${tab.id}`"
      :tabindex="tab.id === activeTabId ? 0 : -1"
      class="xc-main-tab"
      :aria-selected="tab.id === activeTabId"
      :class="{
        active: tab.id === activeTabId,
        'xc-main-tab--update': tab.id === 'others' && othersHasUpdate
      }"
      @click="$emit('select', tab.id)"
      @keydown="handleKeydown"
    >
      {{ tab.label }}
    </button>
    </div>
  </nav>
</template>
