# VIX 期限结构 · VIX Futures Term Structure

一个纯静态的 VIX 期货期限结构看板：从 Cboe 抓取每日结算价，自动绘制期限结构曲线，并由 GitHub Actions 每个交易日更新、部署到 GitHub Pages。

## 功能

- **期限结构曲线**：全部在挂 VX 合约（月度 + 周度），按到期日与结算价绘制；可切换周度合约、上一交易日、一周前曲线与 VIX 现货参考线。
- **关键指标**：首月 M1、次月 M2、M1–M2 价差、远月合约与曲线斜率，并自动判断 Contango / Backwardation。
- **形态解读**：根据近远月价差给出直白说明，附 M1–M2、首月→末月斜率、现货基差等数据。
- **近月走势**：首月月度合约 / 近月合约与 VIX 现货的历史走势（每日累积，支持回填）。
- **合约明细**：每个在挂合约的到期日、剩余天数、结算价、相对现货与较上一交易日变化。
- **响应式**：桌面与手机均可阅读。

## 数据来源

| 数据 | 来源 | 说明 |
| --- | --- | --- |
| VIX 期货结算价 | Cboe 每日期货结算文件 `www.cboe.com/us/futures/market_statistics/settlement/csv/?dt=YYYY-MM-DD` | 仅取 `VX` 产品（不含 VXM mini） |
| VIX 现货 | CNBC `.VIX` 行情与日线接口 | 收盘价 + 涨跌幅 |
| 历史回填 | 同一 Cboe 接口按日期回溯 | 首次运行回填约 140 个自然日 |

> Cboe 的结算文件通常在美东时间 16:15 左右发布。若当天尚未发布，脚本会保留最近一个已发布的结算日，并在下一次运行时自动补齐。

## 本地预览

页面通过 `fetch` 读取 `data/*.json`，请用 HTTP 服务器打开（直接双击 `index.html` 会被浏览器拦截）：

```bash
python -m http.server 8000
# 打开 http://localhost:8000
```

手动更新数据（需要 Node 18+）：

```bash
node scripts/fetch-data.mjs            # 增量更新
node scripts/fetch-data.mjs --days=140 # 首次 / 重建：回填 140 天
```

## 部署到 GitHub Pages

1. 新建一个 GitHub 仓库（推荐 public；私有仓库使用 Pages 需要 GitHub Pro）。
2. 在本目录执行：

   ```bash
   git init
   git add .
   git commit -m "feat: VIX term structure dashboard"
   git branch -M main
   git remote add origin https://github.com/<你的用户名>/<仓库名>.git
   git push -u origin main
   ```

3. 打开仓库 **Settings → Pages**，把 **Build and deployment → Source** 设为 **GitHub Actions**。
4. 打开 **Settings → Actions → General → Workflow permissions**，选择 **Read and write permissions**（否则 Actions 无法把新数据提交回仓库）。
5. 打开 **Actions → Update VIX data & deploy → Run workflow** 手动运行一次，完成首次数据回填与部署。

完成后站点地址为：

```
https://<你的用户名>.github.io/<仓库名>/
```

## 自动更新

`.github/workflows/deploy.yml` 会在每个工作日 UTC 21:45 与 23:15 运行（北京时间次日 05:45、07:15，均为 Cboe 结算发布之后），流程为：

1. 抓取最新结算价与 VIX 现货；
2. 有变化则提交 `data/latest.json`、`data/history.json`；
3. 打包 `index.html` + `assets/` + `data/` 并部署到 Pages。

工作流也支持手动触发；`push` 到 `main` 时只重新部署，不抓取数据。

## 目录结构

```
.
├── index.html                  # 页面
├── assets/
│   ├── style.css               # 深色主题样式
│   └── app.js                  # 图表渲染（原生 SVG，无外部依赖）
├── data/
│   ├── latest.json             # 最新曲线 + 对比 + 现货快照
│   └── history.json            # 每日首月 / 现货序列
├── scripts/
│   └── fetch-data.mjs          # 数据抓取与历史回填
└── .github/workflows/deploy.yml
```

## 备注

- 结算价可能因交易所规则在部分合约上相同（例如多个周度合约采用同一结算价），页面按原始文件展示。
- 历史接口对更早日期的文件可能只保留部分合约；脚本会用一个“近月剩余天数”校验跳过不完整的数据。
- 本项目仅用于研究与数据可视化，不构成投资建议。
