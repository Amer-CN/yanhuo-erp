import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { TriangleAlert } from 'lucide-react';
import type { StocktakeSnapshot, StocktakeResult } from '../db/stocktake';
import { readStocktakeSnapshot, saveStocktake, StocktakeError } from '../db/stocktake';
import { qtyToStr } from '../db/util';
import { Btn, Field, type Done } from './kit';
import { parseStocktakeCount } from './stocktakeInput';

type SnapshotQuery = { kind: 'ready'; snapshot: StocktakeSnapshot } | { kind: 'error'; error: unknown };

function describeError(error: unknown): string {
  if (error instanceof StocktakeError) {
    if (error.code === 'PRODUCT_UNAVAILABLE') return '这个商品已删除或停用，不能继续盘点。请关闭后到商品管理核对。';
    if (error.code === 'STOCK_CHANGED') return '账面库存已变化，请重新核对后再保存。';
    return error.message;
  }
  return `暂时读不到库存：${error instanceof Error ? error.message : '请重试'}`;
}

function sameSnapshot(left: StocktakeSnapshot, right: StocktakeSnapshot): boolean {
  return (
    left.fingerprint === right.fingerprint &&
    left.qtyBase === right.qtyBase &&
    left.boxQty === right.boxQty &&
    left.unitBase === right.unitBase &&
    left.dataGeneration === right.dataGeneration
  );
}

