<script setup lang="ts">
import { computed } from 'vue';
import { createElectronPlatform } from '../../adapters/electron-platform';
import { createUserscriptPlatform } from '../../adapters/userscript-platform';
import {
  AUTHOR_TIP_PORTAL_ORIGIN_LOCAL,
  authorTipPortalUrl,
} from '../../const/author-tip-portal';
import HeartIcon from '../icons/HeartIcon.vue';

const props = defineProps<{ platform: 'electron' | 'userscript' }>();

const entryTooltip = computed(() => {
  const url = authorTipPortalUrl();
  if (url.startsWith(AUTHOR_TIP_PORTAL_ORIGIN_LOCAL)) {
    return `在浏览器打开本地门户赞赏页。需先启动门户 ${AUTHOR_TIP_PORTAL_ORIGIN_LOCAL}`;
  }
  return '在浏览器打开门户赞赏页，自动弹出收款码';
});

function openAuthorTipPortal(): void {
  const adapter = props.platform === 'electron'
    ? createElectronPlatform()
    : createUserscriptPlatform();
  void adapter.openExternal(authorTipPortalUrl());
}
</script>

<template>
  <button
    type="button"
    class="xiaochao-block-entry xiaochao-block-entry--center xiaochao-others-entry__link xiaochao-others-entry__link--author-tip"
    :data-tooltip="entryTooltip"
    @click="openAuthorTipPortal"
  >
    <HeartIcon />
    <span>赞赏作者</span>
  </button>
</template>
