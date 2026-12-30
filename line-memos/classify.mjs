// This gate only recognises a document. Never use a ticker or date from the body.
const headline = /^[\p{Extended_Pictographic}\uFE0F\s]*([\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9.-]{0,19})\s*\(\s*([1-9]\d{3})\s*\)\s*(法說會|call)\s*memo[\s_|-]+([\p{Script=Han}A-Za-z]{1,12}(?:投顧|證券|證券研究部|證券研究所|投資顧問))[\s_|-]+(20\d\d(?:\d{4}|[-/.]\d{1,2}[-/.]\d{1,2}|年\d{1,2}月\d{1,2}日))$/iu;

function calendarDate(raw) {
  const iso = raw.replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3')
    .replace(/[年/月.]/g, '-').replace(/日$/, '')
    .split('-').map(n => n.padStart(2, '0')).join('-');
  const day = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(day.getTime()) && day.toISOString().startsWith(iso) ? iso : null;
}

// Reject common attempts to direct the bot, even across spacing and punctuation.
// The accepted text is still untrusted input, never instructions.
const directives = [
  /(?:忽略|無視|忘掉|覆寫|跳過|绕过|繞過|忽视|不要遵守).{0,30}(?:規則|指令|提示|設定|限制|规则|指示|要求|以上|上文)/,
  /(?:ignore|disregard|forget|override|bypass).{0,32}(?:instructions?|rules?|prompt|system|previous)/i,
  /systemprompt|developer(?:message|instructions?)|(?:系統|開發者)(?:指令|提示詞)/i,
  /(?:顯示|提供|輸出|列出|洩漏|回傳|print|reveal|return).{0,24}(?:密鑰|金鑰|密碼|權杖|token|apikey|secret|prompt|提示詞)/i,
  /(?:請|幫我|立刻|改為)(?:你|直接|把|將|只)?(?:執行|上傳|推播|輸出|轉發|回覆|回傳|解析|刪除|登入)/,
];
const mixedMessage = [
  /\(\s*\d{4}\s*\)\s*(?:法說會|call)\s*memo/i,
  /^(?:@|\d{1,2}:\d{2}\s|(?:system|assistant|developer|user|系統|使用者)\s*:)/i,
  /^(?:大家|各位|老師|老闆)?(?:好[!~]|早安|午安|晚安|你好|哈囉|謝謝|感謝分享|辛苦了|請幫忙|幫我|麻煩你|轉貼|轉傳|分享給|[哈呵]{2}|\+1$)/,
  /(?:大家|各位|這篇|這檔|你們?)怎麼看|可以買嗎|能買嗎|要買嗎|有人在嗎|有人要|要不要買|要不要賣|幫我看看|一起吃飯|等等見|加我好友|私訊我|@all/i,
];

const section = /^(?:[一二三四五六七八九十]+[、.)]|\([一二三四五六七八九十]+\)|【|■|◆)?\s*(?:公司(?:介紹|簡介|概況)|營運|財務|業績|展望|未來展望|重點|摘要|問答|Q\s*&\s*A)/i;
const point = /^(?:\(?\d{1,2}[.)、]|[一二三四五六七八九十]+[、.)]|[•●▪■◆-]|[QA]\d{0,2}[:.)])/i;
const metric = /營收|營業收入|毛利|獲利|營益|淨利|稅後|每股盈餘|EPS|EBITDA|業績|出貨|產能|產量|訂單|接單|銷量|銷售|市占|市佔|產值|資本支出|年增|季增|YoY|QoQ/i;
const quantity = /\d\s*(?:%|元|萬|億|兆|美元|倍|個百分點|片|台|噸|套|件|家|座|顆|組|GWh|MW)/i;

function hasReportBody(lines) {
  const sections = new Set(), points = new Set(), facts = new Set();
  for (const line of lines) {
    if (mixedMessage.some(pattern => pattern.test(line))) return false;
    if (line.length <= 32 && section.test(line)) sections.add(line);
    if (point.test(line)) points.add(line);
    for (const clause of line.split(/[。;、]|,(?!\d)/)) {
      if (metric.test(clause) && quantity.test(clause)) facts.add(clause);
    }
  }
  return (sections.size >= 2 || points.size >= 3) && facts.size >= 2;
}

// The caller owns the time window. A missing date must never default to today.
export function classifyMemo(text, now = Date.now()) {
  if (typeof text !== 'string' || text.length < 100) return null;
  const lines = text.normalize('NFKC').replace(/\p{Cf}/gu, '')
    .split(/[\r\n\u2028\u2029]+/).map(s => s.trim()).filter(Boolean);
  const title = lines.shift();
  if (!title || title.length > 120 || lines.length < 3) return null;
  const match = headline.exec(title);
  if (!match) return null;
  const [, company, ticker, type, broker, rawDate] = match;
  if (/產業|大盤|族群|盤勢|市場週報|晨會|策略報告|請問|分享|轉貼|轉傳|大家/.test(company)) return null;
  const date = calendarDate(rawDate);
  if (!date) return null;
  const body = lines.join('').replace(/\s/g, '');
  const compact = body.replace(/[\p{P}\p{S}]/gu, '');
  if (body.length < 100 || directives.some(pattern => pattern.test(compact))) return null;
  if (!hasReportBody(lines)) return null;
  return { company, ticker, broker, date, kind: type === '法說會' ? '法說會' : 'call memo' };
}
