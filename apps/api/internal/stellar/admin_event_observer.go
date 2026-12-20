package stellar

import (
	"context"
	"fmt"
	"regexp"
	"time"

	"github.com/suncrestlabs/nester/apps/api/internal/alerts/adminevents"
)

// AdminEventObserver is notified of admin-type contract events the indexer
// has just applied (nester#1548). Admin events carry no balance mutation, so
// the indexer applies them with the normal event path and then hands them
// here.
//
// Like DepositObserver, it runs after the event's transaction commits, never
// inside it. A slow or failing observer must not roll back indexing.
type AdminEventObserver interface {
	OnAdminEvent(ctx context.Context, ev adminevents.Event)
}

// stellarAddress matches a G... account or C... contract address. Admin
// events put the acting address in a topic, and this finds it without
// depending on its position.
var stellarAddress = regexp.MustCompile(`^[GC][A-Z2-7]{55}$`)

// adminEventFromIndexed converts an indexed event for the observer. It is a
// pure function so the conversion can be tested without a database.
func adminEventFromIndexed(event indexedEvent) adminevents.Event {
	data := make(map[string]string, len(event.Data))
	for k, v := range event.Data {
		data[k] = fmt.Sprint(v)
	}

	signer := ""
	for _, topic := range event.Topics[min(1, len(event.Topics)):] {
		if s, ok := topic.(string); ok && stellarAddress.MatchString(s) {
			signer = s
			break
		}
	}

	return adminevents.Event{
		EventID:    event.ID,
		ContractID: event.ContractID,
		Symbol:     event.EventType,
		TxHash:     event.TxHash,
		Ledger:     event.Ledger,
		Signer:     signer,
		Data:       data,
		OccurredAt: occurredAt(event),
	}
}

func occurredAt(event indexedEvent) time.Time {
	if !event.LedgerClosedAt.IsZero() {
		return event.LedgerClosedAt
	}
	return time.Now().UTC()
}

// notifyAdminEventObserver calls the observer for admin-type events only. It
// contains any panic so the caller's poll loop keeps running.
func notifyAdminEventObserver(ctx context.Context, logger interface {
	Error(msg string, args ...any)
}, observer AdminEventObserver, event indexedEvent) {
	if observer == nil || !adminevents.IsAdminTopic(event.EventType) {
		return
	}
	defer func() {
		if r := recover(); r != nil && logger != nil {
			logger.Error("admin event observer panicked", "event_id", event.ID, "panic", fmt.Sprint(r))
		}
	}()
	observer.OnAdminEvent(ctx, adminEventFromIndexed(event))
}
