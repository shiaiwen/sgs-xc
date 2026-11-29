import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  basePath: "/admin",
  async rewrites() {
    if (process.env.NODE_ENV !== "development") return [];
    return [
      {
        source: "/api/:path*",
        destination: "http://127.0.0.1:8787/api/:path*",
        basePath: false,
      },
      {
        source: "/admin/feedback/:path*",
        destination: "http://127.0.0.1:8787/admin/feedback/:path*",
        basePath: false,
      },
      {
        source: "/admin/feedback-attachments/:path*",
        destination: "http://127.0.0.1:8787/admin/feedback-attachments/:path*",
        basePath: false,
      },
    ];
  },
};

export default nextConfig;
