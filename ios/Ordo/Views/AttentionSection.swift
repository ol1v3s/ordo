import SwiftUI

struct AttentionSection: View {
    let state: SectionState<AttentionContent>
    let presenter: HomePresenter
    /// Opens Plan, Recurring expenses at Changes to review. Off while a write is in flight.
    var reviewsEnabled = true
    var openReviews: () -> Void = {}
    var paycheckAttention: PaycheckAttentionState = .absent
    var openPaychecks: () -> Void = {}
    var linkEnabled = true
    var linkPaycheck: (PaycheckAttentionItem) -> Void = { _ in }
    var commitmentDue: CommitmentDueState = .absent
    var confirmCommitment: (CommitmentDueItem) -> Void = { _ in }
    var linkCommitment: (CommitmentDueItem) -> Void = { _ in }

    var body: some View {
        if HomePresenter.showsAttention(state, paycheckAttention, commitmentDue) { section }
    }

    private var section: some View {
        Section {
            switch HomePresenter.attentionNotice(state, paycheckAttention, commitmentDue) {
            case .malformed:
                InlineStatusView(systemImage: "exclamationmark.triangle", message: presenter.l10n.string(.homeAttentionMalformed), tone: .warning)
            case .unavailable:
                InlineStatusView(systemImage: "exclamationmark.triangle", message: presenter.l10n.string(.homeAttentionUnavailable), tone: .warning)
            case .partial:
                InlineStatusView(systemImage: "exclamationmark.triangle", message: presenter.l10n.string(.homeAttentionPartialUnavailable), tone: .warning)
            case .none:
                EmptyView()
            }
            ForEach(HomePresenter.allRows(state, paycheckAttention, commitmentDue)) { row in
                if case .paycheck(let item) = row {
                    HStack(alignment: .center, spacing: Theme.Space.s3.points) {
                        rowContent(row)
                        Spacer(minLength: 0)
                        Button { linkPaycheck(item) } label: { Text(verbatim: presenter.l10n.string(.homeAttentionLink)) }
                            .buttonStyle(OrdoSecondaryButtonStyle(fullWidth: false))
                            .disabled(!linkEnabled)
                            .accessibilityLabel(Text(verbatim: presenter.l10n.string(.homeAttentionLinkFor, item.displayName)))
                    }
                } else if case .commitmentDue(let item) = row {
                    HStack(alignment: .center, spacing: Theme.Space.s3.points) {
                        rowContent(row)
                        Spacer(minLength: 0)
                        Button { confirmCommitment(item) } label: { Text(verbatim: presenter.confirmTitle(item)) }
                            .buttonStyle(OrdoSecondaryButtonStyle(fullWidth: false))
                            .disabled(!linkEnabled)
                            .accessibilityLabel(Text(verbatim: presenter.l10n.string(.homeAttentionRecordFor, item.name)))
                        Button { linkCommitment(item) } label: { Text(verbatim: presenter.l10n.string(.homeAttentionLink)) }
                            .buttonStyle(OrdoSecondaryButtonStyle(fullWidth: false))
                            .disabled(!linkEnabled)
                            .accessibilityLabel(Text(verbatim: presenter.l10n.string(.homeLinkPaymentFor, item.name)))
                    }
                } else {
                    rowContent(row)
                }
            }
            if let link = HomePresenter.attentionLink(state) {
                Button { openReviews() } label: {
                    HStack {
                        Text(verbatim: presenter.title(for: link))
                            .font(Theme.Typography.rowTitle.font)
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").accessibilityHidden(true)
                    }
                    .foregroundStyle(reviewsEnabled ? ThemeColor.accent.color : ThemeColor.textMuted.color)
                }
                .disabled(!reviewsEnabled)
            }
        } header: {
            Text(verbatim: presenter.l10n.string(.homeAttentionHeading)).themedSectionHeader().accessibilityAddTraits(.isHeader)
        }
        .themedRows()
    }

    private func rowContent(_ row: AttentionRow) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Space.s3.points) {
            Image(systemName: glyph(for: row))
                .foregroundStyle(tone(for: row).foreground.color)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Theme.Space.s1.points) {
                Text(verbatim: presenter.title(for: row))
                    .font(Theme.Typography.rowTitle.font)
                    .foregroundStyle(ThemeColor.text.color)
                Text(verbatim: presenter.detail(for: row))
                    .font(Theme.Typography.meta.font)
                    .foregroundStyle(ThemeColor.textMuted.color)
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// Budgets are a warning; recurring-expense reviews are information.
    private func tone(for row: AttentionRow) -> StatusTone {
        switch row {
        case .budget: .warning
        case .commitment: .info
        case .paycheck: .info
        case .commitmentDue(let item): item.isLate ? .warning : .info
        }
    }

    private func glyph(for row: AttentionRow) -> String {
        switch row {
        case .budget: "exclamationmark.triangle"
        case .commitment: "info.circle"
        case .paycheck: "calendar"
        case .commitmentDue: "repeat"
        }
    }
}

/// Outcome of a Link started on Home: the paychecks notice, an unknown write (Retry / Check) when
/// the form is closed, or "can't link here" with a way to Paychecks.
struct HomeLinkStatusSection: View {
    let paychecks: PaychecksViewModel?
    @Binding var notice: PaychecksViewModel.Notice?
    let linkUnavailable: Bool
    let dismissLinkUnavailable: () -> Void
    let openPaychecks: () -> Void
    let l10n: L10n

    private var showsWrite: Bool {
        guard let paychecks else { return false }
        return paychecks.writePhase != .idle && !paychecks.isSheetPresented && paychecks.receiptOrigin == .home
    }

    var body: some View {
        if notice != nil || linkUnavailable || showsWrite {
            Section {
                if let paychecks, showsWrite { PaychecksStatusContent(model: paychecks, l10n: l10n) }
                if let current = notice {
                    StatusBanner(tone: PaychecksPresenter.noticeTone(current), systemImage: PaychecksPresenter.noticeIcon(current),
                                 message: l10n.string(PaychecksPresenter.noticeKey(current))) {
                        Button { notice = nil } label: { Image(systemName: "xmark") }
                            .buttonStyle(OrdoIconButtonStyle())
                            .accessibilityLabel(Text(verbatim: l10n.string(.commonClose)))
                    }
                }
                if linkUnavailable {
                    InlineStatusView(systemImage: "exclamationmark.triangle", message: l10n.string(.homeAttentionLinkUnavailable), tone: .warning)
                    Button { dismissLinkUnavailable(); openPaychecks() } label: {
                        Text(verbatim: l10n.string(.homeAttentionOpenPaychecks))
                    }
                }
            }
            .themedRows()
        }
    }
}
