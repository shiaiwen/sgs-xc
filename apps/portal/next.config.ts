import type { NextConfig } from 'next'

const isDev = process.env.NODE_ENV === 'development'

const nextConfig: NextConfig = {
  ...(!isDev ? { output: 'export' as const } : {}),
  images: {
    unoptimized: true,
  },
  ...(isDev
    ? {
        async rewrites() {
          return [
            {
              source: '/api/:path*',
              destination: 'http://127.0.0.1:8787/api/:path*',
            },
          ]
        },
      }
    : {}),
}

export default nextConfig
