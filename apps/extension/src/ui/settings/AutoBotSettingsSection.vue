<script setup>
/** 自动挂机设置：三个模式并排切换，下方只显示当前模式的设置。 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { autoBotDay } from '../../features/auto-bot/auto-bot-progress';
import { formatTavernSeconds } from '../../features/auto-bot/auto-bot-tavern';
import { AUTO_BOT_SECONDS_PER_MINUTE } from '../../const/auto-bot';
import { NO_CONFIG_ACCOUNT } from '../../config/config-storage';
import {
  getAutoBotBootstrapState,
  getAutoBotController,
  getAutoBotInstallError,
  subscribeAutoBotController,
} from '../../features/auto-bot/auto-bot-registry';
import { showToast } from '../toast/show-toast.ts';

const props = defineProps({ configStore: { type: Object, required: true } });
const keys = ['autoBot.enabled', 'autoBot.mode', 'autoBot.winMode', 'autoBot.targetMinutes', 'autoBot.huangGaiSpeed', 'autoBot.dailyProgress'];
const values = reactive(Object.fromEntries(keys.map((key) => [key, props.configStore.get(key)])));
// 控制器可能在同一次 set 里把开关改回 false；通知里的旧值不能直接写回面板，
// 每次都按仓库当前值读取，避免界面和实际配置不一致。
const stops = keys.map((key) => props.configStore.subscribe(key, () => { values[key] = props.configStore.get(key); }));
const liveStatus = ref(null);
const installError = ref('');
const bootstrapState = ref('');
const enabledInput = ref(null);
let unsubscribeStatus;
let unsubscribeRegistry;
/** 面板可能先于账号控制器挂载，控制器就绪或被销毁时重新订阅。 */
function bindController() {
  unsubscribeStatus?.();
  installError.value = getAutoBotInstallError();
  bootstrapState.value = getAutoBotBootstrapState();
  const controller = getAutoBotController();
  if (!controller) {
    liveStatus.value = null;
    return;
  }
  liveStatus.value = controller.getStatus();
  unsubscribeStatus = controller.subscribe((next) => { liveStatus.value = next; });
}
onMounted(() => { unsubscribeRegistry = subscribeAutoBotController(bindController); });
onBeforeUnmount(() => {
  stops.forEach((stop) => stop());
  unsubscribeStatus?.();
  unsubscribeRegistry?.();
});
/** 只认北京时间的今天；跨日后上一份进度不能继续显示或参与目标判断。 */
const todayWinSeconds = computed(() => {
  const progress = values['autoBot.dailyProgress'];
  return progress?.day === autoBotDay(Date.now()) ? progress.winSeconds : 0;
});
const progressText = computed(() => formatTavernSeconds(todayWinSeconds.value));
/** 普通模式设了胜场时长且今天已达标时，控制器会立刻把开关关掉，状态栏要说明原因。 */
const targetReached = computed(() => {
  if (values['autoBot.mode'] !== 'normal') return false;
  const target = values['autoBot.targetMinutes'];
  if (target === null || target === undefined) return false;
  return todayWinSeconds.value >= Number(target) * AUTO_BOT_SECONDS_PER_MINUTE;
});
/** 只控制设置正文显隐；自动挂机开关仍由 autoBot.enabled 独立控制。 */
const isCollapsed = ref(false);
function toggleCollapsed() {
  isCollapsed.value = !isCollapsed.value;
}
/** 点标题栏空白处折叠/展开；开关、箭头等控件只执行自身动作。 */
function onHeaderClick(event) {
  if (event.target instanceof Element && event.target.closest('button, input, label, select, a')) return;
  toggleCollapsed();
}