export default function StocktakeForm({
  productId,
  deviceId,
  busy,
  runMutation,
  onSaved,
  onDone
}: {
  productId: string;
  deviceId: string;
  busy: boolean;
  /** Resolves true only if this task passed the shared submit guard and completed. */
  runMutation: (task: () => Promise<void>) => Promise<boolean>;
  onSaved: () => void;
  onDone: Done;
}) {
  const query = useLiveQuery<SnapshotQuery>(async () => {
    try {
      return { kind: 'ready', snapshot: await readStocktakeSnapshot(productId) };
    } catch (error) {
      return { kind: 'error', error };
    }
  }, [productId]);

  const [baseline, setBaseline] = useState<StocktakeSnapshot | null>(null);
  const [boxText, setBoxText] = useState('');
  const [looseText, setLooseText] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [recheckError, setRecheckError] = useState<string | null>(null);
  const [recheckRequired, setRecheckRequired] = useState(false);
  const [generationInvalid, setGenerationInvalid] = useState(false);
  const [manualVerified, setManualVerified] = useState(false);
  const [pending, setPending] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    if (query?.kind !== 'ready') return;
    setManualVerified(false);
    if (baseline === null) setBaseline(query.snapshot);
  }, [query, baseline]);

  const latest = query?.kind === 'ready' ? query.snapshot : manualVerified ? baseline : null;
  const unavailable =
    query?.kind === 'error' && query.error instanceof StocktakeError && query.error.code === 'PRODUCT_UNAVAILABLE';
  const generationChanged = Boolean(
    generationInvalid || (baseline && latest && baseline.dataGeneration !== latest.dataGeneration)
  );
  const stale = Boolean(
    recheckRequired || generationChanged || (baseline && latest && !sameSnapshot(baseline, latest))
  );
  const unitBase = baseline?.unitBase ?? latest?.unitBase ?? '';
  const boxQty = baseline?.boxQty ?? latest?.boxQty ?? 0;
  const count = baseline ? parseStocktakeCount(boxText, looseText, baseline.boxQty) : { status: 'empty' as const };
  let difference: bigint | null = null;
  let differenceUnsafe = false;
  if (count.status === 'valid' && baseline) {
    difference = BigInt(count.qtyBase) - BigInt(baseline.qtyBase);
    differenceUnsafe = difference > BigInt(Number.MAX_SAFE_INTEGER) || difference < -BigInt(Number.MAX_SAFE_INTEGER);
  }

  const recheck = async () => {
    if (busy || pending || rechecking || unavailable) return;
    setRechecking(true);
    setRecheckError(null);
    try {
      const fresh = await readStocktakeSnapshot(productId);
      if (baseline && fresh.dataGeneration !== baseline.dataGeneration) {
        setGenerationInvalid(true);
        setRecheckRequired(true);
        setManualVerified(false);
        setRecheckError('账本已恢复或更换。请关闭这次盘点后重新打开；当前填写的实物数量仍保留。');
        return;
      }
      setBaseline(fresh);
      setManualVerified(true);
      setRecheckRequired(false);
      setFormError(null);
    } catch (error) {
      setRecheckError(describeError(error));
      if (error instanceof StocktakeError && error.code === 'STOCK_CHANGED') setRecheckRequired(true);
    } finally {
      setRechecking(false);
    }
  };

  const submit = async () => {
    if (
      submitting.current ||
      busy ||
      pending ||
      !baseline ||
      count.status !== 'valid' ||
      differenceUnsafe ||
      stale ||
      unavailable
    )
      return;
    submitting.current = true;
    setPending(true);
    setFormError(null);
    const outcome: { result: StocktakeResult | null } = { result: null };
    try {
      const completed = await runMutation(async () => {
        outcome.result = await saveStocktake({ expected: baseline, actualQtyBase: count.qtyBase }, deviceId);
      });
      if (!completed || !outcome.result) return;
      onDone(outcome.result.status === 'unchanged' ? '数量一致，无需调整' : '已保存盘点调整');
      onSaved();
    } catch (error) {
      const generationMismatch = Boolean(
        error && typeof error === 'object' && 'code' in error && error.code === 'SYNC_GENERATION_MISMATCH'
      );
      if (generationMismatch) {
        setGenerationInvalid(true);
        setRecheckRequired(true);
        setManualVerified(false);
        setRecheckError('账本已恢复或更换。请关闭这次盘点后重新打开；当前填写的实物数量仍保留。');
        setFormError(null);
      } else {
        setFormError(
          error instanceof StocktakeError
            ? describeError(error)
            : `没记上：${error instanceof Error ? error.message : '请检查后重试'}`
        );
        if (error instanceof StocktakeError && error.code === 'STOCK_CHANGED') setRecheckRequired(true);
      }
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  if (!baseline && !query) {
    return (
      <p className="tiny-text stocktake-loading" role="status">
        正在读取当前库存…
      </p>
    );
  }

  if (!baseline && query?.kind === 'error') {
    return (
      <div className="page-stack stocktake-form">
        <p className="glass-hint glass-hint--error" role="alert">
          {describeError(query.error)}
        </p>
        {!unavailable ? (
          <Btn block={false} variant="secondary" size="sm" onClick={() => void recheck()}>
            重新读取
          </Btn>
        ) : null}
      </div>
    );
  }

  const bookQty = latest?.qtyBase ?? baseline?.qtyBase ?? 0;
  const validationMessage =
    count.status === 'invalid' ? count.message : differenceUnsafe ? '盘点差额超出安全范围，请核对实物数量' : null;
  const unavailableMessage = unavailable ? describeError(query.error) : null;
  const canSubmit = Boolean(
    baseline &&
    latest &&
    (query?.kind === 'ready' || manualVerified) &&
    count.status === 'valid' &&
    !differenceUnsafe &&
    !stale &&
    !unavailable &&
    !busy &&
    !pending
  );

  return (
    <div className="page-stack stocktake-form">
      <div className="stocktake-book" aria-live="polite">
        <span className="muted-text">当前账面库存</span>
        <strong>
          {baseline ? qtyToStr(bookQty, latest?.boxQty ?? boxQty, latest?.unitBase ?? unitBase) : '读取中…'}
        </strong>
      </div>

      {stale ? (
        <div className="stocktake-stale" role="alert">
          <TriangleAlert size={18} aria-hidden="true" />
          <div className="grow">
            <strong>账面库存已变化，请重新核对</strong>
            {generationChanged ? (
              <p className="tiny-text">账本已恢复或更换。请关闭这次盘点后重新打开；当前填写的实物数量仍保留。</p>
            ) : baseline && latest && (baseline.boxQty !== latest.boxQty || baseline.unitBase !== latest.unitBase) ? (
              <p className="tiny-text">
                商品规格已改变：1 箱 {baseline.boxQty}
                {baseline.unitBase} → 1 箱 {latest.boxQty}
                {latest.unitBase}。重新核对后再确认实数。
              </p>
            ) : (
              <p className="tiny-text">你填的实物数量还在，重新核对会按最新账面重新计算，不会自动保存。</p>
            )}
          </div>
          {!generationChanged ? (
            <Btn
              block={false}
              variant="secondary"
              size="sm"
              disabled={busy || pending || rechecking || unavailable}
              onClick={() => void recheck()}
            >
              {rechecking ? '读取中…' : '重新核对'}
            </Btn>
          ) : null}
        </div>
      ) : null}

      {unavailableMessage ? (
        <p className="glass-hint glass-hint--error" role="alert">
          {unavailableMessage}
        </p>
      ) : null}
      {query?.kind === 'error' && !unavailable && !manualVerified ? (
        <div className="stocktake-read-error" role="alert">
          <p className="glass-hint glass-hint--error">
            {formError ? '刚才没能保存，也暂时读不到最新库存。重新读取后才能重试。' : describeError(query.error)}
          </p>
          <Btn
            block={false}
            variant="secondary"
            size="sm"
            disabled={busy || pending || rechecking}
            onClick={() => void recheck()}
          >
            {rechecking ? '读取中…' : '重新读取'}
          </Btn>
        </div>
      ) : null}
      {recheckError ? (
        <p className="glass-hint glass-hint--error" role="alert">
          {recheckError}
        </p>
      ) : null}

      <div className={boxQty > 1 ? 'stocktake-count-grid' : undefined} role="group" aria-label="实际数到的数量">
        {boxQty > 1 || boxText.trim() ? (
          <Field
            label={boxQty > 1 ? '整箱（箱）' : '旧整箱数量（箱）'}
            hint={boxQty > 1 ? `1 箱 = ${boxQty} ${unitBase}` : '商品规格已改变，请清空旧箱数并按实际单位填写'}
          >
            <input
              className="glass-input stocktake-count-input"
              inputMode="numeric"
              value={boxText}
              disabled={busy || pending || unavailable}
              onChange={(event) => {
                setBoxText(event.target.value);
                setFormError(null);
              }}
            />
          </Field>
        ) : null}
        <Field
          label={boxQty > 1 ? `散件（${unitBase}）` : `实际数量（${unitBase || '个'}）`}
          hint={boxQty > 1 ? '零散的货另填这里' : '按实际数到的数量填写'}
        >
          <input
            className="glass-input stocktake-count-input"
            inputMode="numeric"
            value={looseText}
            disabled={busy || pending || unavailable}
            onChange={(event) => {
              setLooseText(event.target.value);
              setFormError(null);
            }}
          />
        </Field>
      </div>

      {validationMessage ? (
        <p className="glass-hint glass-hint--error" role="alert">
          {validationMessage}
        </p>
      ) : null}
      {formError ? (
        <p className="glass-hint glass-hint--error" role="alert">
          {formError}
        </p>
      ) : null}

      {difference !== null && !differenceUnsafe && !stale ? (
        <p
          className={`stocktake-difference${difference < 0n ? ' stocktake-difference--loss' : difference > 0n ? ' stocktake-difference--more' : ' stocktake-difference--same'}`}
          role="status"
          aria-live="polite"
        >
          {difference === 0n
            ? '与账面一致'
            : `比账面${difference < 0n ? '少' : '多'} ${qtyToStr(Number(difference < 0n ? -difference : difference), boxQty, unitBase)}`}
        </p>
      ) : null}

      <p className="tiny-text stocktake-guidance">新买的货请记进货，这样成本才算得准。</p>
      <Btn block onClick={() => void submit()} disabled={!canSubmit}>
        {unavailable ? '商品不可用' : pending || busy ? '保存中…' : '保存盘点'}
      </Btn>
    </div>
  );
}
