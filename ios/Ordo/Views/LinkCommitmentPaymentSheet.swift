import SwiftUI

/// Pick an already-recorded expense as the payment of a due recurring expense.
struct LinkCommitmentPaymentSheet: View {
    let model: LinkCommitmentPaymentViewModel
    let currencyCode: String
    let l10n: L10n

    private var money: MoneyFormatter { MoneyFormatter(language: l10n.language, currencyCode: currencyCode) }

    var body: some View {
        NavigationStack {
            List {
                if let target = model.target {
                    Text(verbatim: l10n.string(.homeLinkPaymentIntro, target.name, DateFormatting.string(target.slotAnchor, language: l10n.language)))
                        .font(Theme.Typography.meta.font)
                        .foregroundStyle(ThemeColor.textMuted.color)
                        .themedRows()
                }
                content
            }
            .themedList()
            .themedCanvas()
            .navigationTitle(Text(verbatim: l10n.string(.homeLinkPaymentTitle)))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(l10n.string(.homeLinkPaymentCancel)) { model.close() }
                        .disabled(model.phase == .submitting || model.phase == .checking)
                }
            }
        }
        .interactiveDismissDisabled(model.phase == .submitting || model.phase == .checking)
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .idle, .loading:
            ProgressView(l10n.string(.homeLinkPaymentLoading))
                .tint(ThemeColor.accent.color)
                .accessibilityAddTraits(.updatesFrequently)
                .themedRows()
        case .loadFailed:
            InlineStatusView(systemImage: "exclamationmark.triangle", message: l10n.string(.homeLinkPaymentLoadFailed), tone: .warning)
                .themedRows()
            Button { Task { await model.reload() } } label: { Text(verbatim: l10n.string(.homeLinkPaymentReload)) }
                .buttonStyle(OrdoSecondaryButtonStyle(fullWidth: false))
                .themedRows()
        case .ready, .submitting, .uncertain, .checking:
            if model.checkFoundNothing {
                InlineStatusView(systemImage: "info.circle", message: l10n.string(.homeLinkPaymentStillUnlinked), tone: .info).themedRows()
            }
            if model.hasError {
                InlineStatusView(systemImage: "exclamationmark.triangle",
                                 message: l10n.string(LinkCommitmentPaymentViewModel.errorKey(model.errorCode)), tone: .danger)
                    .themedRows()
            }
            if model.phase == .uncertain || model.phase == .checking {
                LinkPaymentStatusContent(model: model, l10n: l10n).themedRows()
            } else if model.candidates.isEmpty {
                InlineStatusView(systemImage: "info.circle", message: l10n.string(.homeLinkPaymentEmpty), tone: .info).themedRows()
            } else {
                ForEach(model.candidates) { candidate in candidateRow(candidate) }
                if let selected = model.selectedCandidate, !selected.isAmountExpected {
                    InlineStatusView(systemImage: "exclamationmark.triangle",
                                     message: l10n.string(.homeLinkPaymentAmountWarning), tone: .warning)
                        .themedRows()
                }
                if model.phase == .submitting {
                    HStack(spacing: Theme.Space.s3.points) {
                        ProgressView().tint(ThemeColor.accent.color)
                        Text(verbatim: l10n.string(.homeLinkPaymentSubmitting)).foregroundStyle(ThemeColor.text.color)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.updatesFrequently)
                    .themedRows()
                }
                Button { Task { await model.submit() } } label: {
                    Text(verbatim: l10n.string(.homeLinkPaymentSubmit)).frame(maxWidth: .infinity)
                }
                .buttonStyle(OrdoPrimaryButtonStyle())
                .disabled(!model.canSubmit)
                .themedRows()
            }
        }
    }

    private func candidateRow(_ candidate: PaymentCandidate) -> some View {
        let selected = model.selectedExpenseId == candidate.expenseId
        return Button { model.select(candidate.expenseId) } label: {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Space.s3.points) {
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(selected ? ThemeColor.accent.color : ThemeColor.textMuted.color)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: Theme.Space.s1.points) {
                    Text(verbatim: candidate.description)
                        .font(Theme.Typography.rowTitle.font)
                        .foregroundStyle(ThemeColor.text.color)
                    Text(verbatim: DateFormatting.string(candidate.date, language: l10n.language))
                        .font(Theme.Typography.meta.font)
                        .foregroundStyle(ThemeColor.textMuted.color)
                }
                Spacer(minLength: 0)
                Text(verbatim: money.string(candidate.amount))
                    .font(Theme.Typography.body.font)
                    .foregroundStyle(ThemeColor.text.color)
            }
        }
        .disabled(model.phase != .ready)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .themedRows()
    }
}

