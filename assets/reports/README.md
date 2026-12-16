# 報告 PDF（公開）

公開網址（經 jsDelivr 提供 GitHub 上的檔案，手機可直接看；網站本身要登入）：`https://cdn.jsdelivr.net/gh/Morris199786/tw-market-monitor@<commit>/assets/reports/<類型>/<檔名>.pdf`，`<commit>` 是最後改動該 PDF 的 commit。

兩份報告都用同一套手機尺寸版面（108 × 192 mm）。

- `us-news/YYYY-MM-DD-pre.pdf`、`us-news/YYYY-MM-DD-post.pdf`：美股盤前／盤後新聞。由 `.github/workflows/report-line-us-news.yml` 從 `data/us_daily_news.json` 用 `scripts/report_line/us_news_pdf.py` 自動產生並提交，排程不用上傳。
- `tw-limit-up/YYYY-MM-DD.json`：台股盤中漲停說明（週一到週五 13:00 前的盤中快照，只算當下鎖漲停的股票）。排程只要把這個 JSON 推上 main；`.github/workflows/report-line-tw-limit-up.yml` 用 `scripts/report_line/tw_limit_up_pdf.py` 產生 `tw-limit-up/YYYY-MM-DD.pdf`、提交，等連結打得開後推 LINE。

`tw-limit-up/YYYY-MM-DD.json` 格式：

```json
{
  "date": "2026-12-15",
  "listed": 12,
  "otc": 21,
  "index": {"name": "加權指數", "close": 36102.06, "change": -926.11, "change_pct": -2.50},
  "highlights": ["大盤重挫：加權指數收 36,102.06 點……（最多 6 行、每行 120 字內；「標題：內容」的標題會加粗）"],
  "groups": [
    {
      "name": "無人機／軍工",
      "count": 8,
      "reason": "族群共同原因（400 字內）",
      "leaders": ["雷虎", "世紀*", "正達"],
      "stocks": [
        {
          "code": "8033", "name": "雷虎", "market": "上市",
          "close": 127.5, "change_pct": 9.91, "streak": "—",
          "reason": "漲停原因（300 字內）",
          "sources": [{"title": "工商時報｜12/15 盤中熱門焦點股", "url": "https://www.ctee.com.tw/..."}]
        }
      ]
    }
  ],
  "notes": ["資料來源與判斷方式，一段一行，最多 8 段"],
  "generated_at": "2026-12-15 18:00"
}
```

盤中版的 `close` 填快照當下的價格（即漲停價），`index.close` 填快照當下的指數點位，版面會標成「盤中」；欄位名稱沿用不變。

查不到原因的個股放在一組，加上 `"unverified": true`（例如族群名「原因未核實」），版面會改成灰色精簡卡片。

檢查規則：`groups` 1 到 15 個；每組 `count` 要等於 `stocks` 數；全部個股的上市／上櫃檔數要等於 `listed`／`otc`；`market` 只能是「上市」或「上櫃」；`streak` 寫「連 2」「12/14 亦漲停」或「—」；每檔來源最多 4 個且網址以 `https://` 開頭。不符合時 workflow 會停下，不會推 LINE。

舊格式（只有 `groups` 的 name／count，沒有 `stocks`）仍可用：此時要同一個 commit 一起推上排程自己做的 `tw-limit-up/YYYY-MM-DD.pdf`。

LINE 推播只有在 repo 變數 `LINE_REPORT_PUSH` 設成 `on`，或手動執行時勾選 `send_line` 才會送出；否則只印出要送的文字。
