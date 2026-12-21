import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createContext, runInContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const bundle = await build({
  entryPoints: [
    fileURLToPath(
      new URL(
        '../src/features/skin-background/official-background-controller.ts',
        import.meta.url,
      ),
    ),
  ],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
})

function setup() {
  const context = createContext({
    module: { exports: {} },
    console,
    setTimeout: () => 1,
    clearTimeout() {},
  })
  runInContext(bundle.outputFiles[0].text, context)
  let chosen = 0
  class Button {
    handlers = new Set()
    on(_event, _owner, handler) {
      this.handlers.add(handler)
    }
    off(_event, _owner, handler) {
      this.handlers.delete(handler)
    }
    click(owner) {
      for (const handler of this.handlers) handler.call(owner)
    }
  }
  class Data {
    ID = 100001
    get IsCanUse() {
      return false
    }
  }
  class Item {
    data = new Data()
    selectedImg = {}
    initUI() {}
    updateUI() {
      this.selectedBtn ??= new Button()
      this.selectedBtn.on('click', this, Item.prototype.onSelectedClicked)
    }
    UpdateSelectedUI() {}
    onSelectedClicked() {
      if (this.data.IsCanUse) this.useWall()
    }
    useWall() {
      chosen = this.data.ID
    }
  }
  let builds = 0
  let attachments = 0
  const menu = {
    visible: true,
    tabGroup: {
      BtnList: [{ value: 0 }, { value: 1 }, { value: 2 }],
      SelectedValue: 2,
    },
    wallPaperItems: [],
    wallPaperSkinItems: [],
    wallPaperLiveItems: [],
    usedData: {},
    onShowSkinitems() {},
    initData() {},
    RefreList() {},
    clearItems() {
      this.wallPaperLiveItems = []
      this.wallPaperSkinItems = []
    },
    onShowLiveitems() {
      if (this.livePanel) {
        this.livePanel.visible = true
        return
      }
      builds++
      this.livePanel = {
        visible: true,
        removeSelf() {},
        destroy() {
          this.destroyed = true
        },
      }
      this.wallPaperLiveItems = [new Item()]
    },
  }
  const scene = { SceneName: 'GameScene', topMenu: { wallPaperUI: menu } }
  const locator = new Proxy(
    {
      scene: () => scene,
      gameScene: () => scene,
      listShowWindowMethodNames: () => [],
    },
    { get: (target, name) => target[name] ?? (() => null) },
  )
  const storage = { getItem: () => null, setItem() {} }
  const controller = context.module.exports.installOfficialBackgroundController(
    {
      get: (key) =>
        key === 'skin.officialBackground' || key === 'skin.skinPaper',
      subscribe: () => () => {},
    },
    {
      globalObject: {
        Laya: { Event: { CLICK: 'click' } },
        localStorage: storage,
      },
      locator,
      storage,
      menuExtension: {
        enabled: () => true,
        onOfficialWallpaperUsed() {},
        attachMenu() {
          assert.ok(++attachments < 10, '打开的面板不能递归挂载')
        },
        detachMenu() {},
      },
    },
  )
  return {
    controller,
    menu,
    Item,
    chosen: () => chosen,
    builds: () => builds,
    attachments: () => attachments,
  }
}

test('解锁面板不应用默认项或已打勾的背景', () => {
  for (const usedData of [null, {}]) {
    const fixture = setup()
    try {
      const item = new fixture.Item()
      item.selectedImg.visible = true
      fixture.menu.wallPaperItems = [item]
      fixture.menu.usedData = usedData
      fixture.controller.sync()
      assert.equal(fixture.chosen(), 0)
    } finally {
      fixture.controller.dispose()
    }
  }
})

test('打开动态背景菜单时挂载终止，格子延迟绘制后仍能点击设置', () => {
  const fixture = setup()
  try {
    assert.doesNotThrow(() => fixture.controller.sync())
    assert.ok(fixture.attachments() > 0)
    const item = fixture.menu.wallPaperLiveItems[0]
    assert.ok(item)
    // 模拟虚拟列表在挂补丁以后才创建按钮，并绑定原生处理函数。
    item.updateUI()
    assert.equal(item.selectedBtn.handlers.size, 1)
    item.selectedBtn.click(item)
    assert.equal(fixture.chosen(), 100001)
  } finally {
    fixture.controller.dispose()
  }
})

test('原生清空格子后再次打开动态页会重建，正常复用时不重复建格子', () => {
  const fixture = setup()
  try {
    fixture.controller.sync()
    const before = fixture.builds()
    fixture.menu.onShowLiveitems()
    assert.equal(fixture.builds(), before)
    fixture.menu.clearItems()
    fixture.menu.onShowLiveitems()
    assert.equal(fixture.builds(), before + 1)
    assert.equal(fixture.menu.wallPaperLiveItems.length, 1)
  } finally {
    fixture.controller.dispose()
  }
})
