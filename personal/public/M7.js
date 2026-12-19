// Variables used by Scriptable.
// icon-color: deep-blue; icon-glyph: chart-line;
// M7 個人策略 · iPhone 主畫面小工具 · 1.7
// 在 Scriptable 執行一次並貼上 LINE Tool 的一次性配對碼。
// 第一個帳戶的 Widget Parameter 留空，其他帳戶填配對時選的數字。
const endpoint = 'https://m7-personal.morris860910.workers.dev/api/widget/'
const key = n => 'm7.strategy.widget.v1.' + n
const validSlot = n => /^[1-9]$/.test(n)
const query = args.queryParameters || {}
const slot = String(args.widgetParameter || query.slot || '1').trim()
const context = config.runsInWidget

async function request(path, value) {
  const r = new Request(endpoint + path)
  r.timeoutInterval = 12
  r.onRedirect = () => null
  if (path === 'pair') {
    r.method = 'POST'
    r.headers = {'Content-Type': 'application/json'}
    r.body = JSON.stringify({code: value})
  } else {
    r.headers = {Authorization: 'Bearer ' + value, 'X-M7-Tail': '1', 'X-M7-Plan': '1'}
  }
  const reply = await r.loadJSON()
  if (r.response.statusCode === 401) return null
  if (r.response.statusCode !== 200) throw Error('unavailable')
  return reply
}

async function loadOrders(n) {
  if (!validSlot(n)) return {status: 'setup', message: '參數請填 1 至 9 的數字'}
  try {
    if (!Keychain.contains(key(n))) return {status: 'setup', message: '點此貼上一次性配對碼'}
    const data = await request('plan', Keychain.get(key(n)))
    if (!data) return {status: 'setup', message: '連結失效，點此重新配對'}
    if (data.status === 'review') return {...data, orders: [], slot: n}
    if (!data.session || !data.model || !Array.isArray(data.orders)) throw Error('invalid')
    return {...data, slot: n}
  } catch (_) {
    // No order cache. Never substitute an earlier trading day's decisions.
    return {status: 'error', message: '請檢查網路或到 LINE Tool 核對策略'}
  }
}

async function notice(title, message) {
  const a = new Alert()
  a.title = title
  a.message = message
  a.addAction('知道了')
  await a.presentAlert()
}

async function connect(n) {
  const input = new Alert()
  input.title = '配對帳戶 ' + n
  input.message = 'LINE Tool → 選帳戶 → 設定 → iPhone 主畫面小工具。請貼上 10 分鐘內取得的配對碼。'
  input.addSecureTextField('一次性配對碼')
  input.addAction('配對')
  input.addCancelAction('取消')
  if (await input.presentAlert() < 0) return
  const code = input.textFieldValue(0).trim()
  if (!/^[a-f0-9]{32}$/.test(code)) return notice('配對碼格式不符', '請重新複製完整配對碼。')
  try {
    const result = await request('pair', code)
    if (!result || !/^m7w_[a-f0-9]{64}$/.test(result.token)) {
      return notice('配對碼已失效', '請回 LINE Tool 取得新的配對碼。')
    }
    Keychain.set(key(n), result.token)
  } catch (_) {
    return notice('配對未完成', '請檢查網路，再從 LINE Tool 取得新碼。')
  }
  const hint = n === '1' ? 'Parameter 留空' : 'Parameter 填 ' + n
  await notice('帳戶 ' + n + ' 配對完成', '長按主畫面加入 Scriptable 小工具，再長按小工具 → 編輯小工具。Script 選「' + Script.name() + '」，' + hint + '。')
  await showOrders(n)
}

// An older endpoint may return a quantity calculated at the prior close.
// Never display that quantity against a different price, even on a partial fill.
function budgetLabel(o) {
  if (o.kind !== 'budget' && !(o.side === 'buy' && o.ticker === '00992A')) return null
  const n = o.max_at_limit
  if (!Number.isSafeInteger(n) || n < 0 || !Number.isFinite(o.limit) || o.limit <= 0) {
    return {review: true, text: '上限股數待確認'}
  }
  const qty = n > 0 && n % 1000 === 0 ? n / 1000 + '張' : n + '股'
  return {review: n === 0, text: '上限 ' + o.limit + '  最多' + qty}
}

const taipeiTime = ms => new Date(ms + 8 * 3600000).toISOString().slice(11, 19)

// Both the device and the server enforce the Taipei trading window. A request
// started at 13:24 must not show a new preview if it returns after 13:25.
function taipeiWindow(now) {
  const local = new Date(now + 8 * 3600000).toISOString()
  const day = local.slice(0, 10)
  const start = Date.parse(day + 'T13:20:00+08:00')
  return {day, start, end: start + 300000, close: start + 600000}
}

