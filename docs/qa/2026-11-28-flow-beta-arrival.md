# 封闭内测第二批验收

## 首条引文抵达

点词时记下读者的输入和当前读点。仅当这次接续交付已核验的首条引文，且引文在可读区之外，才沿用经文流的滚动控制器做一次约 260 毫秒的平滑抵达。系统开启「减少动态」时直接到位。键盘选词后的引文保留可见焦点，触屏落点获得焦点且没有轮廓。已经可读的引文保留原有焦点和滚动位置。

选词时，原句必须显清、停在滚动控制器已记录的位置，且首屏升起动效已经结束。光学折边保留真实指针点击的来源。脚本触发的点击和原句尚在显字时的选词仍可接续，引文到达后可用「去读」。

滚轮、按键、拖动、焦点变化、打开过遮层或历史导航会撤销自动抵达，即使滚动位置还没变化或遮层已经关闭。抵达中途可以接管。引文仍在可读区外时出现「去读」，读者移入可读区后收起。浏览器返回恢复点词前的读点。拒收或停止等待不会带走原句，后续补全同一条引文不会再触发抵达。

## 测试与截图

用真实阅读页、浏览器历史和滚动控制器跑固定 NDJSON 夹具，模型调用为零。断言覆盖原文 UTF-16 坐标、平滑位置的多个采样、减少动态的一次位移、焦点可见性、等待期间的输入、动画期间接管、返回、拒收和停止。补充用例验证真实指针按住期间的脚本点击，以及原句显字期间真实键盘选词均走手动抵达。Chromium 和 WebKit 分别覆盖 390×844 及 1280×720。Playwright 的移动 WebKit 无法发出滚轮事件，该组合由键盘焦点、遮层和中途指针接管用例覆盖。iPhone 真机仍在后续部署验收范围内。

Chromium 两个尺寸各通过 11 个用例，WebKit 共通过 21 个用例并跳过移动滚轮用例。平滑抵达用例按动画帧采样实际滚动位置，避免原生滚动事件合并影响判断。相关 Jest 用例通过 131 个，应用类型检查和改动文件的 ESLint 检查均通过。

```sh
npx jest --runInBand tests/unit/flow-bend.test.ts tests/unit/flow-stream.test.tsx tests/unit/flow-stream-scroll.test.ts tests/unit/flow-experience-feedback.test.tsx
npx playwright test tests/e2e/flow-beta-arrival.spec.ts --workers=1 --output=/tmp/infidao-beta-arrival-chromium
npx playwright install webkit
FLOW_ARRIVAL_WEBKIT=1 npx playwright test tests/e2e/flow-beta-arrival.spec.ts --workers=1 --output=/tmp/infidao-beta-arrival-webkit
```

复用本地服务时可指定 `E2E_BASE_URL=http://127.0.0.1:3291`。此次 macOS Chromium 验证使用 `FLOW_ARRIVAL_METAL=1`，让光学路径使用 Metal。测试输出目录保存自动抵达、键盘减少动态和等待「去读」的截图。

## 现网探针信号

新引文的 `[data-flow-heading]` 在抵达结论确定时写入 `data-flow-arrival-mode`。值为 `auto` 时表示自动滚动完成，`manual` 表示按「去读」或先前未读的引文由读者操作进入可读区，`already-readable` 表示首次检查已经可读。探针可结合现有「去读」点击时间区分读者主动选择和首次可读耗时。
