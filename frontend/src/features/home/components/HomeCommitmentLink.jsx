import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "../../../shared/localization/useLocale";
import StatusMessage from "../../../shared/ui/StatusMessage";
import { commitmentsApi } from "../../commitments/api/commitmentsApi";
import { formatHomeDate, formatHomeProjectionAmount } from "../utils/homePresentation";

// The due slot is gone or the commitment can't take a payment: nothing to choose any more.
const TERMINAL_CODES = new Set(["commitment_not_found", "commitment_not_active", "payment_slot_unavailable"]);
const KNOWN_CODES = new Set([...TERMINAL_CODES, "payment_expense_unavailable", "payment_conflict",
  "payment_request_invalid", "payment_date_invalid"]);

const errorCode = (error) => error?.response?.data?.code;
// No answer, or a server failure: the link may or may not have been saved.
const isUnknown = (error) => !error?.response || error.response.status >= 500;

// Link-a-transaction picker for one due recurring expense. It reads candidates only when mounted,
// so Home's own load is unchanged. It never refreshes Home; the page does that after it closes.
export default function HomeCommitmentLink({ item, onLinked, onClose }) {
  const { t } = useTranslation("home");
  const { locale } = useLocale();
  const area = useRef(null);
  const messageRef = useRef(null);
  const [candidates, setCandidates] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [selected, setSelected] = useState(null);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState(null); // { code } | { unknown: true }
  const alive = useRef(true);
  const name = item.commitmentName;

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const { data } = await commitmentsApi.getPaymentCandidates(item.commitmentId, item.slotAnchor);
      if (!alive.current) return;
      setCandidates(Array.isArray(data?.candidates) ? data.candidates : []);
      setSelected((current) => (data?.candidates ?? []).some((c) => c.expenseId === current) ? current : null);
      setProblem(null);
    } catch (error) {
      if (alive.current) setLoadError(errorCode(error) ?? "request_failed");
    }
  }, [item.commitmentId, item.slotAnchor]);

  useEffect(() => {
    alive.current = true;
    area.current?.focus();
    load();
    return () => { alive.current = false; };
  }, [load]);
  useEffect(() => { if (problem || loadError) messageRef.current?.focus(); }, [problem, loadError]);

  async function submit() {
    if (pending || selected === null || problem?.unknown) return;
    setPending(true);
    setProblem(null);
    try {
      await commitmentsApi.linkPayment(item.commitmentId, { expenseId: selected, slotAnchor: item.slotAnchor });
      onLinked(selected);
    } catch (error) {
      if (!alive.current) return;
      setProblem(isUnknown(error) ? { unknown: true } : { code: errorCode(error) ?? "request_failed" });
    } finally {
      if (alive.current) setPending(false);
    }
  }

  const copy = (code) => t(`attention.commitmentLinkErrors.${KNOWN_CODES.has(code) || code === "request_failed" ? code : "request_failed"}`);
  const cancel = <button type="button" className="button-ghost" onClick={onClose}>{t("attention.linkCancel")}</button>;
  const failure = loadError ?? problem?.code;
  const message = problem?.unknown ? t("attention.commitmentLinkUnknown") : failure ? copy(failure) : null;
  const terminal = TERMINAL_CODES.has(failure);
  const chosen = candidates?.find((candidate) => candidate.expenseId === selected);

  let body;
  if (terminal) body = <div className="inline-actions">{cancel}</div>;
  else if (candidates === null && !loadError) body = <StatusMessage>{t("attention.commitmentLinkLoading")}</StatusMessage>;
  else if (candidates === null) body = <div className="inline-actions">
    <button type="button" onClick={load}>{t("attention.linkRetry")}</button>{cancel}</div>;
  else if (candidates.length === 0) body = <>
    <StatusMessage>{t("attention.commitmentLinkNone")}</StatusMessage>
    <div className="inline-actions"><button type="button" onClick={load}>{t("attention.checkAgain")}</button>{cancel}</div></>;
  else body = <>
    <fieldset disabled={pending}>
      <legend>{t("attention.commitmentLinkLegend", { name })}</legend>
      {candidates.map((candidate) => <label key={candidate.expenseId} className="home-commitment-link__option">
        <input type="radio" name={`commitment-link-${item.commitmentId}`} checked={selected === candidate.expenseId}
          onChange={() => setSelected(candidate.expenseId)} />
        {" "}{[formatHomeDate(candidate.date, locale) ?? candidate.date, candidate.description,
          formatHomeProjectionAmount(candidate.amount, locale) ?? candidate.amount].join(" · ")}
        {!candidate.isAmountExpected && <> · <em>{t("attention.commitmentLinkAmountDiffers")}</em></>}
      </label>)}
    </fieldset>
    {chosen && !chosen.isAmountExpected && <StatusMessage tone="warning">{t("attention.commitmentLinkAmountWarning")}</StatusMessage>}
    <div className="inline-actions">
      <button type="button" disabled={pending || selected === null || Boolean(problem?.unknown)} onClick={submit}>
        {t("attention.commitmentLinkSubmit")}</button>
      {(problem?.unknown || problem?.code) && <button type="button" disabled={pending} onClick={load}>{t("attention.checkAgain")}</button>}
      {cancel}
    </div></>;

  return <div ref={area} tabIndex={-1} className="home-commitment-link" role="group"
    aria-label={t("attention.commitmentLinkFor", { name })}>
    {message && <StatusMessage tone="danger" ref={messageRef} tabIndex={-1}>{message}</StatusMessage>}
    {body}
  </div>;
}
