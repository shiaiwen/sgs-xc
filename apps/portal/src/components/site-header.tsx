import { StaticLink } from '@/components/static-link'
import { AuthorTipTrigger } from '@/components/author-tip-entry'
import { site } from '@/lib/site'

const links: { href: string; label: string; external?: boolean }[] = [
  { href: '/', label: '首页' },
  { href: '/faq', label: '常见问题' },
  { href: 'https://log.95chong.cn', label: '更新日志', external: true },
]

// 站内入口用普通链接。客户端跳转在静态站点上会先预取到整页，第一次点击没有反应。
function NavLinks({ className }: { className: string }) {
  return links.map((link) =>
    link.external ? (
      <a
        key={link.href}
        href={link.href}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
      >
        {link.label}
      </a>
    ) : (
      <StaticLink key={link.href} href={link.href} className={className}>
        {link.label}
      </StaticLink>
    ),
  )
}

export function SiteHeader() {
  return (
    <header className="site-header z-20 flex shrink-0 items-center">
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-6 sm:px-8">
        <StaticLink href="/" className="site-header__brand">
          {site.name}
        </StaticLink>
        <nav className="site-header__nav hidden sm:flex" aria-label="主导航">
          <div className="site-header__nav-links">
            <NavLinks className="site-header__link" />
          </div>
          <AuthorTipTrigger triggerClassName="site-header__tip" />
        </nav>
        <details className="relative sm:hidden">
          <summary className="site-header__link cursor-pointer list-none">
            菜单
          </summary>
          <nav
            className="site-header__menu absolute right-0 mt-3 flex w-40 flex-col p-2"
            aria-label="移动导航"
          >
            <NavLinks className="site-header__link" />
            <AuthorTipTrigger triggerClassName="site-header__tip site-header__tip--menu" />
          </nav>
        </details>
      </div>
    </header>
  )
}
