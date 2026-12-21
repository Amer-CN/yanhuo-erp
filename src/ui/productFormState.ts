import type { Category } from '../db/types';

export interface ProductFormValues {
  name: string;
  category: Category;
  unitBase: string;
  boxQty: string;
  price: string;
  negotiable: boolean;
}

export function isProductFormDirty(current: ProductFormValues, initial: ProductFormValues): boolean {
  return (Object.keys(initial) as (keyof ProductFormValues)[]).some((key) => current[key] !== initial[key]);
}
