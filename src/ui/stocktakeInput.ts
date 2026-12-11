export type StocktakeCountParseResult =
  { status: 'empty' } | { status: 'invalid'; message: string } | { status: 'valid'; qtyBase: number };

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const INVALID_COUNT = '数量填非负整数，不能有小数或文字';
const TOO_LARGE = '数量超出安全范围，请核对';

function parseCountField(text: string): bigint | null | 'invalid' {
  const ascii = text.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0)).trim();
  if (!ascii) return null;
  if (!/^\d+$/.test(ascii)) return 'invalid';
  const normalized = ascii.replace(/^0+(?=\d)/, '');
  if (normalized.length > 16) return 'invalid';
  const quantity = BigInt(normalized);
  return quantity <= MAX_SAFE_BIGINT ? quantity : 'invalid';
}

export function parseStocktakeCount(boxText: string, looseText: string, boxQty: number): StocktakeCountParseResult {
  if (!Number.isSafeInteger(boxQty) || boxQty < 0)
    return { status: 'invalid', message: '商品整箱换算无效，请到商品管理核对' };
  if (boxQty <= 1 && boxText.trim()) return { status: 'invalid', message: '此商品没有整箱换算，请按散件数量填写' };

  const boxes = boxQty > 1 ? parseCountField(boxText) : null;
  const loose = parseCountField(looseText);
  if (boxes === 'invalid' || loose === 'invalid') return { status: 'invalid', message: INVALID_COUNT };
  if (boxes === null && loose === null) return { status: 'empty' };

  const total = (boxes ?? 0n) * BigInt(boxQty > 1 ? boxQty : 0) + (loose ?? 0n);
  if (total > MAX_SAFE_BIGINT) return { status: 'invalid', message: TOO_LARGE };
  return { status: 'valid', qtyBase: Number(total) };
}
