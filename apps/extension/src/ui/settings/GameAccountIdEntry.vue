<script setup lang="ts">
/**
 * 其他页重置按钮下方展示本号游戏 ID，单行 id: 编号，点击复制。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { CONFIG_ACCOUNT_SYNC_EVENT } from '../../config/config-store.ts';
import { resolveGameAccountId } from '../../runtime/game-account-session.ts';
import { showToast } from '../toast/show-toast.ts';
import CopyIcon from '../icons/CopyIcon.vue';

const gameUserId = ref('');
let lastShownId = '';

function refreshGameUserId(): void {
  const next = resolveGameAccountId(window) || '';
  if (next === lastShownId) return;
  lastShownId = next;
  gameUserId.value = next;
}

const displayId = computed(() => gameUserId.value || '未登录');

const entryTooltip = computed(() => (
  gameUserId.value ? '点击复制游戏数字 ID' : '登录并进游戏后显示'
));

async function copyGameUserId(): Promise<void> {
  const text = gameUserId.value.trim();
  if (!text) {
    showToast('当前未读到游戏ID', 'warning', 3000);
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast('已复制', 'success', 2000);
  } catch {
    showToast('复制失败，请手动选中复制', 'error', 3000);
  }
}

onMounted(() => {
  refreshGameUserId();
  window.addEventListener(CONFIG_ACCOUNT_SYNC_EVENT, refreshGameUserId);
});

onBeforeUnmount(() => {
  window.removeEventListener(CONFIG_ACCOUNT_SYNC_EVENT, refreshGameUserId);
});
</script>

<template>
  <button
    type="button"
    class="xiaochao-block-entry xiaochao-game-user-id-row"
    :data-tooltip="entryTooltip"
    @click="copyGameUserId"
  >
  <span class="xiaochao-game-user-id-row__label">id:</span>
    <span class="xiaochao-game-user-id-row__value">{{ displayId }}</span>
    <CopyIcon class="xiaochao-game-user-id-row__copy-icon" />
  </button>
</template>

<style scoped>
.xiaochao-game-user-id-row__copy-icon {
  align-self: center;
  width: 12px;
  height: 12px;
  flex: 0 0 auto;
  margin-left: 2px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.8;
}
</style>