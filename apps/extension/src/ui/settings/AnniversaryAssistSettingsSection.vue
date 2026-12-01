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
const refreshing = ref(false);
const refreshFeedback = ref<'idle' | 'success' | 'error'>('idle');
const refreshError = ref('');
let feedbackTimer: ReturnType<typeof setTimeout> | undefined;
let unmounted = false;
const status = ref<AnniversaryAssistUiStatus>({
  phase: 'idle',
  message: '默认关闭',
  totals: { given: 0, received: 0, pending: 0 },
  todayUsed: '—/3',
  activityOpen: false,
  enabled: false,
});

let unsubscribe: (() => void) | null = null;
let unsubscribeRegistry: (() => void) | undefined;

const busy = computed(() => refreshing.value || ['syncing', 'binding', 'verifying'].includes(status.value.phase));
const refreshLabel = computed(() => {
  if (busy.value) return status.value.phase === 'binding' ? '帮绑中' : status.value.phase === 'verifying' ? '核验中' : '刷新中';
  if (refreshFeedback.value === 'error' || status.value.phase === 'error') return '重试';
  return refreshFeedback.value === 'success' ? '已刷新' : '刷新';
});
const stateLabel = computed(() => {
  if (status.value.phase === 'binding') return '帮绑中';
  if (status.value.phase === 'verifying') return '核验中';
  if (status.value.phase === 'syncing') return '同步中';
  const labels: Record<string, string> = {
    waiting: '等互助', receiving: '待接收', limit_reached: '次数满', verifying: '待核验',
    waiting_login: '待登录', unavailable: '未就绪', error: '待重试',
  };
  return labels[status.value.state ?? ''] ?? '';
});
const statusTooltip = computed(() => {
  const message = refreshError.value || status.value.message;
  if (!status.value.nextSyncAt || !enabled.value) return message;
  const next = new Date(status.value.nextSyncAt).toLocaleTimeString('zh-CN', { hour12: false });
  return `${message}；下次自动同步 ${next}`;
});

const entryText = computed(() => {
  if (status.value.activityEnded) return '已结束';
  if (!enabled.value) return '关';
  if (!status.value.activityOpen) return '—/3';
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
    if (!refreshing.value && next.phase !== 'error' && refreshFeedback.value === 'error') {
      refreshFeedback.value = 'idle';
      refreshError.value = '';
    }
  });
}

onMounted(() => { unsubscribeRegistry = subscribeAnniversaryAssistController(bindController); });
onBeforeUnmount(() => {
  unmounted = true;
  clearTimeout(feedbackTimer);
  unsubscribe?.();
  unsubscribeRegistry?.();
});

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

async function refresh(event: Event): Promise<void> {
  event.stopPropagation();
  if (busy.value) return;
  clearTimeout(feedbackTimer);
  refreshing.value = true;
  refreshFeedback.value = 'idle';
  refreshError.value = '';
  try {
    ensureAnniversaryAssistReady();
    const controller = getAnniversaryAssistController();
    if (!controller) throw new Error('互助尚未就绪，请稍后重试');
    await controller.refresh();
    if (unmounted) return;
    refreshFeedback.value = controller.getStatus().phase === 'error' ? 'error' : 'success';
    if (refreshFeedback.value === 'success') {
      feedbackTimer = setTimeout(() => { refreshFeedback.value = 'idle'; }, 1800);
    }
  } catch (error) {
    if (unmounted) return;
    refreshFeedback.value = 'error';
    refreshError.value = error instanceof Error ? error.message : '刷新未完成，请重试';
  } finally {
    if (!unmounted) refreshing.value = false;
  }
}
</script>

<template>
  <div class="xiaochao-anniversary-assist-entry" aria-label="周年庆互助">
    <button
      type="button"
      class="xiaochao-block-entry xiaochao-others-fold-trigger xiaochao-anniversary-assist-entry__trigger"
      :aria-expanded="isExpanded"
      :data-tooltip="`${statusTooltip}。开启后自动匹配与续报，牌局中也可参与；今天被帮得少的人优先，次数相同再比贡献。收到仍需等待其他玩家帮绑。`"
      @click="toggleExpanded"
    >
      <span>周年庆互助</span>
      <span class="xiaochao-anniversary-assist-entry__meta">
        <span
          v-if="enabled && stateLabel"
          class="xiaochao-anniversary-assist-entry__state"
          :class="{ 'is-error': status.phase === 'error' }"
          role="status"
          aria-live="polite"
        >{{ stateLabel }}</span>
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
        :data-tooltip="statusTooltip"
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
          :class="{ 'is-busy': busy, 'is-success': !busy && refreshFeedback === 'success' }"
          :disabled="!enabled || status.activityEnded || busy"
          :aria-busy="busy"
          :title="!enabled ? '请先开启互助' : statusTooltip"
          @click="refresh"
        >
          <svg
            class="xiaochao-anniversary-assist-entry__refresh-icon"
            :class="{ 'is-spinning': busy }"
            width="12" height="12" viewBox="0 0 16 16" fill="none"
            stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"
            aria-hidden="true"
          >
            <path v-if="!busy && refreshFeedback === 'success'" d="m3 8 3.2 3.2L13 4.5" />
            <template v-else>
              <path d="M12.7 6A5 5 0 1 0 13 9" />
              <path d="M12.7 2.5V6H9.2" />
            </template>
          </svg>
          <span>{{ refreshLabel }}</span>
        </button>
        <p
          class="xiaochao-anniversary-assist__summary xiaochao-anniversary-assist-entry__summary"
          :class="{ 'xiaochao-anniversary-assist__summary--error': status.phase === 'error' }"
          :title="`帮绑包含游戏内手动使用的次数；贡献和收到为今日核验成功的互助次数。${statusTooltip}`"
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
.xiaochao-anniversary-assist-entry__state {
  color: rgba(214, 197, 156, 0.82);
  font-size: 10px;
  font-weight: 400;
}
.xiaochao-anniversary-assist-entry__state.is-error {
  color: #ffb3b3;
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
.xiaochao-anniversary-assist-entry__refresh-icon {
  flex: 0 0 auto;
}
.xiaochao-anniversary-assist-entry__refresh-icon.is-spinning {
  animation: anniversary-refresh-spin 0.8s linear infinite;
}
@keyframes anniversary-refresh-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .xiaochao-anniversary-assist-entry__refresh-icon.is-spinning {
    animation: none;
  }
}
</style>
