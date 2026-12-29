// Accept a single symbol followed by one or more "price * quantity, paid/received"
// rows. Amounts are supplied by the operator, never calculated from a fee rate.
function units(raw, decimals) {
  const value = raw.trim();
  if (!/^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) return null;
  const [whole, fraction = ''] = value.replaceAll(',', '').split('.');
  if (fraction.length > decimals) return null;
  const n = Number(whole + fraction.padEnd(decimals, '0'));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function parseRow(row) {
  if (row.length > 160) return null;
  const fields = row.split(/[*×xX]/);
  if (fields.length !== 2) return null;
  const price = units(fields[0].replaceAll('，', ','), 6) / 1e6;
  if (!price) return null;
  const raw = fields[1].trim();
  const sale = raw.startsWith('-');
  const rest = sale ? raw.slice(1).trimStart() : raw;
  const choices = [];
  for (const match of rest.matchAll(/[,，]/g)) {
    const quantity = rest.slice(0, match.index).replaceAll('，', ',');
    const cents = units(rest.slice(match.index + 1).replaceAll('，', ','), 2);
    if (!cents) continue;
    // Either side may be in lots or shares. Decode lots as integer
    // thousandths so 0.001 represents exactly one share.
    for (const places of [3, 0]) {
      const shares = units(quantity, places);
      if (shares && price * shares * 100 <= Number.MAX_SAFE_INTEGER)
        choices.push({price, shares, cents, sale});
    }
  }
  // In "1,234,123,400" commas can be either separators or thousands marks.
  // Require a unique plausible unit and separator, even with fractional lots.
  // Never rewrite the operator's net amount.
  const plausible = choices.filter(({shares, cents}) => {
    const gross = price * shares * 100;
    return cents >= gross / 2 && cents <= gross * 2;
  });
  return plausible.length === 1 ? plausible[0] : null;
}

export function parseFills(text) {
  if (typeof text !== 'string' || text.length > 5000) return null;
  const [ticker, ...rows] = text.trim()
    .replace(/[０-９＊．Ａ-Ｚａ-ｚ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[－−﹣]/g, '-')
    .split(/\r\n?|\n/).map(s => s.trim());
  if (!/^(?:\d{4,6}|\d{5}[A-Z])$/.test(ticker) || !rows.length) return null;
  const lines = [];
  let shares = 0, cents = 0, sale;
  for (const row of rows) {
    const fill = parseRow(row);
    if (!fill || (lines.length && sale !== fill.sale)) return null;
    sale = fill.sale;
    shares += fill.shares;
    cents += fill.cents;
    if (!Number.isSafeInteger(shares) || !Number.isSafeInteger(cents) ||
        Math.round(cents / 100 * 100) !== cents) return null;
    lines.push({price:fill.price, shares:fill.shares, amount:fill.cents / 100});
  }
  return {ticker, lines, shares, amount:cents / 100, side:sale ? 'sell' : 'buy'};
}
