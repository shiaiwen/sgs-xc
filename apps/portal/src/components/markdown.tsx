import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'

export function Markdown({ source }: { source: string }) {
  return (
    <div className="prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url, key) =>
          key === 'src' && url.startsWith('../../public/faq/')
            ? url.slice('../../public'.length)
            : defaultUrlTransform(url)
        }
      >
        {source}
      </ReactMarkdown>
    </div>
  )
}
