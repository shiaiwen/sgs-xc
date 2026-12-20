import { notFound } from 'next/navigation'
import { Markdown } from '@/components/markdown'
import { StaticLink } from '@/components/static-link'
import { getFaqDocuments } from '@/lib/faq'

export function FaqView({ slug }: { slug?: string }) {
  const documents = getFaqDocuments().sort(
    (left, right) =>
      Number(right.slug === 'install-guide') -
      Number(left.slug === 'install-guide'),
  )
  const current = slug
    ? documents.find((doc) => doc.slug === slug)
    : documents[0]
  if (!current) notFound()

  return (
    <main className="flex h-full flex-col md:flex-row">
      <aside className="flex max-h-64 w-full shrink-0 flex-col overflow-hidden bg-[#f5f6f7] md:max-h-none md:w-[320px]">
        <h2 className="px-6 pb-3 pt-6 text-[20px] font-semibold text-[#1a1a1a]">
          常见问题
        </h2>
        <nav
          className="min-h-0 overflow-y-auto px-3 pb-6"
          aria-label="文档列表"
        >
          {documents.map((doc) => (
            <a
              key={doc.slug}
              href={`/faq/${doc.slug}`}
              aria-current={doc.slug === current.slug ? 'page' : undefined}
              className="mb-1 block rounded-md px-3 py-2 text-[14px] leading-6 text-[#333] hover:bg-[#ececec] aria-[current=page]:bg-[#e4e4e4]"
            >
              {doc.title}
            </a>
          ))}
        </nav>
      </aside>
      <section className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-white">
        <article
          className={`mx-auto w-full max-w-3xl px-6 py-10 sm:px-16 sm:py-12 ${current.slug === 'install-guide' ? '[&_.prose_img]:w-full! [&_.prose_img]:p-0!' : ''}`}
        >
          <h1 className="mb-8 text-[32px] font-bold leading-tight text-[#1a1a1a] sm:text-[36px]">
            {current.title}
          </h1>
          {current.slug !== 'install-guide' && (
            <StaticLink
              className="mb-5 inline-block text-[#2463a6] underline"
              href="/faq/install-guide"
            >
              微端与浏览器安装教程
            </StaticLink>
          )}
          <Markdown source={current.content} />
        </article>
      </section>
    </main>
  )
}
