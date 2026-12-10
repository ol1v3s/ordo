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
// After an unclear result it offers Try again (the exact link that was sent) and Check again
// (looks for that exact link in the recurring expense's payments).
export default function HomeCommitmentLink({ item, onLinked, onClose }) {
  const { t } = useTranslation("home");
  const { locale } = useLocale();
  const area = useRef(null);
  const messageRef = useRef(null);
  const stillUnlinkedRef = useRef(null);
  const [candidates, setCandidates] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [selected, setSelected] = useState(null);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState(null); // { code } | { unknown: true }
  const [stillUnlinked, setStillUnlinked] = useState(false);
  const alive = useRef(true);
  const busy = useRef(false); // a Link, Try again or Check is waiting for an answer
  const sent = useRef(null); // the { expenseId, slotAnchor } the last Link sent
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
  useEffect(() => { if (stillUnlinked) stillUnlinkedRef.current?.focus(); }, [stillUnlinked]);

  // Runs one request at a time. Nothing happens once the picker has closed.
  async function whileWaiting(request) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await request();
    } finally {
      busy.current = false;
      if (alive.current) setPending(false);
    }
  }

  async function send(link) {
    try {
      await commitmentsApi.linkPayment(item.commitmentId, link);
      if (alive.current) onLinked(link.expenseId);
    } catch (error) {
      if (!alive.current) return;
      setProblem(isUnknown(error) ? { unknown: true } : { code: errorCode(error) ?? "request_failed" });
    }
  }

  function submit() {
    if (busy.current || selected === null || problem?.unknown) return;
    const link = { expenseId: selected, slotAnchor: item.slotAnchor };
    sent.current = link;
    setProblem(null);
    setStillUnlinked(false);
    return whileWaiting(() => send(link));
  }

  function retry() {
    const link = sent.current;
    if (busy.current || !problem?.unknown || !link) return;
    return whileWaiting(() => send(link));
  }

  // Only the exact link that was sent counts; another link on that date is not ours.
  // A failed or unreadable check never means "not saved": the result stays unclear.
  function check() {
    const link = sent.current;
    if (busy.current || !problem?.unknown || !link) return;
    return whileWaiting(async () => {
      let commitments;
      try {
        commitments = (await commitmentsApi.getCommitments())?.data;
      } catch {
        if (alive.current) setProblem({ unknown: true });
        return;
      }
      if (!alive.current) return;
      const id = String(item.commitmentId).toLowerCase();
      const commitment = Array.isArray(commitments)
        ? commitments.find((entry) => String(entry?.id).toLowerCase() === id) : undefined;
      if (!Array.isArray(commitments) || (commitment && !Array.isArray(commitment.payments))) {
        setProblem({ unknown: true });
        return;
      }
      if (commitment?.payments.some((payment) => payment?.expenseId === link.expenseId && payment?.slotAnchor === link.slotAnchor)) {
        onLinked(link.expenseId);
        return;
      }
      setProblem(null);
      setStillUnlinked(true);
      await load();
    });
  }

  const copy = (code) => t(`attention.commitmentLinkErrors.${KNOWN_CODES.has(code) || code === "request_failed" ? code : "request_failed"}`);
  const cancel = <button type="button" className="button-ghost" disabled={pending} onClick={onClose}>{t("attention.linkCancel")}</button>;
  const unclear = Boolean(problem?.unknown);
  const failure = loadError ?? problem?.code;
  const message = unclear ? t("attention.commitmentLinkUnknown") : failure ? copy(failure) : null;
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
    <fieldset disabled={pending || unclear}>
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
      {unclear ? <>
        <button type="button" disabled={pending} onClick={retry}>{t("attention.linkRetry")}</button>
        <button type="button" disabled={pending} onClick={check}>{t("attention.checkAgain")}</button>
      </> : <>
        <button type="button" disabled={pending || selected === null} onClick={submit}>
          {t("attention.commitmentLinkSubmit")}</button>
        {problem?.code && <button type="button" disabled={pending} onClick={load}>{t("attention.checkAgain")}</button>}
      </>}
      {cancel}
    </div></>;

  return <div ref={area} tabIndex={-1} className="home-commitment-link" role="group"
    aria-label={t("attention.commitmentLinkFor", { name })}>
    {message && <StatusMessage tone="danger" ref={messageRef} tabIndex={-1}>{message}</StatusMessage>}
    {stillUnlinked && <StatusMessage ref={stillUnlinkedRef} tabIndex={-1}>{t("attention.commitmentLinkStillUnlinked")}</StatusMessage>}
    {body}
  </div>;
}
