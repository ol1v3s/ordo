import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "../../../shared/localization/useLocale";
import StatusMessage from "../../../shared/ui/StatusMessage";
import InflowForm from "../../inflows/components/InflowForm";
import { inflowsApi } from "../../inflows/api/inflowsApi";
import { initialInflowDraft, validateInflow } from "../../inflows/utils/inflowForm";
import { formatDate, formatMoney } from "../utils/formatPaychecks";
import { isCalendarDate, isUnsafeNumericAmount, parseAmount } from "../utils/paycheckForm";
import { dateForReceiptSlot, pickReceiptSlot, targetReceiptSlot } from "../utils/receiptSlot";
import "../../../styles/inflows.css";

function receiptWarnings(profile, slot, inflow, t) {
  if (!slot || !inflow) return [];
  const warnings = [];
  if (isCalendarDate(inflow.date) && (inflow.date < slot.earliestExpectedDate || inflow.date > slot.latestExpectedDate))
    warnings.push(t("receipt.warnings.dateOutsideWindow"));
  const observed = isUnsafeNumericAmount(inflow.amount) ? null : parseAmount(inflow.amount);
  if (!observed) {
    if (inflow.amount !== "") warnings.push(t("receipt.warnings.amountNeedsReview"));
    return warnings;
  }
  if (profile.amount?.mode === "fixed") {
    const expected = isUnsafeNumericAmount(profile.amount.fixedAmount) ? null : parseAmount(profile.amount.fixedAmount);
    if (!expected) warnings.push(t("receipt.warnings.expectedAmountNeedsReview"));
    else if (observed.cents !== expected.cents) warnings.push(t("receipt.warnings.differsFromFixed"));
  } else {
    const minimum = isUnsafeNumericAmount(profile.amount?.minimumAmount) ? null : parseAmount(profile.amount?.minimumAmount);
    const maximum = isUnsafeNumericAmount(profile.amount?.maximumAmount) ? null : parseAmount(profile.amount?.maximumAmount);
    if (!minimum || !maximum) warnings.push(t("receipt.warnings.expectedRangeNeedsReview"));
    else if (observed.cents < minimum.cents || observed.cents > maximum.cents)
      warnings.push(t("receipt.warnings.outsideRange"));
  }
  return warnings;
}

// Validation failures from the shared cash-in helper map to `receipt.cashInErrors.*` codes by
// field; the panel resolves them to the selected language when it renders. A failed
// description is blank or longer than 500 characters; nothing else fails it.
function cashInErrorCodes(errors, draft) {
  return Object.fromEntries(Object.keys(errors).map((field) => [field, field === "description"
    ? (String(draft.description ?? "").trim() ? "descriptionTooLong" : "descriptionRequired")
    : field]));
}

