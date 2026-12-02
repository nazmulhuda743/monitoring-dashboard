import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  cacheLife: {
    // Integration data (src/server/brief.ts): served from cache, refreshed in
    // the background every ~2 min, never older than 1 hour.
    // `stale` (client router cache only) must stay >= 300s: under 5 minutes
    // Next excludes the entry from the route's App Shell, and dev's instant
    // validation then reports the page's top-level `await getBriefData()` as
    // "URL data ... outside <Suspense>" (see cacheLife docs, "Prerendering
    // behavior"). Server freshness is governed by `revalidate`, not `stale`.
    brief: { stale: 300, revalidate: 120, expire: 3600 },
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
