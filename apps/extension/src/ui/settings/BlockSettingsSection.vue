<script setup>
/** 屏蔽设置：弹窗内四组分类开关直接平铺，按场景分组。 */
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import BaseDialog from '../dialog/BaseDialog.vue'
import { ALL_BLOCK_SETTINGS } from '../../features/block-effects/block-effect-settings'

const props = defineProps({
  configStore: {
    type: Object,
    required: true,
  },
})

const settingsByKey = new Map(
  ALL_BLOCK_SETTINGS.map((setting) => [setting.key, setting]),
)
const categories = [
  {
    id: 'combat',
    title: '战斗表现',
    keys: [
      'block.selectEffect',
      'block.shaEffect',
      'block.shanEffect',
      'block.jinnangEffect',
      'block.equipEffect',
      'block.shakeEffect',
      'block.healEffect',
      'block.killEffect',
    ],
  },
  {
    id: 'role',
    title: '角色动效',
    keys: [
      'block.skillEffect',
      'block.selfSkinEffect',
      'block.otherSkinState',
      'block.laoXianWindow',
    ],
  },
  {
    id: 'skip',
    title: '过场跳过',
    keys: [
      'block.battleStart',
      'block.entranceEffect',
      'block.avatarShow',
      'block.mvpWindow',
    ],
  },
  {
    id: 'lobby',
    title: '大厅消息',
    keys: [
      'block.adWindow',
      'block.noticeWindow',
      'block.taskRedDot',
      'block.factionSlogan',
      'block.chatEmotion',
      'block.packageWindow',
      'block.probWindow',
    ],
  },
].map((spec) => ({
  id: spec.id,
  title: spec.title,
  settings: spec.keys
    .map((key) => settingsByKey.get(key))
    .filter((setting) => Boolean(setting)),
}))

const isOpen = ref(false)
const values = reactive(
  Object.fromEntries(
    ALL_BLOCK_SETTINGS.map(({ key }) => [key, props.configStore.get(key)]),
  ),
)
const unsubscribe = ALL_BLOCK_SETTINGS.map(({ key }) =>
  props.configStore.subscribe(key, ({ value }) => {
    values[key] = value
  }),
)
const enabledCount = computed(
  () => ALL_BLOCK_SETTINGS.filter(({ key }) => values[key] === true).length,
)

onBeforeUnmount(() => unsubscribe.forEach((stop) => stop()))

function updateSetting(key, event) {
  const checked = event.currentTarget.checked === true
  values[key] = checked
  props.configStore.set(key, checked)
}

function categoryEnabledCount(cat) {
  return cat.settings.filter((item) => values[item.key] === true).length
}

function categoryAllSelected(cat) {
  return categoryEnabledCount(cat) === cat.settings.length
}

function toggleCategory(cat) {
  const enable = !categoryAllSelected(cat)
  Object.assign(
    values,
    Object.fromEntries(cat.settings.map(({ key }) => [key, enable])),
  )
  for (const { key } of cat.settings) {
    try {
      props.configStore.set(key, enable)
    } catch {
      // 某一项写入失败时，同组其余开关继续写入
    }
  }
}
</script>

<template>
  <section class="xiaochao-settings-section" aria-label="屏蔽设置">
    <div class="xiaochao-settings-section__body">
      <button
        type="button"
        class="xiaochao-block-entry"
        data-tooltip="屏蔽各种恼人的元素"
        @click="isOpen = true"
      >
        <span>屏蔽设置</span>
        <span class="xiaochao-block-entry__count">{{ enabledCount }}/{{ ALL_BLOCK_SETTINGS.length }}</span>
      </button>
    </div>
    <BaseDialog
      :open="isOpen"
      title="屏蔽设置"
      dialog-class="xiaochao-block-dialog"
      @close="isOpen = false"
    >
      <div class="xc-block-groups">
        <section
          v-for="cat in categories"
          :key="cat.id"
          class="xc-block-group"
          :aria-label="cat.title"
        >
          <div class="xc-block-group__bar">
            <div class="xc-block-group__label">
              <span class="xc-block-group__title">{{ cat.title }}</span>
              <span class="xc-block-group__count">
                {{ categoryEnabledCount(cat) }}/{{ cat.settings.length }}
              </span>
            </div>
            <button
              type="button"
              class="xc-block-group__toggle"
              :data-tooltip="categoryAllSelected(cat) ? '清空本组全部开关' : '开启本组全部开关'"
              @click="toggleCategory(cat)"
            >
              {{ categoryAllSelected(cat) ? '清空' : '全选' }}
            </button>
          </div>
          <div class="xc-block-group__grid">
            <div
              v-for="setting in cat.settings"
              :key="setting.key"
              class="xiaochao-block-switch"
              :data-tooltip="setting.tooltip"
            >
              <span class="xiaochao-block-switch__label">{{ setting.label }}</span>
              <label
                class="xiaochao-block-switch__toggle"
                :data-tooltip="setting.tooltip"
                :title="setting.tooltip"
              >
                <input
                  type="checkbox"
                  :aria-label="setting.label"
                  :checked="values[setting.key] === true"
                  @change="updateSetting(setting.key, $event)"
                >
                <span class="xiaochao-block-switch__slider" />
                <span class="xiaochao-block-switch__state" aria-hidden="true" />
              </label>
            </div>
          </div>
        </section>
      </div>
    </BaseDialog>
  </section>
</template>

<style scoped>
.xc-block-groups {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.xc-block-group {
  box-sizing: border-box;
  padding: 0 2px;
  border: 0;
  background: transparent;
}
.xc-block-group__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
  padding-bottom: 4px;
  border-bottom: 1px solid rgba(242, 222, 156, 0.12);
}
.xc-block-group__label {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.xc-block-group__title {
  color: #d6c59c;
  font-size: 12px;
  font-weight: 600;
}
.xc-block-group__count {
  color: rgba(214, 197, 156, 0.72);
  font-size: 11px;
}
.xc-block-group__toggle {
  min-height: 22px;
  padding: 0 8px;
  border: 1px solid rgba(242, 222, 156, 0.3);
  border-radius: 4px;
  background: rgba(57, 47, 34, 0.6);
  color: #e6d6a8;
  font-size: 11px;
  cursor: pointer;
}
.xc-block-group__toggle:hover {
  border-color: rgba(242, 222, 156, 0.55);
  background: rgba(72, 58, 40, 0.8);
}

.xc-block-group__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}
.xc-block-group__grid .xiaochao-block-switch {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 0;
}
.xc-block-group__grid .xiaochao-block-switch__label {
  margin: 0 0 1px;
  text-align: center;
  font-size: 11px;
  line-height: 1.2;
}
.xc-block-group__grid .xiaochao-block-switch__toggle {
  width: 46px;
  height: 22px;
  margin: 0;
}
.xc-block-group__grid .xiaochao-block-switch__slider::before {
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
}
.xc-block-group__grid
  .xiaochao-block-switch__toggle
  input:checked
  + .xiaochao-block-switch__slider::before {
  transform: translateX(24px);
}
.xc-block-group__grid .xiaochao-block-switch__state {
  right: 5px;
  font-size: 9px;
}
.xc-block-group__grid
  .xiaochao-block-switch__toggle
  input:checked
  + .xiaochao-block-switch__slider
  + .xiaochao-block-switch__state {
  left: 5px;
}
</style>
npm