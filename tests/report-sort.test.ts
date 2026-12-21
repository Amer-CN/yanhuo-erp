import { describe, expect, it } from 'vitest';
import {
  marginTableTitle,
  nextSortState,
  sortAriaSort,
  sortArrow,
  sortMargins,
  type MarginSortState,
  type SortKey
} from '../src/ui/reportSort';

type Row = {
  id: string;
  grossFen: number;
  revenueFen: number;
  qtyBase: number;
  costIncomplete?: boolean;
};

const rows: Row[] = [
  { id: 'normal-low', grossFen: 100, revenueFen: 500, qtyBase: 2 },
  { id: 'missing', grossFen: 900, revenueFen: 100, qtyBase: 9, costIncomplete: true },
  { id: 'normal-high', grossFen: 800, revenueFen: 300, qtyBase: 4 }
];

describe('单品表排序交互', () => {
  it('首次点击列按降序，同列再次点击切换升序，换列重新从降序开始', () => {
    const initial: MarginSortState = { key: 'gross', direction: 'descending' };

    expect(nextSortState(initial, 'gross')).toEqual({ key: 'gross', direction: 'ascending' });
    expect(nextSortState({ key: 'gross', direction: 'ascending' }, 'gross')).toEqual({
      key: 'gross',
      direction: 'descending'
    });
    expect(nextSortState(initial, 'revenue')).toEqual({ key: 'revenue', direction: 'descending' });
    expect(nextSortState({ key: 'revenue', direction: 'ascending' }, 'qty')).toEqual({
      key: 'qty',
      direction: 'descending'
    });
  });

  it.each([
    ['gross', ['missing', 'normal-high', 'normal-low'], ['missing', 'normal-low', 'normal-high']],
    ['revenue', ['missing', 'normal-low', 'normal-high'], ['missing', 'normal-high', 'normal-low']],
    ['qty', ['missing', 'normal-high', 'normal-low'], ['missing', 'normal-low', 'normal-high']]
  ] as const)('按%s 数值遵守当前方向且成本待补行始终置顶', (key, descendingIds, ascendingIds) => {
    const descending = sortMargins(rows, { key, direction: 'descending' });
    const ascending = sortMargins(rows, { key, direction: 'ascending' });

    expect(descending.map((row) => row.id)).toEqual(descendingIds);
    expect(ascending.map((row) => row.id)).toEqual(ascendingIds);
  });

  it('每个可排序列的 aria-sort、箭头和标题都准确反映当前列与方向', () => {
    const states: MarginSortState[] = [
      { key: 'gross', direction: 'descending' },
      { key: 'revenue', direction: 'ascending' },
      { key: 'qty', direction: 'descending' }
    ];

    for (const state of states) {
      const keys: SortKey[] = ['gross', 'revenue', 'qty'];
      for (const key of keys) {
        expect(sortAriaSort(state, key)).toBe(state.key === key ? state.direction : 'none');
        expect(sortArrow(state, key)).toBe(state.key === key ? (state.direction === 'ascending' ? ' ↑' : ' ↓') : '');
      }
      const label = state.key === 'gross' ? '毛利' : state.key === 'revenue' ? '销售额' : '数量';
      const direction = state.direction === 'ascending' ? '升序' : '降序';
      expect(marginTableTitle(state)).toBe(`单品（按${label}${direction}，成本待补置顶）`);
    }
  });
});
