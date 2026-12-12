const path = require('node:path')

const bundleAnalyzer = require('@next/bundle-analyzer')({
  enabled: process.env.ANALYZE === 'true',
})

// On the small origin host, run lint and type checks before packaging so the
// production bundler can stay within a bounded memory cgroup.
const constrainedBuild = process.env.INFIDAO_CONSTRAINED_BUILD === '1'

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep validation builds separate from a preview that is already running.
  distDir: process.env.INFIDAO_BUILD_DIR || '.next',
  turbopack: {
    resolveAlias: {
      './glyph-outline': './src/lib/flow-browser/glyph-outline.js',
      './vendor/opentype': './src/lib/flow-browser/outline-parser.js',
    },
  },
  experimental: {
    ...(constrainedBuild ? { cpus: 1 } : {}),
    // Enable optimized package imports
    optimizePackageImports: [
      'lucide-react',
      'clsx',
      'tailwind-merge',
      'date-fns',
      'framer-motion',
      'recharts',
    ],
    optimizeCss: true,
    optimizeServerReact: true,
    scrollRestoration: true,
    largePageDataBytes: 128 * 1000, // 128KB
  },
  ...(constrainedBuild
    ? { eslint: { ignoreDuringBuilds: true }, typescript: { ignoreBuildErrors: true } }
    : {}),

  // Images configuration
  images: {
    domains: [
      'localhost',
      // Add your image domains here
    ],
    formats: ['image/webp', 'image/avif'],
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048, 3840],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
  },

  // Webpack configuration for custom optimizations
  webpack: (config, { isServer }) => {
    config.resolve.alias['./glyph-outline$'] = path.resolve(__dirname, 'src/lib/flow-browser/glyph-outline.js')
    config.resolve.alias['./vendor/opentype$'] = path.resolve(__dirname, 'src/lib/flow-browser/outline-parser.js')
    // Resolve extensions
    config.resolve.extensions = [
      '.tsx',
      '.ts',
      '.jsx',
      '.js',
      '.json',
      '.wasm',
    ]

    // Add custom webpack rules for large models
    config.module.rules.push({
      test: /\.onnx$/,
      type: 'asset/resource',
    })

    // Let Next split by route. One global commons chunk also shipped the
    // motion lab and unrelated vendor dependencies to the reading page.
    // Ignore worker files for client-side bundle
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        net: false,
        tls: false,
        crypto: false,
        stream: false,
        url: false,
        zlib: false,
        http: false,
        https: false,
        assert: false,
        os: false,
        path: false,
      }
    }

    return config
  },

  // Environment variables
  env: {
    CUSTOM_KEY: process.env.CUSTOM_KEY,
  },

  // Redirects
  async redirects() {
    return [
      {
        source: '/home',
        destination: '/',
        permanent: true,
      },
    ]
  },

  // Preserve the branded public entry in the address bar.
  async rewrites() {
    return [
      { source: '/InfiDao', destination: '/infidao' },
      { source: '/InfiDao/:path*', destination: '/infidao/:path*' },
    ]
  },

  // Headers for security and performance
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'origin-when-cross-origin',
          },
          {
            key: 'X-XSS-Protection',
            value: '1; mode=block',
          },
        ],
      },
      {
        source: '/models/(.*)',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=31536000, immutable',
          },
        ],
      },
      {
        source: '/_next/static/(.*)',
        headers: [
          {
            key: 'Cache-Control',
            value: process.env.NODE_ENV === 'production'
              ? 'public, max-age=31536000, immutable'
              : 'no-store',
          },
        ],
      },
    ]
  },

  // React strict mode
  reactStrictMode: true,

  // Output configuration
  output: 'standalone',
  outputFileTracingRoot: __dirname,
  outputFileTracingIncludes: {
    '/api/handwriting/**': ['./scripts/handwriting/**/*.py', './scripts/handwriting/vendor/inko/LICENSE', './scripts/handwriting/vendor/inko/UPSTREAM.json'],
  },

  // Power headers
  poweredByHeader: false,

  // Compression
  compress: true,

  // Generate ETags
  generateEtags: true,

  // Enable trailing slash
  trailingSlash: false,

  // Configure page extensions
  pageExtensions: ['ts', 'tsx', 'js', 'jsx', 'md', 'mdx'],

}

module.exports = bundleAnalyzer(nextConfig)
