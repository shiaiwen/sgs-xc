import type {
  LayaObjectLocator,
  LayaRuntimeWindow,
} from '../adapters/laya-object-locator.ts'
import type { CardConfigSource } from '../adapters/card-config-source.ts'

type Row = Record<string, any>
const label = '关闭本页'
const winsLabel = '关闭百胜'

type ReadTab = (this: Row, list: Row[]) => Row[] | null

function editable(view: Row) {
  return (
    view.vo &&
    !view.vo.OnlyShowInfo &&
    view.IsCanclose === 1 &&
    view.openBtn?.visible &&
    !view.btnHotRcmd?.visible
  )
}

export function createCloseGeneralPage(
  locator: LayaObjectLocator,
  host: LayaRuntimeWindow,
  config?: CardConfigSource,
) {
  let current: Row | null = null
  const buttons: Row[] = []
  let active: Row | null = null
  let resetCaption: ReturnType<typeof setTimeout> | undefined
  let readTab: ReadTab | undefined
  let timer: ReturnType<typeof setInterval> | undefined

  function resetLabels() {
    clearTimeout(resetCaption)
    for (const node of buttons) if (!node.destroyed) node.caption.text = node.name
  }

  function stop(reason?: string, status?: string) {
    clearInterval(timer)
    timer = undefined
    resetLabels()
    if (active && !active.destroyed && status) {
      active.caption.text = status
      resetCaption = setTimeout(resetLabels, 2000)
    }
    active = null
    if (reason) console.debug('[关闭本页]', reason)
  }

  function remove() {
    stop()
    for (const button of buttons.splice(0)) {
      if (button.destroyed) continue
      button.removeSelf?.()
      button.destroy?.(true)
    }
    current = null
  }

  function click(button: Row) {
    if (timer !== undefined) return
    const view = current
    if (!view || !editable(view) || !buttons.includes(button)) return
    resetLabels()
    active = button
    const manager: Row | null = locator.manager('ShieldGeneralManager')
    if (!manager || !readTab || !Array.isArray(view.generalInfoList)
      || typeof manager.SendClientShieldGeneralBatchReq !== 'function'
      || typeof manager.InShieldCloseGeneral !== 'function')
      return stop('批量禁将接口尚未就绪', '暂不可用')
    const scheme = view.Schemeid, tab = view.tabGroup?.SelectedValue, pool = view.vo
    if (!scheme || tab == null || scheme !== view.curSVal || manager.ShieldGeneralBatchState) return
    const free = view.InAllGeneralTime()
    const allowed = free ? pool.InFactAllGeneralList : pool.InFactGeneralList
    const list = readTab.call(view, view.generalInfoList)
    if (!Array.isArray(allowed) || !list) return stop('名单未就绪', '暂无名单')
    const candidates = [...list]
    if (tab === 0) view.appendNostalgiaToList?.(candidates)
    const completed = new Set<number>()
    const winsOnly = button.name === winsLabel
    if (winsOnly) {
      const achievements = config?.getAutoBotTaskData?.('directed')?.achievements
      const records: Row | null = locator.manager('AchievementManager')
      if (!achievements?.length || typeof records?.GetMyOpendAchById !== 'function')
        return stop('百胜数据尚未就绪', '稍后重试')
      for (const achievement of achievements) {
        if (records.GetMyOpendAchById(achievement.id)?.IsFinish === true)
          completed.add(achievement.generalId)
      }
    }
    const eligible = new Set<number>(allowed)
    const excluded = new Set([
      ...(pool.CantCloseGeneralList ?? []), ...(view.ddzIdList ?? []),
      ...(view.cantCloseList ?? []).map((entry: Row) => entry.Id),
    ])
    const bf = new Set([...(pool.BfGListInShowPool ?? []), ...(pool.BfGList ?? [])])
    const minimum = Number(pool.MinGOpen ?? 0)
    const capacity = minimum === 0 ? eligible.size
      : manager.GetAllHasClosedByVOCnt(scheme, pool, free) - minimum
    let bfSlots = bf.size ? Number(pool.CanCloseBfAllCnt ?? 0)
      - manager.GetBfHasClosedByVOCnt(scheme, pool, free) : 0
    if (!(capacity > 0)) return stop('已达最低启用人数', '已达下限')
    const ids: number[] = []
    for (const entry of candidates) {
      const id = Number(entry.Id)
      if (winsOnly && !completed.has(id)) continue
      if (!eligible.delete(id) || excluded.has(id) || manager.GetShieldGeneralState(id, scheme)
        || !manager.InShieldCloseGeneral(id)) continue
      if (bf.has(id)) {
        if (!(bfSlots > 0)) continue
        bfSlots--
      }
      ids.push(id)
      if (ids.length >= capacity) break
    }
    if (!ids.length) return stop('本页没有可关闭武将', '无可关闭')
    button.caption.text = '同步中'
    const sentAt = Date.now()
    timer = setInterval(() => {
      try {
        if (!view.parent || view.destroyed || !view.visible || view.Schemeid !== scheme
          || view.tabGroup?.SelectedValue !== tab || view.vo !== pool) return stop()
        if (ids.every(id => manager.GetShieldGeneralState(id, scheme))) return stop()
        if (Date.now() - sentAt >= 8000) stop('批量禁将尚未全部确认', '未全确认')
      } catch {
        stop('读取批量结果失败', '未全确认')
      }
    }, 250)
    manager.SendClientShieldGeneralBatchReq(scheme, ids, [])
    manager.isPoolBackUpGeneral = true
  }

  function sync(view: Row | null, originalGetList?: ReadTab) {
    if (
      !view?.parent ||
      !view.visible ||
      view.destroyed ||
      !view.contentSprite ||
      !editable(view)
    ) {
      if (current) remove()
      return
    }
    readTab = originalGetList ?? view.getGeneralListByValue
    if (
      current === view &&
      buttons.length === 2 &&
      buttons.every(node => !node.destroyed && node.parent === view.contentSprite)
    )
      return
    remove()
    current = view
    mount(view, label, 0)
    mount(view, winsLabel, 1)
    config?.getAutoBotTaskData?.('directed')
  }

  function mount(view: Row, title: string, offset: number) {
    const { Text, Sprite } = host.Laya as Row
    const source = view.openBtn
    const texture = source.background?.texture
    if (!Text || !Sprite || !texture) return
    const node = new Sprite()
    const width = source.width || 116,
      height = source.height || 39
    node.size(width, height)
    node.pos(Math.max(0, source.x - width - 10), source.y - offset * (height + 6))
    node.graphics.drawTexture(texture, 0, 0, width, height)
    const caption = new Text()
    caption.size(width, height)
    caption.color = source.textField?.color || '#fce1aa'
    caption.fontSize = source.textField?.fontSize || 18
    caption.font = source.textField?.font || source.labelFont || caption.font
    caption.bold = source.textField?.bold ?? true
    caption.align = 'center'
    caption.valign = 'middle'
    node.name = title
    caption.text = title
    caption.mouseEnabled = false
    node.caption = caption
    node.addChild(caption)
    node.mouseEnabled = true
    node.on('click', node, () => {
      try {
        click(node)
      } catch (error) {
        stop('读取当前分类失败', '稍后重试')
        console.warn('[关闭本页]', error)
      }
    })
    view.contentSprite.addChild(node)
    buttons.push(node)
  }
  return { sync, dispose: remove }
}
