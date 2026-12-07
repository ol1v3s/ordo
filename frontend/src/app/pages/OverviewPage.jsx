import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { categoryLabel } from "../../shared/localization/categoryLabel";
import { useLocale } from "../../shared/localization/useLocale";
import { expensesApi } from "../../features/expenses/api/expensesApi";
import { inflowsApi } from "../../features/inflows/api/inflowsApi";
import { useExpenseCapture } from "../../features/expenses/hooks/useExpenseCapture";
import { useInflowCapture } from "../../features/inflows/hooks/useInflowCapture";
import HomePaycheckLink from "../../features/home/components/HomePaycheckLink";
import HomeCommitmentLink from "../../features/home/components/HomeCommitmentLink";
import { commitmentsApi } from "../../features/commitments/api/commitmentsApi";
import HomeCommitmentConfirm from "../../features/home/components/HomeCommitmentConfirm";
import ExpenseForm from "../../features/expenses/components/ExpenseForm";
import InflowForm from "../../features/inflows/components/InflowForm";
import StatusMessage from "../../shared/ui/StatusMessage";
import SectionHeader from "../../shared/ui/SectionHeader";
import ListRow from "../../shared/ui/ListRow";
import { DisclosureButton } from "../../shared/ui/Disclosure";
import { useForcedOpen } from "../../shared/ui/useForcedOpen";
import { getSessionSnapshot } from "../../shared/auth/session";
import { useHomeData } from "../../features/home/hooks/useHomeData";
import { useCaptureRecovery } from "../../features/home/recovery/captureRecovery";
import {
  formatHomeAmount,
  formatHomeDate,
  formatHomeProjectionAmount,
  isHomeAttentionSection,
  isHomeUpcomingSection,
  readHomeCommitmentDue,
  readHomePaycheckAttention,
} from "../../features/home/utils/homePresentation";
import "../../styles/home-capture.css";

