package stellar

import (
	"context"
	"testing"

	"github.com/suncrestlabs/nester/apps/api/internal/alerts/adminevents"
)

// A well-formed G-address (56 characters), used as the acting admin.
const testAdminAddress = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H"

type recordingAdminObserver struct {
	events []adminevents.Event
}

func (r *recordingAdminObserver) OnAdminEvent(_ context.Context, ev adminevents.Event) {
	r.events = append(r.events, ev)
}

type panickingAdminObserver struct{}

func (panickingAdminObserver) OnAdminEvent(context.Context, adminevents.Event) {
	panic("pager exploded")
}

type noopErrLogger struct{ msgs []string }

func (l *noopErrLogger) Error(msg string, _ ...any) { l.msgs = append(l.msgs, msg) }

func capChangeIndexed() indexedEvent {
	return indexedEvent{
		ID:         "evt-cap-1",
		ContractID: "CVAULT1",
		EventType:  "cap_chg",
		Ledger:     5150,
		TxHash:     "deadbeef",
		// Topics: (VAULT, CAP_CHG, admin: Address). Index 0 is the symbol.
		Topics: []any{"CAP_CHG", "VAULT", testAdminAddress},
		Data:   map[string]any{"old_cap": "1000", "new_cap": int64(5000)},
	}
}

func TestAdminEventFromIndexedFindsSignerAndStringifiesDiff(t *testing.T) {
	ev := adminEventFromIndexed(capChangeIndexed())

	if ev.Signer != testAdminAddress {
		t.Errorf("signer = %q, want %q", ev.Signer, testAdminAddress)
	}
	if ev.TxHash != "deadbeef" || ev.Ledger != 5150 || ev.EventID != "evt-cap-1" {
		t.Errorf("identifiers not carried: %+v", ev)
	}
	if ev.Data["new_cap"] != "5000" || ev.Data["old_cap"] != "1000" {
		t.Errorf("data not rendered as strings: %v", ev.Data)
	}
	if ev.OccurredAt.IsZero() {
		t.Error("OccurredAt must fall back to observation time, not zero")
	}
}

func TestAdminEventWithoutAddressTopicHasEmptySigner(t *testing.T) {
	ev := indexedEvent{EventType: "pause", Topics: []any{"PAUSE", "VAULT"}}
	if got := adminEventFromIndexed(ev).Signer; got != "" {
		t.Fatalf("signer = %q, want empty when no address topic is present", got)
	}
}

func TestNotifyAdminEventObserverOnlyForAdminTopics(t *testing.T) {
	obs := &recordingAdminObserver{}
	logger := &noopErrLogger{}

	notifyAdminEventObserver(context.Background(), logger, obs, indexedEvent{ID: "u1", EventType: "deposit"})
	if len(obs.events) != 0 {
		t.Fatalf("user deposit reached the admin observer: %+v", obs.events)
	}

	notifyAdminEventObserver(context.Background(), logger, obs, capChangeIndexed())
	if len(obs.events) != 1 || obs.events[0].Symbol != "cap_chg" {
		t.Fatalf("admin event not delivered once: %+v", obs.events)
	}
}

func TestNotifyAdminEventObserverContainsPanics(t *testing.T) {
	logger := &noopErrLogger{}
	// Must not panic out of the call.
	notifyAdminEventObserver(context.Background(), logger, panickingAdminObserver{}, capChangeIndexed())
	if len(logger.msgs) != 1 {
		t.Fatalf("panic not logged once, got %v", logger.msgs)
	}
}

func TestNotifyAdminEventObserverNilIsNoop(t *testing.T) {
	notifyAdminEventObserver(context.Background(), &noopErrLogger{}, nil, capChangeIndexed())
}
