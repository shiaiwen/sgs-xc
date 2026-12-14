<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { CONFIG_ACCOUNT_SYNC_EVENT } from '../../config/config-store.ts';
import { getAutoBotController } from '../../features/auto-bot/auto-bot-registry.ts';
import { showToast } from '../toast/show-toast.ts';
import { achievementPage, achievementStatusPage, openNativeReport } from './achievement-page.ts';

const props = defineProps<{ platform?: string }>();
const loading = ref(false);
let generation = 0;
let popup: Window | null = null;

function renderBrowserPage(html: string) {
  if (!popup || popup.closed) return;
  popup.document.open();
  popup.document.write(html);
  popup.document.close();
}

async function refresh() {
  const controller = getAutoBotController();
  if (!controller) return showToast('游戏尚未就绪，请稍后重试');
  if (loading.value) return;
  const native = props.platform === 'electron';
  if (!native) {
    popup = window.open('', 'xiaochao-achievement-stats');
    if (!popup) return showToast('请允许浏览器弹出战功统计页面');
    renderBrowserPage(achievementStatusPage());
    popup.focus();
  }
  const current = ++generation;
  loading.value = true;
  try {
    const rows = await controller.readAchievements();
    if (current !== generation) return;
    const html = achievementPage(rows);
    if (native) {
      if (!await openNativeReport(html)) showToast('战功统计窗口打开失败，请重试');
    } else renderBrowserPage(html);
  } catch (reason) {
    if (current !== generation) return;
    const message = reason instanceof Error ? reason.message : '战功读取失败，请重试';
    if (!native) renderBrowserPage(achievementStatusPage(message));
    showToast(message);
  } finally {
    if (current === generation) loading.value = false;
  }
}
function reset() {
  generation++;
  loading.value = false;
  popup?.close();
  popup = null;
}
window.addEventListener(CONFIG_ACCOUNT_SYNC_EVENT, reset);
onBeforeUnmount(() => {
  window.removeEventListener(CONFIG_ACCOUNT_SYNC_EVENT, reset);
  reset();
});
</script>

<template>
  <button type="button" class="stats-button" :disabled="loading" @click.stop="refresh">
    {{ loading ? '读取中…' : '战功统计' }}
  </button>
</template>

<style scoped>
.stats-button { border: 1px solid #806b42; border-radius: 5px; padding: 4px 6px; background: #292219; color: #e8cf97; font: inherit; font-size: 11px; cursor: pointer; }
.stats-button:hover { background: #433722; }
</style>