const modes = [
  { value: 'normal', label: '普通', ready: true },
  { value: 'wins', label: '刷胜场', ready: true },
  { value: 'huangGai', label: '盖主速苦', ready: true },
];
const winModes = [
  { value: 'random', label: '随机百胜' },
  { value: 'directed', label: '定向百胜' },
  { value: 'officer', label: '官阶任务' },
];
const speeds = [
  { value: 'fast', label: '快刷' },
  { value: 'slow', label: '慢刷' },
];
const modeReady = computed(() => modes.some(
  (mode) => mode.value === values['autoBot.mode'] && mode.ready,
));
const liveText = computed(() => {
  if (!values['autoBot.enabled']) {
    return targetReached.value ? '今日胜利时长已达标，清空或提高目标后再开' : '挂机已关闭';
  }
  if (!modeReady.value) return '执行待接入';
  const status = liveStatus.value;
  if (!status) {
    if (installError.value) return `自动挂机初始化失败：${installError.value}`;
    return bootstrapState.value ? `等待账号初始化（${bootstrapState.value}）` : '等待账号初始化';
  }
  if (status.stopPending) return '本局结束后停止';
  return status.phaseText;
});
const statusTone = computed(() => {
  if (!values['autoBot.enabled']) return 'off';
  if (!modeReady.value || liveStatus.value?.stopPending) return 'pending';
  return 'on';
});
const winTask = computed(() => liveStatus.value?.winTask ?? null);
/**
 * 写开关后把原生选中态同步回真实配置。
 * 今日目标已达标时控制器会在同一个 set 调用里立刻关掉开关，Vue 的绑定值前后都是 false 不会重绘，
 * 不手动同步的话开关会一直显示为打开，状态栏却写着挂机已关闭。
 * 用 ref 读输入框，不依赖事件冒泡后的 currentTarget。
 */
function onEnabledChange() {
  const input = enabledInput.value;
  if (!input) return;
  const wantEnabled = input.checked;
  // 点击时重读已就绪的游戏账号，避免启动探测尚未补查时仍拿到 default。
  if (wantEnabled) props.configStore.syncAccount();
  // 账号还没读到时配置只写内存、不落盘，账号同步后开关会被覆盖；先挡住并说明原因。
  if (wantEnabled && props.configStore.account() === NO_CONFIG_ACCOUNT) {
    input.checked = false;
    showToast('账号还没初始化，稍后再开自动挂机');
    return;
  }
  props.configStore.set('autoBot.enabled', wantEnabled);
  const started = props.configStore.get('autoBot.enabled') === true;
  input.checked = started;
  if (wantEnabled && !started) {
    showToast(targetReached.value ? '今日胜利时长已达标，清空或提高目标后再开' : '自动挂机没有启动，请看下方状态');
  }
}
/** 切换模式时先关闭执行开关，避免切到未接入模式后留下旧的挂机状态。 */
function selectMode(value) {
  if (value === values['autoBot.mode']) return;
  const next = modes.find((mode) => mode.value === value);
  props.configStore.set('autoBot.mode', value);
  if (!next?.ready && values['autoBot.enabled']) props.configStore.set('autoBot.enabled', false);
}
const minutesError = ref('');
/** 输入框里的草稿；只有点应用或回车才写入配置。 */
const minutesDraft = ref('');
function targetMinutesText() {
  const value = values['autoBot.targetMinutes'];
  return value == null ? '' : String(value);
}
function clearMinutesError() {
  minutesError.value = '';
}
minutesDraft.value = targetMinutesText();
stops.push(props.configStore.subscribe('autoBot.targetMinutes', () => {
  minutesError.value = '';
  minutesDraft.value = targetMinutesText();
}));
/** 校验并应用胜利时长；留空写入 null 表示不限时。 */
function applyMinutes() {
  const text = String(minutesDraft.value ?? '').trim();
  if (text && (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) <= 0)) {
    minutesError.value = '请输入大于 0 的整数分钟，或留空不限时。';
    return;
  }
  minutesError.value = '';
  props.configStore.set('autoBot.targetMinutes', text ? Number(text) : null);
  minutesDraft.value = targetMinutesText();
  const target = values['autoBot.targetMinutes'];
  showToast(target == null ? '已应用：胜利时长不限时' : `已应用：今日胜利时长目标 ${target} 分钟`);
}
</script>

