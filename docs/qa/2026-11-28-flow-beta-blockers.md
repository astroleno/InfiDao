# 封闭内测第一批验收

## 额度与成本

2026-11-29（台北时间）只读复核生产运行进程 `infidao-dc8272afafb1d4fa`（`83552e6`），模型是 DeepSeek 官方 `deepseek-flash`，服务端 `FLOW_TIMINGS` 日志关闭。下表按全站、访客会话和 IP 列出生产值。模型额度按 UTC 日累计，每次模型调用同时计入三项。见[上一次生产发布记录](web-flow-migration/2026-10-25-inko-public-and-tongye-entry.md)。

| 限制 | 全站 | 每访客会话 | 每 IP |
| --- | ---: | ---: | ---: |
| 每日模型调用 | 200 | 30 | 60 |
| 每分钟请求 | 30 | 5 | 10 |
| 并发请求 | 2 | 1 | 1 |

30 名读者各打开一次无输入的开场、冷点词 15 次。开场通常两次模型调用，冷点词通常三次。每次生成最多一次格式或引文纠正。按所有点词均为冷点击估算，另行预留点词之外的自动续读和读者重试用量。

| 场景 | 每访客会话 | 全站总量 |
| --- | ---: | ---: |
| 常规内测 | `2 + 15 × 3 = 47` | `30 × 47 = 1,410` |
| 每个开场和分支各纠正一次 | `3 + 15 × 4 = 63` | `30 × 63 = 1,890` |
| 20 个冷点和 3 个诗词点各用独立开场 | 5–7 次/组 | `23 × (5–7) = 115–161` 额外调用 |

建议每天每会话 70 次，全站 2,000 次。正式内测与前述验收同日运行时，全站建议 2,100 次。IP 额度按同一出口的会话数安排，每个会话预留 70 次，例如两个读者共享出口时至少 140 次。同一出口跑 23 组验收时另留 161 次。当日已用额度还需纳入上线前核对。

费用以 DeepSeek 每次调用返回的 `usage` 为准，输入按 `prompt_cache_hit_tokens` 和 `prompt_cache_miss_tokens` 分别计价，输出取 `completion_tokens`。2026-11-29 查询到 Flash 每百万 token 的高峰美元价为 0.006、0.30、1.20，低峰为其一半。按阶段采集实际用量后，逐次加总 `(0.006 × 命中输入 + 0.30 × 未命中输入 + 1.20 × 输出) ÷ 1,000,000` 可得到全高峰估算。现有服务端受控日志只汇总输入和输出 token 时，可按输入全未命中计。见 [DeepSeek 官方价格](https://api-docs.deepseek.com/quick_start/pricing/)和 [Chat Completions 用量字段](https://api-docs.deepseek.com/api/create-chat-completion/)。

按当前直连 `deepseek-flash` 的高峰费率，全部输入按未命中计费，单次输入保守按官方整个上下文窗口的 1,048,576 token 计算，并另计应用限制的 4,608 输出 token。上下文窗口本身包含输入和输出，这个算法会高估日成本。见 [DeepSeek 官方模型规格](https://api-docs.deepseek.com/api/list-models/)。

| 全站每日调用上限 | 模型费用理论上限（美元，向上取整到分） |
| --- | ---: |
| 2,000 | 640.21 |
| 2,100 | 672.22 |

计算式为 `每日调用上限 × (0.30 × 1,048,576 + 1.20 × 4,608) ÷ 1,000,000`。内测费用预测须用授权样本分别核对规划、生成、复核和纠正的实耗，并纳入中断请求的账单用量。浏览器夹具调用模型 0 次，费用预测仍待实测 token 数据。

## 服务端阶段耗时

同源、有签名会话的 `POST /api/flow` 使用 `Accept: application/x-ndjson` 和 `X-Flow-Timings: 1` 后，终止行的 `timings` 包含 `planMs`、`retrieveMs`、`generateMs`、`reviewToFirstQuoteMs`。每项为 0–90,000 毫秒或 `null`。规划与生成耗时已含阶段内的模型调用，包含生成纠正的时间。复核首句从进入复核到首条已接受引文成功入队，早于复核送出的开场或复用引文、没有该阶段的重放、未接受新引文的失败均可出现 `null`。开发环境未签名的旧会话沿用原有阅读协议。JSON、普通流式请求及未通过 HTTP 会话或预算检查的请求沿用原协议。

`scripts/probe-flow-public.mjs` 在已放行请求中添加该请求头。`result.json` 的 `roots[*].stageTiming` 和 `attempts[*].stageTiming` 记录并校验四个字段。旧版本可能返回 `absent`。出现额外字段、超范围数值或计时对象出现在非终止行时，探针判为 `invalid` 并停止发送后续请求。

```sh
npx jest --runInBand tests/unit/flow-route.test.ts tests/unit/flow-timings.test.ts \
  tests/unit/flow-session-identity.test.ts tests/unit/handwriting-contracts.test.ts \
  tests/unit/flow-experience-retry.test.tsx tests/unit/flow-stream-actions.test.tsx
node --check scripts/probe-flow-public.mjs
```

部署后做一次最小现网复核时，使用已核对的发布提交、发布标识和入口脚本散列。下面的命令发出一个独立开场和一个冷点词，预计使用 5–7 次模型调用。

```sh
node scripts/probe-flow-public.mjs --live --cold-only --commit "$QA_COMMIT" \
  --release "$QA_RELEASE" --entry-sha "$QA_ENTRY_SHA" --output "$QA_OUTPUT"
```

## 390px 失败路径

Chromium 模拟移动端，视口 390 × 844，开启减少动态效果，拦截会话与流式请求。开场先滚到非零阅读位置，再点词。四条路径均通过，主要操作完整处于视口内，补全前后路径和滚动位置相同。六组单测 45 项通过，应用类型检查和改动范围 ESLint 通过。复现命令会把截图写到仓库外。

```sh
FLOW_API_KEY= DEEPSEEK_API_KEY= npm run test:e2e -- tests/e2e/flow-beta-failures.spec.ts --project=mobile-chromium --workers=1 --output=/tmp/infidao-beta-failures-qa
```

| 场景 | 核对项 | 截图 |
| --- | --- | --- |
| 额度拒绝 | 「留在已读经文」可见，收起提示后位置和路径完全相同 | `budget-390.png` |
| 引文抵达前核验拒绝 | 「留在原句」可见，原文位置不变。换一个词可接续成功 | `relation-before-head-390.png` |
| 引文抵达后断流 | 已核引文仍可阅读，尚未核验的解读不可见。「重试」补全同一路径 | `truncated-390.png` |
| 引文抵达后核验拒绝 | 已核引文仍可阅读，尚未核验的解读不可见。「重试」补全同一路径 | `rejected-after-head-390.png` |
