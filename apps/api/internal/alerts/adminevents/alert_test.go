package adminevents

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"
)

type recordingNotifier struct {
	alerts []Alert
	err    error
}

func (r *recordingNotifier) Notify(_ context.Context, a Alert) error {
	r.alerts = append(r.alerts, a)
	return r.err
}

type fakeClock struct{ t time.Time }

func (c *fakeClock) now() time.Time { return c.t }

const planSigner = "GADMINSIGNERXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"

func capChangeEvent() Event {
	return Event{
		EventID:    "evt-1",
		ContractID: "CVAULT1",
		Symbol:     "CAP_CHG",
		TxHash:     "abcdef0123",
		Ledger:     4242,
		Signer:     planSigner,
		Data:       map[string]string{"old_cap": "1000", "new_cap": "5000"},
		OccurredAt: time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC),
	}
}

func TestBuildCarriesSignerTxHashAndDiff(t *testing.T) {
	d := NewDispatcher(nil, nil, nil)
	a, ok := d.Build(capChangeEvent())
	if !ok {
		t.Fatal("CAP_CHG is admin type but Build returned false")
	}
	if a.Severity != "high" {
		t.Errorf("severity = %q, want high", a.Severity)
	}
	if a.Category != CategoryConfig {
		t.Errorf("category = %q, want %q", a.Category, CategoryConfig)
	}
	if a.Signer != planSigner || a.TxHash != "abcdef0123" || a.Ledger != 4242 {
		t.Errorf("signer/tx/ledger not carried: %+v", a)
	}
	want := []string{"new_cap: 5000", "old_cap: 1000"}
	if strings.Join(a.Diff, "|") != strings.Join(want, "|") {
		t.Errorf("diff = %v, want %v", a.Diff, want)
	}
	if a.Suppressed {
		t.Error("alert suppressed without any acknowledgement")
	}
}

func TestBuildIgnoresNonAdminEvents(t *testing.T) {
	d := NewDispatcher(nil, nil, nil)
	if _, ok := d.Build(Event{Symbol: "DEPOSIT"}); ok {
		t.Fatal("DEPOSIT is user type and must not alert")
	}
}

func TestHandleDeliversAndSurvivesNotifierErrors(t *testing.T) {
	n := &recordingNotifier{err: errors.New("pager down")}
	d := NewDispatcher(n, nil, slog.New(slog.NewTextHandler(&bytes.Buffer{}, nil)))
	if !d.Handle(context.Background(), capChangeEvent()) {
		t.Fatal("Handle should report an admin event")
	}
	if len(n.alerts) != 1 {
		t.Fatalf("notifier called %d times, want 1", len(n.alerts))
	}
}

func TestSuppressionMarksAlertWithinWindowOnly(t *testing.T) {
	clock := &fakeClock{t: time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)}
	sup := NewSuppressions(clock.now)
	if _, err := sup.Acknowledge("CVAULT1", "", "planned fee migration", 30*time.Minute); err != nil {
		t.Fatalf("Acknowledge: %v", err)
	}
	d := NewDispatcher(nil, sup, nil)

	a, _ := d.Build(capChangeEvent())
	if !a.Suppressed || a.SuppressionReason != "planned fee migration" {
		t.Fatalf("event inside window not suppressed: %+v", a)
	}

	clock.t = clock.t.Add(31 * time.Minute)
	a, _ = d.Build(capChangeEvent())
	if a.Suppressed {
		t.Fatal("suppression still active after its window ended")
	}
}

func TestSuppressionIsScopedToContractAndSymbol(t *testing.T) {
	clock := &fakeClock{t: time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)}
	sup := NewSuppressions(clock.now)
	if _, err := sup.Acknowledge("CVAULT1", "CAP_CHG", "cap raise", time.Hour); err != nil {
		t.Fatal(err)
	}
	d := NewDispatcher(nil, sup, nil)

	role := capChangeEvent()
	role.Symbol = "ROLE_GRANTED"
	if a, _ := d.Build(role); a.Suppressed {
		t.Error("a symbol-scoped suppression covered an unrelated admin topic")
	}

	other := capChangeEvent()
	other.ContractID = "COTHER"
	if a, _ := d.Build(other); a.Suppressed {
		t.Error("a suppression on one contract covered another contract")
	}
}

func TestAcknowledgeRejectsUnsafeEntries(t *testing.T) {
	sup := NewSuppressions(nil)
	cases := map[string]struct {
		contract, reason string
		window           time.Duration
	}{
		"no contract":      {"", "x", time.Hour},
		"no reason":        {"C1", "  ", time.Hour},
		"window too long":  {"C1", "x", MaxSuppressionWindow + time.Second},
		"window too short": {"C1", "x", 30 * time.Second},
	}
	for name, tc := range cases {
		if _, err := sup.Acknowledge(tc.contract, "", tc.reason, tc.window); !errors.Is(err, ErrInvalidSuppression) {
			t.Errorf("%s: err = %v, want ErrInvalidSuppression", name, err)
		}
	}
}

func TestLogNotifierLevelsSuppressedAndUnsuppressed(t *testing.T) {
	var buf bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelInfo}))
	n := LogNotifier{Logger: logger}

	a, _ := NewDispatcher(nil, nil, nil).Build(capChangeEvent())
	if err := n.Notify(context.Background(), a); err != nil {
		t.Fatal(err)
	}
	a.Suppressed = true
	a.SuppressionReason = "planned"
	if err := n.Notify(context.Background(), a); err != nil {
		t.Fatal(err)
	}

	out := buf.String()
	if !strings.Contains(out, "level=ERROR") || !strings.Contains(out, "admin event alert") {
		t.Errorf("unsuppressed alert not logged at error:\n%s", out)
	}
	if !strings.Contains(out, "level=INFO") || !strings.Contains(out, "paging suppressed") {
		t.Errorf("suppressed alert not logged at info:\n%s", out)
	}
	if !strings.Contains(out, "tx_hash=abcdef0123") || !strings.Contains(out, "signer=GADMIN") {
		t.Errorf("tx hash or signer missing from log line:\n%s", out)
	}
}