function activeTail(data) {
  const tail = data.tail
  if (!tail || !['F-H2.5', 'VC-P2'].includes(data.model) || data.status === 'review') return null
  const now = Date.now(), {day, start, end} = taipeiWindow(now)
  if (now < start || now >= end || tail.session !== day || data.session !== day ||
      tail.expires !== '13:25' || !/^13:2[0-4]:[0-5]\d$/.test(tail.asOf)) return null
  const stamp = Date.parse(day + 'T' + tail.asOf + '+08:00')
  if (now - stamp > 90000 || stamp - now > 5000) return null
  if (!['ready','pending','unavailable','empty'].includes(tail.status) ||
      !Array.isArray(tail.rows) || tail.rows.length > 5) return null
  const lot = data.model === 'VC-P2' ? 1000 : 100
  if (tail.exits !== undefined) {
    // The summary may be fresh even if an individual trade is too old.
    const fresh = t => {
      if (!/^13:(?:1[89]|2[0-4]):[0-5]\d$/.test(t)) return false
      const at = Date.parse(day + 'T' + t + '+08:00')
      return now - at <= 90000 && at <= stamp + 1000
    }
    const positive = n => Number.isFinite(n) && n > 0
    const validExit = x => x && positive(x.price) && Number.isSafeInteger(x.shares) && x.shares > 0 &&
      fresh(x.quoteTime) && (x.rebound
        ? x.ticker === '00992A' && positive(x.cost) && positive(x.observed) && x.observed <= x.cost * 0.9 + 1e-8
        : /^[1-9]\d{3,5}$/.test(x.ticker) && Number.isFinite(x.holdReturn) && x.holdReturn <= -15 + 1e-6 &&
          Number.isFinite(x.dayReturn) && x.dayReturn <= -8 + 1e-6)
    if (!Array.isArray(tail.exits) || (tail.exits.length && tail.status !== 'ready')) return null
    const exits = tail.exits.filter(validExit)
    const incomplete = exits.length !== tail.exits.length
    const missing = (Number.isSafeInteger(tail.missing) ? tail.missing : 0) + tail.exits.length - exits.length
    const rows = tail.rows.filter(Boolean).map(item => {
      if (!item.shares) return item.price && !fresh(item.quoteTime)
        ? {...item, price:null, quoteTime:null, reason:'請重新查詢'} : item
      if (Number.isSafeInteger(item.shares) && item.shares > 0 && item.shares % lot === 0 &&
          positive(item.price) && fresh(item.quoteTime) && tail.status === 'ready' &&
          (!item.conditional || (!incomplete && exits.some(x => !x.rebound)))) return item
      return {...item, shares:0, price:null, quoteTime:null, reason:'請重新查詢'}
    })
    const picks = rows.filter(item => item.shares > 0)
    if (tail.status === 'ready' && !exits.length && !picks.length) return null
    const incompletePicks = picks.length !== tail.rows.filter(item => item?.shares).length
    return {...tail, rows, picks, exits, missing, message:incompletePicks ? '部分報價待確認，點開重查' : tail.message}
  }
  for (const item of tail.rows) {
    if (!item || item.conditional || !Number.isSafeInteger(item.shares) || item.shares < 0 || item.shares % lot ||
        (item.shares && (tail.status !== 'ready' || !Number.isFinite(item.price) || item.price <= 0))) return null
  }
  const picks = tail.rows.filter(item => item.shares > 0)
  if (tail.status === 'ready' && !picks.length) return null
  return {...tail, picks}
}

const tailQty = (data, item) => data.model === 'VC-P2' && !item.rebound && item.shares % 1000 === 0
  ? (item.shares / 1000).toLocaleString('en-US') + ' 張'
  : item.shares.toLocaleString('en-US') + ' 股'
const tailGross = item => Math.round(item.price * item.shares)
const tailTitle = {pending:'等待預估榜', unavailable:'資料不足', empty:'暫無合適標的'}
const exitReason = (item, short = false) => item.rebound
  ? (short ? '反彈單觸及 −10%' : '反彈單觸及 ' + item.observed + ' 元 · 停損線 ' + Number((item.cost * 0.9).toFixed(3)) + ' 元')
  : '持股 ' + item.holdReturn.toFixed(short ? 1 : 2) + '% · 今日 ' + item.dayReturn.toFixed(short ? 1 : 2) + '%'

