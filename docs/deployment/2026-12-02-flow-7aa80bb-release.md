# 7aa80bb 公网发布

2026-12-02 22:21:22（台北时间），腾讯上海源站切换到 `infidao-747147cb009359b0`。两个公网阅读入口均通过验收，新旧阅读脚本均可读取并匹配封存字节。 [主域](https://aitoshuu.me/InfiDao) · [镜像](https://tongye.me/InfiDao) · [应用发布清单](https://aitoshuu.me/flow-releases/infidao-747147cb009359b0.json)

## 版本和准入

本次发布提交为 `7aa80bbfb9a8c6d81b2c8eaaf422182d63d7e29b`。词法索引优化以 `cdfe4b0` 合入，对应受测候选 `ba1dce4878601ef3b43d55c66acdf848a43a7ef8`。四组冷启动及诗词热候选池门槛通过，100 个历史用例和 24 个补充用例与集成行为基准逐项相符。候选全量 Jest 161 套、1,154 项测试、5 个快照通过，应用和脚本 TypeScript 检查及全量 ESLint 通过。 [词法索引验收](../qa/2026-12-02-flow-lexical-cold.md) · [上一集成版冷测](../qa/2026-12-02-flow-public-release-cold.md)

| 发布材料 | 校验值 |
| --- | --- |
| 冻结源文件 | 942 个，源站逐文件核验 |
| 源码内容 SHA-256 | `747147cb009359b0c548ceab437ae307ff488a6c8eeb5f05ea4e78ac83ee69c9` |
| 冻结压缩包 SHA-256 | `1950d5c2475d17b0648911c264ba263fada1118abc912fd40a7cdbbaddda04d6`，45,918,798 字节 |
| COS 发布清单 SHA-256 | `635241a79c9075865d7a4a915b9e7d69a396632bebf481a5fea4a0757d8dae98` |
| 应用发布清单 SHA-256 | `6da90340d75f759fd2ef08c9483463f8a4f1b1afc91c8a1dc7ed2a6187010ce0` |
| 兼容修订运行清单 SHA-256 | `d4b8a01be5aec1c1381b97edcb2912efc1568ec8e8550b3761970c80e8efbebf`，3,808 个文件，排除运行缓存 |
| 回退版本 | `infidao-bf1a77d6316b3c26`，提交 `641f99bd64d2a1fc8ee71a936ff4dd47b051d4e5` |

腾讯源站用 Node 24.22.1 和 npm 11.6.2 构建。复制上一发布的完整依赖树，核对包清单、锁文件和安装锁，并通过 `npm ls --depth=0`。构建限制为 1,200 MiB 内存、75% CPU 配额和 768 MiB V8 堆，standalone 组装通过。 [上一版发布记录](2026-11-29-flow-641f99b-release.md)

COS 新不可变前缀有 24 个对象，含 23 个字体相关对象和发布清单。源站发起的公网 HTTPS 验证分别带主域和镜像的 `Origin`，两组共 48/48 通过，核对了状态、字节数、SHA-256、MIME、缓存和跨域响应。Mac 发起的一轮 CDN 验证遇到部分请求网络超时，完整计数取自源站发起的两组公网请求。 [字体清单](https://assets.aitoshuu.me/releases/aitoshuu-me/infidao-747147cb009359b0/flow-assets/v-2e2027423af09dd440a3/manifest.json) · [COS 发布清单](https://assets.aitoshuu.me/releases/aitoshuu-me/infidao-747147cb009359b0/manifests/release-manifest.json)

## 首次切换与回退

22:15:00 原子切换源站指针，仅重启 `infidao-web`。22:15:01 回环入口和应用清单验证通过。公网两域首次验收确认新版入口所引用的 22/22 个 JS、CSS 响应与候选字节一致。随后旧阅读入口引用的 `/_next/static/chunks/app/infidao/page-3888af15d7c6e5db.js` 返回 404，立即回退到 `641f99b`，并复核回环阅读入口 200 和旧版应用清单。

回退后，在候选静态目录补入 1,354 个旧版缺失文件。旧版共有 1,382 个静态文件，候选原有 90 个，两版 28 个同名文件的 SHA-256 完全一致。复制使用独占创建，全部旧版静态文件和候选原静态文件逐个复核。候选原封存的 2,454 个运行文件继续通过校验，兼容后的运行清单共 3,808 项。隔离回环以两域 Host 核对新旧脚本，均返回 200 且字节匹配，随后停止候选进程。

## 复切与公网验收

22:21:22 再次原子切换源站指针，切换前复核修订清单的 SHA-256 及全部 3,808 个文件。仅重启 `infidao-web`，22:21:23 验证服务运行中，PID `746789`。回环阅读入口、新版应用清单及两域 Host 的新旧脚本通过。

| 公网域名 | 阅读入口 SHA-256 | 内容包 | 指定版本作品 | 缺失作品 | 会话 | 新旧阅读脚本 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `aitoshuu.me` | `df9f31e5498a19d7682490fcc8ea911da1a9028c9bbb904d6d70880f67342312` | 200 | 200 | 404 | 200 | 2/2 散列匹配 |
| `tongye.me` | `7a5aa7e0650abc48fa498036581a3046df1c60bba31e1cfdfe629e5441451c75` | 200 | 200 | 404 | 200 | 2/2 散列匹配 |

两域应用发布清单均返回新版本编号与提交，散列与源站封存一致。新版阅读入口散列与首次验收一致，兼容补齐保留了首次验收的全部 JS、CSS 字节。旧阅读脚本 SHA-256 为 `e622de981002b3264862bf3d8f61cd507239b7b1f874f12bc7f70b542c3ab8d0`，新版 `page-ec548c70d8d6284e.js` 为 `2308677b7109b2ca8a68cdeacec47a6ef31483b1ace44852b2849974e891cb79`。 [主域应用清单](https://aitoshuu.me/flow-releases/infidao-747147cb009359b0.json) · [镜像应用清单](https://tongye.me/flow-releases/infidao-747147cb009359b0.json)

本次发布验证调用外部模型 0 次。iPhone Safari 真机复测待完成。

## 构建目录清理

22:24:24，核对本机与源站的冻结压缩包、COS 发布清单，以及源站应用清单和 3,808 个运行文件。确认 PID `746789` 的工作目录为本版本 `app` 后，删除本版本构建专用的 `source` 目录，回收 1,353,924,608 字节（约 1.26 GiB）。磁盘可用空间从 2,667,937,792 增至 4,021,862,400 字节。清理后同一 PID 继续运行，回环阅读入口返回 200。