<template>
  <section class="xiaochao-settings-section xiaochao-others-settings-section xiaochao-auto-bot" aria-label="自动挂机">
    <header class="xiaochao-settings-section__header" @click="onHeaderClick">
      <button type="button" class="xiaochao-auto-bot__collapse"
        :aria-expanded="!isCollapsed" aria-controls="xiaochao-auto-bot-body"
        :title="isCollapsed ? '展开自动挂机设置' : '收起自动挂机设置'"
        @click.stop="toggleCollapsed"></button>
      <h4 class="xiaochao-settings-section__title">
        <span>自动挂机</span>
      </h4>
      <label class="xiaochao-block-switch__toggle"
        :class="{ 'xiaochao-auto-bot__switch--disabled': !modeReady }"
        :title="modeReady ? '开启或停止自动挂机' : '该模式执行功能待接入'">
        <input
          ref="enabledInput"
          type="checkbox" aria-label="自动挂机"
          :checked="values['autoBot.enabled']"
          :disabled="!modeReady"
          @change="onEnabledChange"
        >
        <span class="xiaochao-block-switch__slider" />
        <span class="xiaochao-block-switch__state" aria-hidden="true" />
      </label>
    </header>
    <div v-show="!isCollapsed" id="xiaochao-auto-bot-body" class="xiaochao-settings-section__body xiaochao-auto-bot__body">
      <div class="xiaochao-auto-bot__modes" role="radiogroup" aria-label="挂机模式">
        <button v-for="mode in modes" :key="mode.value" type="button" role="radio"
          class="xiaochao-auto-bot__mode"
          :aria-checked="values['autoBot.mode'] === mode.value"
          @click="selectMode(mode.value)">{{ mode.label }}</button>
      </div>

      <div class="xiaochao-auto-bot__panel">
        <template v-if="values['autoBot.mode'] === 'normal'">
          <div class="xiaochao-auto-bot__duration">
            <span>胜场时长</span>
            <input type="text" inputmode="numeric" autocomplete="off" placeholder="无限"
              aria-label="胜利时长（分钟）"
              :aria-invalid="Boolean(minutesError)" v-model="minutesDraft"
              @input="clearMinutesError" @keydown.enter.prevent="applyMinutes">
            <span>分钟</span>
            <button type="button" class="xiaochao-block-select-btn xiaochao-auto-bot__apply"
              @click="applyMinutes">应用</button>
          </div>
          <p v-if="minutesError" class="xiaochao-auto-bot__error" role="alert">{{ minutesError }}</p>
        </template>

        <template v-else-if="values['autoBot.mode'] === 'wins'">
          <div class="xiaochao-auto-bot__segments" role="group" aria-label="胜场任务">
            <button v-for="option in winModes" :key="option.value" type="button" class="xiaochao-block-select-btn"
              :aria-pressed="values['autoBot.winMode'] === option.value"
              @click="configStore.set('autoBot.winMode', option.value)">{{ option.label }}</button>
          </div>
          <div v-if="winTask" class="xiaochao-auto-bot__task" role="status">
            <p v-if="winTask.message">{{ winTask.message }}</p>
            <p v-if="winTask.generalId != null || winTask.generalName">
              目标：{{ winTask.generalName || `武将 ${winTask.generalId}` }}
              <span v-if="winTask.generalName && winTask.generalId != null">（{{ winTask.generalId }}）</span>
              <span> · {{ winTask.current == null ? '未知' : winTask.current }}/{{ winTask.target == null ? '未知' : winTask.target }}</span>
            </p>
            <p v-if="winTask.remaining != null">剩余任务：{{ winTask.remaining }}</p>
          </div>
        </template>

        <template v-else>
          <div class="xiaochao-auto-bot__segments" role="group" aria-label="苦肉速度">
            <button v-for="speed in speeds" :key="speed.value" type="button" class="xiaochao-block-select-btn"
              :aria-pressed="values['autoBot.huangGaiSpeed'] === speed.value"
              @click="configStore.set('autoBot.huangGaiSpeed', speed.value)">{{ speed.label }}</button>
          </div>
        </template>
      </div>

      <div class="xiaochao-auto-bot__status" :data-tone="statusTone" role="status">
        <span class="xiaochao-auto-bot__status-dot" aria-hidden="true" />
        <span class="xiaochao-auto-bot__status-text">{{ liveText }}</span>
        <span v-if="values['autoBot.mode'] !== 'huangGai'" class="xiaochao-auto-bot__status-progress">今日胜利 {{ progressText }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.xiaochao-auto-bot__body { display: grid; gap: 8px; padding: 8px 10px; }
.xiaochao-settings-section__header { cursor: pointer; gap: 4px; }
.xiaochao-settings-section__title { flex: 1 1 auto; }
.xiaochao-auto-bot__collapse { display: inline-flex; align-items: center; justify-content: center; margin: 0; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; letter-spacing: inherit; cursor: pointer; }
.xiaochao-auto-bot__collapse:hover { color: #fff0bd; }
.xiaochao-auto-bot__collapse:focus-visible { outline: 2px solid #d7b66b; outline-offset: 2px; border-radius: 3px; }
.xiaochao-auto-bot__switch--disabled { opacity: .5; }

.xiaochao-auto-bot__modes { display: flex; border: 1px solid rgba(242, 222, 156, .3); border-radius: 5px; overflow: hidden; }
.xiaochao-auto-bot__mode { flex: 1 1 auto; min-width: 0; padding: 4px 2px; border: 0; background: #30291f; color: #b7a787; font: inherit; font-size: 11px; font-weight: 600; line-height: 18px; white-space: nowrap; cursor: pointer; }
.xiaochao-auto-bot__mode + .xiaochao-auto-bot__mode { border-left: 1px solid rgba(242, 222, 156, .22); }
.xiaochao-auto-bot__mode:hover, .xiaochao-auto-bot__mode:focus { color: #fff0bd; }
.xiaochao-auto-bot__mode:focus-visible { outline: 1px solid #d4b86a; outline-offset: -2px; }
.xiaochao-auto-bot__mode[aria-checked="true"] { background: linear-gradient(180deg, #675136, #443521); color: #fff0bd; }

.xiaochao-auto-bot__panel { display: grid; gap: 6px; padding-top: 2px; }
.xiaochao-auto-bot__segments { display: flex; gap: 2px 4px; }
.xiaochao-auto-bot__segments .xiaochao-block-select-btn { position: relative; flex: 1 1 auto; min-width: 0; min-height: 22px; padding: 2px 3px; border: 0; border-radius: 3px; background: transparent; box-shadow: none; color: #b2a48e; font: inherit; font-size: 10px; font-weight: 400; line-height: 18px; white-space: nowrap; }
.xiaochao-auto-bot__segments .xiaochao-block-select-btn:hover, .xiaochao-auto-bot__segments .xiaochao-block-select-btn:focus { color: #e6d4af; background: rgba(242, 222, 156, .06); }
.xiaochao-auto-bot__segments .xiaochao-block-select-btn[aria-pressed="true"] { color: #e8cf97; background: transparent; }
.xiaochao-auto-bot__segments .xiaochao-block-select-btn[aria-pressed="true"]::after { content: ""; position: absolute; bottom: 1px; left: 50%; width: 14px; height: 2px; border-radius: 1px; background: #b99a61; transform: translateX(-50%); }
.xiaochao-auto-bot__segments button:focus-visible, .xiaochao-auto-bot__duration input:focus-visible, .xiaochao-auto-bot__duration button:focus-visible { outline: 2px solid #d7b66b; outline-offset: 2px; }
.xiaochao-auto-bot__duration input::placeholder { color: rgba(214, 197, 156, .56); }
.xiaochao-auto-bot__duration { display: flex; align-items: center; gap: 6px; color: #d6c59c; font-size: 11px; white-space: nowrap; }
.xiaochao-auto-bot__duration input { box-sizing: border-box; width: 48px; flex: 0 1 48px; min-width: 32px; min-height: 24px; padding: 4px; border: 1px solid rgba(242, 222, 156, .42); border-radius: 4px; background: rgba(0, 0, 0, .14); color: #e6d6a8; font: inherit; }
.xiaochao-auto-bot__apply { flex: 0 0 auto; min-height: 24px; padding: 0 6px; font-size: 11px; line-height: 1; white-space: nowrap; }
.xiaochao-auto-bot__task { display: grid; gap: 3px; padding: 6px; border-radius: 4px; background: rgba(242, 222, 156, .05); color: #d6c59c; font-size: 10px; line-height: 1.5; overflow-wrap: anywhere; }
.xiaochao-auto-bot__task p { margin: 0; }
.xiaochao-auto-bot__duration input::placeholder { color: rgba(214, 197, 156, .56); }
.xiaochao-auto-bot__error { margin: 0; color: #ffb3b3; font-size: 10px; line-height: 1.5; overflow-wrap: anywhere; }

.xiaochao-auto-bot__status { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; padding-top: 6px; border-top: 1px solid rgba(242, 222, 156, .12); color: rgba(214, 197, 156, .7); font-size: 10px; line-height: 1.4; }
.xiaochao-auto-bot__status-dot { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; background: #8f8776; }
.xiaochao-auto-bot__status[data-tone="on"] .xiaochao-auto-bot__status-dot { background: #7ddc9a; }
.xiaochao-auto-bot__status[data-tone="pending"] .xiaochao-auto-bot__status-dot { background: #d7b66b; }
.xiaochao-auto-bot__status-text { min-width: 0; overflow-wrap: anywhere; }
.xiaochao-auto-bot__status-progress { margin-left: auto; color: rgba(214, 197, 156, .55); }
</style>