export default function ReceiptPanel({ profile, busy, submitDisabled, onSubmit, onCancel, targetSlotAnchor = null, headingRef = null, headingAs = "h4" }) {
  const Heading = headingAs;
  const { t } = useTranslation("paychecks");
  const { locale } = useLocale();
  const fixed = profile.amount?.mode === "fixed" ? profile.amount.fixedAmount : null;
  const [mode, setMode] = useState("new");
  const [targetSlot] = useState(() => targetSlotAnchor ? targetReceiptSlot(profile.receiptSlots, targetSlotAnchor, initialInflowDraft().date) : null);
  const [draft, setDraft] = useState(() => ({
    ...initialInflowDraft(), description: profile.displayName,
    ...(targetSlot ? { date: dateForReceiptSlot(targetSlot, initialInflowDraft().date) } : {}),
    amount: fixed == null || isUnsafeNumericAmount(fixed) ? "" : parseAmount(fixed)?.value ?? "",
  }));
  const [errors, setErrors] = useState({});
  const [inflows, setInflows] = useState([]);
  const [inflowError, setInflowError] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [search, setSearch] = useState("");
  const [selectedSlot, setSelectedSlot] = useState(() => pickReceiptSlot(profile.receiptSlots, draft.date));

  // Re-pick only when the deposit date changes (a complete valid new date, or a
  // different existing deposit). A manual slot choice sticks until then.
  const chosenInflow = mode === "existing" ? inflows.find((row) => String(row.id) === selectedId) : null;
  const pickDate = mode === "new" ? (isCalendarDate(draft.date) ? draft.date : null) : chosenInflow?.date ?? null;
  const slotsRef = useRef(profile.receiptSlots);
  slotsRef.current = profile.receiptSlots;
  useEffect(() => {
    if (!pickDate) return;
    setSelectedSlot(pickReceiptSlot(slotsRef.current, pickDate));
  }, [pickDate]);

  useEffect(() => {
    if (mode !== "existing" || inflows.length || inflowError) return;
    let active = true;
    inflowsApi.getAll().then((response) => { if (active) setInflows(Array.isArray(response.data) ? response.data : []); })
      .catch(() => { if (active) setInflowError(true); });
    return () => { active = false; };
  }, [mode, inflows.length, inflowError]);

  function submitNew() {
    const result = validateInflow(draft);
    setErrors(cashInErrorCodes(result.errors, draft));
    if (result.payload) onSubmit({ slotAnchor: selectedSlot.anchor, newInflow: result.payload });
  }

  const linked = new Set(profile.evidence.map((row) => row.accountInflowId));
  const choices = inflows.filter((row) => !linked.has(row.id)
    && row.description.toLowerCase().includes(search.trim().toLowerCase()));
  const availableSlots = profile.receiptSlots ?? [];
  const selectedSlotIsStale = selectedSlot && !availableSlots.some((slot) => slot.anchor === selectedSlot.anchor);
  const slotOptions = selectedSlotIsStale ? [selectedSlot, ...availableSlots] : availableSlots;
  const selectedInflow = mode === "new" ? draft : inflows.find((row) => String(row.id) === selectedId);
  const warnings = receiptWarnings(profile, selectedSlot, selectedInflow, t);

  return <section className="paycheck-receipt" aria-label={t("receipt.label", { name: profile.displayName })}>
    <Heading ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{t("receipt.heading")}</Heading>
    <p className="muted">{t("receipt.intro")}</p>
    {targetSlotAnchor && !targetSlot && <p className="muted">{t("receipt.targetUnavailable")}</p>}
    <label className="field">{t("receipt.slotLabel")}<select value={selectedSlot?.anchor ?? ""} onChange={(event) => setSelectedSlot(slotOptions.find((slot) => slot.anchor === event.target.value) ?? null)} disabled={busy}>
      {slotOptions.map((slot) => <option key={slot.anchor} value={slot.anchor}>{t(`receipt.slot.${slot.relation === "current" ? "current" : "previous"}${selectedSlotIsStale && slot.anchor === selectedSlot.anchor ? "Stale" : ""}`, { from: formatDate(slot.earliestExpectedDate, t, locale), to: formatDate(slot.latestExpectedDate, t, locale) })}</option>)}
    </select></label>
    <fieldset disabled={busy}><legend>{t("receipt.sourceLegend")}</legend>
      <label><input type="radio" name="receipt-source" checked={mode === "new"} onChange={() => setMode("new")} /> {t("receipt.sourceNew")}</label>
      <label><input type="radio" name="receipt-source" checked={mode === "existing"} onChange={() => setMode("existing")} /> {t("receipt.sourceExisting")}</label>
    </fieldset>
    {warnings.length > 0 && <div className="paycheck-receipt__warnings" aria-live="polite">
      {warnings.map((warning) => <p key={warning} className="inflow-form__warning">{warning}</p>)}
    </div>}
    {mode === "new" ? <InflowForm draft={draft} onChange={setDraft} pending={busy}
      fieldErrors={Object.fromEntries(Object.entries(errors).map(([field, code]) => [field, t(`receipt.cashInErrors.${code}`)]))}
      disabled={submitDisabled || !selectedSlot} amountNeedsReview={fixed != null && isUnsafeNumericAmount(fixed)} onSubmit={submitNew} onCancel={onCancel} /> : <div className="paycheck-receipt__existing">
      <label className="field">{t("receipt.search")}<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      {inflowError ? <StatusMessage tone="danger">{t("receipt.loadError")}</StatusMessage> : <fieldset disabled={busy}><legend>{t("receipt.chooseLegend")}</legend>
        {choices.map((row) => <label key={row.id}><input type="radio" name="existing-inflow" value={row.id} checked={selectedId === String(row.id)} onChange={(event) => setSelectedId(event.target.value)} /> {row.description} · {formatDate(row.date, t, locale)} · {formatMoney(row.amount, t, locale)}</label>)}
        {!choices.length && <p className="muted">{t("receipt.noMatches")}</p>}
      </fieldset>}
      <div className="inline-actions"><button type="button" disabled={busy || submitDisabled || !selectedSlot || !selectedId} onClick={() => onSubmit({ slotAnchor: selectedSlot.anchor, existingInflowId: Number(selectedId) })}>{t("receipt.link")}</button><button type="button" className="button-ghost" disabled={busy} onClick={onCancel}>{t("receipt.cancel")}</button></div>
    </div>}
  </section>;
}
