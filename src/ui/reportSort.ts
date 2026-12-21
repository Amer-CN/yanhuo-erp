export type SortKey = 'gross' | 'revenue' | 'qty';
export type SortDirection = 'ascending' | 'descending';

export type MarginSortState = {
  key: SortKey;
  direction: SortDirection;
};

export type SortableMargin = {
  grossFen: number;
  revenueFen: number;
  qtyBase: number;
  costIncomplete?: boolean;
};

const SORT_FIELDS: Record<SortKey, 'grossFen' | 'revenueFen' | 'qtyBase'> = {
  gross: 'grossFen',
  revenue: 'revenueFen',
  qty: 'qtyBase'
};

const SORT_LABELS: Record<SortKey, string> = {
  gross: '毛利',
  revenue: '销售额',
  qty: '数量'
};

/** 首次点击列按降序，同一列再次点击切换方向。 */
export function nextSortState(state: MarginSortState, key: SortKey): MarginSortState {
  if (state.key !== key) return { key, direction: 'descending' };
  return {
    key,
    direction: state.direction === 'descending' ? 'ascending' : 'descending'
  };
}

/** 缺成本行是风险提示，始终排在所有正常行之前。 */
export function sortMargins<T extends SortableMargin>(margins: readonly T[], state: MarginSortState): T[] {
  const field = SORT_FIELDS[state.key];
  const direction = state.direction === 'ascending' ? 1 : -1;
  return [...margins].sort((a, b) => {
    if (Boolean(a.costIncomplete) !== Boolean(b.costIncomplete)) {
      return a.costIncomplete ? -1 : 1;
    }
    return (a[field] - b[field]) * direction;
  });
}

export function sortAriaSort(state: MarginSortState, key: SortKey): SortDirection | 'none' {
  return state.key === key ? state.direction : 'none';
}

export function sortArrow(state: MarginSortState, key: SortKey): string {
  if (state.key !== key) return '';
  return state.direction === 'ascending' ? ' ↑' : ' ↓';
}

export function marginTableTitle(state: MarginSortState): string {
  const direction = state.direction === 'ascending' ? '升序' : '降序';
  return `单品（按${SORT_LABELS[state.key]}${direction}，成本待补置顶）`;
}
