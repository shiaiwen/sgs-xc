<script setup lang="ts">
/** 周年庆互助：点按展开/收起，展开后展示开关、刷新与统计。 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  ensureAnniversaryAssistReady,
  getAnniversaryAssistController,
  subscribeAnniversaryAssistController,
} from '../../features/anniversary-assist/anniversary-assist-registry';
import type { AnniversaryAssistUiStatus } from '../../features/anniversary-assist/anniversary-assist-types';

const isExpanded = ref(false);
const enabled = ref(false);
const status = ref<AnniversaryAssistUiStatus>({
  phase: 'idle',
  message: '默认关闭',
  totals: { given: 0, received: 0, pending: 0 },
  todayUsed: '0/3',
  activityOpen: false,
  enabled: false,
});

let unsubscribe: (() => void) | null = null;
let unsubscribeRegistry: (() => void) | undefined;

const entryText = computed(() => {
  if (status.value.activityEnded) return '已结束';
  if (!enabled.value) return '关';
  if (!status.value.activityOpen) return '未开';
  return status.value.todayUsed;
});

function bindController(): void {
  unsubscribe?.();
  const controller = getAnniversaryAssistController();
  if (!controller) return;
  status.value = controller.getStatus();
  enabled.value = status.value.enabled;
  unsubscribe = controller.subscribe((next) => {
    status.value = next;
    enabled.value = next.enabled;
  });
}

onMounted(() => { unsubscribeRegistry = subscribeAnniversaryAssistController(bindController); });
onBeforeUnmount(() => { unsubscribe?.(); unsubscribeRegistry?.(); });

/** 点条目展开/收起；展开时拉一次服务端统计。 */
function toggleExpanded(): void {
  isExpanded.value = !isExpanded.value;
  if (!isExpanded.value) return;
  ensureAnniversaryAssistReady();
  bindController();
  getAnniversaryAssistController()?.refresh();
}

async function toggleEnabled(event: Event): Promise<void> {
  ensureAnniversaryAssistReady();
  const controller = getAnniversaryAssistController();
  if (!controller) return;
  try { await controller.setEnabled((event.currentTarget as HTMLInputElement).checked); }
  catch { /* 开关失败时状态由控制器回写 */ }
}

function refresh(event: Event): void {
  event.stopPropagation();
  ensureAnniversaryAssistReady();
  getAnniversaryAssistController()?.refresh();
}
</script>

<template>
  <div class="xiaochao-anniversary-assist-entry" aria-label="周年庆互助">
    <button
      type="button"
      class="xiaochao-block-entry xiaochao-others-fold-trigger xiaochao-anniversary-assist-entry__trigger"
      :aria-expanded="isExpanded"
      data-tooltip="经典版周年庆每日互绑；默认关闭；仅在选模式页与房间列表执行"
      @click="toggleExpanded"
    >
      <span>周年庆互助</span>
      <span class="xiaochao-anniversary-assist-entry__meta">
        <span class="xiaochao-block-entry__count">{{ entryText }}</span>
        <span
          class="xiaochao-anniversary-assist-entry__arrow"
          :class="{ 'xiaochao-anniversary-assist-entry__arrow--open': isExpanded }"
          aria-hidden="true"
        >▾</span>
      </span>
    </button>
    <div v-show="isExpanded" class="xiaochao-anniversary-assist-entry__body">
      <div
        class="xiaochao-anniversary-assist-entry__row"
        data-tooltip="每日互助默认关闭；开启后仅在选模式页或房间列表自动参与"
      >
        <div class="xiaochao-block-switch xiaochao-anniversary-assist__switch" @click.stop>
          <label class="xiaochao-block-switch__toggle">
            <input
              type="checkbox"
              aria-label="每日互助"
              :checked="enabled"
              :disabled="status.activityEnded"
              @change="toggleEnabled"
            >
            <span class="xiaochao-block-switch__slider" />
            <span class="xiaochao-block-switch__state" />
          </label>
        </div>
        <button
          type="button"
          class="xiaochao-block-select-btn xiaochao-anniversary-assist-entry__refresh"
          :disabled="!enabled || status.activityEnded"
          @click="refresh"
        >
          刷新
        </button>
        <p
          class="xiaochao-anniversary-assist__summary xiaochao-anniversary-assist-entry__summary"
          :class="{ 'xiaochao-anniversary-assist__summary--error': status.phase === 'error' }"
          :title="status.message"
        >
          <span>帮绑 <strong>{{ status.todayUsed }}</strong></span>
          <span>贡献 <strong>{{ status.totals.given }}</strong></span>
          <span>收到 <strong>{{ status.totals.received }}</strong></span>
        </p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.xiaochao-anniversary-assist-entry__trigger {
  gap: 6px;
}
.xiaochao-anniversary-assist-entry__meta {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  margin-left: auto;
  gap: 4px;
}
.xiaochao-anniversary-assist-entry__arrow {
  font-size: 11px;
  line-height: 1;
  color: rgba(242, 222, 156, 0.65);
  transition: transform 0.15s ease;
  transform: rotate(-90deg);
}
.xiaochao-anniversary-assist-entry__arrow--open {
  transform: rotate(0deg);
}
.xiaochao-anniversary-assist-entry__body {
  padding: 2px 2px 4px;
}
.xiaochao-anniversary-assist-entry__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border: 1px solid rgba(242, 222, 156, 0.22);
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.14);
}
.xiaochao-anniversary-assist-entry__summary {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  padding: 0;
}
</style>