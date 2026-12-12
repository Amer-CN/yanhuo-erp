import { describe, expect, it } from 'vitest';
import { parseStocktakeCount } from '../src/ui/stocktakeInput';

describe('parseStocktakeCount', () => {
  it.each([
    ['2 boxes and 3 loose units', '2', '3', 10, { status: 'valid', qtyBase: 23 }],
    ['explicit zero loose units', '', '0', 10, { status: 'valid', qtyBase: 0 }],
    ['only whole boxes', '1', '', 10, { status: 'valid', qtyBase: 10 }],
    ['only loose units without a box conversion', '', '５', 0, { status: 'valid', qtyBase: 5 }],
    ['whitespace around a number', ' 2 ', ' 3 ', 10, { status: 'valid', qtyBase: 23 }],
    ['one box unit is displayed as loose units', '', '4', 1, { status: 'valid', qtyBase: 4 }]
  ])('%s', (_name, boxes, loose, boxQty, expected) => {
    expect(parseStocktakeCount(boxes, loose, boxQty)).toEqual(expected);
  });

  it('requires at least one entered count field', () => {
    expect(parseStocktakeCount('', '', 10)).toEqual({ status: 'empty' });
    expect(parseStocktakeCount('  ', '  ', 0)).toEqual({ status: 'empty' });
  });

  it.each(['-2', '1.5', '1e3', '12abc', '1,000', '10000000000000000'])(
    'rejects malformed or unsafe loose count %s',
    (value) => {
      expect(parseStocktakeCount('', value, 10).status).toBe('invalid');
    }
  );

  it.each(['-2', '1.5', '1e3', '12abc', '1,000', '10000000000000000'])(
    'rejects malformed or unsafe box count %s',
    (value) => {
      expect(parseStocktakeCount(value, '', 10).status).toBe('invalid');
    }
  );

  it('rejects a total that exceeds the safe integer range', () => {
    expect(parseStocktakeCount(String(Number.MAX_SAFE_INTEGER), '1', 10).status).toBe('invalid');
  });

  it('rejects a box count when no box conversion is configured', () => {
    expect(parseStocktakeCount('1', '2', 0).status).toBe('invalid');
  });

  it('rejects a malformed conversion factor', () => {
    for (const boxQty of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(parseStocktakeCount('', '2', boxQty).status).toBe('invalid');
    }
  });
});
