<script setup lang="ts">
/** 标题栏回合阶段与出杀计数展示。 */
import { onBeforeUnmount, ref } from 'vue'
import HourglassIcon from '../icons/HourglassIcon.vue'
import SwordIcon from '../icons/SwordIcon.vue'
import {
  formatPhase,
  formatShaRemaining,
  type TurnStatusStore,
} from '../../features/turn-status/turn-status-store.ts'

const props = defineProps<{
  turnStatusStore: TurnStatusStore
  /** 折叠标题栏：只展示剩余出杀次数。 */
  compact?: boolean
}>()

const snapshot = ref(props.turnStatusStore.getSnapshot())
const stop = props.turnStatusStore.subscribe((next) => {
  snapshot.value = next
})
onBeforeUnmount(stop)
</script>

<template>
  <div
    class="xc-turn-status"
    :class="{ 'xc-turn-status--compact': compact }"
    :aria-label="compact ? '剩余出杀次数' : '当前阶段与出杀次数'"
  >
    <template v-if="compact">
      <span
        class="xc-turn-status__item xc-turn-status__item--compact-sha"
        title="当前行动角色本回合剩余出杀次数"
      >
        剩余<span class="xc-turn-status__compact-count">{{
          formatShaRemaining(snapshot.shaRemaining)
        }}</span>
      </span>
    </template>
    <template v-else>
      <span class="xc-turn-status__item" title="当前阶段">
        <HourglassIcon />
        {{ formatPhase(snapshot.phase) }}
      </span>
      <span
        class="xc-turn-status__item xc-turn-status__item--sha"
        title="当前行动角色本回合剩余出杀次数"
      >
        <SwordIcon />
        剩余：{{ formatShaRemaining(snapshot.shaRemaining) }}
      </span>
    </template>
  </div>
</template>

<style scoped>
.xc-turn-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 1 1 auto;
  min-width: 0;
  gap: 8px;
  margin: 0;
  padding: 0 2px 0 4px;
  pointer-events: none;
  color: #cfc4ae;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.2;
}

.xc-turn-status--compact {
  flex: 0 0 auto;
  flex-direction: row;
  align-items: center;
  justify-content: flex-start;
  padding: 0;
  font-size: 14px;
  line-height: 1;
}

.xc-turn-status__item {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.xc-turn-status__item svg {
  width: 12px;
  height: 12px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex: 0 0 auto;
}

.xc-turn-status__item--sha {
  color: #ce8e83;
  flex: 0 0 auto;
}

.xc-turn-status__item--compact-sha {
  gap: 5px;
  color: #e9e9e9;
  font-size: 14px;
  font-weight: 400;
}

.xc-turn-status__compact-count {
  color: #e4bf70;
  font-size: 16px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
</style>
