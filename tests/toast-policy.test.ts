import { describe, expect, it } from 'vitest';
import { getToastPolicy, shouldSuppressToast } from '../src/ui/toastPolicy';

describe('toast policy', () => {
  it('keeps action feedback and errors until the user closes them', () => {
    expect(getToastPolicy('success', true)).toEqual({ autoDismissMs: null, closeable: true });
    expect(getToastPolicy('error', false)).toEqual({ autoDismissMs: null, closeable: true });
    expect(getToastPolicy('warning', false)).toEqual({ autoDismissMs: null, closeable: true });
  });

  it('allows ordinary actionless success feedback to auto dismiss', () => {
    expect(getToastPolicy('success', false)).toEqual({ autoDismissMs: 2600, closeable: false });
  });

  it('does not let an undo toast swallow a later error', () => {
    expect(
      shouldSuppressToast({ tone: 'success', actionLabel: '撤销' }, { tone: 'error', actionLabel: undefined })
    ).toBe(false);
  });

  it('does not let an undo toast swallow a warning either', () => {
    expect(
      shouldSuppressToast({ tone: 'success', actionLabel: '撤销' }, { tone: 'warning', actionLabel: undefined })
    ).toBe(false);
  });

  it('keeps an ordinary success behind an available undo action', () => {
    expect(
      shouldSuppressToast({ tone: 'success', actionLabel: '撤销' }, { tone: 'success', actionLabel: undefined })
    ).toBe(true);
  });
});
