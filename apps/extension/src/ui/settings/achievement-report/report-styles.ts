export const STATUS_PAGE_STYLES = `
  body {
    margin: 0;
    display: grid;
    min-height: 100vh;
    place-items: center;
    background: radial-gradient(ellipse at center, #282217, #151411 58%);
    color: #cfc3ad;
    font: 14px/1.6 system-ui, 'Microsoft YaHei', sans-serif;
  }
  main { text-align: center; padding: 24px; }
  h1 { color: #ffe6ae; font-size: 20px; }
  small { color: #bdaf98; }
  .seal {
    position: relative;
    display: grid;
    place-items: center;
    width: 88px;
    height: 88px;
    margin: 0 auto 22px;
  }
  .seal svg { width: 54px; height: 54px; }
  .loading::before {
    content: '';
    position: absolute;
    inset: 0;
    border: 2px solid #514328;
    border-top-color: #f0cb83;
    border-radius: 50%;
    animation: spin 1s linear infinite;
  }
  @keyframes spin {
    to { transform: rotate(360deg); }
  }
  @media (prefers-reduced-motion: reduce) {
    .loading::before { animation: none; }
  }
`

const SELECT_ARROW_URL =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 8'%3E%3Cpath d='m1 1 5 5 5-5' fill='none' stroke='%23daba7c' stroke-width='1.6'/%3E%3C/svg%3E\")"

export const REPORT_PAGE_STYLES = `
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: #171613;
    color: #e1d7c3;
    font: 14px/1.6 system-ui, 'Microsoft YaHei', sans-serif;
    font-variant-numeric: tabular-nums;
    color-scheme: dark;
  }
  main {
    max-width: 1440px;
    margin: auto;
    padding: clamp(14px, 3vw, 42px);
  }
  header, .toolbar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
  }
  header {
    justify-content: space-between;
    gap: 10px;
  }
  h1 {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 0 0 6px;
    color: #ffe6ae;
    font-size: 24px;
  }
  h1 svg { width: 38px; height: 38px; }
  .summary {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 18px;
    margin: 0;
  }
  strong { color: #efd08d; }
  .muted, .report-count, small { color: #bdaf98; }
  .done { color: #93d7ae; }
  .toolbar {
    justify-content: flex-start;
    gap: 14px;
    margin: 20px 0 12px;
  }
  .toolbar label {
    display: flex;
    align-items: center;
    gap: 9px;
    color: #cabb9f;
    font-size: 13px;
  }
  .report-count { margin-left: auto; }
  input, select {
    height: 38px;
    padding: 0 12px;
    border: 1px solid #574b36;
    border-radius: 8px;
    background: #24211c;
    color: #f1e6cf;
    font: inherit;
    transition: border-color 0.15s;
  }
  input { width: min(300px, 100%); }
  input::placeholder { color: #ac9f89; }
  select {
    width: 108px;
    padding-right: 30px;
    cursor: pointer;
    appearance: none;
    background: #24211c ${SELECT_ARROW_URL} no-repeat right 13px center / 11px;
  }
  input:hover, select:hover { border-color: #aa8a53; }
  input:focus, select:focus {
    outline: 0;
    border-color: #e3ba73;
    box-shadow: 0 0 0 3px #c9944226;
  }
  @supports (appearance: base-select) {
    select, select::picker(select) { appearance: base-select; }
    select {
      align-items: center;
      padding-right: 12px;
      background-image: none;
    }
    select::picker-icon { color: #e3ba73; }
    select:open::picker-icon { transform: rotate(180deg); }
    select::picker(select) {
      margin-top: 5px;
      padding: 4px;
      border: 1px solid #625138;
      border-radius: 9px;
      background: #25221c;
      color: #eae1ce;
      box-shadow: 0 12px 28px #0007;
    }
    option { gap: 6px; padding: 8px; border-radius: 5px; cursor: pointer; }
    option:hover, option:focus { background: #413624; }
    option:checked { background: #49391f; color: #ffe1a4; }
  }
  .sheet {
    overflow: auto;
    max-height: calc(100vh - 220px);
    min-height: 140px;
    border: 1px solid #493e2d;
    border-radius: 8px;
    scrollbar-color: #635744 #201d19;
    scrollbar-width: thin;
  }
  table {
    width: 100%;
    min-width: 680px;
    border-collapse: separate;
    border-spacing: 0;
    text-align: left;
  }
  th, td {
    padding: 13px 16px;
    border-bottom: 1px solid #383126;
  }
  th { color: #f0d499; white-space: nowrap; }
  thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: #342c20;
  }
  .number { text-align: center; white-space: nowrap; }
  tbody tr:hover { background: #27231d; }
  #empty { padding: 28px; text-align: center; }
  .report-footer { display: block; margin-top: 10px; }
  @media (max-width: 760px) {
    input { width: 100%; }
    select { width: 94px; }
    .sheet { max-height: 62vh; }
    th, td { padding: 10px; }
  }
`
