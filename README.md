# InfiDao 六经注我

## 当前版本与范围

[六经注我](https://aitoshuu.art/InfiDao) 的网页主线是输入一念、阅读经典回应、顺着经文或注语选词继续读。网页使用流式 `POST /api/flow`。本轮按 30 人内测准备，冻结新功能，只处理阅读质量、可靠性、费用和验收。真人首读、iPhone Safari 和微信实测仍需单独记录。

- [现网发布与回滚](docs/deployment/web-flow.md) · [当前代码及字体版本](docs/deployment/2026-12-13-flow-d7e361f-release.md)
- [12 月冷点词实测、预算和待验项](docs/qa/2026-12-14-beta-cold.md)
- 本地运行下方 Quick Start 后，打开 [网页阅读器](http://localhost:3000/infidao)。真实生成需要服务端模型和会话配置。请勿把生产配置复制进仓库。

## 公网部署规则

1. 正式入口为 `https://aitoshuu.art/InfiDao`。2026-12-14 实测 `aitoshuu.me/InfiDao`、`tongye.me/InfiDao` 以 308 跳到主站。不要推断深层页面或 API 也会跳转。旧域浏览器存储不随跳转迁移。
2. 腾讯上海源站运行 `/opt/infidao-current/app`，由 infidao-web、infidao-redis、infidao-handwriting 托管。应用监听回环 3109，Redis 监听回环 6389。保留会话密钥、Redis 命名空间和已用额度、手写任务与受信代理配置。流式请求禁用代理缓存和缓冲。
3. 每 UTC 日模型调用上限为全站 2,000、会话 70、IP 140。只在获得额外授权后调整。密钥、私有环境、数据库、日志和临时传输包不得进入 Git 或公开目录。
4. 从已核对提交打包，核对清单、文件摘要、候选服务和 CDN 后再原子切换本项目，保留回滚版本。复验入口、跳转、资源、接续和邻站。保留其他项目与共享网关设置，修改 Nginx 时先备份并执行配置检查。

## Search and annotation reference

The earlier Reboot MVP search path remains a separate Next.js 15 quality/release convergence target. Its search, annotation and exploration tests do not certify the live reading flow. The sections below document the local search workflow, including `POST /api/search`, `POST /api/annotate` and `GET /api/health`.

## Architecture

- Runtime search is JSON-first: local JSONL passages, committed embeddings, and
  in-memory hybrid retrieval. It does not contact Daizhige at request time.
- The optional search-graph sidecar is fail-open and does not change public
  search-ranking weights.
- Annotation returns one JSON response. When no provider credentials are
  configured, the user still receives deterministic fallback copy.
- Exploration is a stack: following a link adds a level; selecting a new root
  result resets the stack.

## Quick Start

Prerequisite: Node.js 20 (CI uses Node 20). Optional annotation-provider
credentials may be placed in `.env.local`; without them the deterministic
fallback remains available.

```bash
npm ci
npm run generate:release-artifacts
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) and try `如何面对困境`.

Install Chromium once before the first local browser run, then execute the E2E
suite. Playwright starts a development server on `127.0.0.1:3100` automatically.

```bash
npx playwright install chromium
npm run test:e2e
```

## Verification

Run the release gates in this order:

```bash
npm run generate:release-artifacts
git diff --exit-code -- data/embeddings.json data/search-graph.json
npm run type-check
npm run lint
npm test -- --runInBand --no-cache
npm test -- --runInBand --no-cache
npm run test:stability
npm run test:stability
npm run test:search-quality
npm run test:e2e
npm run build
```

The quality gate checks the visible golden regression suite and verifies that
the embeddings and graph artifacts reproduce exactly. The known tuned-paraphrase
fixtures are regression evidence, not unseen generalization; the independent
one-shot holdout protocol is in `docs/qa/search-quality-methodology.md`.

After `npm run build`, run the standalone production smoke:

```bash
mkdir -p .next/standalone/data
cp -R data/. .next/standalone/data/
rm -rf .next/standalone/.next/static
mkdir -p .next/standalone/data
cp -R data/. .next/standalone/data/
mkdir -p .next/standalone/.next/static
cp -R .next/static/. .next/standalone/.next/static/
if [ -d public ]; then mkdir -p .next/standalone/public && cp -R public/. .next/standalone/public/; fi
PORT=3001 HOSTNAME=127.0.0.1 node .next/standalone/server.js
SMOKE_BASE_URL=http://127.0.0.1:3001 npm run smoke:release
E2E_BASE_URL=http://127.0.0.1:3001 npm run test:e2e
```

Local E2E runs use the development server by default. The `E2E_BASE_URL` form
above is the explicit manual check for a production standalone server; browser
E2E is intentionally not part of the GitHub Actions workflow.

For canonical annotation telemetry validation, use a fresh development or test
server with credentials; the telemetry route is intentionally unavailable in
production standalone mode. See `docs/qa/reboot-mvp-release-readiness.md` for
the full matrix and the accepted no-credential fallback exception.

## Local Corpus and Artifacts

`guji-core-v1` covers 14 works. The rysxguji acquisition batch contains 11,809
passages with matching provenance records; the combined runtime corpus contains
11,829 passages and embeddings. The optional graph artifact currently has
12,825 nodes and 24,084 edges.

Daizhige is an acquisition-time source only. To rebuild local artifacts after a
corpus change:

```bash
node scripts/rysxguji/build-corpus.mjs
npm run generate:release-artifacts
git diff --exit-code -- data/embeddings.json data/search-graph.json
```

See `data/rysxguji/README.md` and
`docs/rysxguji-local-corpus/IMPLEMENTATION_PLAN.md` for provenance and corpus
constraints.

## Active Commands

| Command                              | Purpose                                                     |
| ------------------------------------ | ----------------------------------------------------------- |
| `npm run dev`                        | Start the local development server.                         |
| `npm run build` / `npm run start`    | Build or run the Next.js production app.                    |
| `npm run generate:release-artifacts` | Regenerate embeddings and the graph sidecar.                |
| `npm run type-check`                 | Type-check app, tests, and active TypeScript scripts.       |
| `npm run lint`                       | Lint `src`, `tests`, and active scripts with zero warnings. |
| `npm test -- --runInBand --no-cache` | Run the full unit and integration suite deterministically.  |
| `npm run test:e2e`                   | Run the desktop and mobile Chromium Reboot MVP path.        |
| `npm run test:stability`             | Run the cold-start-sensitive suites.                        |
| `npm run test:search-quality`        | Check search quality and artifact reproducibility.          |
| `npm run smoke:release`              | Exercise a deployed or standalone production path.          |
| `npm run smoke:telemetry`            | Validate dev/test annotation telemetry.                     |

## Project Layout

```text
src/app/             Next.js pages, reader and API routes
src/lib/flow/        reading, word selection and continuation
src/lib/search/      local embedding, lexical, fusion, evidence, graph support
src/lib/annotation/  one-shot annotation runtime and deterministic fallback
tests/               unit, integration, UI, and release-contract checks
scripts/             artifact generation, quality gates, and smoke scripts
data/                committed local corpus, embeddings, and graph artifacts
docs/qa/             release evidence and acceptance records
```

## Contributing

For the search path, preserve the existing constraints of no request-time online corpus
dependency, no public A2A route, and no change to the public API contract
without an explicit product decision. Regenerate artifacts and run the relevant
gates whenever changing corpus or search code.

## License

The project declares MIT in [package.json](package.json).
