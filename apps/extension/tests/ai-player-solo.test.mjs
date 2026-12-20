import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'

const bundle = await build({
  stdin: {
    contents: `export * from './play-name-sync.ts'
      export * from './ai-player-tip-controller.ts'
      export { notices } from '../../ui/toast/show-toast.ts'`,
    resolveDir: new URL(
      '../src/features/ai-player/',
      import.meta.url,
    ).pathname.replace(/^\/(?=[A-Z]:)/i, ''),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  plugins: [
    {
      name: 'toast-spy',
      setup(builder) {
        builder.onLoad({ filter: /show-toast\.ts$/ }, () => ({
          contents:
            'export const notices = []; export const showToast = (text) => notices.push(text)',
        }))
      },
    },
  ],
})
const {
  installAiPlayerTipController,
  isRankOrDoudizhuScene,
  syncSeatPlayName,
  notices,
} = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
)

function fixture(modeName) {
  const seatUi = {
    seat: { PlayerInfo: { ClientId: 123, ShowName: '听雨客' } },
    width: 160,
    addChild(label) {
      this.label = label
    },
  }
  const scene = { modeName, seatContainer: { seatUIs: [seatUi] } }
  const root = {
    __XIAOCHAO_GAME_SCENE__: scene,
    Laya: {
      Label: class {
        destroy() {
          this.destroyed = true
        }
      },
    },
  }
  return { seatUi, scene, root }
}

test('单骑与排位、斗地主复用顶部名字层，不改自己座位', () => {
  for (const mode of ['单骑', '单骑无双', '排位', '斗地主']) {
    const { seatUi, scene, root } = fixture(mode)
    const top = {
      playerNameTxt: { text: '' },
      UpdatePlayerName(info) {
        this.playerNameTxt.text = info.ShowName
      },
      SetPlayNameVisible(value) {
        this.playerNameVisible = value
      },
    }
    seatUi.topManager = top
    assert.equal(syncSeatPlayName(seatUi, root), 'real-shown')
    assert.equal(top.playerNameTxt.text, '听雨客')
    assert.equal(top.playerNameVisible, true)
    assert.equal(seatUi.label, undefined)
    scene.SelfSeatUi = seatUi
    seatUi.seat.IsRobot = true
    assert.equal(syncSeatPlayName(seatUi, root), 'own-seat')
    assert.equal(top.playerNameVisible, true)
    scene.SelfSeatUi = null
    assert.equal(syncSeatPlayName(seatUi, root), 'ai-hidden')
    assert.equal(top.playerNameVisible, false)
  }
  assert.equal(isRankOrDoudizhuScene(fixture('千里单骑').root), false)
})

test('单骑静态 GameContext 无模式文案时仍走原生顶部等级和昵称层', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  for (const mode of [160, 166]) {
    const { root, seatUi } = fixture('')
    class GameContext {
      static GetModeType() {
        return mode
      }
    }
    class Browser {
      static window = { GameContext }
    }
    if (mode === 160) root.GameContext = GameContext
    else root.Laya.Browser = Browser
    const top = {
      visible: true,
      textVisible: true,
      createPlayerNameBg() {
        this.playerNameBg = { visible: false }
      },
      createPlayerName() {
        this.playerNameTxt = { text: '', visible: false }
        this.playerLevelTxt = { text: '', visible: false }
      },
      UpdatePlayerName(info) {
        this.playerNameTxt.text = info.ShowName
        this.playerLevelTxt.text = String(info.UserLevel)
        this.SetPlayNameVisible(false)
      },
      SetPlayNameVisible(value) {
        this.playerNameVisible = value
        for (const row of [
          this.playerNameTxt,
          this.playerLevelTxt,
          this.playerNameBg,
        ]) {
          row.visible = value && this.visible && this.textVisible
        }
      },
    }
    seatUi.otherTopManager = top
    seatUi.seat.PlayerInfo.UserLevel = 86
    const stop = installAiPlayerTipController(
      { subscribe: () => () => {} },
      root,
    )
    context.after(stop)
    assert.equal(top.playerNameVisible, true)
    assert.equal(top.playerNameTxt.text, '听雨客')
    assert.equal(top.playerLevelTxt.text, '86')
    top.playerNameTxt.visible = false
    context.mock.timers.tick(500)
    assert.equal(top.playerNameTxt.visible, true)
    assert.equal(seatUi.label, undefined)
    stop()
  }
})

