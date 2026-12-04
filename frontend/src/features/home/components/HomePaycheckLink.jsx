import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import StatusMessage from "../../../shared/ui/StatusMessage";
import ReceiptPanel from "../../paychecks/components/ReceiptPanel";
import { usePaychecks } from "../../paychecks/hooks/usePaychecks";

const STALE_CODES = new Set(["paycheck_not_found", "paycheck_not_active"]);

// Link-a-deposit form for one Needs attention row. Mounting it is the only thing that reads
// paycheck data on Home, so Home's own load cost is unchanged.
export default function HomePaycheckLink({ profileId, slotAnchor, name, onLinked, onClose }) {
  const { t } = useTranslation("home");
  const { t: tp } = useTranslation("paychecks");
  const state = usePaychecks();
  const area = useRef(null);
  const errorRef = useRef(null);
  const [stale, setStale] = useState(false);
  const busy = Boolean(state.busyKey) || state.loading || state.refreshing;
  const profile = state.paychecks.find((item) => String(item.id) === String(profileId));
  const linkable = profile?.lifecycle === "active" && Array.isArray(profile.receiptSlots) && profile.receiptSlots.length > 0;

  // The pay date was offered when the form opened but a re-read no longer lists it.
  const offered = useRef(false);
  const slotOffered = Array.isArray(profile?.receiptSlots) && profile.receiptSlots.some((slot) => slot.anchor === slotAnchor);
  if (slotOffered) offered.current = true;
  const mayBeLinked = offered.current && !slotOffered;

  useEffect(() => { area.current?.focus(); }, []);
  useEffect(() => { if (state.actionError) errorRef.current?.focus(); }, [state.actionError]);

  async function submit(payload) {
    const result = await state.recordReceipt(profile.id, payload);
    if (result?.ok) onLinked();
    else if (STALE_CODES.has(result?.code)) setStale(true);
  }

  const notice = state.notice && <StatusMessage aria-live="polite">{state.notice}</StatusMessage>;
  const openPaychecks = <Link to="/paychecks">{t("attention.openPaychecks")}</Link>;
  const cancel = <button type="button" className="button-ghost" onClick={onClose}>{t("attention.linkCancel")}</button>;
  let body;
  if (state.loading) body = <StatusMessage>{t("attention.linkLoading")}</StatusMessage>;
  else if (state.loadError) body = <>
    <StatusMessage tone="danger">{state.loadError}</StatusMessage>
    <div className="inline-actions">
      <button type="button" disabled={busy} onClick={() => state.refresh()}>{t("attention.linkRetry")}</button>
      {openPaychecks}{cancel}
    </div></>;
  else if (stale) body = <>
    {notice}
    {state.actionError && <StatusMessage tone="danger" ref={errorRef} tabIndex={-1}>{state.actionError}</StatusMessage>}
    <div className="inline-actions">{openPaychecks}{cancel}</div></>;
  else if (!linkable) body = <>
    {notice}
    <StatusMessage tone="warning">{t("attention.linkUnavailable")}</StatusMessage>
    <div className="inline-actions">{openPaychecks}{cancel}</div></>;
  else body = <>
    {notice}
    {mayBeLinked && <StatusMessage tone="warning">{tp("receipt.targetMayBeLinked")}</StatusMessage>}
    {state.actionError && <StatusMessage tone="danger" ref={errorRef} tabIndex={-1}>{state.actionError}</StatusMessage>}
    <ReceiptPanel profile={profile} busy={busy} submitDisabled={state.uncertainReceipt} onSubmit={submit}
      onCancel={onClose} targetSlotAnchor={slotAnchor} headingAs="h3" />
    {state.uncertainReceipt && <div className="inline-actions">
      <button type="button" disabled={busy} onClick={() => state.refresh()}>{t("attention.checkAgain")}</button></div>}
  </>;
  return <div ref={area} tabIndex={-1} className="home-paycheck-link" role="group" aria-label={t("attention.linkFor", { name })}>{body}</div>;
}