function tailDetails(table, data, tail) {
  const title = new UITableRow()
  title.isHeader = true
  title.height = 72
  title.addText(tail.exits ? '13:20 尾盤預擬交易計畫' : '尾盤換股・試算  ｜  13:25 前',
    data.model + '  ·  試算 ' + tail.asOf + (tail.exits ? '  ·  13:25 前' : ''))
  table.addRow(title)
  if (tail.exits) {
    for (const item of tail.exits) {
      const exit = new UITableRow()
      exit.height = 90
      const heading = '停損預警  ' + item.ticker + '  ' + (item.rebound ? '反彈單' : item.name) + '  ' + tailQty(data, item)
      const cell = exit.addText(heading, exitReason(item) + '\n現價 ' + item.price + ' 元  ·  報價 ' + item.quoteTime)
      cell.titleColor = new Color('#AD7521')
      table.addRow(exit)
    }
    if (tail.missing > 0) {
      const missing = new UITableRow()
      missing.height = 52
      missing.addText(tail.missing + ' 檔持股行情待確認', '未列入預警，請更新報價後再確認。')
      table.addRow(missing)
    }
  }
  const notice = new UITableRow()
  notice.height = 80
  const conditional = tail.picks.some(item => item.conditional)
  const heading = conditional ? '確認賣出成交後再換入' : tail.exits?.length && !tail.picks.length ? '盤中預警，未下單' : ''
  const hint = conditional ? '依實際成交金額換入。成交後請至 LINE Tool 回報「尾盤換股成交」。' : tail.message
  notice.addText(heading || tailTitle[tail.status] || '依賣出金額試算', hint || '僅供參考，實際成交後請至 LINE Tool 回報。')
  table.addRow(notice)
  for (const item of tail.rows) {
    const row = new UITableRow()
    row.height = 74
    const name = item.rank + '   ' + item.ticker + '  ' + item.name
    const price = item.price > 0 ? item.price + ' 元' : '價格待確認'
    const info = price + (item.quoteTime ? '  ·  報價 ' + item.quoteTime : '')
    const amount = item.shares ? '  ·  約 ' + tailGross(item).toLocaleString('en-US') + ' 元' : ''
    const assumption = item.conditional ? '賣出後試算' : '已賣出試算'
    const cell = row.addText(name + '  ' + (item.shares ? tailQty(data, item) : item.reason || '略過'),
      (item.shares && conditional ? assumption + '  ·  ' : '') + info + amount)
    if (item.shares) cell.titleColor = new Color('#DE5053')
    table.addRow(row)
  }
}

function appendOrders(table, data, tail) {
  const titles = {ready:'待買賣', reference:'試算，僅供參考', done:'已全數回報', empty:data.message || '本日無買賣', waiting:'等待收盤策略'}
  if (tail) tailDetails(table, data, tail)
  const header = new UITableRow()
  header.isHeader = true
  header.height = 70
  header.addText((tail ? '原交易計畫  ·  ' : '') + data.session + '  ' + data.model, titles[data.status] || data.message || '')
  table.addRow(header)
  for (const o of data.orders) {
    const row = new UITableRow()
    row.height = 84
    const buy = o.side === 'buy'
    const budget = budgetLabel(o)
    if (budget) {
      const cell = row.addText((budget.review ? '請核對預算 ' : '買 ') + o.ticker, budget.text)
      cell.titleColor = new Color(budget.review ? '#AD7521' : '#DE5053')
      table.addRow(row)
      continue
    }
    const tag = {conditional:'條件', close:'條件'}[o.kind] || ''
    const opening = Number.isFinite(o.opening) && o.opening > 0 ? '開盤 ' + o.opening : '開盤價'
    const when = {limit:'限價 ' + o.limit, open:opening, close:'收盤減碼', conditional:'先核對開盤'}[o.kind]
    const topup = buy && o.note === '尾盤補差額'
    const price = when + (o.price ? '  ·  前收 ' + o.price : '')
    const cell = row.addText(tag + (buy ? '買入 ' : '賣出 ') + o.ticker + ' ' + o.name + '  ' + o.shares + ' 股',
      topup ? o.note + '  ·  ' + price : price + '\n' + o.note)
    cell.titleColor = new Color(buy ? '#DE5053' : '#179C75')
    table.addRow(row)
  }
}

// A visible sheet may outlive its quotes. Expire the preview locally without
// polling the API or changing the timestamp of the last successful read.
function previewDeadline(tail, readAt) {
  const {day, end} = taipeiWindow(readAt)
  let deadline = end
  const times = [tail.asOf, ...(tail.exits || []).map(x => x.quoteTime), ...tail.rows.map(x => x.quoteTime)]
  for (const time of times) {
    if (!time) continue
    const stamp = Date.parse(day + 'T' + time + '+08:00')
    if (Number.isFinite(stamp)) deadline = Math.min(deadline, stamp + 90001)
  }
  return deadline
}

