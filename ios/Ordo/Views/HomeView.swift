import SwiftUI

/// Home, the first tab: attention items, recent activity and upcoming paychecks, with Add expense
/// and Add deposit. Reports and Settings are tabs of their own.
struct HomeView: View {
    let model: HomeViewModel
    let capture: CaptureViewModel
    /// An edit or delete is on its way to the server: one write at a time.
    let writeBlocked: Bool
    let l10n: L10n
    /// Jumps to Plan, Recurring expenses, Changes to review (`AppModel.openRecurringReviews`).
    var openReviews: () -> Void = {}
    var openPaychecks: () -> Void = {}
    /// Link a due paycheck in place: the receipt form opens over Home.
    var paychecks: PaychecksViewModel?
    var isLinking = false
    var linkUnavailable = false
    var linkPaycheck: (PaycheckAttentionItem) -> Void = { _ in }
    var dismissLinkUnavailable: () -> Void = {}
    /// Link a transaction as the payment of a due recurring expense (#368).
    var commitmentLink: LinkCommitmentPaymentViewModel?
    @State private var linkNotice: PaychecksViewModel.Notice?
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        NavigationStack {
            content
                .themedCanvas()
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    // Capture does not depend on the Home read, so it stays available in every
                    // phase except the first load.
                    if model.phase != .loading || capture.hasPending || capture.notice != nil {
                        AddActionsBar(model: capture, writeBlocked: writeBlocked, l10n: l10n)
                    }
                }
                .navigationTitle(l10n.string(.homePageTitle))
                .sheet(isPresented: Binding(get: { capture.isSheetPresented },
                                            set: { if !$0 { capture.sheetDismissed() } })) {
                    CaptureSheet(model: capture, writeBlocked: writeBlocked, l10n: l10n)
                }
                .sheet(isPresented: Binding(get: { paychecks.map { $0.isSheetPresented && $0.receiptOrigin == .home } ?? false },
                                            set: { if !$0 { paychecks?.sheetDismissed() } })) {
                    if let paychecks { RecordReceiptSheet(model: paychecks, presenter: PaychecksPresenter(l10n: l10n)) }
                }
                .sheet(isPresented: Binding(get: { commitmentLink?.isSheetPresented ?? false },
                                            set: { if !$0 { commitmentLink?.sheetDismissed() } })) {
                    if let commitmentLink, case .loaded(let snapshot) = model.phase {
                        LinkCommitmentPaymentSheet(model: commitmentLink, currencyCode: snapshot.currencyCode, l10n: l10n)
                    }
                }
                .onChange(of: commitmentLink?.notice) { _, notice in
                    if let notice { AccessibilityNotification.Announcement(l10n.string(LinkCommitmentPaymentViewModel.noticeKey(notice))).post() }
                }
                .onChange(of: paychecks?.notice) { _, notice in
                    // A link outcome is shown on Home and cleared so it does not reappear on Paychecks.
                    guard let paychecks, let notice, paychecks.receiptOrigin == .home else { return }
                    linkNotice = notice
                    AccessibilityNotification.Announcement(l10n.string(PaychecksPresenter.noticeKey(notice))).post()
                    paychecks.dismissNotice()
                }
                .onChange(of: capture.notice) { _, notice in
                    if let notice { AccessibilityNotification.Announcement(l10n.string(CapturePresenter.noticeKey(notice))).post() }
                }
                // A small success tap, only when a save is confirmed (never for the other notices).
                .sensoryFeedback(.success, trigger: capture.notice) { _, notice in
                    if case .saved = notice { true } else { false }
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { Task { await model.reloadIfDateChanged() } }
                }
        }
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading:
            ProgressView(l10n.string(.homeLoadingHome))
                .tint(ThemeColor.accent.color)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityAddTraits(.updatesFrequently)
        case .loaded(let snapshot):
            let presenter = HomePresenter(l10n: l10n, currencyCode: snapshot.currencyCode)
            List {
                HomeLinkStatusSection(paychecks: paychecks, notice: $linkNotice, linkUnavailable: linkUnavailable,
                                      dismissLinkUnavailable: dismissLinkUnavailable, openPaychecks: openPaychecks, l10n: l10n)
                if let commitmentLink { HomeCommitmentLinkSection(model: commitmentLink, l10n: l10n) }
                AttentionSection(state: snapshot.attention, presenter: presenter, reviewsEnabled: !writeBlocked, openReviews: openReviews,
                                 paycheckAttention: snapshot.paycheckAttention, openPaychecks: openPaychecks,
                                 linkEnabled: !writeBlocked && !isLinking && !capture.hasPending && !capture.isSheetPresented
                                     && (paychecks?.writePhase ?? .idle) == .idle && !(commitmentLink?.isWriting ?? false),
                                 linkPaycheck: linkPaycheck,
                                 commitmentDue: snapshot.commitmentDue,
                                 confirmCommitment: { item in
                                     // Same gate as Link: one form and one write at a time.
                                     guard !writeBlocked, !isLinking, (paychecks?.writePhase ?? .idle) == .idle else { return }
                                     capture.beginCommitmentPayment(item)
                                 },
                                 linkCommitment: { item in
                                     guard !writeBlocked, !isLinking, !capture.hasPending, !capture.isSheetPresented,
                                           (paychecks?.writePhase ?? .idle) == .idle else { return }
                                     Task { await commitmentLink?.begin(item) }
                                 })
                RecentActivitySection(state: snapshot.recentActivity, presenter: presenter)
                UpcomingSection(state: snapshot.upcoming, presenter: presenter)
            }
            .themedList()
            .refreshable { await model.refresh() }
        case .homeUnavailable:
            failure("exclamationmark.triangle", l10n.string(.homeActivityRequestUnavailable), tone: .warning)
        case .offline:
            failure("wifi.slash", l10n.string(.appOffline), tone: .neutral)
        case .failed:
            failure("exclamationmark.triangle", l10n.string(.homeActivityRequestUnavailable), tone: .danger)
        }
    }

    private func failure(_ icon: String, _ message: String, tone: StatusTone) -> some View {
        ScrollView {
            StatusMessageView(systemImage: icon, message: message, tone: tone,
                              retryTitle: l10n.string(.homeActivityRetry)) {
                Task { await model.load() }
            }
            .padding(.top, Theme.Space.s7.points)
        }
        .refreshable { await model.refresh() }
        .onAppear { AccessibilityNotification.Announcement(message).post() }
    }
}