export default function OverviewPage() {
  const { t } = useTranslation("home");
  const { locale } = useLocale();
  const data = useHomeData();
  const recovery = useCaptureRecovery();
  const [active, setActive] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [linkTarget, setLinkTarget] = useState(null);
  const [linkStatus, setLinkStatus] = useState(null);
  const [undoing, setUndoing] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState(null);
  // Confirm stays off for a recorded commitment until Home has re-read (a new data object).
  const [confirmHeld, setConfirmHeld] = useState(null);
  const linkStatusRef = useRef(null);
  const attentionHeading = useRef(null);
  const expenseButton = useRef(null);
  const cashInButton = useRef(null);
  const recoveryLink = useRef(null);
  const addMenu = useForcedOpen(Boolean(active));
  const refreshAfterWrite = async () => {
    const session = getSessionSnapshot();
    const result = await data.refresh();
    if (session !== getSessionSnapshot()) return { stale: true };
    return { refreshFailed: result.stale || result.failed };
  };
  const expense = useExpenseCapture({
    createExpense: async (payload) => {
      await expensesApi.create(payload);
      return refreshAfterWrite();
    },
    refresh: data.refresh,
    readUnavailable: false,
    isExternallyBlocked: () => active === "cashIn" || Boolean(linkTarget) || Boolean(confirmTarget) || Boolean(recovery.source),
    onUnknown: () => recovery.mark("expense"),
  });
  const cashIn = useInflowCapture({
    records: [], loading: false, error: null,
    createInflow: async (payload) => {
      await inflowsApi.create(payload);
      return refreshAfterWrite();
    },
    refresh: data.refresh,
    isExternallyBlocked: () => active === "expense" || Boolean(linkTarget) || Boolean(confirmTarget) || Boolean(recovery.source),
    onUnknown: () => recovery.mark("account_inflow"),
  });
  const startExpense = () => { if (canStart) { setFeedback(null); setLinkStatus(null); setActive("expense"); expense.openCreate(expenseButton.current); } };
  const startCashIn = () => { if (canStart) { setFeedback(null); setLinkStatus(null); setActive("cashIn"); cashIn.openTask("create", null, cashInButton.current); } };
  const closeExpense = () => { expense.closeCreate(); setActive(null); };
  const closeCashIn = () => { cashIn.cancelTask(); setActive(null); };
  const onExpenseSubmit = async () => {
    await expense.submitCreate();
  };
  const onCashSubmit = async () => {
    await cashIn.submitTask();
  };
  useEffect(() => {
    const next = expense.feedback ? { ...expense.feedback, source: "expense" }
      : cashIn.feedback ? { ...cashIn.feedback, source: "cashIn" } : null;
    if (!next) return;
    setFeedback(next);
    if (next.outcome === "completed" || next.outcome === "unknown") setActive(null);
  }, [expense.feedback, cashIn.feedback]);
  useEffect(() => {
    if (!recovery.source) return undefined;
    const frame = window.requestAnimationFrame(() => recoveryLink.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [recovery.source]);
  const canStart = !active && !undoing && !linkTarget && !confirmTarget && !recovery.source && !recovery.loading && !expense.recoveryRequired && !cashIn.gate;
  const canLink = !active && !undoing && !recovery.source && !recovery.loading && !expense.recoveryRequired && !cashIn.gate;
  const linkKey = (item) => `${item.paycheckProfileId}-${item.anchorDate}`;
  function startLink(item) {
    if (!canLink || linkTarget || confirmTarget) return;
    setFeedback(null);
    setLinkStatus(null);
    setLinkTarget({ profileId: item.paycheckProfileId, anchorDate: item.anchorDate, key: linkKey(item) });
  }
  async function closeLink(linked) {
    const target = linkTarget;
    setLinkTarget(null);
    const result = await refreshAfterWrite();
    if (result.stale) return;
    if (linked) {
      setLinkStatus({ key: result.refreshFailed ? "attention.linkedRefreshFailed" : "attention.linked" });
      window.requestAnimationFrame(() => linkStatusRef.current?.focus());
    } else {
      window.requestAnimationFrame(() => {
        const button = Array.from(document.querySelectorAll("[data-link-key]")).find((node) => node.dataset.linkKey === target?.key);
        (button ?? attentionHeading.current)?.focus();
      });
    }
  }
  const dueKey = (item) => `${item.commitmentId}-${item.slotAnchor}`;
  const confirmBlocked = (item) => Boolean(confirmHeld && confirmHeld.data === data.data
    && confirmHeld.commitmentIds.includes(item.commitmentId));
  function startConfirm(item) {
    if (!canLink || linkTarget || confirmTarget || confirmBlocked(item)) return;
    setFeedback(null);
    setLinkStatus(null);
    setConfirmTarget({ commitmentId: item.commitmentId, key: dueKey(item) });
  }
  async function closeConfirm(outcome) {
    const target = confirmTarget;
    setConfirmTarget(null);
    if (outcome) setConfirmHeld({ data: data.data, commitmentIds: [target.commitmentId] });
    if (outcome === "unknown") {
      setLinkStatus({ key: "attention.recordUnknown", tone: "danger" });
      window.requestAnimationFrame(() => linkStatusRef.current?.focus());
      return;
    }
    const result = await refreshAfterWrite();
    if (result.stale) return;
    if (outcome === "completed") {
      setLinkStatus({ key: result.refreshFailed ? "attention.recordedRefreshFailed" : "attention.recorded" });
      window.requestAnimationFrame(() => linkStatusRef.current?.focus());
    } else {
      window.requestAnimationFrame(() => {
        const button = Array.from(document.querySelectorAll("[data-confirm-key]")).find((node) => node.dataset.confirmKey === target?.key);
        (button ?? attentionHeading.current)?.focus();
      });
    }
  }
  const commitmentLinkKey = (item) => `commitment:${dueKey(item)}`;
  function startCommitmentLink(item) {
    if (!canLink || linkTarget || confirmTarget || undoing || confirmBlocked(item)) return;
    setFeedback(null);
    setLinkStatus(null);
    setLinkTarget({ kind: "commitment", key: commitmentLinkKey(item) });
  }
  async function closeCommitmentLink(item, expenseId) {
    const target = linkTarget;
    setLinkTarget(null);
    const result = await refreshAfterWrite();
    if (result.stale) return;
    if (expenseId !== undefined) {
      setLinkStatus({ key: result.refreshFailed ? "attention.commitmentLinkedRefreshFailed" : "attention.commitmentLinked",
        undo: { commitmentId: item.commitmentId, expenseId, name: item.commitmentName } });
      window.requestAnimationFrame(() => linkStatusRef.current?.focus());
    } else {
      window.requestAnimationFrame(() => {
        const button = Array.from(document.querySelectorAll("[data-commitment-link-key]")).find((node) => node.dataset.commitmentLinkKey === target?.key);
        (button ?? attentionHeading.current)?.focus();
      });
    }
  }
  async function undoCommitmentLink(undo) {
    if (undoing) return;
    setUndoing(true);
    try {
      await commitmentsApi.unlinkPayment(undo.commitmentId, undo.expenseId);
    } catch {
      setUndoing(false);
      setLinkStatus({ key: "attention.commitmentLinkErrors.request_failed", tone: "danger", undo });
      window.requestAnimationFrame(() => linkStatusRef.current?.focus());
      return;
    }
    const result = await refreshAfterWrite();
    setUndoing(false);
    if (result.stale) return;
    setLinkStatus({ key: result.refreshFailed ? "attention.commitmentLinkRemovedRefreshFailed" : "attention.commitmentLinkRemoved" });
    window.requestAnimationFrame(() => linkStatusRef.current?.focus());
  }
  async function refreshHome() {
    let refreshed = false;
    if (expense.recoveryRequired) { await expense.refreshRecovery(); refreshed = true; }
    if (cashIn.gate && cashIn.gate !== "unknown") { await cashIn.refreshRecovery(); refreshed = true; }
    if (!refreshed) await data.refresh();
  }
  const rows = data.data?.recentActivity?.availability?.state === "available"
    ? data.data.recentActivity.items.slice(0, 3) : [];
  const upcoming = data.data?.upcoming;
  const upcomingValid = data.data
    && isHomeUpcomingSection(upcoming, data.data.evaluations.upcomingEvaluatedOn);
  const upcomingState = data.loading ? "loading"
    : data.error || !data.data ? "homeUnavailable"
      : !upcomingValid ? "malformed"
        : upcoming.availability.state === "unavailable" ? "unavailable"
          : upcoming.items.length === 0 ? "empty" : "available";
  const attention = data.data?.attention;
  const attentionValid = data.data
    && isHomeAttentionSection(attention, data.data.evaluations.upcomingEvaluatedOn);
  const commitmentAvailable = attentionValid
    && attention.familyAvailability.commitment_change_review.state === "available";
  const budgetAvailable = attentionValid
    && attention.familyAvailability.budget_attention.state === "available";
  const commitmentItems = commitmentAvailable ? attention.items : [];
  const budgetItems = budgetAvailable ? attention.budgetItems : [];
  const orderedAttentionItems = [
    ...budgetItems.filter((item) => item.state !== "at_limit").map((item) => ({ type: "budget", item })),
    ...commitmentItems.map((item) => ({ type: "commitment", item })),
    ...budgetItems.filter((item) => item.state === "at_limit").map((item) => ({ type: "budget", item })),
  ];
  const paycheck = data.data
    ? readHomePaycheckAttention(data.data.paycheckAttention, data.data.evaluations.upcomingEvaluatedOn)
    : { status: "absent", items: [] };
  const paycheckUnavailable = paycheck.status === "unavailable" || paycheck.status === "malformed";
  const paycheckItems = paycheck.items.slice(0, 3);
  const due = data.data
    ? readHomeCommitmentDue(data.data.commitmentDueAttention, data.data.evaluations.upcomingEvaluatedOn)
    : { status: "absent", items: [] };
  const dueUnavailable = due.status === "unavailable" || due.status === "malformed";
  const dueItems = due.items.slice(0, 2);
  const totalItems = paycheckItems.length + dueItems.length + orderedAttentionItems.length;
  const attentionState = data.loading ? "loading"
    : data.error || !data.data ? "homeUnavailable"
      : !attentionValid ? "malformed"
        : attention.availability.state === "unavailable"
          ? (paycheckItems.length + dueItems.length > 0 ? "partial" : "unavailable")
          : !commitmentAvailable || !budgetAvailable || paycheckUnavailable || dueUnavailable ? "partial"
            : totalItems === 0 ? "empty" : "available";
  const visibleAttention = ["available", "partial"].includes(attentionState)
    ? orderedAttentionItems.slice(0, 2) : [];
  const visiblePaychecks = ["available", "partial"].includes(attentionState) ? paycheckItems : [];
  const visibleDue = ["available", "partial"].includes(attentionState) ? dueItems : [];
  const visibleCommitmentCount = visibleAttention.filter((entry) => entry.type === "commitment").length;
  const reviewCount = commitmentItems.reduce((total, item) => total + item.reviews.length, 0);

  return <div className="shell-page home-capture-page">
    <header className="page-header"><div><h1>{t("page.title")}</h1></div></header>
    <section className="home-capture" aria-label={t("capture.heading")}>
      <div className="home-capture__add">
        <DisclosureButton controls="home-add-options" open={addMenu.open} forced={Boolean(active)} hint={t("capture.lock")}
          onToggle={addMenu.toggle} className="home-capture__add-toggle">{t("capture.add")}</DisclosureButton>
      </div>
      <div id="home-add-options" className="home-capture__actions" data-collapsed={addMenu.open ? undefined : "true"}>
        <button type="button" ref={expenseButton} disabled={!canStart} aria-expanded={active === "expense"} onClick={startExpense}>{t("capture.addExpense")}</button>
        <button type="button" ref={cashInButton} className="button-ghost" disabled={!canStart} aria-expanded={active === "cashIn"} onClick={startCashIn}>{t("capture.addCashIn")}</button>
      </div>
      {active && <p className="muted">{t("capture.lock")}</p>}
      <div hidden={active !== "expense"}>
        <ExpenseForm loading={Boolean(recovery.source)} pending={expense.pending} onAdd={onExpenseSubmit}
          onCancel={closeExpense} inputRef={expense.inputRef} newName={expense.draft.description}
          setNewName={(value) => expense.updateDraft("description", value)} newAmount={expense.draft.amount}
          setNewAmount={(value) => expense.updateDraft("amount", value)} newDate={expense.draft.date}
          setNewDate={(value) => expense.updateDraft("date", value)} newCategory={expense.draft.category}
          setNewCategory={(value) => expense.updateDraft("category", value)} customCategory={expense.draft.customCategory}
          setCustomCategory={(value) => expense.updateDraft("customCategory", value)}
          copy={{ ...t("capture.expense", { returnObjects: true }) }} />
      </div>
      <div hidden={active !== "cashIn"}>
        {cashIn.task && <InflowForm draft={cashIn.task.draft} onChange={cashIn.updateDraft} onSubmit={onCashSubmit}
          onCancel={closeCashIn} pending={cashIn.pending} disabled={Boolean(recovery.source)} fieldErrors={Object.fromEntries(Object.entries(cashIn.fieldErrors).map(([field, code]) => [field, t(`capture.cashIn.${code}`)]))}
          copy={{ ...t("capture.cashIn", { returnObjects: true }) }} />}
      </div>
      {linkStatus && <div ref={linkStatusRef} tabIndex={-1} role="status" aria-live="polite"><StatusMessage tone={linkStatus.tone}>{t(linkStatus.key)}</StatusMessage>
        {linkStatus.undo && <button type="button" className="button-ghost" disabled={undoing}
          aria-label={t("attention.commitmentUndoFor", { name: linkStatus.undo.name })}
          onClick={() => undoCommitmentLink(linkStatus.undo)}>{t("attention.commitmentUndo")}</button>}</div>}
      {feedback && <div ref={feedback.source === "expense" ? expense.feedbackRef : cashIn.feedbackRef} tabIndex={-1} role="status" aria-live="polite"><StatusMessage tone={feedback.tone}>{feedback.refreshFailed
        ? t(feedback.source === "expense" ? "capture.feedback.expenseSavedRefreshFailed" : "capture.feedback.cashInSavedRefreshFailed")
          : t(feedback.outcome === "unknown" ? "capture.feedback.unknown" : feedback.outcome === "refreshed" ? "capture.feedback.refreshed"
          : feedback.source === "expense" ? "capture.feedback.expenseSaved" : "capture.feedback.cashInSaved")}</StatusMessage></div>}
      {recovery.source && <div className="home-recovery" role="alert" aria-labelledby="home-recovery-heading">
        <h2 id="home-recovery-heading">{t("recovery.heading")}</h2>
        <p>{t(recovery.source === "expense" ? "recovery.bodyExpense" : "recovery.bodyCashIn")}</p>
        {recovery.volatile && <p>{t("recovery.storageVolatile")}</p>}
        <Link ref={recoveryLink} className="button-link" to="/transactions">{t("recovery.openActivity")}</Link>
      </div>}
      {data.error && <StatusMessage tone="danger">{t("capture.feedback.refreshFailed")}</StatusMessage>}
      {data.loading && <StatusMessage>{t("activity.loading")}</StatusMessage>}
    </section>
    {attentionState !== "empty" && <section className="home-attention" aria-labelledby="home-attention-heading" aria-busy={attentionState === "loading"}>
      <SectionHeader id="home-attention-heading" headingRef={attentionHeading} focusable title={t("attention.heading")}
        action={["available", "partial"].includes(attentionState) && commitmentItems.length > 0
          ? <Link to="/commitments#changes-review-heading">{commitmentItems.length > visibleCommitmentCount
            ? t("attention.viewAll", { count: reviewCount }) : t("attention.openReviews")}</Link> : null} />
      {["available", "partial"].includes(attentionState) && visiblePaychecks.length + visibleDue.length + visibleAttention.length > 0
        && <ul className="home-attention__list" aria-label={t("attention.listLabel")}>
        {visiblePaychecks.map((item) => {
          const range = item.earliestExpectedDate === item.latestExpectedDate
            ? formatHomeDate(item.earliestExpectedDate, locale)
            : `${formatHomeDate(item.earliestExpectedDate, locale)}–${formatHomeDate(item.latestExpectedDate, locale)}`;
          return <ListRow key={`${item.kind}-${item.paycheckProfileId}-${item.anchorDate}`} title={item.displayName}
            meta={t(item.kind === "paycheck_expected" ? "attention.paycheckExpected" : "attention.paycheckUnrecorded",
              { name: item.displayName, range })}
            actions={<button type="button" className="button-ghost" data-link-key={linkKey(item)}
              aria-expanded={linkTarget?.key === linkKey(item)} aria-label={t("attention.linkFor", { name: item.displayName })}
              disabled={!canLink || Boolean(linkTarget) || Boolean(confirmTarget)} onClick={() => startLink(item)}>{t("attention.link")}</button>}>
            {linkTarget?.key === linkKey(item) && <HomePaycheckLink profileId={item.paycheckProfileId} slotAnchor={item.anchorDate}
              name={item.displayName} onLinked={() => closeLink(true)} onClose={() => closeLink(false)} />}
          </ListRow>;
        })}
        {visibleDue.map((item) => {
          const key = dueKey(item);
          const action = item.expectedAmount === null ? "attention.recordPayment" : "attention.confirm";
          return <ListRow key={`due-${key}`} title={item.commitmentName}
            meta={t(item.isLate ? "attention.commitmentLate" : "attention.commitmentDue", {
              date: formatHomeDate(item.slotAnchor, locale),
              amount: item.expectedAmount === null
                ? t("comingUp.rangeValue", {
                  minimum: formatHomeProjectionAmount(item.expectedMinimumAmount, locale),
                  maximum: formatHomeProjectionAmount(item.expectedMaximumAmount, locale),
                })
                : formatHomeProjectionAmount(item.expectedAmount, locale),
            })}
            actions={<>
              <button type="button" className="button-ghost" data-confirm-key={key}
                aria-expanded={confirmTarget?.key === key} aria-label={t("attention.recordFor", { name: item.commitmentName })}
                disabled={!canLink || Boolean(linkTarget) || Boolean(confirmTarget) || undoing || confirmBlocked(item)}
                onClick={() => startConfirm(item)}>{t(action)}</button>
              <button type="button" className="button-ghost" data-commitment-link-key={commitmentLinkKey(item)}
                aria-expanded={linkTarget?.key === commitmentLinkKey(item)} aria-label={t("attention.commitmentLinkFor", { name: item.commitmentName })}
                disabled={!canLink || Boolean(linkTarget) || Boolean(confirmTarget) || undoing || confirmBlocked(item)}
                onClick={() => startCommitmentLink(item)}>{t("attention.commitmentLink")}</button></>}>
            {linkTarget?.key === commitmentLinkKey(item) && <HomeCommitmentLink item={item}
              onLinked={(expenseId) => closeCommitmentLink(item, expenseId)} onClose={() => closeCommitmentLink(item)} />}
            {confirmTarget?.key === key && <HomeCommitmentConfirm item={item}
              createExpense={async (payload) => { await expensesApi.create(payload); return {}; }}
              isExternallyBlocked={() => Boolean(active) || Boolean(linkTarget) || Boolean(recovery.source)}
              onUnknown={() => recovery.mark("expense")}
              onDone={closeConfirm} onClose={() => closeConfirm(null)} />}
          </ListRow>;
        })}
        {visibleAttention.map(({ type, item }) => {
          if (type === "budget") {
            const spent = formatHomeProjectionAmount(item.spentAmount, locale);
            const limit = formatHomeProjectionAmount(item.limitAmount, locale);
            const category = categoryLabel(t, item.category);
            return <ListRow key={`budget-${item.category}`} title={category}
              meta={t(`attention.budgetStates.${item.state}`, { category, spent, limit })}
              actions={<Link to="/budgets" aria-label={t("attention.openBudgetForCategory", { category })}>
                {t("attention.openBudgets")}
              </Link>} />;
          }
          const reasons = item.reviews.map(({ dimension }) => t(`attention.dimensions.${dimension}`));
          return <ListRow key={item.commitmentId} title={item.commitmentName}
            meta={reasons.join(t("attention.reasonSeparator"))} />;
        })}
      </ul>}
      {attentionState === "partial"
        && <StatusMessage tone="warning">{t("attention.partialUnavailable")}</StatusMessage>}
      {!["available", "partial", "empty"].includes(attentionState) && <StatusMessage tone={attentionState === "unavailable" || attentionState === "malformed" ? "warning" : undefined}>
        {t(`attention.${attentionState}`)}
      </StatusMessage>}
      {!["available", "partial", "empty", "loading"].includes(attentionState)
        && <Link to="/commitments#changes-review-heading">{t("attention.openReviews")}</Link>}
    </section>}
    <section className="home-recent" aria-labelledby="home-recent-heading" aria-busy={data.loading}>
      <SectionHeader id="home-recent-heading" title={t("activity.heading")}
        action={<Link to="/transactions">{t("activity.viewAll")}</Link>} />
      {data.error && <div><StatusMessage tone="danger">{t("activity.requestUnavailable")}</StatusMessage>
        <button type="button" className="button-ghost" onClick={refreshHome}>{t("activity.retry")}</button></div>}
      {!data.loading && !data.error && data.data?.recentActivity.availability.state === "unavailable"
        && <StatusMessage tone="warning">{t("activity.unavailable")}</StatusMessage>}
      {!data.loading && !data.error && data.data?.recentActivity.availability.state === "available" && (rows.length ?
        <ul className="home-recent__list">{rows.map((row) => <ListRow key={`${row.kind}-${row.recordId}`}
          label={t(row.kind === "expense" ? "activity.expense" : "activity.cashIn")} title={row.description}
          meta={<>{formatHomeDate(row.date, locale)}{row.category ? ` · ${categoryLabel(t, row.category)}` : ""}
            {row.paycheck && <> · {t("activity.paycheckLinked")}</>}</>}
          amount={<strong>{formatHomeAmount(row.amount, row.kind, locale) ?? t("activity.amountReview")}</strong>} />)}</ul> : <StatusMessage>{t("activity.empty")}</StatusMessage>)}
    </section>
    <section className="home-coming-up" aria-labelledby="home-coming-up-heading" aria-busy={upcomingState === "loading"}>
      <SectionHeader id="home-coming-up-heading" title={t("comingUp.heading")}
        action={<Link to="/paychecks">{t("comingUp.viewPaychecks")}</Link>} />
      <p className="home-coming-up__qualifier">{t("comingUp.qualifier")}</p>
      {upcomingState === "available" && <ul className="home-coming-up__list" aria-label={t("comingUp.listLabel")}>
        {upcoming.items.map((item) => {
          const windowLabel = item.earliestExpectedDate === item.latestExpectedDate
            ? t("comingUp.expectedDate", { date: formatHomeDate(item.earliestExpectedDate, locale) })
            : t("comingUp.expectedWindow", {
              start: formatHomeDate(item.earliestExpectedDate, locale),
              end: formatHomeDate(item.latestExpectedDate, locale),
            });
          const amountLabel = item.amount.mode === "fixed"
            ? t("comingUp.fixedAmount", { amount: formatHomeProjectionAmount(item.amount.fixedAmount, locale) })
            : t("comingUp.rangeAmount", {
              minimum: formatHomeProjectionAmount(item.amount.minimumAmount, locale),
              maximum: formatHomeProjectionAmount(item.amount.maximumAmount, locale),
            });
          const cadence = t(`comingUp.cadences.${item.cadence}`);
          const amountValue = item.amount.mode === "fixed"
            ? formatHomeProjectionAmount(item.amount.fixedAmount, locale)
            : t("comingUp.rangeValue", {
              minimum: formatHomeProjectionAmount(item.amount.minimumAmount, locale),
              maximum: formatHomeProjectionAmount(item.amount.maximumAmount, locale),
            });
          return <ListRow key={item.paycheckProfileId} className="home-coming-up__row" title={item.displayName}
            aria-label={t("comingUp.itemLabel", { name: item.displayName, amount: amountLabel, cadence: t("comingUp.cadence", { cadence }), window: windowLabel })}
            meta={<><span>{cadence}</span>{" · "}<span>{windowLabel}</span></>} amount={amountValue} />;
        })}
      </ul>}
      {upcomingState !== "available" && <StatusMessage tone={upcomingState === "malformed" || upcomingState === "unavailable" ? "warning" : undefined}>
        {t(`comingUp.${upcomingState}`)}
      </StatusMessage>}
    </section>
    <footer className="home-low-prominence"><Link to="/analytics">{t("activity.viewInsights")}</Link></footer>
  </div>;
}
