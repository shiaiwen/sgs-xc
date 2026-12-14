import type { AchievementStat } from '../../features/auto-bot/auto-bot-win-task.ts';

function escapeText(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const medal = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" rx="10" fill="#392b18"/><path fill="#efcd88" d="M9 6h8l5 12h-8zm14 0h8l-5 12h-8z"/><circle cx="20" cy="24" r="10" fill="#efcd88"/><path fill="#69461c" d="m20 17 2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/></svg>';
const favicon = '<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,' + encodeURIComponent(medal) + '">';

export function achievementStatusPage(error = ''): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>百胜战功统计</title>${favicon}
    <meta name="viewport" content="width=device-width, initial-scale=1"><style>
    body{margin:0;display:grid;min-height:100vh;place-items:center;background:radial-gradient(ellipse at center,#282217,#151411 58%);color:#cfc3ad;font:14px/1.6 system-ui,'Microsoft YaHei',sans-serif}
    main{text-align:center;padding:24px}h1{color:#ffe6ae;font-size:20px}
    .seal{display:grid;place-items:center;position:relative;width:88px;height:88px;margin:0 auto 22px}.seal svg{width:54px;height:54px}
    .loading:before{content:'';position:absolute;inset:0;border-radius:50%;border:2px solid #514328;border-top-color:#f0cb83;animation:spin 1s linear infinite}
    @keyframes spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.loading:before{animation:none}}
    </style></head><body><main role="status"><div class="seal ${error ? '' : 'loading'}">${medal}</div>
    <h1>${error ? '战功读取失败' : '正在读取百胜战功'}</h1>
    <p>${error ? escapeText(error) : '正在汇总武将进度和技能战功…'}</p>
    ${error ? '<small>返回游戏，再次点击战功统计重试。</small>' : ''}</main></body></html>`;
}

export function achievementPage(rows: AchievementStat[]): string {
  const completed = rows.filter(row => row.completed).length;
  const body = rows.map(row => {
    const date = row.finishedAt ? new Date(row.finishedAt * 1000).toLocaleDateString('zh-CN') : '—';
    const skills = row.skills.length ? row.skills : [null];
    return `<tbody data-state="${row.completed ? '已完成' : '未完成'}">${skills.map((skill, index) => {
      const state = skill ? (skill.completed ? '已完成' : '未完成') : '—';
      const span = `rowspan="${skills.length}"`;
      return `<tr data-skill="${state}">${index === 0 ? `
        <th ${span} scope="rowgroup">${escapeText(row.name)}</th>
        <td ${span} class="number ${row.completed ? 'done' : ''}">${row.completed ? row.required : row.current}/${row.required}</td>
        <td ${span} class="number">${date}</td>` : ''}
        <td>${skill ? escapeText(skill.description.trim() || '暂无技能战功说明') : '—'}</td><td class="number ${skill?.completed ? 'done' : 'muted'}">${state}</td></tr>`;
    }).join('')}</tbody>`;
  }).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>百胜战功统计</title>${favicon}
    <style>
    *{box-sizing:border-box}body{margin:0;background:#171613;color:#e1d7c3;font:14px/1.6 system-ui,'Microsoft YaHei',sans-serif;font-variant-numeric:tabular-nums;color-scheme:dark}
    main{max-width:1440px;margin:auto;padding:clamp(14px,3vw,42px)}h1{font-size:24px;margin:0 0 6px;color:#ffe6ae}
    section,header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px}section{margin:20px 0 12px}
    input,select{background:#24211c;border:1px solid #68563c;padding:8px 12px;border-radius:6px;color:inherit;font:inherit}input{width:min(280px,100%)}
    output{margin-left:auto}.muted,output,small{color:#bdaf98}.done{color:#93d7ae}strong{color:#efd08d}
    .sheet{overflow:auto;max-height:calc(100vh - 220px);min-height:140px;border:1px solid #493e2d;border-radius:8px}
    table{border-collapse:separate;border-spacing:0;width:100%;min-width:680px;text-align:left}th,td{padding:13px 16px;border-bottom:1px solid #383126}
    th{white-space:nowrap;color:#f0d499}thead th{position:sticky;top:0;background:#342c20;z-index:1}.number{white-space:nowrap;text-align:center}
    tbody tr:hover{background:#27231d}#empty{text-align:center;padding:28px}
    h1{display:flex;gap:12px;align-items:center}h1 svg{width:38px;height:38px}
    label{display:flex;align-items:center;gap:9px;color:#cabb9f;font-size:13px}
    input,select{box-sizing:border-box;height:38px;border-radius:8px;padding:0 12px;transition:border-color .15s;color:#f1e6cf;border-color:#574b36}
    input{width:min(300px,100%)}input::placeholder{color:#ac9f89}
    select{appearance:none;width:108px;cursor:pointer;padding-right:30px;background:#24211c url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 8'%3E%3Cpath d='m1 1 5 5 5-5' fill='none' stroke='%23daba7c' stroke-width='1.6'/%3E%3C/svg%3E") no-repeat right 13px center/11px}
    input:hover,select:hover{border-color:#aa8a53}input:focus,select:focus{outline:0;border-color:#e3ba73;box-shadow:0 0 0 3px #c9944226}
    @supports (appearance:base-select){
      select,select::picker(select){appearance:base-select}select{align-items:center;background-image:none;padding-right:12px}
      select::picker-icon{color:#e3ba73}select:open::picker-icon{transform:rotate(180deg)}
      select::picker(select){margin-top:5px;background:#25221c;color:#eae1ce;border:1px solid #625138;border-radius:9px;padding:4px;box-shadow:0 12px 28px #0007}
      option{padding:8px;border-radius:5px;cursor:pointer;gap:6px}option:hover,option:focus{background:#413624}option:checked{background:#49391f;color:#ffe1a4}
    }
    .sheet{scrollbar-color:#635744 #201d19;scrollbar-width:thin}section{justify-content:flex-start;gap:14px}
    @media(max-width:760px){input{width:100%}select{width:94px}.sheet{max-height:62vh}th,td{padding:10px}}
    </style></head><body><main><header><h1>${medal}百胜战功统计</h1><small>更新于 ${new Date().toLocaleString('zh-CN')}</small></header>
    已拥有武将 ${rows.length}　<strong>百胜已完成 ${completed}</strong>　剩余 ${rows.length - completed}
    <section><input type="search" placeholder="搜索武将或技能战功" aria-label="搜索武将或技能战功">
      <label>百胜 <select id="wins"><option value="">全部</option><option>未完成</option><option>已完成</option></select></label>
      <label>技能战功 <select id="skill"><option value="">全部</option><option>未完成</option><option>已完成</option></select></label>
      <output>共 ${rows.length} 名武将</output></section>
    <div class="sheet"><table><thead><tr><th>武将</th><th class="number">百胜进度</th><th class="number">百胜完成日期</th><th>技能战功</th><th class="number">技能状态</th></tr></thead>${body}</table><div id="empty" hidden>没有匹配的武将</div></div>
    <small>在游戏中再次点击战功统计即可更新数据。</small></main>
    <script>(() => {
    const search = document.querySelector('input'), state = document.querySelector('#wins'), skill = document.querySelector('#skill');
    const rows = Array.from(document.querySelectorAll('tbody'));
    function filterRows(){
      const keyword = search.value.trim().toLowerCase();
      let count = 0;
      for(const row of rows){
        row.hidden = Boolean(state.value && row.dataset.state !== state.value)
          || Boolean(skill.value && !Array.from(row.rows).some(item => item.dataset.skill === skill.value))
          || !(row.dataset.state + ' ' + row.textContent).toLowerCase().includes(keyword);
        if(!row.hidden) count++;
      }
      document.querySelector('output').textContent = '共 ' + count + ' 名武将';
      document.querySelector('#empty').hidden = count > 0;
      document.querySelector('.sheet').scrollTop = 0;
    }
    search.addEventListener('input',filterRows);
    state.addEventListener('change',filterRows);
    skill.addEventListener('change',filterRows);
    })();</script></body></html>`;
}

export function openNativeReport(html: string): Promise<boolean> {
  const requestId = crypto.getRandomValues(new Uint32Array(4)).join('-');
  const url = 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
  return new Promise(resolve => {
    function finish(success: boolean) {
      window.clearTimeout(timer);
      window.removeEventListener('message', receive);
      resolve(success);
    }
    function receive(event: MessageEvent) {
      if (event.source === window && event.data?.type === 'xiaochao-open-report-window-result' && event.data.requestId === requestId) {
        finish(event.data.success === true);
      }
    }
    const timer = window.setTimeout(() => finish(false), 10000);
    window.addEventListener('message', receive);
    window.postMessage({ type: 'xiaochao-open-report-window', requestId, url }, window.origin === 'null' ? '*' : window.origin);
  });
}