/// Unknown outcome (Retry / Check) or the read in progress; shown in the sheet and on Home.
struct LinkPaymentStatusContent: View {
    let model: LinkCommitmentPaymentViewModel
    let l10n: L10n

    var body: some View {
        if model.phase == .checking {
            HStack(spacing: Theme.Space.s3.points) {
                ProgressView().tint(ThemeColor.accent.color)
                Text(verbatim: l10n.string(.homeLinkPaymentChecking)).foregroundStyle(ThemeColor.text.color)
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.updatesFrequently)
        } else if model.phase == .uncertain {
            VStack(alignment: .leading, spacing: Theme.Space.s3.points) {
                InlineStatusView(systemImage: "exclamationmark.triangle", message: l10n.string(.homeLinkPaymentUnknown), tone: .warning)
                HStack(spacing: Theme.Space.s3.points) {
                    Button { Task { await model.retry() } } label: { Text(verbatim: l10n.string(.homeLinkPaymentRetry)) }
                        .buttonStyle(OrdoPrimaryButtonStyle(fullWidth: false))
                        .disabled(!model.canRetry)
                    Button { Task { await model.check() } } label: { Text(verbatim: l10n.string(.homeLinkPaymentCheck)) }
                        .buttonStyle(OrdoSecondaryButtonStyle(fullWidth: false))
                        .disabled(!model.canCheck)
                }
            }
        }
    }
}

/// Home: the unknown outcome of a closed sheet, and the Linked / Link removed notice with Undo.
struct HomeCommitmentLinkSection: View {
    let model: LinkCommitmentPaymentViewModel
    let l10n: L10n

    var body: some View {
        if model.showsStatusOnHome || model.notice != nil || model.isUndoing {
            Section {
                if model.showsStatusOnHome { LinkPaymentStatusContent(model: model, l10n: l10n) }
                if model.isUndoing {
                    HStack(spacing: Theme.Space.s3.points) {
                        ProgressView().tint(ThemeColor.accent.color)
                        Text(verbatim: l10n.string(.homeLinkPaymentUndoing)).foregroundStyle(ThemeColor.text.color)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.updatesFrequently)
                } else if let notice = model.notice {
                    let failed = { if case .error = notice { return true } else { return false } }()
                    StatusBanner(tone: failed ? .danger : .success, systemImage: failed ? "exclamationmark.triangle" : "checkmark.circle",
                                 message: l10n.string(LinkCommitmentPaymentViewModel.noticeKey(notice))) {
                        HStack(spacing: Theme.Space.s2.points) {
                            if model.canUndo {
                                Button { Task { await model.undo() } } label: { Text(verbatim: l10n.string(.homeLinkPaymentUndo)) }
                                    .buttonStyle(OrdoSecondaryButtonStyle(fullWidth: false))
                            }
                            Button { model.dismissNotice() } label: { Image(systemName: "xmark") }
                                .buttonStyle(OrdoIconButtonStyle())
                                .accessibilityLabel(Text(verbatim: l10n.string(.commonClose)))
                        }
                    }
                }
            }
            .themedRows()
        }
    }
}
