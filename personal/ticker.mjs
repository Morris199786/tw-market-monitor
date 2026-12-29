// Security identifiers are strings. Convert full-width letters and digits only,
// so paste errors such as superscript quantities cannot become a valid ticker.
export function normalizeTicker(raw){
 return typeof raw==='string'?raw.trim().replace(/[０-９Ａ-Ｚａ-ｚ]/g,c=>String.fromCharCode(c.charCodeAt(0)-0xFEE0)).toUpperCase():'';
}
// This is the allowed ledger format, not a strategy or exchange eligibility check.
export const validTicker=t=>typeof t==='string'&&/^(?:\d{4,6}|00\d{3}[A-Z])$/.test(t);
// Retain the original tax treatment of all previously accepted numeric tickers.
export const etfTaxDefault=t=>typeof t==='string'&&/^(?:0050|00\d{3}[A-Z])$/.test(t);
