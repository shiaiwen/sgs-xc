<script setup>
/**
 * 面板标题栏：左侧插槽展示回合/出杀等状态，右侧停靠与折叠按钮。
 * 点标题栏空白区域也可折叠/展开；按钮（停靠/折叠/插槽内控件）只执行自身动作。
 * pointerdown 冒泡给父级启动拖拽；按钮自身 stop 以免误拖。
 */
import PanelDockIcon from '../icons/PanelDockIcon.vue'

defineProps({
  collapsed: {
    type: Boolean,
    required: true,
  },
  dockedRight: Boolean,
})

const emit = defineEmits([
  'toggle',
  'drag-start',
  'toggle-dock',
  'header-click',
])

function onHeaderClick(event) {
  const target = event.target
  if (
    target instanceof Element &&
    target.closest(
      'button, a, input, select, textarea, [data-no-header-toggle]',
    )
  )
    return
  emit('header-click')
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
      id="toggle-me"
      type="button"
      class="xc-frame-toggle xiaochao-panel__toggle"
      :data-collapsed="collapsed ? '1' : '0'"
      :aria-expanded="String(!collapsed)"
      :aria-label="collapsed ? '展开小抄' : '折叠小抄'"
      :data-tooltip="collapsed ? '展开小抄' : '折叠小抄'"
      @pointerdown.stop
      @click.stop="$emit('toggle')"
    >
      <svg
        v-if="collapsed"
        class="xc-frame-toggle__chevron"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
      <span v-else class="xc-frame-toggle__icon" aria-hidden="true">
        <span
          class="xc-frame-toggle__arrow xc-frame-toggle__arrow--bottom-left"
        />
        <span
          class="xc-frame-toggle__arrow xc-frame-toggle__arrow--top-right"
        />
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
      @click.stop="$emit('toggle-dock')"
    >
      <PanelDockIcon
        class="xc-frame-dock-button__icon"
        :docked-right="dockedRight"
      />
    </button>
  </header>
</template>
