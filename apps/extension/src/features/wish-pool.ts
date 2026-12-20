import { shallowRef } from 'vue'
import {
  createLayaObjectLocator,
  type LayaRuntimeWindow,
} from '../adapters/laya-object-locator.ts'

type Fields = Record<string, unknown>
const record = (value: unknown): Fields =>
  value && typeof value === 'object' ? (value as Fields) : {}
function field(value: unknown, name: string) {
  const source = record(value)
  if (name in source) return source[name]
  const normalize = (key: string) => key.replaceAll('_', '').toLowerCase()
  return source[
    Object.keys(source).find((key) => normalize(key) === normalize(name)) ?? ''
  ]
}
function list(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  const entries: unknown[] = []
  const each = record(value).breakForEach
  if (typeof each === 'function')
    each.call(value, (entry: unknown) => {
      entries.push(entry)
      return false
    })
  return entries
}
export const wishProgress = shallowRef<number | null>(null)

type Heat = {
  wish: number
  ratio: number
  delta?: number
  change?: number
  waiting?: boolean
}
function readHeat(entry: Fields) {
  const wish = Number(field(entry, 'wish_item'))
  const ratio = Number(field(entry, 'ratio') ?? 0)
  if (!wish || !Number.isInteger(ratio) || ratio < 0 || ratio > 10000) return
  return { wish, ratio }
}
function updateHeats(heats: Map<number, Heat>, records: Map<number, Fields>) {
  for (const [round, entry] of records) {
    const previous = heats.get(round)
    const next: Heat | undefined = readHeat(entry)
    if (!next) {
      heats.delete(round)
      continue
    }
    if (previous?.wish === next.wish && next.ratio >= previous.ratio) {
      const change = next.ratio - previous.ratio
      if (previous.waiting) next.delta = change
      else if (change > 0) next.change = change
      else Object.assign(next, previous)
    }
    heats.set(round, next)
  }
}
function findWishViews(stage: unknown) {
  let skin: Fields | undefined
  let general: Fields | undefined
  const stack = [record(stage)]
  for (let scanned = 0; stack.length && scanned < 5000; scanned++) {
    const view = stack.pop()!
    if (view.destroyed || view.visible === false) continue
    if (view.proBar && view.vo) {
      if (typeof view.updateGeneralItem === 'function') general = view
      if (typeof view.updateSkinItem === 'function') skin = view
      if (general || skin) break
    }
    if (Array.isArray(view._children))
      for (const child of view._children) if (child) stack.push(child)
  }
  return { skin, general }
}
function createLabel() {
  let active: { label: Fields; saved: Fields } | undefined
  function restore() {
    if (active && !active.label.destroyed)
      Object.assign(active.label, active.saved)
    active = undefined
  }

  return function render(view?: Fields, heat?: Heat, percent = false) {
    const bar = record(view?.proBar)
    const label = record(bar.label)
    if (
      !view ||
      view.destroyed ||
      view.visible === false ||
      !heat ||
      !bar.label ||
      label.destroyed
    )
      return restore()

    if (active?.label !== label) {
      restore()
      const keys = [
        'text',
        'color',
        'stroke',
        'strokeColor',
        'width',
        'height',
        'align',
        'x',
        'y',
      ]
      active = {
        label,
        saved: Object.fromEntries(keys.map((key) => [key, label[key]])),
      }
    }
    const delta = 'delta' in heat ? heat.delta : undefined
    const text =
      heat.ratio +
      '/10000' +
      (percent ? '（' + heat.ratio / 100 + '%）' : '') +
      (typeof delta === 'number' ? '（+' + delta + '）' : '')
    Object.assign(label, {
      text,
      color: '#FAE7B1',
      stroke: 1,
      strokeColor: '#3A250D',
      width: 270,
      height: 24,
      align: 'left',
      x: 18,
      y: Number(bar.height) / 2 + 4,
    })
  }
}
export function installWishProgress(account: () => string) {
  const runtime = window as LayaRuntimeWindow
  const locator = createLayaObjectLocator(runtime)
  const heats = new Map<number, Heat>()
  let skinData = new Map<number, Fields>()
  let owner = account()
  const skinHeats = new Map<number, Heat>()
  const generalLabel = createLabel()
  const skinLabel = createLabel()
  let skinRound = 0
  function reset() {
    owner = account()
    generalLabel()
    skinLabel()
    skinRound = 0
    skinHeats.clear()
    heats.clear()
    skinData.clear()
    wishProgress.value = null
  }
  function refresh() {
    if (owner !== account()) return reset()
    const views = findWishViews(runtime.Laya?.stage)
    const general = views.general ?? locator.window('GeneralWishWindow')
    const generalRound = Number(field(general?.vo, 'RoundID'))
    const heat = heats.get(generalRound) ?? readHeat(record(general?.userVo))
    if (generalRound && heat) heats.set(generalRound, heat)
    generalLabel(general, generalRound ? heat : undefined)
    const view = views.skin ?? locator.window('SkinUPMainWindow')
    const visible = view && !view.destroyed && view.visible !== false
    const vo = visible ? record(view.vo) : {}
    const round = Number(
      field(vo, 'RoundID') ??
        (skinData.size === 1 ? skinData.keys().next().value : undefined),
    )
    skinRound = Number(field(vo, 'RoundID')) || 0
    const live = record(field(view?.newopenView, 'userVo') ?? view?.userVo)
    const data =
      skinData.get(round) ??
      (skinRound && Number(field(live, 'round')) === round ? live : undefined)
    const skinHeat = skinHeats.get(round) ?? readHeat(record(data))
    if (skinHeat && data) skinHeats.set(round, skinHeat)
    skinLabel(view, skinRound && data ? skinHeat : undefined, true)
    const ratio = Number(field(data, 'ratio') ?? 0)
    wishProgress.value = data ? Math.min(10000, Math.max(0, ratio || 0)) : null
  }
  const timer = window.setInterval(refresh, 750)
  return {
    dispose() {
      window.clearInterval(timer)
      reset()
    },
    filterMessage(payload: Fields, className: string) {
      if (owner !== account() || /ClientLoginRep|Logout/i.test(className))
        reset()
      const match =
        /^(?:decode)?Server(GeneralWishPoolData|DrawGeneralWish|DrawSkinWish|SkinWishPoolData)Resp$/.exec(
          className,
        )
      if (!match) return
      const protocol = field(payload, 'Protocol') ?? payload
      const body = field(protocol, 'Data') ?? protocol
      const response = field(body, 'ProtoObj') ?? body
      const success = Number(field(response, 'result') ?? 0) === 0
      if (match[1] === 'DrawGeneralWish' || match[1] === 'DrawSkinWish') {
        const skin = match[1] === 'DrawSkinWish'
        const round = Number(
          field(field(response, 'req'), 'round_id') ??
            field(response, 'round_id') ??
            (skin ? skinRound : 0),
        )
        const heat = (skin ? skinHeats : heats).get(round)
        if (!heat) return
        heat.delta = success ? heat.change : undefined
        heat.waiting = success && heat.change == null
        heat.change = undefined
      } else {
        if (!success) return
        const records = new Map<number, Fields>()
        for (const entry of list(field(response, 'list'))) {
          const round = Number(field(entry, 'round') ?? field(entry, 'RoundID'))
          if (round > 0) records.set(round, record(entry))
        }
        if (match[1] === 'GeneralWishPoolData') {
          updateHeats(heats, records)
        } else if (records.size) {
          skinData = records
          for (const round of skinHeats.keys())
            if (!records.has(round)) skinHeats.delete(round)
          updateHeats(skinHeats, records)
        }
      }
      refresh()
    },
  }
}
