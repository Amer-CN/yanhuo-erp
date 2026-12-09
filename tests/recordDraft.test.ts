import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  claimDraftOwner,
  clearDraft,
  clearDraftForOwner,
  clearRecoveryDraft,
  releaseDraftOwner,
  draftKey,
  loadDraft,
  loadRecoveryDraft,
  saveDraft,
  saveRecoveryDraft,
  type RecordDraft,
  type RecoveryDraft
} from '../src/ui/recordDraft';

const draft = (overrides: Partial<RecordDraft> = {}): RecordDraft => ({
  payMethod: 'cash', operator: '001', note: '', lines: [], ...overrides
});

const storage = new Map<string, string>();
let failSetItem = false;
const localStore = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (failSetItem) throw new Error('storage full');
    storage.set(key, String(value));
  },
  removeItem: (key: string) => { storage.delete(key); },
  clear: () => storage.clear()
};

beforeEach(() => {
  storage.clear();
  failSetItem = false;
  vi.stubGlobal('localStorage', localStore);
});
afterEach(() => vi.unstubAllGlobals());

describe('record draft persistence identity', () => {
  it('reports when the durable draft write fails', () => {
    failSetItem = true;

    expect(saveDraft(draft({ commandId: 'unpersisted-command', note: 'sale' }), draftKey('new'))).toBe(false);
  });

  it('upgrades a legacy persisted draft with a stable command id', () => {
    const key = draftKey('new');
    localStorage.setItem(key, JSON.stringify(draft({ note: 'unfinished sale' })));

    const upgraded = loadDraft(key);
    expect(upgraded?.commandId).toEqual(expect.any(String));

    saveDraft(upgraded!, key);
    expect(loadDraft(key)?.commandId).toBe(upgraded?.commandId);
  });

  it('assigns distinct command ids to independent legacy drafts and preserves an existing id', () => {
    const patchA = draftKey('patch', undefined, 'session-a');
    const patchB = draftKey('patch', undefined, 'session-b');
    localStorage.setItem(patchA, JSON.stringify(draft({ sessionId: 'session-a', note: 'A' })));
    localStorage.setItem(patchB, JSON.stringify(draft({ sessionId: 'session-b', note: 'B' })));

    const a = loadDraft(patchA)!;
    const b = loadDraft(patchB)!;
    expect(a.commandId).toEqual(expect.any(String));
    expect(b.commandId).toEqual(expect.any(String));
    expect(a.commandId).not.toBe(b.commandId);
    expect(loadDraft(patchA)?.commandId).toBe(a.commandId);
  });
  it('saving new, edit and two patch targets never overwrites another mode or target', () => {
    saveDraft(draft({ note: 'new' }), draftKey('new'));
    saveDraft(draft({ orderId: 'a', note: 'edit' }), draftKey('edit', 'a'));
    saveDraft(draft({ sessionId: 'a', note: 'patch A' }), draftKey('patch', undefined, 'a'));
    saveDraft(draft({ sessionId: 'b', note: 'patch B' }), draftKey('patch', undefined, 'b'));
    expect(loadDraft('yh-record-draft:new')?.note).toBe('new');
    expect(loadDraft('yh-record-draft:edit:a')?.note).toBe('edit');
    expect(loadDraft('yh-record-draft:patch:a')?.note).toBe('patch A');
    expect(loadDraft('yh-record-draft:patch:b')?.note).toBe('patch B');
  });

  it('loads only a nonempty draft from its exact target key and clear leaves other targets alone', () => {
    const editA = draft({ orderId: 'order-a', note: 'unfinished A' });
    const editB = draft({ orderId: 'order-b', note: 'unfinished B' });
    saveDraft(editA, draftKey('edit', 'order-a'));
    saveDraft(editB, draftKey('edit', 'order-b'));

    expect(loadDraft(draftKey('edit', 'order-a'))).toMatchObject({ orderId: 'order-a', note: 'unfinished A' });
    expect(loadDraft(draftKey('edit', 'edit-other'))).toBeNull();
    clearDraft(draftKey('edit', 'order-a'));
    expect(loadDraft(draftKey('edit', 'order-a'))).toBeNull();
    expect(loadDraft(draftKey('edit', 'order-b'))).toMatchObject({ orderId: 'order-b', note: 'unfinished B' });
  });

  it('retains a target-verified recovery and rejects mismatched target identity', () => {
    const recovery: RecoveryDraft = {
      mode: 'patch', sessionId: 'session-a', draft: draft({ sessionId: 'session-a', note: 'saved' }), reason: 'session closed'
    };
    expect(saveRecoveryDraft(recovery)).toBe(true);
    expect(loadRecoveryDraft()).toMatchObject({ mode: 'patch', sessionId: 'session-a' });
    localStorage.setItem('yh-record-recovery', JSON.stringify({
      ...recovery, draft: { ...recovery.draft, sessionId: 'session-b' }
    }));
    expect(loadRecoveryDraft()).toBeNull();
    expect(clearRecoveryDraft()).toBe(true);
    expect(loadRecoveryDraft()).toBeNull();
  });

  it('does not let a retired editor owner clear the newer owner’s draft', () => {
    const key = draftKey('new');
    const oldOwner = claimDraftOwner(key);
    saveDraft(draft({ note: 'submitted-A' }), key);
    releaseDraftOwner(key, oldOwner);

    const newOwner = claimDraftOwner(key);
    saveDraft(draft({ note: 'newer-B' }), key);

    expect(clearDraftForOwner(key, oldOwner)).toBe(false);
    expect(loadDraft(key)?.note).toBe('newer-B');
    expect(clearDraftForOwner(key, newOwner)).toBe(true);
    expect(loadDraft(key)).toBeNull();
  });

  it('uses opaque ownership even when two drafts have identical content', () => {
    const key = draftKey('edit', 'same-order');
    const first = claimDraftOwner(key);
    saveDraft(draft({ note: 'same', orderId: 'same-order' }), key);
    const second = claimDraftOwner(key);
    releaseDraftOwner(key, first);
    expect(clearDraftForOwner(key, first)).toBe(false);
    expect(loadDraft(key)?.note).toBe('same');
    expect(clearDraftForOwner(key, second)).toBe(true);
    releaseDraftOwner(key, second);
  });

  it('reclaims a token after effect cleanup and fences different target keys independently', () => {
    const key = draftKey('patch', undefined, 'strict');
    const owner = claimDraftOwner(key);
    releaseDraftOwner(key, owner);
    expect(clearDraftForOwner(key, owner)).toBe(false);
    claimDraftOwner(key, owner);
    const otherKey = draftKey('patch', undefined, 'other');
    const otherOwner = claimDraftOwner(otherKey);
    saveDraft(draft({ note: 'other target' }), otherKey);
    expect(clearDraftForOwner(key, owner)).toBe(true);
    expect(loadDraft(otherKey)?.note).toBe('other target');
    expect(clearDraftForOwner(otherKey, otherOwner)).toBe(true);
    releaseDraftOwner(key, owner);
    releaseDraftOwner(otherKey, otherOwner);
  });

  it('keeps current-session behavior distinct from the draft key identity', () => {
    const draftA = draft({ sessionId: 'session-a', note: 'current continuous sale' });
    saveDraft(draftA, draftKey('new'));
    expect(loadDraft(draftKey('new'))).toMatchObject({ sessionId: 'session-a' });
    expect(draftKey('new')).toBe('yh-record-draft:new');
  });
});
