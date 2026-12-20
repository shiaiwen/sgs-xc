<script setup lang="ts">
/** 版本更新入口：和工具栏按钮同一格式，图标负责检查并打开更新页。 */
import {
  silentEnabled,
  setSilentUpdate,
  SILENT_CHANGE,
} from '../../features/update-notice/silent-update.ts'
import { showToast } from '../toast/show-toast.ts'
import DownloadIcon from '../icons/DownloadIcon.vue'
import SyncIcon from '../icons/SyncIcon.vue'
import { computed, onBeforeUnmount, ref } from 'vue'
import type {
  UpdateNoticeController,
  UpdateNoticeSnapshot,
} from '../../features/update-notice'
import {
  getXiaochaoVersion,
  XIAOCHAO_UPDATE_PAGE_URL,
} from '../../features/update-notice'

const props = defineProps<{
  updateNoticeController: UpdateNoticeController | null
}>()

const silent = ref(silentEnabled())
const refreshSilent = () => {
  silent.value = silentEnabled()
}
window.addEventListener(SILENT_CHANGE, refreshSilent)
window.addEventListener('storage', refreshSilent)
onBeforeUnmount(() => {
  window.removeEventListener(SILENT_CHANGE, refreshSilent)
  window.removeEventListener('storage', refreshSilent)
})
async function toggleSilent() {
  try {
    await setSilentUpdate(!silent.value)
  } catch {
    showToast('保存失败，请检查本机存储或更新微端外壳', 'warning')
  }
}
const snapshot = ref<UpdateNoticeSnapshot>(
  props.updateNoticeController?.getSnapshot() ?? {
    currentVersion: getXiaochaoVersion(),
    latestVersion: null,
    notes: '',
    pageUrl: XIAOCHAO_UPDATE_PAGE_URL,
    hasUpdate: false,
    autoUpdate: 'idle',
    dialogOpen: false,
    failureMessage: '',
  },
)

const checking = ref(false)
const hint = ref('')

const unsubscribe = props.updateNoticeController?.subscribe((next) => {
  snapshot.value = next
})

onBeforeUnmount(() => unsubscribe?.())

const shortVersion = computed(() =>
  snapshot.value.currentVersion.replace(/(-dev)\.\d{6,}$/, '$1'),
)
const label = computed(() => {
  if (checking.value) return '正在检查'
  if (snapshot.value.hasUpdate) return '去更新'
  return hint.value || `小抄 ${shortVersion.value}`
})

const tooltip = computed(() => {
  const latest = snapshot.value.latestVersion
  if (snapshot.value.hasUpdate && latest) return `线上 ${latest}，打开更新页`
  if (snapshot.value.autoUpdate === 'ready' && latest) {
    return `新版 ${latest} 已下好，不打牌时会自动刷新换上，点这里现在就换`
  }
  if (snapshot.value.autoUpdate === 'staged' && latest)
    return `新版 ${latest} 已下好，刷新整个网页后换上`
  if (snapshot.value.autoUpdate === 'preparing' && latest)
    return `线上 ${latest}，正在后台下载`
  if (latest) return `线上 ${latest}`
  return '检查门户上的版本'
})

async function onVersionClick(): Promise<void> {
  if (checking.value) return
  if (snapshot.value.autoUpdate === 'ready' && !snapshot.value.hasUpdate) {
    if (!props.updateNoticeController?.applyUpdateNow())
      hint.value = '现在不能刷新，回到首页或大厅再点'
    return
  }
  if (snapshot.value.autoUpdate === 'staged' && !snapshot.value.hasUpdate) {
    hint.value = '新版已下好，刷新网页后换上'
    return
  }
  checking.value = true
  hint.value = ''
  try {
    const next = await props.updateNoticeController?.checkNow(true)
    if (next?.hasUpdate) {
      await props.updateNoticeController?.openUpdatePage()
      if (props.updateNoticeController?.getSnapshot().hasUpdate) return
      hint.value = '已是最新'
      return
    }
    if (next?.autoUpdate === 'preparing') {
      hint.value = '新版正在后台下载'
      return
    }
    if (next?.autoUpdate === 'ready') {
      hint.value = '新版已下好，不打牌时自动换上'
      return
    }
    if (next?.autoUpdate === 'staged') {
      hint.value = '新版已下好，刷新网页后换上'
      return
    }
    hint.value = next?.latestVersion
      ? '已是最新'
      : next?.failureMessage || '检查失败'
  } finally {
    checking.value = false
  }
}
</script>

<template>
  <button
    type="button"
    class="xiaochao-block-entry xiaochao-block-entry--center xiaochao-version-entry"
    :class="{ 'xiaochao-version-entry--update': snapshot.hasUpdate }"
    :title="snapshot.currentVersion"
    :data-tooltip="`版本 ${snapshot.currentVersion}\n${tooltip}`"
    @click="onVersionClick"
  >
    <DownloadIcon v-if="snapshot.hasUpdate" />
    <SyncIcon v-else />
    <span>{{ label }}</span>
  </button>
  <button
    type="button"
    class="xiaochao-block-entry xc-silent"
    role="switch"
    :aria-checked="silent"
    title="开启后后台下载，空闲时刷新；关闭后仅提示手动更新。"
    @click="toggleSilent"
  >
    <span>静默更新</span>
    <span class="xc-silent__meta">
      <span class="xc-silent__state" :class="{ on: silent }">
        {{ silent ? '开' : '关' }}
      </span>
      <span class="xc-silent-switch" :class="{ on: silent }" aria-hidden="true">
        <span class="xc-silent-switch__thumb" />
      </span>
    </span>
  </button>
</template>

<style scoped>
.xc-silent__meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.xc-silent__state {
  margin-left: 0;
}
.xc-silent-switch {
  position: relative;
  box-sizing: border-box;
  display: inline-block;
  width: 34px;
  height: 20px;
  flex: 0 0 34px;
  border: 1px solid rgba(242, 222, 156, 0.26);
  border-radius: 999px;
  background: linear-gradient(180deg, #221e1a 0%, #1a1613 100%);
  pointer-events: none;
}
.xc-silent-switch__thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: linear-gradient(180deg, #f5e6b8 0%, #dcc98a 100%);
  transition: transform 0.2s ease;
}
.xc-silent-switch.on {
  border-color: rgba(242, 222, 156, 0.55);
  background: linear-gradient(180deg, #d4b56a 0%, #b8923f 100%);
}
.xc-silent-switch.on .xc-silent-switch__thumb {
  transform: translateX(14px);
  background: linear-gradient(180deg, #fffaf0 0%, #f2de9c 100%);
}
</style>
