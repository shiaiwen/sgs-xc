type Outcome = 'win' | 'loss' | 'unknown'
type Dimensions = {
  general: number
  role: string
  mode: string
  difficulty: string
  players: number
}
const historyLimit = 300
function sample() {
  return {
    start: Date.now(),
    idle: 0,
    selection: 0,
    decisions: {} as Record<number, number>,
    popup: 0,
    requests: 0,
    stalls: 0,
    timeouts: 0,
    reconnects: 0,
  }
}
type Match = ReturnType<typeof sample> &
  Dimensions & { duration: number; outcome: Outcome }

export function createBotMetrics(account: string) {
  const key = 'XC::bot-history:' + account
  let history: Match[] = []
  try {
    const data = JSON.parse(localStorage.getItem(key) || '[]')
    if (Array.isArray(data))
      history = data
        .filter((row) => row && Number.isFinite(row.duration))
        .slice(-historyLimit)
  } catch {
    history = []
  }
  let current: ReturnType<typeof sample> | undefined
  let settled = 0
  let selecting = 0
  let pending = 0
  let pendingTurn = 0
  let popupSince = 0
  let cachedGroups: string[] | undefined
  function popup(open: boolean) {
    if (!current) return
    if (open) popupSince ||= Date.now()
    else if (popupSince) {
      current.popup += Date.now() - popupSince
      popupSince = 0
    }
  }
  function flush() {
    if (current && pending)
      current.decisions[pendingTurn] =
        (current.decisions[pendingTurn] || 0) + Date.now() - pending
    pending = 0
  }
  function summary(rows: Match[]) {
    const wins = rows.filter((row) => row.outcome === 'win').length
    const known = rows.filter((row) => row.outcome !== 'unknown').length
    const total = rows.reduce((sum, row) => sum + row.duration + row.idle, 0)
    const idle = rows.reduce((sum, row) => sum + row.idle, 0)
    return rows.length
      ? [
          known
            ? wins +
              '/' +
              known +
              ' 胜（' +
              Math.round((100 * wins) / known) +
              '%）'
            : '胜负未知',
          ((wins * 3600000) / Math.max(1, total)).toFixed(1) + ' 胜/时',
          '局均空转 ' + (idle / rows.length / 1000).toFixed(1) + ' 秒',
          ...(['selection', 'popup', 'decisions'] as const).map(
            (field, index) =>
              ['选将', '弹窗', '决策'][index] +
              (
                rows.reduce(
                  (sum, row) =>
                    sum +
                    (field === 'decisions'
                      ? Object.values(row.decisions ?? {}).reduce(
                          (total, value) => total + value,
                          0,
                        )
                      : row[field]),
                  0,
                ) /
                rows.length /
                1000
              ).toFixed(1) +
              ' 秒',
          ),
          ...(['requests', 'stalls', 'timeouts', 'reconnects'] as const).map(
            (field, index) =>
              ['托管', '停滞', '超时', '重连'][index] +
              rows.reduce((sum, row) => sum + row[field], 0),
          ),
        ].join(' · ')
      : ''
  }
  return {
    start(reconnect: boolean) {
      if (reconnect && current) {
        current.reconnects++
        return
      }
      const next = sample()
      next.idle = settled ? Math.max(0, next.start - settled) : 0
      next.reconnects = Number(reconnect)
      settled = pending = 0
      popupSince = 0
      current = next
    },
    clear() {
      current = undefined
      settled = pending = selecting = popupSince = 0
    },
    select(open: boolean) {
      if (open) selecting ||= Date.now()
      else if (selecting && current) {
        current.selection += Date.now() - selecting
        selecting = 0
      }
    },
    decision(turn: number, waiting: boolean) {
      if (!current) return
      if (!waiting || turn !== pendingTurn) flush()
      if (waiting) {
        pending ||= Date.now()
        pendingTurn = turn
      }
    },
    popup,
    count(field: 'requests' | 'timeouts' | 'stalls') {
      if (current) current[field]++
    },
    finish(dimensions: Dimensions, outcome: Outcome) {
      if (!current) return
      flush()
      popup(false)
      cachedGroups = undefined
      settled = Date.now()
      history.push({
        ...current,
        ...dimensions,
        duration: settled - current.start,
        outcome,
      })
      current = undefined
      selecting = 0
      history = history.slice(-historyLimit)
      try {
        localStorage.setItem(key, JSON.stringify(history))
      } catch {
        return
      }
    },
    score(general: number) {
      const rows = history.filter(
        (row) =>
          general && row.general === general && row.outcome !== 'unknown',
      )
      if (rows.length < 3) return 0
      return (
        20 *
        ((rows.filter((row) => row.outcome === 'win').length + 3) /
          (rows.length + 6) -
          0.5)
      )
    },
    summary: () => summary(history),
    groups() {
      if (cachedGroups) return cachedGroups
      const buckets = new Map<string, Match[]>()
      for (const row of history) {
        const label = [
          row.mode,
          row.players || '?',
          row.difficulty,
          row.role,
          row.general || '?',
        ].join(' / ')
        if (!buckets.has(label)) buckets.set(label, [])
        buckets.get(label)!.push(row)
      }
      return (cachedGroups = Array.from(
        buckets,
        ([label, rows]) => label + '：' + summary(rows),
      ))
    },
  }
}