test('选将资料晚到后在上方补名，换座清理，同局人机只提示一次', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { seatUi, scene, root } = fixture(
    '三国杀OL \\ 单骑无双(体验版) \\ 单挑竞技场',
  )
  class Profile {
    onWinInfo() {}
  }
  root.Laya.ClassUtils = {
    getClass: (name) => (name === 'UserInfoView' ? Profile : null),
  }
  seatUi.seat.PlayerInfo.ShowName = ''
  let publish
  const stop = installAiPlayerTipController(
    {
      subscribe(handler) {
        publish = handler
        return () => {}
      },
    },
    root,
  )
  context.after(stop)
  assert.equal(seatUi.label, undefined)
  seatUi.seat.PlayerInfo.ShowName = '听雨客'
  context.mock.timers.tick(500)
  assert.equal(seatUi.label.text, '听雨客')
  assert.ok(seatUi.label.y + seatUi.label.height <= 0)
  assert.equal(seatUi.label.width, 160)
  assert.equal(seatUi.label.align, 'center')
  assert.equal(seatUi.label.mouseEnabled, false)
  seatUi.topManager = {
    playerNameTxt: { text: '听雨客', visible: false },
    SetPlayNameVisible(value) {
      this.playerNameVisible = value
    },
  }
  context.mock.timers.tick(500)
  assert.equal(seatUi.label.destroyed, undefined)
  seatUi.topManager.playerNameTxt.visible = true
  context.mock.timers.tick(500)
  assert.equal(seatUi.label.destroyed, true)
  seatUi.seat.PlayerInfo.ShowName = ''
  seatUi.seat.PlayerInfo.nickname = '晚风'
  scene.modeName = ''
  root.Laya.Browser = {
    window: { GameContext: { GetModeVO: () => ({ ModeName: '单骑无双' }) } },
  }
  context.mock.timers.tick(500)
  assert.equal(seatUi.label.text, '晚风')
  scene.seatContainer.seatUIs = [{ seat: { IsRobot: true, ClientId: 555 } }]
  context.mock.timers.tick(500)
  assert.equal(seatUi.label.destroyed, true)
  publish({ type: 'game-reconnected' })
  publish({ type: 'card-list-ready' })
  assert.deepEqual(notices, ['对战AI小杀！'])
  const profile = Object.assign(new Profile(), {
    userData: { ClientId: 555 },
    result7Btn: { visible: true },
  })
  profile.onWinInfo()
  assert.equal(profile.result7Btn.visible, false)
  assert.equal(notices[1], '小抄: 这是个人机')
  publish({ type: 'game-ended' })
  scene.seatContainer.seatUIs = [seatUi]
  context.mock.timers.tick(5000)
  assert.equal(seatUi.label.destroyed, true)
})

test('实战不等待名字层，上一局结束后打开录像也能独立提示', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const start = notices.length
  const { root, scene, seatUi } = fixture('')
  delete root.__XIAOCHAO_GAME_SCENE__
  const self = { Index: 0, PlayerInfo: { ClientId: 123 } }
  const other = { Index: 1, PlayerInfo: { ClientId: 456 } }
  const gameContext = class {
    static GetModeType() {
      return 160
    }
    static GetGroupID() {
      return 3
    }
    static SelfSeatIndex = 0
    static Seats = [self, other]
  }
  let publish
  const stop = installAiPlayerTipController(
    {
      subscribe(listener) {
        publish = listener
        return () => {}
      },
    },
    root,
  )
  context.after(stop)
  root.GameContext = gameContext
  context.mock.timers.tick(250)
  assert.deepEqual(notices.slice(start), ['对战AI小杀！'])
  publish({ type: 'game-started', freshGame: true })
  publish({ type: 'game-reconnected' })
  publish({ type: 'game-ended' })
  context.mock.timers.tick(2000)
  assert.equal(notices.length, start + 1)
  delete root.GameContext
  root.__XIAOCHAO_GAME_SCENE__ = scene
  scene.topMenu = { areaServerLabel: { text: '单骑无双[73806]' } }
  scene.replayBar = {}
  seatUi.seat.PlayerInfo.IsNormalRobot = true
  context.mock.timers.tick(2000)
  context.mock.timers.tick(2000)
  assert.deepEqual(notices.slice(start), ['对战AI小杀！', '对战AI小杀！'])
  assert.equal(seatUi.label, undefined)
})
