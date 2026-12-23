<script setup>
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import { autoBotDay } from '../../features/auto-bot/auto-bot-progress'
import { formatTavernSeconds } from '../../features/auto-bot/auto-bot-tavern'
import { AUTO_BOT_SECONDS_PER_MINUTE } from '../../const/auto-bot'
import { NO_CONFIG_ACCOUNT } from '../../config/config-storage'
import {
  getAutoBotBootstrapState,
  getAutoBotController,
  getAutoBotInstallError,
  subscribeAutoBotController,
} from '../../features/auto-bot/auto-bot-registry'
import { showToast } from '../toast/show-toast.ts'
import AchievementStats from './AchievementStats.vue'

const props = defineProps({
  configStore: { type: Object, required: true },
  platform: String,
})
const keys = [
  'autoBot.enabled',
  'autoBot.mode',
  'autoBot.winMode',
  'autoBot.reuseDianJiang',
  'autoBot.targetMinutes',
  'autoBot.huangGaiSpeed',
  'autoBot.huangGaiEndMinutes',
  'autoBot.dailyProgress',
]
const values = reactive(
  Object.fromEntries(keys.map((key) => [key, props.configStore.get(key)])),
)
// 控制器可能在同一次 set 里把开关改回 false；通知里的旧值不能直接写回面板，
// 每次都按仓库当前值读取，避免界面和实际配置不一致。
const stops = keys.map((key) =>
  props.configStore.subscribe(key, () => {
    values[key] = props.configStore.get(key)
  }),
)
const liveStatus = ref(null)
const installError = ref('')
const bootstrapState = ref('')
let unsubscribeStatus
/** 面板可能先于账号控制器挂载，控制器就绪或被销毁时重新订阅。 */
function bindController() {
  unsubscribeStatus?.()
  installError.value = getAutoBotInstallError()
  bootstrapState.value = getAutoBotBootstrapState()
  const controller = getAutoBotController()
  if (!controller) {
    liveStatus.value = null
    return
  }
  liveStatus.value = controller.getStatus()
  unsubscribeStatus = controller.subscribe((next) => {
    liveStatus.value = next
  })
}
const unsubscribeRegistry = subscribeAutoBotController(bindController)
onBeforeUnmount(() => {
  stops.forEach((stop) => stop())
  unsubscribeStatus?.()
  unsubscribeRegistry()
})
/** 只认北京时间的今天；跨日后上一份进度不能继续显示或参与目标判断。 */
const todayWinSeconds = computed(() => {
  const progress = values['autoBot.dailyProgress']
  return progress?.day === autoBotDay(Date.now()) ? progress.winSeconds : 0
})
const progressText = computed(() => formatTavernSeconds(todayWinSeconds.value))
/** 普通模式设了胜场时长且今天已达标时，控制器会立刻把开关关掉，状态栏要说明原因。 */
const targetReached = computed(() => {
  if (values['autoBot.mode'] !== 'normal') return false
  const target = values['autoBot.targetMinutes']
  if (target === null || target === undefined) return false
  return todayWinSeconds.value >= Number(target) * AUTO_BOT_SECONDS_PER_MINUTE
})
const isCollapsed = ref(false)
function toggleCollapsed() {
  isCollapsed.value = !isCollapsed.value
}
const modes = [
  { value: 'normal', label: '普通挂机' },
  { value: 'wins', label: '大号挂机' },
  { value: 'huangGai', label: '小号苦肉' },
]
const activeMode = computed(() =>
  values['autoBot.enabled'] ? values['autoBot.mode'] : null,
)
const winModes = [
  { value: 'random', label: '随机百胜' },
  { value: 'directed', label: '定向百胜' },
  { value: 'officer', label: '官阶任务' },
]
const speeds = [
  { value: 'fast', label: '快刷', hint: '百胜' },
  { value: 'slow', label: '慢刷', hint: '官阶' },
]
const liveText = computed(() => {
  if (!values['autoBot.enabled']) {
    return targetReached.value
      ? '今日胜利时长已达标，清空或提高目标后再开'
      : '挂机已关闭'
  }
  const status = liveStatus.value
  if (!status) {
    if (installError.value) return `自动挂机初始化失败：${installError.value}`
    return bootstrapState.value || '正在初始化自动挂机'
  }
  if (status.stopPending) return '本局结束后停止'
  return status.phaseText
})
const statusTone = computed(() => {
  if (!values['autoBot.enabled']) return 'off'
  if (!liveStatus.value || liveStatus.value.stopPending) return 'pending'
  return 'on'
})
const winTask = computed(() => liveStatus.value?.winTask ?? null)
const expandedMode = ref(activeMode.value)
function toggleMode(mode) {
  const wantEnabled = activeMode.value !== mode
  // 点击时重读已就绪的游戏账号，避免启动探测尚未补查时仍拿到 default。
  if (wantEnabled) props.configStore.syncAccount()
  // 账号还没读到时配置只写内存、不落盘，账号同步后开关会被覆盖；先挡住并说明原因。
  if (wantEnabled && props.configStore.account() === NO_CONFIG_ACCOUNT) {
    showToast('账号还没初始化，稍后再开自动挂机')
    return
  }
  const wasEnabled = values['autoBot.enabled']
  if (wantEnabled) {
    expandedMode.value = mode
    props.configStore.set('autoBot.mode', mode)
  }
  if (wantEnabled !== wasEnabled)
    props.configStore.set('autoBot.enabled', wantEnabled)
  if (wantEnabled && activeMode.value !== mode) {
    showToast(
      targetReached.value
        ? '今日胜利时长已达标，清空或提高目标后再开'
        : '自动挂机没有启动，请看下方状态',
    )
  }
}
const minutesError = ref('')
/** 输入框里的草稿；只有点应用或回车才写入配置。 */
const minutesDraft = ref('')
function targetMinutesText() {
  const value = values['autoBot.targetMinutes']
  return value == null ? '' : String(value)
}
function clearMinutesError() {
  minutesError.value = ''
}
minutesDraft.value = targetMinutesText()
stops.push(
  props.configStore.subscribe('autoBot.targetMinutes', () => {
    minutesError.value = ''
    minutesDraft.value = targetMinutesText()
  }),
)
/** 校验并应用胜利时长；留空写入 null 表示不限时。 */
function applyMinutes() {
  const text = String(minutesDraft.value ?? '').trim()
  if (
    text &&
    (!/^\d+$/.test(text) ||
      !Number.isSafeInteger(Number(text)) ||
      Number(text) <= 0)
  ) {
    minutesError.value = '请输入大于 0 的整数分钟，或留空不限时。'
    return
  }
  minutesError.value = ''
  props.configStore.set('autoBot.targetMinutes', text ? Number(text) : null)
  minutesDraft.value = targetMinutesText()
  const target = values['autoBot.targetMinutes']
  showToast(
    target == null
      ? '已应用：胜利时长不限时'
      : `已应用：今日胜利时长目标 ${target} 分钟`,
  )
}
</script>

