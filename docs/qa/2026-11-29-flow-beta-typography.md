# 第四批验收：字形层级与首次提示

## 首次提示

390 px 下，把回响的一行滑到首次提示后方。修改前，Chromium 的提示实底宽 238 px，WebKit 为 230.2 px，两端都露出同一行被切断的字。修改后，实底覆盖页面全宽并延伸到可视区域底边，上缘以 24 px 渐隐衔接正文。「知道了」保持至少 44 × 44 px 的点击区。

| 检查 | Chromium | WebKit |
| --- | --- | --- |
| 390 × 844，DPR 2、3 | 两端遮住，触控关闭后刷新仍已关闭 | 两端遮住，触控关闭后刷新仍已关闭 |
| 1280 × 900，DPR 1 | 全宽显示，键盘聚焦与 Enter 关闭 | 全宽显示，键盘聚焦与 Enter 关闭 |
| 释义与新引文 | 释义弹层和「去读」出现时，首次提示让出；新引文完整进入视口 | 同样通过 |
| 点击区安全边距 | DPR 3 分别模拟左 38 px、右 46 px、下 34 px；实底仍为 390 px 宽 | 使用默认模拟视口 |

用 Tab（WebKit 的 Option+Tab）聚焦「知道了」可见焦点框。触控关闭和 Enter 关闭都经过 IndexedDB 写入检查与页面重载验证。六组浏览器检查均确认实际阅读页成功加载，未发现页面执行错误或框架报错遮层。浏览器插件不可用，使用 Playwright 的桌面 Chromium 和 WebKit。

## 模型文字保真

单元测试让同一阅读页同时渲染经句「后能静。」、释义「先把思慮放下，再辨认与眼前事相关的念头。」和回响「整理思慮，先让心静下来，再看见自己的選擇。」。经句显示为「後能靜。」，释义与回响逐字符等于输入。浏览器也逐字符比对回响正文和释义弹层里的「思慮」及同段简繁混排。测试使用固定协议响应。

## 字重对照

同一 390 × 844 阅读页、同一经句、30 px 字号，对比 LXGW WenKai TC v1.530 Regular 400 和原生 Medium 500。两款字均为 SIL OFL 1.1，TTF 的 SHA-256 与发布记录一致。停驻时经句由 DOM 绘制。滚动图取同一位置附近的连续帧，WebGL 绘制折面经句，减少动态模式由 DOM 绘字。DPR 2 和 3 指截图设备像素比，WebGL 的实际画布背板在这两组均为 585 × 1266。[字体发布](https://github.com/lxgw/LxgwWenKaiTC/releases/tag/v1.530)

浏览器确认字体已加载，权重为 400 或 500，禁用了 CSS 合成字重。Chromium 逐词确认使用内嵌字体；Chromium 与 WebKit 都记录了 WebGL 滚动时画布将实际注册字体和权重用于绘字。Medium 的停驻字形笔画明显加粗；滚动效果仍会改变其锐度。默认字重等待 Claude 看图后确认。

用 FontTools 4.68.0 按现有清单逐片生成，同一份 7,187 个主字形在 Medium 中均有轮廓，Regular 重建结果逐片与现行 SHA-256 一致。以下为合成发布清单前的 WOFF 实测体积。

| 数据 | Regular 400 | Medium 500 | 差额 |
| --- | ---: | ---: | ---: |
| 208 字预载 WOFF | 63,448 B | 64,084 B | +636 B |
| 预载加现有清单 | 90,593 B | 91,229 B | +636 B |
| 最大主字体分片 | 237,800 B | 239,436 B | +1,636 B |
| 主字体 WOFF 合计 | 3,147,328 B | 3,183,608 B | +36,280 B |

## 复现与取证

在仓库根目录运行单元测试，两个测试文件共 93 个测试通过。

```sh
npm test -- --runInBand tests/unit/flow-stream.test.tsx tests/unit/flow-experience-retry.test.tsx
```

本地取证目录为 `/tmp/infidao-beta-typography.AMn0mr`。脚本访问独立开发服务 `http://127.0.0.1:3198/infidao`，拦截阅读接口并注入固定响应。复现修改前的提示，使用 `ac92aaf` 中的 `.firstHint` 三条规则替换独立服务中的这组规则，再用修改后的规则重复。运行以下命令复查截图和字体数据。

```sh
qa=/tmp/infidao-beta-typography.AMn0mr
(cd "$qa/app" && NEXT_TELEMETRY_DISABLED=1 SEARCH_EMBEDDING_BACKEND=local npm exec next -- dev --hostname 127.0.0.1 --port 3198)
```

```sh
qa=/tmp/infidao-beta-typography.AMn0mr
node "$qa/hint.cjs" before chromium webkit
node "$qa/hint.cjs" after chromium webkit
node "$qa/hint.cjs" safe chromium
PYTHONDONTWRITEBYTECODE=1 "$qa/font-env/bin/python" "$qa/build-fonts.py"
node "$qa/mid-scroll/typography.cjs" chromium webkit
node "$qa/make-sheets.cjs"
```

- `sheets/hint-*.png` 有 Chromium、WebKit、DPR 2 与 DPR 3 的提示修复前后对照。原始图按 `before-*` 和 `after-*` 命名。
- `sheets/weight-*.png` 有两种浏览器、两种设备像素比和两种渲染路径的对照。每图上排为停驻，下排为滚动，左为 Regular，右为 Medium。完整视口图与绘制记录在 `mid-scroll/`，另有深度折面滚动采样 `font-*-webgl-*-moving.png`。
- `font-bytes.json` 列出每个分片的字数、字节数与 SHA-256。`hint-*.log` 保存提示条几何、到达坐标、关闭与安全区检查结果。

iPhone Safari 真机安全区及地址栏变化留至第五批人工验收。