async function showOrders(n) {
  const initial = await loadOrders(n)
  if (initial.status === 'review') return notice('請核對預算', initial.message || '請到 LINE Tool 核對委買上限與預算。')
  const table = new UITable()
  table.showSeparators = true
  let busy = false, closed = false, timer = null

  function cancelExpiry() {
    if (timer) timer.invalidate()
    timer = null
  }

  function draw(data, readAt, reload, expired = false) {
    if (reload) table.removeAllRows()
    const toolbar = new UITableRow()
    toolbar.height = 64
    const time = taipeiTime(readAt)
    const failed = data.status === 'error' || data.status === 'setup'
    const label = toolbar.addText('買賣明細  ·  帳戶 ' + n,
      failed ? '讀取失敗' : '台北 ' + time + ' 讀取')
    label.widthWeight = 72
    const button = toolbar.addButton(failed ? '↻ 重試' : '↻ 更新')
    button.widthWeight = 28
    button.rightAligned()
    button.dismissOnTap = false
    button.onTap = refresh
    table.addRow(toolbar)

    if (failed || data.status === 'review') {
      const row = new UITableRow()
      row.height = 86
      const setup = data.status === 'setup'
      row.addText(setup ? '請重新配對' : failed ? '暫時無法讀取' : '請核對預算',
        setup ? '請在 Scriptable 開啟 M7，選「配對或更換帳戶」。' : data.message || '請至 LINE Tool 核對剩餘預算。')
      table.addRow(row)
    } else {
      const tail = expired ? null : activeTail(data)
      if (expired) {
        const row = new UITableRow()
        row.height = 52
        row.addText(Date.now() >= taipeiWindow(readAt).end ? '尾盤試算已結束' : '報價已過期，請點「更新」重查')
        table.addRow(row)
      }
      appendOrders(table, data, tail)
      if (tail && typeof Timer !== 'undefined') {
        const delay = Math.max(1, previewDeadline(tail, readAt) - Date.now())
        const scheduled = Timer.schedule(delay, false, () => {
          if (closed || busy || timer !== scheduled) return
          timer = null
          draw(data, readAt, true, true)
        })
        timer = scheduled
      }
    }
    if (reload) table.reload()
  }

  async function refresh() {
    if (busy || closed) return
    busy = true
    try {
      cancelExpiry()
      table.removeAllRows()
      const row = new UITableRow()
      row.height = 64
      row.addText('買賣明細  ·  帳戶 ' + n, '更新中…')
      table.addRow(row)
      table.reload()
      const data = await loadOrders(n)
      if (!closed) draw(data, Date.now(), true)
    } finally {
      busy = false
    }
  }

  draw(initial, Date.now(), false)
  try {
    await table.present(false)
  } finally {
    closed = true
    cancelExpiry()
  }
}

async function settings(n) {
  if (!validSlot(n)) return notice('請確認參數', 'Parameter 請留空或填 1 到 9。')
  if (!Keychain.contains(key(n))) return connect(n)
  const a = new Alert()
  a.title = 'M7 個人策略'
  a.message = '帳戶 ' + n + ' · 可查看剩餘買賣與 13:20 尾盤預擬交易計畫'
  for (const text of ['查看全部買賣','預覽小型','預覽中型','預覽大型','配對或更換帳戶']) a.addAction(text)
  a.addCancelAction('關閉')
  const choice = await a.presentSheet()
  if (choice < 0) return
  if (choice === 0) return showOrders(n)
  if (choice === 4) {
    const pick = new Alert()
    pick.title = '指定小工具編號'
    pick.message = '選擇 1 至 9，同一編號會取代原連結。要停用舊連結，請到 LINE Tool 解除配對。'
    pick.addTextField('帳戶編號', n)
    pick.addAction('下一步')
    pick.addCancelAction('取消')
    if (await pick.presentAlert() < 0) return
    const number = pick.textFieldValue(0).trim()
    if (!validSlot(number)) return notice('編號有誤', '請輸入 1 到 9。')
    return connect(number)
  }
  const widget = renderStrategy(await loadOrders(n), ['','small','medium','large'][choice])
  if (choice === 1) await widget.presentSmall()
  if (choice === 2) await widget.presentMedium()
  if (choice === 3) await widget.presentLarge()
}

// The native control re-runs the ordinary read-only render. The card URL
// continues to open the account's details, including on older Scriptable builds.
function addHomeRefresh(header, family, status) {
  if (status === 'setup' || !['small', 'medium', 'large', 'extraLarge', 'extraLargePortrait'].includes(family) ||
      typeof header.addRefreshButton !== 'function') return false
  try {
    if (parseInt(Device.systemVersion(), 10) < 17) return false
    header.addSpacer(family === 'small' ? 4 : 8)
    header.addRefreshButton('↻')
    return true
  } catch (_) {
    // Some hosts cannot present interactive controls. Keep the details link.
    return false
  }
}

