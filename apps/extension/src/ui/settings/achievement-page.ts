import type { AchievementStat } from '../../features/auto-bot/auto-bot-win-task.ts'
import {
  MEDAL_SVG,
  renderReportDocument,
} from './achievement-report/report-assets.ts'
import {
  REPORT_PAGE_STYLES,
  STATUS_PAGE_STYLES,
} from './achievement-report/report-styles.ts'
import {
  escapeHtml,
  renderReportTable,
  renderSummary,
  REPORT_FILTER_SCRIPT,
} from './achievement-report/report-table.ts'

export { openNativeReport } from './achievement-report/open-native-report.ts'

export function achievementStatusPage(error = ''): string {
  const hasError = Boolean(error)
  const title = hasError ? '战功读取失败' : '正在读取百胜战功'
  const detail = hasError ? escapeHtml(error) : '正在汇总武将进度和技能战功…'
  const retryTip = hasError ? '<small>返回游戏，再次点击战功统计重试。</small>' : ''

  return renderReportDocument({
    styles: STATUS_PAGE_STYLES,
    body: `<main role="status">
      <div class="seal ${hasError ? '' : 'loading'}">${MEDAL_SVG}</div>
      <h1>${title}</h1>
      <p>${detail}</p>
      ${retryTip}
    </main>`,
  })
}

export function achievementPage(rows: AchievementStat[]): string {
  return renderReportDocument({
    styles: REPORT_PAGE_STYLES,
    body: `<main>
      <header>
        <h1>${MEDAL_SVG}百胜战功统计</h1>
        <small>更新于 ${new Date().toLocaleString('zh-CN')}</small>
      </header>
      ${renderSummary(rows)}
      <section class="toolbar" aria-label="筛选战功">
        <input
          class="report-search"
          type="search"
          placeholder="搜索武将或技能战功"
          aria-label="搜索武将或技能战功"
        />
        <label>
          百胜
          <select id="wins">
            <option value="">全部</option>
            <option>未完成</option>
            <option>已完成</option>
          </select>
        </label>
        <label>
          技能战功
          <select id="skill">
            <option value="">全部</option>
            <option>未完成</option>
            <option>已完成</option>
          </select>
        </label>
        <output class="report-count">共 ${rows.length} 名武将</output>
      </section>
      ${renderReportTable(rows)}
      <small class="report-footer">在游戏中再次点击战功统计即可更新数据。</small>
    </main>`,
    script: REPORT_FILTER_SCRIPT,
  })
}
