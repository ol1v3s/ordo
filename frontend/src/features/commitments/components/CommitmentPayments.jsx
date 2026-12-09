import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "../../../shared/localization/useLocale";
import { formatDate, formatDerivedMoney } from "../utils/formatCommitments";
import { displayText } from "../../../utils/text";
import { categoryLabel } from "../../../shared/localization/categoryLabel";

// Transactions you linked as payments (#377). Unlinking removes only the link.
export default function CommitmentPayments({ payments, confirmingExpenseId, disabled, busy, confirmDisabled, onAsk, onConfirm, onCancel }) {
  const { t } = useTranslation("commitments");
  const { locale } = useLocale();
  const confirmRef = useRef(null);
  useEffect(() => { if (confirmingExpenseId !== null) confirmRef.current?.focus(); }, [confirmingExpenseId]);
  if (!payments?.length) return null;
  return (
    <div className="commitment-evidence">
      <h4>{t("payments.heading")}</h4>
      <ul className="commitment-evidence__list">
        {payments.map((payment) => {
          const date = formatDate(payment.date, t, locale);
          const label = t("payments.unlinkLabel", { description: payment.description, date });
          const confirming = confirmingExpenseId === payment.expenseId;
          return (
            <li key={payment.expenseId}>
              <div className="commitment-evidence__item">
                <div>
                  <strong>{payment.description}</strong>
                  <span>{date} · {categoryLabel(t, payment.category, displayText)}</span>
                </div>
                <div className="commitment-payment__end">
                  <strong>{formatDerivedMoney(payment.amount, locale, t("format.amountUnavailable"))}</strong>
                  {!confirming && <button type="button" className="button-ghost" disabled={disabled} aria-label={label}
                    onClick={(event) => onAsk(payment.expenseId, event.currentTarget)}>{t("payments.unlink")}</button>}
                </div>
              </div>
              {confirming && (
                <div className="commitment-change__confirmation" role="group" aria-label={label}>
                  <p>{t("payments.prompt")}</p>
                  <div className="inline-actions">
                    <button ref={confirmRef} type="button" disabled={confirmDisabled} onClick={() => onConfirm(payment.expenseId)}>{t("payments.unlink")}</button>
                    <button type="button" className="button-ghost" disabled={busy} onClick={onCancel}>{t("payments.cancel")}</button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
