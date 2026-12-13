<script setup>
/**
 * 面板标题栏：左侧插槽展示回合/出杀等状态，右侧停靠与折叠按钮。
 * 点标题栏空白区域也可折叠/展开；按钮（停靠/折叠/插槽内控件）只执行自身动作。
 * pointerdown 冒泡给父级启动拖拽；按钮自身 stop 以免误拖。
 */
defineProps({
  collapsed: {
    type: Boolean,
    required: true,
  },
  dockedRight: Boolean,
});

const emit = defineEmits(['toggle', 'drag-start', 'toggle-dock', 'header-click']);

function onHeaderClick(event) {
  const target = event.target;
  if (target instanceof Element && target.closest('button, a, input, select, textarea, [data-no-header-toggle]')) return;
  emit('header-click');
}
</script>

<template>
  <header
    id="header"
    class="xc-frame-header xiaochao-panel__header"
    @pointerdown="$emit('drag-start', $event)"
    @click="onHeaderClick"
  >
    <div class="xc-frame-header__status">
      <slot />
    </div>
    <button
      type="button"
      id="toggle-me"
      class="xc-frame-toggle xiaochao-panel__toggle"
      :data-collapsed="collapsed ? '1' : '0'"
      :aria-expanded="String(!collapsed)"
      :aria-label="collapsed ? '展开小抄' : '折叠小抄'"
      :data-tooltip="collapsed ? '展开小抄' : '折叠小抄'"
      @pointerdown.stop
      @click="$emit('toggle')"
    >
      <span class="xc-frame-toggle__icon" aria-hidden="true">
        <span class="xc-frame-toggle__arrow xc-frame-toggle__arrow--bottom-left" />
        <span class="xc-frame-toggle__arrow xc-frame-toggle__arrow--top-right" />
      </span>
    </button>
    <button
      v-if="!collapsed"
      type="button"
      class="xc-frame-dock-button"
      :aria-label="dockedRight ? '取消停靠' : '停靠右侧'"
      :aria-pressed="String(dockedRight)"
      :data-tooltip="dockedRight ? '取消停靠' : '停靠右侧'"
      @pointerdown.stop
      @click="$emit('toggle-dock')"
    >
      <svg
        class="xc-frame-dock-button__icon"
        viewBox="0 0 20 20"
        aria-hidden="true"
      >
        <rect x="2" y="3" width="16" height="14" rx="2" />
        <path d="M13 3v14" />
        <path :d="dockedRight ? 'M9 7l-3 3 3 3' : 'M6 7l3 3-3 3'" />
      </svg>
    </button>
  </header>
</template>
