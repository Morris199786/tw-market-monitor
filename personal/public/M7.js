// Variables used by Scriptable.
// icon-color: deep-blue; icon-glyph: chart-line;
// M7 個人策略 · iPhone 主畫面小工具 · 1.3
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
    r.headers = {Authorization: 'Bearer ' + value}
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

async function showOrders(n) {
  const data = await loadOrders(n)
  if (data.status === 'review') return notice('請核對預算', data.message || '請到 LINE Tool 核對委買上限與預算。')
  if (!data.session) return notice('暫時無法讀取', data.message)
  const titles = {ready:'待買賣', reference:'試算，僅供參考', done:'已全數回報', empty:data.message || '本日無買賣', waiting:'等待收盤策略'}
  const table = new UITable()
  table.showSeparators = true
  const header = new UITableRow()
  header.isHeader = true
  header.height = 70
  header.addText(data.session + '  ' + data.model, titles[data.status] + '  ·  帳戶 ' + n + '  ·  ' + data.updated + ' 更新')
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
    const cell = row.addText(tag + (buy ? '買入 ' : '賣出 ') + o.ticker + ' ' + o.name + '  ' + o.shares + ' 股',
      when + (o.price ? '  ·  前收 ' + o.price : '') + '\n' + o.note)
    cell.titleColor = new Color(buy ? '#DE5053' : '#179C75')
    table.addRow(row)
  }
  await table.present(false)
}

async function settings(n) {
  if (!validSlot(n)) return notice('請確認參數', 'Parameter 請留空或填 1 到 9。')
  if (!Keychain.contains(key(n))) return connect(n)
  const a = new Alert()
  a.title = 'M7 個人策略'
  a.message = '帳戶 ' + n + ' · 主畫面僅列剩餘買賣'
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
  const header = row(widget)
  const number = data.slot && data.slot !== '1' ? ' #' + data.slot : ''
  label(header, model ? (small ? '' : mode) + model + number : '交易計畫', large ? 18 : dense ? 12 : small ? 14 : 15, gold, true)
  header.addSpacer()
  if (reference && !small) {
    label(header, '僅供參考', large ? 13 : 11, gold, true)
    header.addSpacer()
  }
  if (day) label(header, day, large ? 15 : small ? 11 : 13, white)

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
      const side = buy ? '買' : '賣'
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
    label(footer, updated + (small ? '' : ' 更新'), large ? 12 : small ? 10 : 11, muted)
  }
  return widget
}

if (context) {
  const data = await loadOrders(slot)
  const widget = renderStrategy(data, config.widgetFamily)
  const run = URLScheme.forRunningScript()
  const action = data.status === 'setup' ? 'pair' : 'orders'
  widget.url = run + (run.includes('?') ? '&' : '?') + 'slot=' + (validSlot(slot) ? slot : '1') + '&view=' + action
  // iOS decides the actual refresh time. Tapping opens a fresh read immediately.
  const now = Date.now()
  const taipei = new Date(now + 8 * 3600000)
  const minutes = taipei.getUTCHours() * 60 + taipei.getUTCMinutes()
  const delay = minutes < 810 ? Math.min(15, 810 - minutes) : 15
  widget.refreshAfterDate = new Date(now + delay * 60000)
  Script.setWidget(widget)
} else if (query.view === 'orders' && validSlot(slot)) {
  await showOrders(slot)
} else if (query.view === 'pair' && validSlot(slot)) {
  await connect(slot)
} else {
  await settings(slot)
}
Script.complete()
