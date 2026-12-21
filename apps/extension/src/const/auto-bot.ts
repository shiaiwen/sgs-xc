/** 普通挂机的配置入口、轮询节奏与日进度计时。 */
export const AUTO_BOT_ENABLED_KEY = 'autoBot.enabled'
export const AUTO_BOT_MODE_KEY = 'autoBot.mode'
export const AUTO_BOT_HUANG_GAI_SPEED_KEY = 'autoBot.huangGaiSpeed'
export const AUTO_BOT_TARGET_MINUTES_KEY = 'autoBot.targetMinutes'
export const AUTO_BOT_DAILY_PROGRESS_KEY = 'autoBot.dailyProgress'
/** 身份演武在大厅模式列表中的 modeId 与分组 section。 */
export const AUTO_BOT_IDENTITY_DRILL_MODE_ID = 74
export const AUTO_BOT_IDENTITY_DRILL_SECTION = 4
export const AUTO_BOT_POLL_MS = 200
export const AUTO_BOT_HALL_MS = 2000
export const AUTO_BOT_TABLE_MS = 200
export const AUTO_BOT_PROGRESS_MS = 5000
/** 结算窗、弹窗等非对局窗口的扫描间隔；这些窗口晚一拍处理不影响挂机。 */
export const AUTO_BOT_EXTRA_WINDOWS_MS = 1000
/** 状态只在面板订阅时推送，节流后够显示阶段变化，又不每拍重建对象。 */
export const AUTO_BOT_STATUS_PUBLISH_MS = 1000
/** 酒馆进度请求的最小间隔；跨天后没拿到当天回包时避免每 5 秒重复请求。 */
export const AUTO_BOT_PROGRESS_REQUEST_MS = 30000
/** 结算状态迟迟没有等到 game-started 时的自愈时间。 */
export const AUTO_BOT_SETTLEMENT_STUCK_MS = 10000
/** 点过开始后至少等这么久再点下一次，避免开局读条期间连续开局。 */
export const AUTO_BOT_START_RETRY_MS = 2000
/** 坐下请求的最短重复间隔，避免入座回包慢时连续发坐下协议。 */
export const AUTO_BOT_SIT_RETRY_MS = 1500
/** 建房点击/窗口填表失败后的重试间隔，避免每 2 秒重复点创建。 */
export const AUTO_BOT_CREATE_RETRY_MS = 3000
/** 点开建房窗口后补查的间隔；窗口一出现就填表提交，不再等失败冷却。 */
export const AUTO_BOT_CREATE_WINDOW_POLL_MS = 300
/** 点开建房窗口后等它异步出现的最长时间；超时才重新点“创建房间”。 */
export const AUTO_BOT_CREATE_WINDOW_WAIT_MS = 1500
/** 回大厅后客户端还记着上一局房间，先退房再建房；退房协议按这个间隔重试。 */
export const AUTO_BOT_LEAVE_RETRY_MS = 3000
export const AUTO_BOT_GENERAL_SCAN_MS = 80
export const AUTO_BOT_GENERAL_CONFIRM_MS = 60
export const AUTO_BOT_GENERAL_RETRY_MS = 1500
export const AUTO_BOT_SECONDS_PER_MINUTE = 60
export const AUTO_BOT_CHINA_OFFSET_MS = 8 * 60 * 60 * 1000
export const AUTO_BOT_DATE_LENGTH = 10
export const AUTO_BOT_WIN_RESULT = 0
/** 对局内看门狗间隔；参考 deal 每秒评估一次，正常出牌仍由事件驱动。 */
export const AUTO_BOT_WATCHDOG_MS = 1000
/** 官方推荐请求没有回包时的重试间隔；同一询问内按这个间隔重新请求。 */
export const AUTO_BOT_OFFICIAL_REQUEST_RETRY_MS = 1500
/** 官方没有可执行步骤时，从首次看到起等这么久再走本地。 */
export const AUTO_BOT_OFFICIAL_FIRST_WAIT_MS = 350
/** 官方同一步签名未变时最多等这么久；签名变化会立即执行下一步。 */
export const AUTO_BOT_OFFICIAL_STEP_SETTLE_MS = 1000
/** 执行过官方动作后，最多等这么久再判断是否卡住。 */
export const AUTO_BOT_OFFICIAL_ACTION_WAIT_MS = 900
/** 自己回合的主动技能/多步选人询问更复杂，多给小杀一些出推荐的时间，减少本地机械兜底误操作。 */
export const AUTO_BOT_SKILL_FIRST_WAIT_MS = 900
export const AUTO_BOT_SKILL_ACTION_WAIT_MS = 1200
/** 自动建房固定使用的操作时限，必须按下拉框文案匹配。 */
export const AUTO_BOT_ROOM_PLAY_SECONDS = 8
/** 本地兜底持续这么久没有推进，才请求原生托管（参考 aR）。 */
export const AUTO_BOT_LOCAL_BEFORE_TRUSTEE_MS = 3000
/** 同一询问内容下，本地兜底两次点击的最小间隔，避免事件高频评估重复点同一个按钮。 */
export const AUTO_BOT_LOCAL_FALLBACK_INTERVAL_MS = 1000
/** 无懈触发上下文的最长有效期；跨回合或超过这个时间后不再用它判断是否需要无懈。 */
export const AUTO_BOT_WUXIE_TRIGGER_MAX_AGE_MS = 10000
/** 五谷/选牌窗口等待官方推荐的最长时间。 */
export const AUTO_BOT_WINDOW_OFFICIAL_WAIT_MS = 550
/** 局内弹窗扫描间隔（参考 jm/jN）。 */
export const AUTO_BOT_WINDOW_SCAN_MS = 200
/** 弃牌保留优先级：数值越小越优先保留。参考顺序是桃/闪/无懈/酒/杀，未知牌最先弃。 */
export const AUTO_BOT_DISCARD_KEEP_SPELL_IDS = [3, 2, 13, 82, 1] as const
/** 同一弃牌上下文最多点击次数，防止无限重复。 */
export const AUTO_BOT_DISCARD_MAX_ATTEMPTS = 10
/** 出牌阶段无牌可选时，同一回合本地兜底最多尝试主动技能的次数；超过后改为结束出牌，避免反复点技能烧条。 */
export const AUTO_BOT_PLAY_SKILL_FALLBACK_MAX_ATTEMPTS = 2
/** 参考 deal 的按钮栏顺序：默认从第 1 个按钮开始尝试。 */
export const AUTO_BOT_DEFAULT_BUTTON_ORDER = [0, 1, 2, 3] as const
/** 桃/粽/生死/落井救人或给牌时，优先尝试后三个按钮。 */
export const AUTO_BOT_RESCUE_BUTTON_ORDER = [1, 2, 3, 0] as const
/** 速苦模式反转按钮顺序。 */
export const AUTO_BOT_FAST_MODE_BUTTON_ORDER = [3, 2, 1, 0] as const
/** 参考 deal 认为不构成操作的批量选择按钮。 */
export const AUTO_BOT_BULK_BUTTON_NAMES = [
  'btnAllSelect',
  'btnAllSelectReversal',
  'btnQuickSelect',
  'btnQuickSelectReversal',
  'btnReset',
] as const
/** 必须展示虚拟牌时，参考会直接选中的虚拟牌技能号。 */
export const AUTO_BOT_VIRTUAL_SHOW_SKILL_ID = 0xef0
/** 虚拟牌身份：参考只选 FirstSkillId 为 7 的虚拟牌。 */
export const AUTO_BOT_VIRTUAL_CARD_FIRST_SKILL_ID = 7
/** 只能选一张牌时，参考会直接选中的技能号。 */
export const AUTO_BOT_SINGLE_SELECT_SKILL_ID = 0xdf4
/** 颜色选项询问（蛊惑类）的技能号，参考按判定牌颜色自动选择。 */
export const AUTO_BOT_COLOR_SELECTOR_SKILL_ID = 0xdf3
/** 颜色选项按钮的 callBackParams：1 红色，2 黑色。 */
export const AUTO_BOT_COLOR_OPTION_RED = 1
export const AUTO_BOT_COLOR_OPTION_BLACK = 2
/** 无懈可击会保护的延时锦囊：乐不思蜀、兵粮寸断。 */
export const AUTO_BOT_DELAYED_TRICK_SPELL_IDS = [15, 84] as const
/** 卡牌基础类型里的锦囊值，对应游戏 CardBaseType 的 JINNANG 位。 */
export const AUTO_BOT_CARD_BASE_TYPE_JINNANG = 4
/** 卡牌配置里的锦囊类型编号。 */
export const AUTO_BOT_CARD_TYPE_TRICK = 2
/** 选牌收益从高到低的牌名顺序；五谷、选牌、观星等窗口按它判断牌的价值。 */
export const AUTO_BOT_CARD_VALUE_PRIORITY = [
  '无中生有',
  '桃',
  '无懈可击',
  '闪',
  '杀',
  '酒',
  '过河拆桥',
  '顺手牵羊',
  '决斗',
  '乐不思蜀',
  '兵粮寸断',
  '铁索连环',
  '南蛮入侵',
  '万箭齐发',
  '桃园结义',
  '五谷丰登',
  '火攻',
  '借刀杀人',
  '诸葛连弩',
  '八卦阵',
  '仁王盾',
  '藤甲',
  '白银狮子',
  '雌雄双股剑',
  '青釭剑',
  '寒冰剑',
  '丈八蛇矛',
  '贯石斧',
  '方天画戟',
  '麒麟弓',
  '骅骝',
  '赤兔',
  '大宛',
  '紫骍',
  '的卢',
  '爪黄飞电',
  '绝影',
] as const
/** 选择弹窗里表示取消的按钮名；本地兜底优先避开这些选项。 */
export const AUTO_BOT_CANCEL_OPTION_NAMES = ['btnCancel'] as const
/** 选择弹窗里表示取消或不发动的文案；本地兜底优先避开这些选项。 */
export const AUTO_BOT_CANCEL_OPTION_LABELS = ['取消', '不发动', '放弃'] as const
/** 选择弹窗取消选项的 sendData 值。 */
export const AUTO_BOT_CANCEL_SEND_DATA = 255
/** 操作栏里结束出牌或放弃的按钮名。 */
export const AUTO_BOT_DISCARD_BUTTON_NAME = 'btnDiscard'
/** 出牌阶段选择上下文的用途值，对应游戏 GAt.DEAL。 */
export const AUTO_BOT_SELECT_PURPOSE_DEAL = 'deal'
/** 给牌选择上下文的用途值，对应游戏 GAt.GIVE。 */
export const AUTO_BOT_SELECT_PURPOSE_GIVE = 'give'
/** 参考 1.7.07 用这个牌名判断是否需要按救人顺序选目标。 */
export const AUTO_BOT_CARD_NAMES_IRON_CHAIN = ['铁索'] as const
/** 桃/粽/生死：优先选择濒死角色。 */
export const AUTO_BOT_CARD_NAMES_RESCUE = ['桃', '粽', '生死'] as const
/** 落井：优先选择 AI 或同阵营的濒死目标。 */
export const AUTO_BOT_CARD_NAMES_FALL_WELL = ['落井'] as const
/** 参考 autoBotSwitch 的普通模式标记。 */
export const AUTO_BOT_MODE_FLAG_NORMAL = 1
/** 参考 autoBotSwitch 的速苦模式标记。 */
export const AUTO_BOT_MODE_FLAG_HUANG_GAI = 9
/** 黄盖的武将号，选将窗口和点将都按它匹配。 */
export const AUTO_BOT_HUANGGAI_GENERAL_ID = 0x2ca
/** 盖主速苦点将窗口使用的点将项编号。 */
export const AUTO_BOT_HUANGGAI_POINT_ITEM_ID = 0xb
/** 苦肉技能号。 */
export const AUTO_BOT_KUROU_SKILL_ID = 0x3e
/** 苦肉之间用来结束回合/确认的按钮栏下标顺序。 */
export const AUTO_BOT_HUANGGAI_PASS_BUTTON_ORDER = [3, 1, 0] as const
/** 慢刷等待期间烧条出牌的最小间隔，避免同一倒计时条下连续出牌。 */
export const AUTO_BOT_HUANGGAI_BURN_INTERVAL_MS = 3000
/** 盖主速苦小号坐的主公座位号，按房间列表的 1 基座位号。 */
export const AUTO_BOT_HUANGGAI_LORD_SEAT_NUMBER = 1
/** 房间身份值：1 主公、2 忠臣、3 反贼、4 内奸；大号必须是反贼。 */
export const AUTO_BOT_HUANGGAI_REBEL_FIGURE = 3
/** 自选身份房的反贼座位范围，按房间列表的 1 基座位号。 */
export const AUTO_BOT_HUANGGAI_REBEL_SEAT_NUMBERS = [5, 6, 7, 8] as const
/** 点将黄盖失败后的重试间隔，避免每拍重复打开点将提示。 */
export const AUTO_BOT_HUANGGAI_POINT_RETRY_MS = 1000
/** 座位 ClientId 小于这个值是人类，大于等于是小杀；参考 bindSeatUIs。 */
export const AUTO_BOT_AI_CLIENT_ID_THRESHOLD = 0xee6b2800
/** 已确认托管后本人操作窗仍未推进时，交还本人操作的等待时间。 */
export const AUTO_BOT_STALL_TIMEOUT_MS = 4000
/** 本人操作持续无推进超过该时间后请求原生托管；须覆盖复杂技能的官方等待与本地兜底时间，避免提前交托管空过。 */
export const AUTO_BOT_TRUSTEE_STALL_MS = 3000
/** 无可执行询问时，局内出牌空闲巡检间隔。 */
export const AUTO_BOT_IDLE_DEAL_CHECK_MS = 450
export const AUTO_BOT_TRUSTEE_CONFIRM_TIMEOUT_MS = 1500
export const AUTO_BOT_TRUSTEE_COOLDOWN_MS = 3000
export const AUTO_BOT_MAX_TRUSTEE_ATTEMPTS = 2
/** 服务端可靠接管的座位状态；3 是离开，只按降级托管处理。 */
export const AUTO_BOT_SERVER_TRUSTEE_STATES = [2, 7, 9] as const
export const AUTO_BOT_DEGRADED_TRUSTEE_STATE = 3
export const AUTO_BOT_AI_CONTROL_STATES = [2, 3, 7, 9] as const
/** DATA_PLAYSER_ONLINE_STATUS：座位在线与托管状态。 */
export const AUTO_BOT_ONLINE_STATUS_STATE_ID = 600
/** 木牛流马技能号。 */
export const AUTO_BOT_WOOD_OX_SKILL_ID = 0x2bc
/** 原生操作栏零张选牌询问的技能号，与木牛流马同一技能号。 */
export const SKIP_SELECT_SKILL_ID = AUTO_BOT_WOOD_OX_SKILL_ID
