import { describe, expect, it } from 'vitest';
import { isProductFormDirty, type ProductFormValues } from '../src/ui/productFormState';

describe('product form dirty state', () => {
  it('detects every field changed from the form defaults', () => {
    const initial: ProductFormValues = {
      name: '',
      category: '炮',
      unitBase: '个',
      boxQty: '0',
      price: '',
      negotiable: true
    };

    expect(isProductFormDirty(initial, initial)).toBe(false);
    const edits: ProductFormValues[] = [
      { ...initial, name: '大地红' },
      { ...initial, category: '烟花' },
      { ...initial, unitBase: '挂' },
      { ...initial, boxQty: '12' },
      { ...initial, price: '12.50' },
      { ...initial, negotiable: false }
    ];

    for (const edited of edits) expect(isProductFormDirty(edited, initial)).toBe(true);
    expect(isProductFormDirty({ ...initial, name: '大地红', price: '12.50' }, initial)).toBe(true);
  });
});
