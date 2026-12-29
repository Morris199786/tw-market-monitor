# 台股 Scriptable 小工具

**[下載兩個 iPhone 小工具（ZIP）](https://raw.githubusercontent.com/Morris199786/tw-market-monitor/main/scriptable/TW-Widgets.zip)**

在 iPhone 的 Safari 下載。進入「檔案」→「下載項目」，點 ZIP 解壓縮，再分別點開兩個 .scriptable 檔，以 Scriptable 匯入。若沒有自動開啟，長按檔案選「分享」→「Scriptable」。

| 小工具 | 主畫面尺寸 | 單獨下載 | 複製程式碼 |
|---|---|---|---|
| VCP2 前五名 | 小型 | [VCP2.scriptable](https://raw.githubusercontent.com/Morris199786/tw-market-monitor/main/scriptable/VCP2.scriptable) | [VCP2.js](./Source/VCP2.js) |
| 台股大盤監控 | 中型 | [TW-Risk.scriptable](https://raw.githubusercontent.com/Morris199786/tw-market-monitor/main/scriptable/TW-Risk.scriptable) | [TW-Risk.js](./Source/TW-Risk.js) |

若無法直接匯入，請打開上表對應的 .js 檔，複製整份程式碼，到 Scriptable 按「＋」新增腳本後貼上並儲存。一份程式碼對應一個腳本。

## 在 iPhone 安裝

1. 安裝 Scriptable。分別點開 VCP2.scriptable 和 TW-Risk.scriptable。若 Safari 下載後未自動開啟，請在「檔案」中點檔案，選「分享」後用 Scriptable 開啟。
2. 匯入兩個腳本，各執行一次。若詢問網路存取權限，允許連線到 raw.githubusercontent.com、api.github.com 以及 m7-personal.morris860910.workers.dev。無須輸入金鑰或登入。
3. 長按 iPhone 主畫面空白處，點「編輯」→「加入小工具」→「Scriptable」。先加入小型，再加入中型。
4. 長按小工具選「編輯小工具」。小型的 Script 選 VCP2，中型選「台股大盤監控」。Parameter 留空。若提供 When Interacting 選項，選 Run Script。點一下小工具即可重新抓取並預覽。
5. 確認兩個新小工具正常後，再移除原本的兩個 Claude 小工具。既有的個人策略 Scriptable 可保留。

若無法匯入 .scriptable 檔，可將 Source 資料夾內的兩個 .js 檔拷貝到 iCloud Drive 的 Scriptable 資料夾，或在 Scriptable 新增腳本後貼入各自的完整程式。使用 .js 檔時，中型腳本名稱為 TW-Risk。

## VCP2 前五名（小型）

- 預設顯示最近正式收盤排名，右上角是該份名單的交易日。
- 台北時間 13:20 起，若當日有合格快照，標題顯示「明日預測」。第二行是快照時間與下一個交易日。每列依序為排名、代號、名稱、盤中成交價。每檔採取樣時能取得的最後一筆有效成交，最長可回溯 20 分鐘，不用委買賣價填補。遇假日，以畫面上的下一交易日為準。
- 盤中版限當日，採 VC-P2 同一套篩選規則，報價覆蓋須達 95%，最多五檔。資料充足但沒有入選股票時會顯示「當下無符合個股」。抓取失敗或資料不足時會提示無有效預測，不會用正式收盤價假冒預測。
- 當日正式排名發布後，自動切回正式收盤名單。要在收盤後繼續看當天預測，可再加入一個小型 Scriptable，仍選 VCP2，Parameter 填 1320。此模式只顯示當日預測，不會用前一日預測替代。
- 預測是下一交易日候選排名，不代表個人委託或實際成交。

## 台股大盤監控（中型）

- 顯示風險燈號、分數與單日變化、維持率、上市櫃融資增減、外資現貨買賣超、外資期貨淨未平倉及變化。走勢圖採最近 10 筆交易日資料。紅色代表增加，綠色代表減少。維持率變化以百分點（pp）顯示。
- 顯示完整資料的交易日。融資、期貨或風險分數尚未齊全時，會繼續顯示最近完整的日期。大盤監控與排名分開發布，可能不同日。

## 更新方式

每次執行都會讀取公開資料。盤後主要發布時段會要求系統約每 5 分鐘更新，其他時間通常為 15 分鐘。小型在 13:20 前會另外申請 13:20、13:21、13:22 附近的刷新。iOS 可能合併或延後執行。若需要當下結果，直接點小工具。橘點表示正在使用本機保留的上一次有效資料，日期不會改成今天。

