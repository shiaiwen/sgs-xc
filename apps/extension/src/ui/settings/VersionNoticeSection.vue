<script setup lang="ts">
/** 版本更新入口：和工具栏按钮同一格式，图标负责检查并打开更新页。 */
import { computed, onBeforeUnmount, ref } from 'vue';
import type { UpdateNoticeController, UpdateNoticeSnapshot } from '../../features/update-notice';
import { getXiaochaoVersion, XIAOCHAO_UPDATE_PAGE_URL } from '../../features/update-notice';

const props = defineProps<{
  updateNoticeController: UpdateNoticeController | null;
}>();

const snapshot = ref<UpdateNoticeSnapshot>(
  props.updateNoticeController?.getSnapshot() ?? {
    currentVersion: getXiaochaoVersion(),
    latestVersion: null,
    notes: '',
    pageUrl: XIAOCHAO_UPDATE_PAGE_URL,
    hasUpdate: false,
    autoUpdate: 'idle',
    dialogOpen: false,
    failureMessage: ''
  }
);

const checking = ref(false);
const hint = ref('');

const unsubscribe = props.updateNoticeController?.subscribe((next) => {
  snapshot.value = next;
});

onBeforeUnmount(() => unsubscribe?.());

const label = computed(() => {
  if (checking.value) return '正在检查';
  if (snapshot.value.hasUpdate) return '去更新';
  return hint.value || `小抄 ${snapshot.value.currentVersion}`;
});

const tooltip = computed(() => {
  const latest = snapshot.value.latestVersion;
  if (snapshot.value.hasUpdate && latest) return `线上 ${latest}，打开更新页`;
  if (snapshot.value.autoUpdate === 'ready' && latest) {
    return `新版 ${latest} 已下好，不打牌时会自动刷新换上，点这里现在就换`;
  }
  if (snapshot.value.autoUpdate === 'staged' && latest) return `新版 ${latest} 已下好，刷新整个网页后换上`;
  if (snapshot.value.autoUpdate === 'preparing' && latest) return `线上 ${latest}，正在后台下载`;
  if (latest) return `线上 ${latest}`;
  return '检查门户上的版本';
});

async function onVersionClick(): Promise<void> {
  if (checking.value) return;
  if (snapshot.value.autoUpdate === 'ready' && !snapshot.value.hasUpdate) {
    if (!props.updateNoticeController?.applyUpdateNow()) hint.value = '现在不能刷新，回到首页或大厅再点';
    return;
  }
  if (snapshot.value.autoUpdate === 'staged' && !snapshot.value.hasUpdate) {
    hint.value = '新版已下好，刷新网页后换上';
    return;
  }
  checking.value = true;
  hint.value = '';
  try {
    const next = await props.updateNoticeController?.checkNow(true);
    if (next?.hasUpdate) {
      await props.updateNoticeController?.openUpdatePage();
      if (props.updateNoticeController?.getSnapshot().hasUpdate) return;
      hint.value = '已是最新';
      return;
    }
    if (next?.autoUpdate === 'preparing') {
      hint.value = '新版正在后台下载';
      return;
    }
    if (next?.autoUpdate === 'ready') {
      hint.value = '新版已下好，不打牌时自动换上';
      return;
    }
    if (next?.autoUpdate === 'staged') {
      hint.value = '新版已下好，刷新网页后换上';
      return;
    }
    hint.value = next?.latestVersion ? '已是最新' : (next?.failureMessage || '检查失败');
  } finally {
    checking.value = false;
  }
}
</script>

<template>
  <button
    type="button"
    class="xiaochao-block-entry xiaochao-block-entry--center xiaochao-version-entry"
    :class="{ 'xiaochao-version-entry--update': snapshot.hasUpdate }"
    :data-tooltip="tooltip"
    @click="onVersionClick"
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        v-if="snapshot.hasUpdate"
        d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14"
      />
      <path
        v-else
        d="M21 12a9 9 0 0 1-9 9 9 9 0 0 1-6.36-2.64L3 16m0 0h5m-5 0v5M3 12a9 9 0 0 1 9-9 9 9 0 0 1 6.36 2.64L21 8m0 0h-5m5 0V3"
      />
    </svg>
    <span>{{ label }}</span>
  </button>
</template>

<style scoped>
.xiaochao-version-entry {
  gap: 6px;
}
.xiaochao-version-entry svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex: 0 0 auto;
}
</style>