<template>
  <section
    class="xiaochao-settings-section xiaochao-others-settings-section xiaochao-auto-bot"
    aria-label="自动挂机"
  >
    <header class="xiaochao-settings-section__header" @click="toggleCollapsed">
      <button
        type="button"
        class="xiaochao-auto-bot__collapse"
        :aria-expanded="!isCollapsed"
        aria-controls="xiaochao-auto-bot-body"
        :title="isCollapsed ? '展开自动挂机设置' : '收起自动挂机设置'"
        @click.stop="toggleCollapsed"
      ></button>
      <h4 class="xiaochao-settings-section__title">
        <span>自动挂机</span>
      </h4>
      <AchievementStats :platform="platform" />
    </header>
    <div
      v-show="!isCollapsed"
      id="xiaochao-auto-bot-body"
      class="xiaochao-settings-section__body xiaochao-auto-bot__body"
    >
      <div
        v-for="mode in modes"
        :key="mode.value"
        class="xiaochao-auto-bot__panel"
      >
        <div
          class="xiaochao-auto-bot__row"
          :class="{ 'is-active': activeMode === mode.value }"
        >
          <button
            type="button"
            class="xiaochao-auto-bot__name"
            :aria-expanded="expandedMode === mode.value"
            :aria-controls="'auto-bot-options-' + mode.value"
            @click="
              expandedMode = expandedMode === mode.value ? null : mode.value
            "
          >
            {{ mode.label }}
          </button>
          <button
            type="button"
            class="xiaochao-auto-bot__action"
            :aria-label="
              (activeMode === mode.value ? '停止' : '启动') + mode.label
            "
            @click="toggleMode(mode.value)"
          >
            {{ activeMode === mode.value ? '停止' : '启动' }}
          </button>
        </div>
        <div
          v-show="expandedMode === mode.value"
          :id="'auto-bot-options-' + mode.value"
          class="xiaochao-auto-bot__options"
        >
          <template v-if="mode.value === 'normal'">
            <div class="xiaochao-auto-bot__duration">
              <span>胜场时长</span>
              <input
                v-model="minutesDraft"
                type="text"
                inputmode="numeric"
                autocomplete="off"
                placeholder="无限"
                aria-label="胜利时长（分钟）"
                :aria-invalid="Boolean(minutesError)"
                @input="clearMinutesError"
                @keydown.enter.prevent="applyMinutes"
              />
              <span>分钟</span>
              <button
                type="button"
                class="xiaochao-block-select-btn xiaochao-auto-bot__apply"
                @click="applyMinutes"
              >
                应用
              </button>
            </div>
            <p
              v-if="minutesError"
              class="xiaochao-auto-bot__error"
              role="alert"
            >
              {{ minutesError }}
            </p>
          </template>

          <template v-else-if="mode.value === 'wins'">
            <div
              class="xiaochao-auto-bot__choices"
              role="group"
              aria-label="胜场任务"
            >
              <template v-for="option in winModes" :key="option.value">
                <label class="xiaochao-auto-bot__choice">
                  <input
                    type="radio"
                    name="xiaochao-win-mode"
                    :value="option.value"
                    :checked="values['autoBot.winMode'] === option.value"
                    @change="configStore.set('autoBot.winMode', option.value)"
                  />
                  {{ option.label }}
                </label>
                <label
                  v-if="
                    option.value === 'directed' &&
                    values['autoBot.winMode'] === 'directed'
                  "
                  class="xiaochao-auto-bot__reuse"
                  title="勾选后优先沿用已有点将或上局目标，否则优先选择百胜进度最高的武将"
                >
                  <input
                    type="checkbox"
                    :checked="values['autoBot.reuseDianJiang']"
                    @change="
                      configStore.set(
                        'autoBot.reuseDianJiang',
                        $event.target.checked,
                      )
                    "
                  />
                  沿用点将
                </label>
              </template>
            </div>
            <div v-if="winTask" class="xiaochao-auto-bot__task" role="status">
              <p v-if="winTask.message">{{ winTask.message }}</p>
              <p v-if="winTask.generalId != null || winTask.generalName">
                目标：{{ winTask.generalName || `武将 ${winTask.generalId}` }}
                <span>
                  ·
                  {{
                    winTask.current ?? (winTask.target === 100 ? 0 : '未知')
                  }}/{{ winTask.target ?? '未知' }}</span
                >
              </p>
            </div>
          </template>

          <template v-else>
            <div
              class="xiaochao-auto-bot__choices xiaochao-auto-bot__speeds"
              role="radiogroup"
              aria-label="苦肉速度"
            >
              <label
                v-for="speed in speeds"
                :key="speed.value"
                class="xiaochao-auto-bot__choice"
              >
                <input
                  type="radio"
                  name="xiaochao-huang-gai-speed"
                  :value="speed.value"
                  :checked="values['autoBot.huangGaiSpeed'] === speed.value"
                  @change="
                    configStore.set('autoBot.huangGaiSpeed', speed.value)
                  "
                />
                {{ speed.label }}<small>{{ speed.hint }}</small>
              </label>
            </div>
            <template v-if="values['autoBot.huangGaiSpeed'] === 'slow'">
              <span class="xiaochao-auto-bot__duration">游戏结束时间</span>
              <div
                class="xiaochao-auto-bot__choices xiaochao-auto-bot__speeds"
                role="radiogroup"
                aria-label="游戏结束时间"
              >
                <label
                  v-for="minutes in [1, 2]"
                  :key="minutes"
                  class="xiaochao-auto-bot__choice"
                >
                  <input
                    type="radio"
                    name="xiaochao-huang-gai-end-minutes"
                    :value="minutes"
                    :checked="values['autoBot.huangGaiEndMinutes'] === minutes"
                    @change="
                      configStore.set('autoBot.huangGaiEndMinutes', minutes)
                    "
                  />
                  {{ minutes }} 分钟
                </label>
              </div>
            </template>
          </template>
        </div>
      </div>

      <div
        class="xiaochao-auto-bot__status"
        :data-tone="statusTone"
        role="status"
      >
        <span class="xiaochao-auto-bot__status-dot" aria-hidden="true" />
        <span class="xiaochao-auto-bot__status-text">{{ liveText }}</span>
        <span
          v-if="activeMode !== 'huangGai'"
          class="xiaochao-auto-bot__status-progress"
          >今日胜利 {{ progressText }}</span
        >
      </div>
    </div>
  </section>
