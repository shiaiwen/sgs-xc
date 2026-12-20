<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { XiaochaoConfigStore } from '../../config/config-store.ts'
import type { GameCardCatalog } from '../../features/cards/game-card-catalog.ts'
import {
  distributionGroups,
  shortCardName,
  type DeckDistribution,
} from '../../features/deck-record/deck-distribution.ts'

const props = defineProps<{
  configStore: XiaochaoConfigStore
  distribution: DeckDistribution
  catalog: GameCardCatalog
}>()
const selected = ref('')
const enabled = ref(props.configStore.get('display.deckRecordEnabled'))
onBeforeUnmount(
  props.configStore.subscribe('display.deckRecordEnabled', ({ value }) => {
    enabled.value = value
  }),
)
const { ids, unseen } = props.distribution
watch(ids, () => {
  selected.value = ''
})
const groups = computed(() =>
  distributionGroups(ids.value.map((id) => props.catalog.resolve(id))),
)
const rows = computed(() =>
  groups.value.map((group) =>
    group.map((item) => {
      const count = item.cards.reduce(
        (total, card) => total + Number(unseen.value.has(card.cardId)),
        0,
      )
      return { ...item, count }
    }),
  ),
)
const active = computed(() =>
  rows.value.flat().find((item) => item.key === selected.value),
)
const visibleRows = computed(() => {
  const index = rows.value.findIndex((row) =>
    row.some((item) => item.key === selected.value),
  )
  return index < 0 ? rows.value : rows.value.slice(0, index + 1)
})
const details = computed(() =>
  active.value?.cards.map((card) => ({
    ...card,
    title: shortCardName(card.name).replace(/[+-]1$/, ''),
  })),
)
</script>

<template>
  <section v-if="enabled" class="distribution" aria-label="牌堆分布">
    <small v-if="!ids.length">等待本局牌表</small>
    <template v-for="(row, index) in visibleRows" :key="index">
      <div v-if="ids.length && row.length" class="group">
        <button
          v-for="item in row"
          :key="item.key"
          type="button"
          class="cell"
          :aria-pressed="selected === item.key"
          :class="{ empty: !item.count }"
          :title="`${item.label}：未明 ${item.count} / 共 ${item.cards.length}`"
          :aria-expanded="selected === item.key"
          @click="selected = selected === item.key ? '' : item.key"
        >
          {{ item.byName && item.count <= 1 ? '' : item.count
          }}<span :class="{ red: ['♥', '♦'].includes(item.label) }">{{
            item.label
          }}</span>
        </button>
      </div>
      <div v-if="active && row.includes(active)" class="detail">
        <div
          v-for="card in details"
          :key="card.cardId"
          class="card"
          :class="{ used: !unseen.has(card.cardId) }"
          :title="`${card.suitGlyph}${card.rank} ${card.name}`"
        >
          <span :class="{ red: card.isRed }"
            >{{ card.suitGlyph }}{{ card.rank }}</span
          >
          <b :class="{ long: card.title.length > 2 }">{{ card.title }}</b>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.distribution {
  container-type: inline-size;
  margin-top: 12px;
  color: #fff2ce;
  font:
    14px 'Microsoft YaHei',
    sans-serif;
}
.distribution * {
  box-sizing: border-box;
}
.cell {
  margin: 0;
  border-radius: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card b.long {
  font-size: 4cqw;
}
.group,
.detail {
  margin-bottom: 12px;
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  overflow: hidden;
}
.group:last-child {
  margin: 0;
}
button {
  color: inherit;
  font: inherit;
  cursor: pointer;
  border: 0;
  padding: 0;
}
.cell {
  font-size: 5.12cqw;
  height: 9.45cqw;
  background: linear-gradient(#40372e, #302922);
  box-shadow: inset 0 0 0 1px #ad9b6c;
  white-space: nowrap;
}
.cell:hover,
.cell[aria-pressed='true'] {
  background: #554634;
  box-shadow: inset 0 0 0 1.4px #efcf85;
}
.red {
  color: #ff6463;
}
.detail {
  position: relative;
  grid-template-columns: repeat(6, 1fr);
  gap: 1cqw;
}
.card {
  position: relative;
  display: grid;
  place-items: center;
  align-content: center;
  border: 1.4px solid #ac9a6a;
  border-radius: 2.3cqw;
  font-size: 5.2cqw;
  height: 16.6cqw;
  line-height: 1.25;
  font-weight: bold;
  background: #221f1d;
  overflow: hidden;
}
.card b {
  font-size: 4.8cqw;
  letter-spacing: -0.05em;
}
.used:after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(
    130deg,
    transparent 47%,
    #e3ca93 50%,
    transparent 53%
  );
}
.cell.empty {
  color: #969696;
  background: #252525;
  box-shadow: inset 0 0 0 1px #626262;
}
.cell.empty:hover,
.cell.empty[aria-expanded='true'] {
  box-shadow: inset 0 0 0 1.5px #bcbcbc;
}
</style>
