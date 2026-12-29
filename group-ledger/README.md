# AI 印鈔機｜群組成交與收盤績效

使用獨立的 Cloudflare Worker 和 D1。群組內由一名操作人確認成交，所有群組成員均可查詢。系統不連接券商或下單，無法從 LINE 取得加入前的歷史訊息。請先告知群組成員，Webhook 會收到訊息。程式不保存一般聊天內容。

## 離線驗證

使用 Node.js 24、系統 Python 3.12、python3-requests、python3-pil 和 fonts-noto-cjk。從 group-ledger 目錄執行下列測試。測試僅用記憶體資料庫、虛擬行情和模擬 LINE 回應。

```sh
node --test --test-isolation=none *.test.mjs
PYTHONPATH=../scripts /usr/bin/python3 -B -m unittest test_market.py
```

## 設定與配對

1. AI group ledger 工作流程在 main 更新本目錄時部署同名專用服務及資料庫 ai-group-ledger，保留現有 Worker 變數。所有開關預設關閉。
2. 在 Worker 的 Production 新增兩個 Secret，分別為 AI_GROUP_CHANNEL_SECRET 和 AI_GROUP_CHANNEL_ACCESS_TOKEN。兩者須來自同一個官方帳號。不可將憑證放在對話、原始碼或日誌。
3. Webhook 網址使用該 Worker 的 HTTPS 網址加上 /webhook。LINE Developers 的 Verify 成功代表空事件簽章通過。啟用 Use webhook 及 Allow bot to join group chats，關閉 Auto-reply messages。在 Worker 將 ENABLE_REPLIES 與 ENABLE_PAIRING 兩個文字變數都設為 true。
4. 邀入預定群組。請實際回報成交者在群組傳「申請綁定」。管理員確認群組及發話者後，將當次八碼設為 Worker Secret AI_GROUP_APPROVAL_CODE 並部署。每組代碼從申請起算 2 小時有效，重複申請不會取消舊碼或延長舊碼期限。由同一人在原群於期限內單獨傳「確認綁定」，不用附上代碼。管理員亦可在專屬 D1 控制台使用 approve.sql 核准。只允許一個群組及操作人。
5. 成功後將 ENABLE_PAIRING 設為 false，刪掉當次核准碼，保留另外兩個 Secret。傳「交易紀錄」查台北當天最近 20 組確認成交。移出群組後若收到離群事件，會解除綁定，歷史資料留在原綁定識別碼下。若要緊急停發，直接將 ENABLE_DAILY_REPORT 設為 false。
6. 只有操作人的文字會建立待確認紀錄。確認限當天 15 分鐘內。相同事件重送或重按不會重複入帳，重新傳送相同文字會建立新草稿。回覆失敗時請先查交易紀錄。

## 期初、行情與報表

管理員先私下核對期初，使用專屬 D1 的 opening 表。generation 必須來自當前 binding。payload 使用 JSON，enabled 預設 0。核准之前不得啟用。下方是虛構格式，股數為股、cost 為整筆成本、realized 僅計已實現價差、dividends 為已領股息。rate 和 etfRate 為估算賣出總費率，etfDistributions 為比較標的基準日起累計每股配息。

```json
{"date":"2026-06-01","first":"2026-06-01","benchmark":"2026-05-29","capital":12000,"members":3,"cash":10000,"realized":0,"dividends":0,"closedCost":0,"rate":0.004,"etfRate":0.002,"taiexBase":25000,"etfBase":20,"etfDistributions":0,"positions":[{"ticker":"1234","shares":100,"cost":2000}]}
```

- 期初為 date 日收盤後狀態，現金加持股成本須等於本金加已實現價差及已領股息。只重播其後的已確認成交。賣出採移動平均成本。若有股利、拆併股、增減資、補單或更正，須暫停發報並由管理員核對更新期初和比較基準。歷史列可選填 history，格式為 day 及 session，後者含月日、加權指數、其報酬百分點、群組指數、群組報酬百分點、含息 ETF 價格及其報酬百分點。
- 核准並將 enabled 設為 1 後，GitHub Actions 平日台北 14:32 起依時段重試產圖，資料來自 TWSE 及 TPEx 當日收盤表。TPEx 完整日報尚未發布時，改查同日「上櫃股票每日收盤行情（不含定價）」，不混用兩份行情。無當日行情或帳不平則停止。資料僅供執行器計算，帳務與報表不可上傳至 repo、日誌或公開產物。D1 的 PNG 由綁定群組透過「績效」或「持股」索取，持有完整圖片網址者也能在 48 小時內讀取，切勿公開轉傳。
- 確認期初、後續成交及群組都正確後，將 ENABLE_DAILY_REPORT 設為 true。GitHub Actions 於台北時間平日 15:00 至 18:50 每十分鐘排程檢查，實際執行時間可能延遲。執行器透過 90 秒內有效的一次性權限請求 Worker 處理當日報表。若 Cloudflare 有可用排程額度，Worker 也會在相同時段檢查。兩者共用同一份發送紀錄。發送前確認群組人數與 LINE 本月可用額度，無可用額度仍可查詢。當天有未逾期草稿或已確認筆數變動時暫停。僅以同一重試識別碼投遞當日圖片，啟動投遞後不再覆寫，後續成交反映於下次結算。實際時間依行情發布、平台排程、額度及網路而定。

## 操作範例

一則文字一個代號，接著每行為一筆價格、股數與實際金額，格式如下。

```text
1234
25.5*1000，25536
24*250，6020
```

卡片顯示共 1,250 股、31,556 元。按「確認買入紀錄」才寫入已確認成交，按「取消」則不入帳。金額保留原值，不額外計算手續費。對話截圖、圖片和未完整填寫的訊息不會自動入帳。

## 單位和方向

同一則訊息中的所有數量都帶負號時，方向固定為賣出。支援半形、全形及數學負號。例如以下兩筆共 12,200 股，回報實收 243,385 元。

```text
00001A
20*-12，239400
20.05*-0.2，3985
```

解析時以價格及回報金額交叉核對數量的單位。正數視為買入、負數視為賣出。兩者的整數可代表張或股，小數以張計，最小 0.001 張等於 1 股。以每筆的回報金額介於候選成交總額的 0.5 至 2 倍作為單位辨識範圍。只有一種解讀符合時才接受。若一則訊息混合正負、數量有誤或無法辨識單位，整則不入帳，請分開核對後再傳。

確認卡顯示合計張數與股數、實收金額及容得下的逐筆成交價。操作人只能確認該方向的成交或取消。每一筆股數與實收以正值儲存，方向由 buy 或 sell 表示。保留原始成交價與回報實收，不再另扣費稅。