</template>

<style scoped>
.xiaochao-auto-bot__body {
  display: grid;
  gap: 8px;
  padding: 8px 10px;
}
.xiaochao-settings-section__header {
  cursor: pointer;
  gap: 4px;
}
.xiaochao-settings-section__title {
  flex: 1 1 auto;
}
.xiaochao-auto-bot__collapse {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  letter-spacing: inherit;
  cursor: pointer;
}
.xiaochao-auto-bot__collapse:hover {
  color: #fff0bd;
}
.xiaochao-auto-bot__collapse:focus-visible {
  outline: 2px solid #d7b66b;
  outline-offset: 2px;
  border-radius: 3px;
}
.xiaochao-auto-bot__panel {
  display: grid;
  gap: 5px;
}
.xiaochao-auto-bot__panel + .xiaochao-auto-bot__panel {
  padding-top: 8px;
  border-top: 1px solid rgba(242, 222, 156, 0.12);
}
.xiaochao-auto-bot__row {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #d6c59c;
}
.xiaochao-auto-bot__name,
.xiaochao-auto-bot__action {
  border: 0;
  padding: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.xiaochao-auto-bot__name {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-height: 28px;
  font-size: 14px;
  font-weight: 600;
}
.xiaochao-auto-bot__name::before {
  content: '';
  width: 5px;
  height: 5px;
  border: solid currentColor;
  border-width: 0 1px 1px 0;
  transform: rotate(-45deg);
}
.xiaochao-auto-bot__name[aria-expanded='true']::before {
  transform: translateY(-2px) rotate(45deg);
}
.xiaochao-auto-bot__name:hover,
.xiaochao-auto-bot__row.is-active {
  color: #fff0bd;
}
.xiaochao-auto-bot__action {
  width: 54px;
  min-height: 28px;
  border: 1px solid #806b42;
  border-radius: 5px;
  color: #e8cf97;
  font-size: 13px;
}
.xiaochao-auto-bot__action:hover {
  background: #433722;
}
.is-active .xiaochao-auto-bot__action {
  background: #dfbf78;
  color: #302518;
  font-weight: 600;
}
.xiaochao-auto-bot__options {
  display: grid;
  gap: 5px;
}
.xiaochao-auto-bot__choices {
  display: grid;
  gap: 4px;
}
.xiaochao-auto-bot__reuse {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: 24px;
  color: #c5b699;
  font-size: 13px;
  line-height: 22px;
  cursor: pointer;
}
.xiaochao-auto-bot__reuse:hover,
.xiaochao-auto-bot__reuse:has(input:checked) {
  color: #fff0bd;
}
.xiaochao-auto-bot__reuse input {
  width: 13px;
  height: 13px;
  margin: 0;
  accent-color: #dfbf78;
  color-scheme: dark;
  cursor: pointer;
}
.xiaochao-auto-bot__speeds {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.xiaochao-auto-bot__choice {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px 7px;
  border: 1px solid rgba(242, 222, 156, 0.16);
  border-radius: 5px;
  color: #c5b699;
  font-size: 13px;
  line-height: 16px;
  cursor: pointer;
}
.xiaochao-auto-bot__choice:hover {
  border-color: #806b42;
}
.xiaochao-auto-bot__choice:has(input:checked) {
  border-color: #b99a61;
  background: rgba(215, 182, 107, 0.13);
  color: #fff0bd;
}
.xiaochao-auto-bot__choice input {
  appearance: none;
  flex: none;
  box-sizing: border-box;
  width: 12px;
  height: 12px;
  margin: 0;
  border: 1px solid #96886e;
  border-radius: 50%;
  cursor: pointer;
}
.xiaochao-auto-bot__choice input:checked {
  border-color: #dfbf78;
  background: radial-gradient(circle, #dfbf78 3px, transparent 3.5px);
}
.xiaochao-auto-bot__choice small {
  margin-left: auto;
  font-size: 12px;
  opacity: 0.76;
}
.xiaochao-auto-bot__choice:has(input:focus-visible),
.xiaochao-auto-bot__duration input:focus-visible,
.xiaochao-auto-bot__duration button:focus-visible {
  outline: 2px solid #d7b66b;
  outline-offset: 2px;
}
.xiaochao-auto-bot__duration input::placeholder {
  color: rgba(214, 197, 156, 0.56);
}
.xiaochao-auto-bot__duration {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #d6c59c;
  font-size: 13px;
  white-space: nowrap;
}
.xiaochao-auto-bot__duration input {
  box-sizing: border-box;
  width: 48px;
  flex: 0 1 48px;
  min-width: 32px;
  min-height: 24px;
  padding: 4px;
  border: 1px solid rgba(242, 222, 156, 0.42);
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.14);
  color: #e6d6a8;
  font: inherit;
}
.xiaochao-auto-bot__apply {
  flex: 0 0 auto;
  min-height: 24px;
  padding: 0 6px;
  font-size: 13px;
  line-height: 1;
  white-space: nowrap;
}
.xiaochao-auto-bot__task {
  display: grid;
  gap: 3px;
  padding: 6px;
  border-radius: 4px;
  background: rgba(242, 222, 156, 0.05);
  color: #d6c59c;
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.xiaochao-auto-bot__task p {
  margin: 0;
}
.xiaochao-auto-bot__duration input::placeholder {
  color: rgba(214, 197, 156, 0.56);
}
.xiaochao-auto-bot__error {
  margin: 0;
  color: #ffb3b3;
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.xiaochao-auto-bot__status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  padding-top: 6px;
  border-top: 1px solid rgba(242, 222, 156, 0.12);
  color: rgba(214, 197, 156, 0.7);
  font-size: 12px;
  line-height: 1.4;
}
.xiaochao-auto-bot__status-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #8f8776;
}
.xiaochao-auto-bot__status[data-tone='on'] .xiaochao-auto-bot__status-dot {
  background: #7ddc9a;
}
.xiaochao-auto-bot__status[data-tone='pending'] .xiaochao-auto-bot__status-dot {
  background: #d7b66b;
}
.xiaochao-auto-bot__status-text {
  min-width: 0;
  overflow-wrap: anywhere;
}
.xiaochao-auto-bot__status-progress {
  margin-left: auto;
  color: rgba(214, 197, 156, 0.55);
}
</style>
