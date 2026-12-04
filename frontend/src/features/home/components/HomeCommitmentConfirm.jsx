import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "../../../shared/localization/useLocale";
import { DEFAULT_CATEGORIES } from "../../../shared/constants/categories";
import StatusMessage from "../../../shared/ui/StatusMessage";
import ExpenseForm from "../../expenses/components/ExpenseForm";
import { useExpenseCapture } from "../../expenses/hooks/useExpenseCapture";
import { formatHomeProjectionAmount } from "../utils/homePresentation";

const DEFAULT_VALUES = new Set(DEFAULT_CATEGORIES.map((value) => value.toLowerCase()));
const comparable = (value) => (value || "").trim().replace(/\s+/g, " ").toLowerCase();

function commitmentPrefill(item) {
  const category = comparable(item.prefillCategory);
  const known = DEFAULT_VALUES.has(category);
  return {
    description: item.prefillDescription.trim(),
    amount: item.expectedAmount ?? "",
    date: item.prefillDate,
    category: known ? category : "other",
    customCategory: known ? "" : item.prefillCategory.trim(),
  };
}

// Record-a-payment form for one due recurring expense. It saves an ordinary expense through
// the existing create endpoint; Home re-reads after the form closes.
export default function HomeCommitmentConfirm({ item, createExpense, isExternallyBlocked, onUnknown, onDone, onClose }) {
  const { t } = useTranslation("home");
  const { locale } = useLocale();
  const area = useRef(null);
  const prefill = useRef(commitmentPrefill(item)).current;
  const capture = useExpenseCapture({
    createExpense,
    refresh: async () => ({ stale: true }),
    readUnavailable: false,
    isExternallyBlocked,
    onUnknown,
    initialDraft: prefill,
  });
  const { draft } = capture;

  useEffect(() => { area.current?.focus(); }, []);
  useEffect(() => {
    const outcome = capture.feedback?.outcome;
    if (outcome === "completed" || outcome === "unknown") onDone(outcome);
  }, [capture.feedback]); // eslint-disable-line react-hooks/exhaustive-deps

  const category = (value, custom) => comparable(value === "other" ? custom : value);
  const edited = comparable(draft.description) !== comparable(prefill.description)
    || category(draft.category, draft.customCategory) !== category(prefill.category, prefill.customCategory)
    || draft.date !== prefill.date;
  const range = item.expectedAmount === null ? t("attention.commitmentRange", {
    minimum: formatHomeProjectionAmount(item.expectedMinimumAmount, locale),
    maximum: formatHomeProjectionAmount(item.expectedMaximumAmount, locale),
  }) : null;

  return <div ref={area} tabIndex={-1} className="home-commitment-confirm" role="group"
    aria-label={t("attention.recordFor", { name: item.commitmentName })}>
    {range && <StatusMessage>{range}</StatusMessage>}
    {edited && <StatusMessage tone="warning">{t("attention.commitmentEdited")}</StatusMessage>}
    <ExpenseForm pending={capture.pending} onAdd={() => capture.submitCreate()} onCancel={onClose}
      inputRef={capture.inputRef} newName={draft.description}
      setNewName={(value) => capture.updateDraft("description", value)} newAmount={draft.amount}
      setNewAmount={(value) => capture.updateDraft("amount", value)} newDate={draft.date}
      setNewDate={(value) => capture.updateDraft("date", value)} newCategory={draft.category}
      setNewCategory={(value) => capture.updateDraft("category", value)} customCategory={draft.customCategory}
      setCustomCategory={(value) => capture.updateDraft("customCategory", value)}
      copy={{ ...t("capture.expense", { returnObjects: true }), title: t("attention.recordFor", { name: item.commitmentName }) }} />
    <p className="muted">{t("attention.commitmentImportHint")}</p>
  </div>;
}
