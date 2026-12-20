import type { AchievementStat } from '../../../features/auto-bot/auto-bot-win-task.ts'

type SkillStat = AchievementStat['skills'][number]

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

export function renderSummary(rows: readonly AchievementStat[]): string {
  const completed = rows.filter((row) => row.completed).length
  return `<p class="summary">
    <span>已拥有武将 ${rows.length}</span>
    <strong>百胜已完成 ${completed}</strong>
    <span>剩余 ${rows.length - completed}</span>
  </p>`
}

function formatFinishedDate(finishedAt: number): string {
  if (!finishedAt) return '—'
  return new Date(finishedAt * 1000).toLocaleDateString('zh-CN')
}

function formatWinProgress(row: AchievementStat): string {
  return row.completed ? `${row.required}` : `${row.current}/${row.required}`
}

function renderSkillCells(skill: SkillStat | null): string {
  const state = skill ? (skill.completed ? '已完成' : '未完成') : '—'
  const description = skill
    ? escapeHtml(skill.description.trim() || '暂无技能战功说明')
    : '—'
  const stateClass = skill?.completed ? 'done' : 'muted'
  return `<td>${description}</td><td class="number ${stateClass}">${state}</td>`
}

function renderGeneralBody(row: AchievementStat): string {
  const state = row.completed ? '已完成' : '未完成'
  const skills: Array<SkillStat | null> = row.skills.length
    ? row.skills
    : [null]
  const rowspan = `rowspan="${skills.length}"`
  const progressClass = row.completed ? 'number done' : 'number'
  const finishedDate = formatFinishedDate(row.finishedAt)
  const rows = skills.map((skill, index) => {
    const generalCells =
      index === 0
        ? `<th ${rowspan} scope="rowgroup">${escapeHtml(row.name)}</th>
        <td ${rowspan} class="${progressClass}">${formatWinProgress(row)}</td>
        <td ${rowspan} class="number">${finishedDate}</td>`
        : ''
    return `<tr data-skill="${skill ? (skill.completed ? '已完成' : '未完成') : '—'}">
      ${generalCells}${renderSkillCells(skill)}
    </tr>`
  })
  return `<tbody data-state="${state}">${rows.join('')}</tbody>`
}

export function renderReportTable(rows: readonly AchievementStat[]): string {
  const bodies = rows.map(renderGeneralBody).join('')
  return `<div class="sheet">
    <table>
      <thead>
        <tr>
          <th>武将</th>
          <th class="number">百胜进度</th>
          <th class="number">百胜完成日期</th>
          <th>技能战功</th>
          <th class="number">技能状态</th>
        </tr>
      </thead>
      ${bodies}
    </table>
    <div id="empty" hidden>没有匹配的武将</div>
  </div>`
}

/** 在报表窗口内独立运行，序列化后不能引用模块内的变量或 TS 辅助函数。 */
function runReportFilter(): void {
  const search = document.querySelector<HTMLInputElement>('.report-search')
  const stateFilter = document.querySelector<HTMLSelectElement>('#wins')
  const skillFilter = document.querySelector<HTMLSelectElement>('#skill')
  const output = document.querySelector<HTMLOutputElement>('.report-count')
  const empty = document.querySelector<HTMLElement>('#empty')
  const sheet = document.querySelector<HTMLElement>('.sheet')
  const groups = Array.from(document.querySelectorAll<HTMLElement>('tbody'))
  if (!search || !stateFilter || !skillFilter || !output || !empty || !sheet) {
    return
  }

  function matchesKeyword(group: HTMLElement, keyword: string): boolean {
    if (!keyword) return true
    const text = `${group.dataset.state ?? ''} ${group.textContent ?? ''}`
    return text.toLowerCase().includes(keyword)
  }

  function matchesSkill(group: HTMLElement, skillState: string): boolean {
    if (!skillState) return true
    return Array.from(group.rows).some(
      (row) => (row as HTMLElement).dataset.skill === skillState,
    )
  }

  function filterRows(): void {
    const keyword = search.value.trim().toLowerCase()
    let visibleCount = 0
    for (const group of groups) {
      const stateMismatch =
        Boolean(stateFilter.value) && group.dataset.state !== stateFilter.value
      group.hidden =
        stateMismatch ||
        !matchesSkill(group, skillFilter.value) ||
        !matchesKeyword(group, keyword)
      if (!group.hidden) visibleCount++
    }
    output.textContent = `共 ${visibleCount} 名武将`
    empty.hidden = visibleCount > 0
    sheet.scrollTop = 0
  }

  search.addEventListener('input', filterRows)
  stateFilter.addEventListener('change', filterRows)
  skillFilter.addEventListener('change', filterRows)
}

export const REPORT_FILTER_SCRIPT = `(${runReportFilter.toString()})()`