// All dates are exchange dates. Do not roll them over using the device's time zone.
function renderStrategy(data, family) {
  const large = family === 'large' || family === 'extraLarge'
  const small = !large && family !== 'medium'
  const widget = new ListWidget()
  const gradient = new LinearGradient()
  gradient.colors = [new Color('#1A1B31'), new Color('#0B1930')]
  gradient.locations = [0, 1]
  gradient.startPoint = new Point(0, 0)
  gradient.endPoint = new Point(0.75, 1)
  widget.backgroundGradient = gradient
  const pad = large ? 15 : small ? 10 : 11
  const white = '#F0F5FF', muted = '#ACBCD3', gold = '#FFD16B'
  const red = '#FF8585', green = '#61E6B0'
  const {session, signal, model, status, message, updated} = data
  const reference = status === 'reference'
  const isETF = o => o.ticker === '00992A' || o.ticker === '0050'
  const orders = (reference || status === 'ready') ? (data.orders || []) : []
  const sells = orders.filter(o => o.side === 'sell' && o.shares > 0)
  const buys = orders.filter(o => o.side === 'buy' && !budgetLabel(o)?.review && o.shares > 0)
  const reviews = orders.filter(o => budgetLabel(o)?.review)
  const total = sells.length + buys.length + reviews.length
  const dense = small && total >= 4
  const vertical = dense ? 7 : pad
  widget.setPadding(vertical, pad, vertical, pad)
  const cap = large ? 6 : small ? 4 : 5
  // Keep both directions in view even when sell orders fill the first screen.
  const first = sells.slice(0, cap - (buys.length ? 1 : 0))
  const shown = first.concat(buys, reviews).slice(0, cap)
  const hidden = total - shown.length
  const row = parent => {
    const box = parent.addStack()
    box.layoutHorizontally()
    box.centerAlignContent()
    return box
  }
  const label = (parent, value, size, color = white, bold = false, lines = 1) => {
    const text = parent.addText(String(value))
    text.font = bold ? Font.boldSystemFont(size) : Font.mediumSystemFont(size)
    text.textColor = new Color(color)
    text.lineLimit = lines
    text.minimumScaleFactor = 0.75
    return text
  }
  const date = iso => iso ? iso.slice(5, 10).replace('-', '/') : ''
  const weekday = session ? '日一二三四五六'[new Date(session + 'T00:00:00Z').getUTCDay()] : ''
  const day = date(session) + (weekday ? ' 週' + weekday : '')
  const mode = model === 'F-H2.5' ? '現金 ' : model === 'VC-P2' ? '融資 ' : ''
  const number = data.slot && data.slot !== '1' ? ' #' + data.slot : ''
  const tail = activeTail(data)
  if (tail && (tail.exits?.length || tail.picks.length || !total)) {
    const alerts = tail.exits?.length || 0
    const inset = large ? 15 : small && (total || alerts) ? 6 : 9
    widget.setPadding(inset, pad, inset, pad)
    const pick = tail.picks[0]
    const title = row(widget)
    label(title, (small ? '' : mode) + model + number, large ? 16 : 13, gold, true)
    title.addSpacer()
    label(title, date(tail.session) + (small ? '' : ' 週' + weekday), large ? 14 : 11, muted)
    addHomeRefresh(title, family, status)
    widget.addSpacer(large ? 8 : 2)
    const subtitle = row(widget)
    const heading = alerts ? '尾盤預擬' : '尾盤預擬・換股試算'
    label(subtitle, tail.exits ? (small ? heading : '13:20 尾盤預擬交易計畫') : '尾盤換股・試算', large ? 15 : 11, gold, true)
    subtitle.addSpacer()
    if (alerts) label(subtitle, '停損預警 ' + alerts + ' 檔', large ? 14 : 11, gold, true)
    else if (!large && tail.picks.length > 1) label(subtitle, '另 ' + (tail.picks.length - 1) + ' 檔', 10, white)
    widget.addSpacer()
    if (alerts) {
      // Always lead with the warning. The first buy may depend on a sale
      // that has not happened yet. A tap shows every quote and condition.
      const visible = large ? 4 : !small && !pick ? 2 : 1
      for (const item of tail.exits.slice(0, visible)) {
        const exit = row(widget)
        label(exit, item.ticker + ' ' + (item.rebound ? '反彈單' : item.name), large ? 16 : small ? 13 : 15, white, true)
        exit.addSpacer()
        label(exit, tailQty(data, item), small ? 12 : 15, green, true)
        const reason = row(widget)
        label(reason, exitReason(item, small), small ? 10 : 12, green)
        if (!small) {
          reason.addSpacer()
          label(reason, item.price + ' 元', 12, muted)
        }
        widget.addSpacer()
      }
      if (pick) {
        const buy = row(widget)
        label(buy, pick.conditional ? '賣出後試算' : '換入試算', small ? 10 : 13, gold, true)
        buy.addSpacer(5)
        label(buy, pick.ticker + (small ? '' : ' ' + pick.name), small ? 12 : 14, white, true)
        buy.addSpacer()
        label(buy, tailQty(data, pick), small ? 12 : 14, red, true)
        const gross = tailGross(pick)
        const amount = small && gross >= 10000 ? Number((gross / 10000).toFixed(2)) + ' 萬' : gross.toLocaleString('en-US') + ' 元'
        label(widget, pick.price + ' 元 · 約 ' + amount + (tail.picks.length > 1 ? ' · 另 ' + (tail.picks.length - 1) + ' 檔' : ''), small ? 10 : 12, muted)
      } else if (alerts <= visible) {
        label(widget, tail.message || '盤中預警，未下單', small ? 10 : 12, muted, false, large ? 2 : 1)
      }
    } else if (pick) {
      const name = row(widget)
      label(name, pick.ticker, large ? 18 : small ? 13 : 16, muted, true)
      name.addSpacer(6)
      label(name, pick.name, large ? 21 : small ? 16 : 18, white, true)
      if (!small) {
        name.addSpacer()
        label(name, '第 ' + pick.rank + ' 名', 13, muted)
      }
      widget.addSpacer(large ? 7 : 3)
      const buy = row(widget)
      label(buy, '買 ' + tailQty(data, pick), large ? 23 : small ? 16 : 18, red, true)
      buy.addSpacer()
      label(buy, pick.price + ' 元', large ? 18 : small ? 12 : 15, white, true)
      widget.addSpacer(2)
      const gross = tailGross(pick)
      const amount = small && gross >= 10000 ? Number((gross / 10000).toFixed(2)) + ' 萬' : gross.toLocaleString('en-US') + ' 元'
      const value = row(widget)
      label(value, '金額約 ' + amount, large ? 14 : small ? 11 : 12, muted)
      if (!small && pick.quoteTime) {
        value.addSpacer()
        label(value, '報價 ' + pick.quoteTime, 12, muted)
      }
      if (pick.rank > 1) {
        const skipped = tail.rows.find(item => !item.shares && item.rank < pick.rank)
        const why = skipped ? '第 ' + skipped.rank + ' 名' + skipped.reason + '，' : ''
        widget.addSpacer(2)
        label(widget, why + '遞補第 ' + pick.rank + ' 名', large ? 13 : small ? 10 : 11, gold)
      }
    } else {
      label(widget, tailTitle[tail.status], large ? 22 : 16, white, true)
      widget.addSpacer(5)
      label(widget, tail.message || '點開重新查詢', large ? 14 : 11, muted, false, 2)
    }
    if (large && !alerts) {
      for (const item of tail.rows) {
        if (item === pick) continue
        widget.addSpacer()
        const line = row(widget)
        label(line, item.rank + '   ' + item.ticker + '  ' + item.name, 13, item.shares ? white : muted)
        line.addSpacer()
        label(line, item.shares ? item.price + ' 元   ' + tailQty(data, item) : item.reason || '略過', 13, item.shares ? red : muted, true)
      }
    }
    widget.addSpacer()
    if (total || !small || alerts || tail.missing) {
      const hint = total ? '原計畫 ' + total + ' 筆・點開查看' : small ? '點開看明細' : '點開更新報價與查看原計畫'
      label(widget, (tail.missing ? tail.missing + ' 檔待查・' : '') + hint, small ? 10 : 11, total ? white : muted)
      widget.addSpacer(2)
    }
    const cutoff = row(widget)
    label(cutoff, tail.asOf, small ? 10 : 12, muted)
    cutoff.addSpacer()
    label(cutoff, '13:25 前', small ? 11 : 13, gold, true)
    return widget
  }
  const header = row(widget)
  label(header, model ? (small ? '' : mode) + model + number : '交易計畫', large ? 18 : dense ? 12 : small ? 14 : 15, gold, true)
  header.addSpacer()
  if (reference && !small) {
    label(header, '僅供參考', large ? 13 : 11, gold, true)
    header.addSpacer()
  }
  if (day) label(header, day, large ? 15 : small ? 11 : 13, white)
  const interactive = addHomeRefresh(header, family, status)
  // Reserve height for the native control when four two-line orders share a small card.
  if (interactive && dense) widget.setPadding(4, pad, 4, pad)

  if (!total) {
    const states = {
      empty: [message || '本日無買賣', '✓ 策略已更新'],
      done: ['已全數回報', '沒有待回報的買賣單'],
      review: ['請核對預算', '請到 LINE Tool 核對委買上限與預算。'],
      waiting: ['等待策略更新', '收盤資料尚未發布'],
      reference: ['試算無買賣', '請先核對帳戶資料'],
      setup: ['連結帳戶', '請先在 Scriptable 設定'],
      error: ['暫無法更新', '請稍後再試']
    }
    const [title, hint] = states[status] || states.error
    widget.addSpacer()
    label(widget, title, large ? 25 : small ? 17 : 20, status === 'error' || status === 'review' ? gold : white, true)
    widget.addSpacer(5)
    if (status === 'empty') {
      label(widget, hint, large ? 15 : 12, green, true)
    } else {
      label(widget, message || hint, large ? 14 : small ? 11 : 12, reference ? gold : muted, false, large ? 4 : 2)
    }
    widget.addSpacer()
  } else {
    const price = n => Number.isFinite(n) && n > 0 ? String(n) : '待確認'
    const priceLabel = o => {
      switch (o.kind) {
        case 'limit': return '限價 ' + price(o.limit)
        case 'conditional': return '核對開盤'
        case 'close': return '收盤只減超額'
        case 'open':
          if (Number.isFinite(o.opening) && o.opening > 0) return '開盤 ' + price(o.opening)
          return large || !o.price ? '開盤價' : '開盤價 · 前收 ' + price(o.price)
        default: return '待確認'
      }
    }
    const badge = (line, text, color, size) => {
      const chip = row(line)
      chip.backgroundColor = new Color(color, 0.16)
      chip.cornerRadius = 5
      const inset = small && total > 2 ? 2 : 4
      const y = dense ? 0 : 1
      chip.setPadding(y, inset, y, inset)
      label(chip, text, size, color, true)
    }
    const divider = () => {
      const rule = row(widget)
      rule.backgroundColor = new Color('#90A9CE', 0.2)
      rule.size = new Size(0, 1)
      rule.addSpacer()
    }
    const roomy = large && total <= 3
    if (large) {
      widget.addSpacer(6)
      const counts = row(widget)
      label(counts, '賣出 ' + sells.length, 12, green, true)
      counts.addSpacer(14)
      label(counts, '買入 ' + buys.length, 12, red, true)
      counts.addSpacer()
      if (hidden) label(counts, '另有 ' + hidden + ' 筆未列出', 12, gold, true)
    }
    for (const [index, o] of shown.entries()) {
      widget.addSpacer()
      const buy = o.side === 'buy'
      const color = buy ? red : green
      const conditional = o.kind === 'conditional' || o.kind === 'close'
      const side = buy ? (o.note === '尾盤補差額' ? '補買' : '買') : '賣'
      const budget = budgetLabel(o)
      if (budget) {
        if (index && small && total === 2) {
          divider()
          widget.addSpacer()
        }
        const panel = roomy ? widget.addStack() : widget
        if (roomy) {
          panel.layoutVertically()
          panel.backgroundColor = new Color('#263653', 0.64)
          panel.cornerRadius = 11
          panel.setPadding(8, 10, 8, 10)
        }
        const line = row(panel)
        const size = small ? (total === 1 ? 16 : total === 2 ? 14 : dense ? 10.5 : 12) : large || total <= 2 ? 15 : 12
        badge(line, budget.review ? '核對預算' : side, budget.review ? gold : color, size >= 14 ? 11 : 10)
        line.addSpacer(small ? 5 : 7)
        label(line, o.ticker, size, white, true)
        line.addSpacer()
        // Keep the price and executable quantity together in one single-line label.
        const twoLines = small || roomy
        if (twoLines && !dense) panel.addSpacer(total === 1 ? 7 : total === 2 ? 3 : 2)
        const numbers = twoLines ? row(panel) : line
        if (small) numbers.addSpacer()
        const quoteSize = small ? total === 1 ? 14 : total === 2 ? 12 : dense ? 9 : 10 : size
        label(numbers, budget.text, quoteSize, gold, true)
        if (roomy && o.price > 0) {
          panel.addSpacer(3)
          label(panel, '前收參考 ' + price(o.price), 12, muted)
        }
        continue
      }
      const tag = (conditional ? '條件' : '') + side
      const qty = (conditional ? '最多' : '') +
        (o.shares % 1000 === 0 ? o.shares / 1000 + '張' : o.shares + '股')
      const etf = isETF(o)
      const name = etf || !o.name ? o.ticker : o.name
      // One order can use the whole centre. With two, align the quantities
      // and keep each price or condition immediately below its own order.
      if (small && total === 1) {
        const heading = row(widget)
        badge(heading, tag, color, 11)
        heading.addSpacer(6)
        label(heading, name, 16, white, true)
        heading.addSpacer()
        if (!etf && o.name) label(heading, o.ticker, 11, muted)
        widget.addSpacer(6)
        const line = row(widget)
        label(line, qty, qty.length > 5 ? 17 : 21, white, true)
        line.addSpacer()
        const waitingForOpen = o.kind === 'open' && !o.opening && o.price > 0
        label(line, waitingForOpen ? '開盤價' : priceLabel(o), 12, conditional ? gold : white, true)
        if (waitingForOpen) {
          widget.addSpacer(4)
          label(widget, '前收 ' + price(o.price) + ' · 供參考', 11, muted)
        }
        if (conditional && o.note) {
          widget.addSpacer(5)
          label(widget, o.note, 10, muted, false, 2)
        }
        continue
      }
      if (small) {
        const pair = total === 2
        if (index && pair) {
          divider()
          widget.addSpacer()
        }
        const mainSize = pair ? 14 : dense ? 10.5 : 12
        const subSize = pair ? 10.5 : dense ? 9 : 10
        const line = row(widget)
        badge(line, side, color, pair ? 11 : 10)
        line.addSpacer(5)
        label(line, name, mainSize, white, true)
        line.addSpacer()
        label(line, qty, mainSize, white, true)
        if (pair) widget.addSpacer(2)
        const sub = row(widget)
        sub.addSpacer(pair ? 24 : 19)
        label(sub, conditional ? tag : etf ? 'ETF' : o.ticker, subSize, conditional ? gold : muted, conditional)
        sub.addSpacer()
        label(sub, priceLabel(o), subSize, conditional ? gold : muted, true)
        continue
      }
      const panel = roomy ? widget.addStack() : widget
      if (roomy) {
        panel.layoutVertically()
        panel.backgroundColor = new Color('#263653', 0.64)
        panel.cornerRadius = 11
        panel.setPadding(6, 10, 6, 10)
      }
      const line = row(panel)
      const spacious = !large && total <= 2
      const size = large || spacious ? 15 : 12
      badge(line, tag, color, large || spacious ? 12 : 10)
      line.addSpacer(7)
      label(line, o.ticker, etf ? size : size - 0.5, etf ? white : muted, true)
      if (o.name && (!etf || large)) {
        line.addSpacer(6)
        label(line, o.name, size, white, true)
      }
      line.addSpacer()
      label(line, qty, size, white, true)
      if (large) {
        panel.addSpacer(roomy ? 5 : 1)
        const details = row(panel)
        label(details, priceLabel(o), roomy ? 13 : 11, conditional ? gold : white, true)
        if (o.price > 0) {
          details.addSpacer(9)
          label(details, '前收 ' + price(o.price), roomy ? 13 : 11, muted)
        }
        if (o.note) {
          if (roomy) {
            panel.addSpacer(3)
            label(panel, o.note, 12, muted)
          } else {
            details.addSpacer(9)
            label(details, o.note, 11, muted)
          }
        }
      } else {
        const quote = row(line)
        quote.size = new Size(spacious ? 102 : 91, 0)
        quote.addSpacer()
        label(quote, priceLabel(o), spacious ? 12 : 11, conditional ? gold : muted, true)
      }
    }
    widget.addSpacer()
  }

  const footer = row(widget)
  if (status === 'empty' && signal) label(footer, date(signal) + ' 收盤', small ? 10 : 12, muted)
  if (small && reference) {
    label(footer, '僅供參考', 10, gold, true)
    footer.addSpacer()
  }
  if (total && !large && hidden) {
    label(footer, '另有 ' + hidden + ' 筆', small ? 10 : 11, gold, true)
  } else if (total && small && !reference) {
    if (sells.length) label(footer, '賣出 ' + sells.length, 10, green, true)
    if (sells.length && buys.length) footer.addSpacer(7)
    if (buys.length) label(footer, '買入 ' + buys.length, 10, red, true)
  }
  if (!small && total) {
    if (!large && !hidden) {
      label(footer, '賣出 ' + sells.length, 11, green, true)
      footer.addSpacer(12)
      label(footer, '買入 ' + buys.length, 11, red, true)
    } else if (large && signal) {
      label(footer, date(signal) + ' 收盤策略', 12, muted)
    }
  }
  footer.addSpacer()
  if (updated && !(small && reference && hidden)) {
    // Make consecutive reads within one minute visible. The tail card above
    // always shows the server's trial time, never the phone's display time.
    const read = interactive ? taipeiTime(Date.now()) : updated
    label(footer, read + (small ? '' : interactive ? ' 讀取' : ' 更新'), large ? 12 : small ? 10 : 11, muted)
  }
  return widget
}

if (context) {
  const data = await loadOrders(slot)
  const widget = renderStrategy(data, config.widgetFamily)
  const run = URLScheme.forRunningScript()
  const action = data.status === 'setup' ? 'pair' : 'orders'
  widget.url = run + (run.includes('?') ? '&' : '?') + 'slot=' + (validSlot(slot) ? slot : '1') + '&view=' + action
  // iOS schedules automatic updates independently of a manual refresh.
  const now = Date.now()
  const {start, end, close} = taipeiWindow(now)
  const next = now < start ? start : now < end ? end : now < close ? close : Infinity
  const interval = now >= start && now < end ? 60000 : 15 * 60000
  widget.refreshAfterDate = new Date(Math.min(now + interval, next))
  Script.setWidget(widget)
} else if (query.view === 'orders' && validSlot(slot)) {
  await showOrders(slot)
} else if (query.view === 'pair' && validSlot(slot)) {
  await connect(slot)
} else {
  await settings(slot)
}
Script.complete()
