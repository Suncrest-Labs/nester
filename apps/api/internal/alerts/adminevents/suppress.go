package adminevents

import (
	"errors"
	"strings"
	"sync"
	"time"
)

// MaxSuppressionWindow caps how long a planned-change acknowledgement can
// last. A suppression is meant for one planned change, not a standing
// silence over an admin contract.
const MaxSuppressionWindow = 24 * time.Hour

// Suppression acknowledges planned admin changes on one contract for a short
// window. Matching events still produce an alert, marked Suppressed, so the
// audit trail is complete. Only the paging is turned off.
type Suppression struct {
	ContractID string
	// Symbol limits the suppression to one topic symbol. Empty covers every
	// admin topic on the contract for the window.
	Symbol string
	Reason string
	Until  time.Time
}

// Suppressions is the in-memory acknowledgement store. Entries expire on
// their own; a restart clears them, which is acceptable for windows of
// hours. A deployment with several API replicas would need a shared store
// first.
type Suppressions struct {
	mu      sync.Mutex
	entries []Suppression
	now     func() time.Time
}

// NewSuppressions builds an empty store. A nil clock uses time.Now.
func NewSuppressions(now func() time.Time) *Suppressions {
	if now == nil {
		now = time.Now
	}
	return &Suppressions{now: now}
}

// ErrInvalidSuppression is returned for an acknowledgement that is not
// specific enough to be safe.
var ErrInvalidSuppression = errors.New("adminevents: invalid suppression")

// Acknowledge adds a suppression for a planned change. It needs a contract, a
// reason, and a window between 1 minute and MaxSuppressionWindow.
func (s *Suppressions) Acknowledge(contractID, symbol, reason string, window time.Duration) (Suppression, error) {
	contractID = strings.TrimSpace(contractID)
	reason = strings.TrimSpace(reason)
	switch {
	case contractID == "":
		return Suppression{}, errors.Join(ErrInvalidSuppression, errors.New("contract id is required"))
	case reason == "":
		return Suppression{}, errors.Join(ErrInvalidSuppression, errors.New("reason is required"))
	case window < time.Minute || window > MaxSuppressionWindow:
		return Suppression{}, errors.Join(ErrInvalidSuppression, errors.New("window must be between 1m and 24h"))
	}
	entry := Suppression{
		ContractID: contractID,
		Symbol:     normalize(symbol),
		Reason:     reason,
		Until:      s.now().Add(window),
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.entries = append(s.entries, entry)
	return entry, nil
}

// Match returns the active suppression that covers an event, if any. Expired
// entries are dropped on the way.
func (s *Suppressions) Match(contractID, symbol string) (Suppression, bool) {
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()

	live := s.entries[:0]
	var found Suppression
	matched := false
	for _, e := range s.entries {
		if !now.Before(e.Until) {
			continue
		}
		live = append(live, e)
		if matched || e.ContractID != contractID {
			continue
		}
		if e.Symbol == "" || e.Symbol == normalize(symbol) {
			found = e
			matched = true
		}
	}
	s.entries = live
	return found, matched
}
