// Package activity provides the unified transaction-history feed
// (GET /api/v1/activity): deposits, withdrawals, rebalances,
// and yield harvests for a single user, merged into one cursor-paginated,
// filterable, searchable list.
package activity

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/shopspring/decimal"
)

// EventType is the kind of activity event, normalized across the several
// source tables the feed is built from.
type EventType string

const (
	EventDeposit     EventType = "deposit"
	EventWithdrawal  EventType = "withdrawal"
	EventRebalance   EventType = "rebalance"
	EventYieldEarned EventType = "yield_earned"
)

// Status is the normalized lifecycle state of an activity event.
type Status string

const (
	StatusPending   Status = "pending"
	StatusCompleted Status = "completed"
	StatusFailed    Status = "failed"
)

// Item is one row of the unified activity feed.
type Item struct {
	ID        uuid.UUID
	Type      EventType
	Amount    decimal.Decimal
	Currency  string
	Status    Status
	CreatedAt time.Time
	VaultID   uuid.UUID
	VaultName string
	Ref       string // transaction hash / external reference, may be empty
	// Shares and SharePrice are set only for vault deposits, withdrawals and
	// rebalances that recorded them. Yield rows leave both nil.
	Shares     *decimal.Decimal
	SharePrice *decimal.Decimal
}

// ListFilter drives the unified activity feed query for a single user.
type ListFilter struct {
	Types    []EventType
	Status   Status
	VaultID  string
	From     *time.Time
	To       *time.Time
	Search   string
	Cursor   string
	Backward bool
	Limit    int
}

// AssetSummary totals one asset over every activity row matching a filter.
type AssetSummary struct {
	Asset     string          `json:"asset"`
	Deposited decimal.Decimal `json:"deposited"`
	Withdrawn decimal.Decimal `json:"withdrawn"`
	Yield     decimal.Decimal `json:"yield"`
}

// Repository is the read side of the unified activity feed.
type Repository interface {
	List(ctx context.Context, userID uuid.UUID, filter ListFilter) (items []Item, nextCursor, prevCursor string, err error)
	// Summary applies the same filter as List but ignores Cursor, Backward
	// and Limit, so its totals do not depend on the page being viewed.
	Summary(ctx context.Context, userID uuid.UUID, filter ListFilter) ([]AssetSummary, error)
}
