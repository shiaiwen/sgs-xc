export const MEDAL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40">
  <rect width="40" height="40" rx="10" fill="#392b18" />
  <path fill="#efcd88" d="M9 6h8l5 12h-8zm14 0h8l-5 12h-8z" />
  <circle cx="20" cy="24" r="10" fill="#efcd88" />
  <path fill="#69461c" d="m20 17 2 5 5 2-5 2-2 5-2-5-5-2 5-2z" />
</svg>`

export const REPORT_FAVICON_LINK = `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(MEDAL_SVG)}" />`

export function renderReportDocument(options: {
  styles: string
  body: string
  script?: string
}): string {
  const script = options.script ? `<script>${options.script}</script>` : ''
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>百胜战功统计</title>
    ${REPORT_FAVICON_LINK}
    <style>${options.styles}</style>
  </head>
  <body>${options.body}${script}</body>
</html>`
}
