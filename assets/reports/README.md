# 報告 PDF（公開）

公開網址（經 jsDelivr 提供 GitHub 上的檔案，手機可直接看；網站本身要登入）：`https://cdn.jsdelivr.net/gh/Morris199786/tw-market-monitor@<commit>/assets/reports/<類型>/<檔名>.pdf`，`<commit>` 是最後改動該 PDF 的 commit。

- `us-news/YYYY-MM-DD-pre.pdf`、`us-news/YYYY-MM-DD-post.pdf`：美股盤前／盤後新聞。由 `.github/workflows/report-line-us-news.yml` 從 `data/us_daily_news.json` 自動產生並提交，排程不用上傳。
- `tw-limit-up/YYYY-MM-DD.pdf` 加 `tw-limit-up/YYYY-MM-DD.json`：台股漲停說明。由排程同一個 commit 一起推上 main，`.github/workflows/report-line-tw-limit-up.yml` 等連結打得開後推 LINE。

`tw-limit-up/YYYY-MM-DD.json` 格式（LINE 文字用）：

```json
{
  "date": "2026-12-15",
  "listed": 10,
  "otc": 21,
  "groups": [{"name": "資安軟體／資服", "count": 15}],
  "highlights": ["一句話總結，最多 6 行、每行 120 字內"]
}
```

LINE 推播只有在 repo 變數 `LINE_REPORT_PUSH` 設成 `on`，或手動執行時勾選 `send_line` 才會送出；否則只印出要送的文字。
