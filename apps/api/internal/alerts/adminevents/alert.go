package adminevents

import (
	"context"
	"log/slog"
	"sort"
	"strings"
	"time"
)

// Event is one admin-type on-chain event, as the indexer saw it.
type Event struct {
	EventID    string
	ContractID string
	Symbol     string
	TxHash     string
	Ledger     uint64
	// Signer is the admin, operator or upgrader address from the topics, when
	// present. Empty when the event does not carry one.
	Signer string
	// Data is the event value rendered as strings. It is the diff shown in
	// the alert.
	Data       map[string]string
	OccurredAt time.Time
}

// Alert is what is sent for an admin event.
type Alert struct {
	Severity          string // always "high": admin events never wait for a threshold
	Category          Category
	Description       string
	Symbol            string
	ContractID        string
	EventID           string
	TxHash            string
	Ledger            uint64
	Signer            string
	Diff              []string // sorted "key: value" lines from the event data
	OccurredAt        time.Time
	Suppressed        bool
	SuppressionReason string
}

// Notifier delivers an alert. Suppressed alerts are delivered too, marked as
// such, so the record stays complete even when paging is off.
type Notifier interface {
	Notify(ctx context.Context, alert Alert) error
}

// Dispatcher classifies events, checks suppressions, and hands alerts to the
// notifier. It implements the indexer's AdminEventObserver.
type Dispatcher struct {
	notifier     Notifier
	suppressions *Suppressions
	logger       *slog.Logger
}

// NewDispatcher builds a dispatcher. A nil notifier drops alerts after
// classification, which is useful in tests. A nil suppression store means no
// suppressions. A nil logger uses slog.Default.
func NewDispatcher(notifier Notifier, suppressions *Suppressions, logger *slog.Logger) *Dispatcher {
	if logger == nil {
		logger = slog.Default()
	}
	return &Dispatcher{notifier: notifier, suppressions: suppressions, logger: logger}
}

// Build turns an event into an alert. It returns false for non-admin topics.
// Suppression is checked here so the Suppressed flag is set before delivery.
func (d *Dispatcher) Build(ev Event) (Alert, bool) {
	c, ok := Classify(ev.Symbol)
	if !ok {
		return Alert{}, false
	}
	a := Alert{
		Severity:    "high",
		Category:    c.Category,
		Description: c.Description,
		Symbol:      strings.ToUpper(strings.TrimSpace(ev.Symbol)),
		ContractID:  ev.ContractID,
		EventID:     ev.EventID,
		TxHash:      ev.TxHash,
		Ledger:      ev.Ledger,
		Signer:      ev.Signer,
		Diff:        diffLines(ev.Data),
		OccurredAt:  ev.OccurredAt,
	}
	if d.suppressions != nil {
		if s, found := d.suppressions.Match(ev.ContractID, ev.Symbol); found {
			a.Suppressed = true
			a.SuppressionReason = s.Reason
		}
	}
	return a, true
}

// Handle classifies one event and delivers its alert. Delivery errors are
// logged and not returned: an alert problem must never stop indexing.
func (d *Dispatcher) Handle(ctx context.Context, ev Event) bool {
	alert, ok := d.Build(ev)
	if !ok {
		return false
	}
	if d.notifier == nil {
		return true
	}
	if err := d.notifier.Notify(ctx, alert); err != nil {
		d.logger.ErrorContext(ctx, "admin event alert delivery failed",
			"event_id", ev.EventID, "symbol", alert.Symbol, "contract_id", ev.ContractID, "error", err)
	}
	return true
}

// OnAdminEvent is the indexer hook. It is Handle without the return value.
func (d *Dispatcher) OnAdminEvent(ctx context.Context, ev Event) {
	d.Handle(ctx, ev)
}

func diffLines(data map[string]string) []string {
	out := make([]string, 0, len(data))
	for k, v := range data {
		out = append(out, k+": "+v)
	}
	sort.Strings(out)
	return out
}

// LogNotifier writes alerts to structured logs. Unsuppressed alerts log at
// error level, the same as reconciliation divergences. Suppressed alerts log
// at info.
type LogNotifier struct {
	Logger *slog.Logger
}

// Notify logs one alert.
func (n LogNotifier) Notify(ctx context.Context, a Alert) error {
	logger := n.Logger
	if logger == nil {
		logger = slog.Default()
	}
	attrs := []any{
		"severity", a.Severity,
		"category", string(a.Category),
		"symbol", a.Symbol,
		"description", a.Description,
		"contract_id", a.ContractID,
		"tx_hash", a.TxHash,
		"ledger", a.Ledger,
		"signer", a.Signer,
		"event_id", a.EventID,
		"diff", strings.Join(a.Diff, "; "),
	}
	if a.Suppressed {
		attrs = append(attrs, "suppression_reason", a.SuppressionReason)
		logger.InfoContext(ctx, "admin event acknowledged (planned change, paging suppressed)", attrs...)
		return nil
	}
	logger.ErrorContext(ctx, "admin event alert", attrs...)
	return nil
}
