package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/shopspring/decimal"

	"github.com/suncrestlabs/nester/apps/api/internal/auth"
	"github.com/suncrestlabs/nester/apps/api/internal/domain/activity"
	"github.com/suncrestlabs/nester/apps/api/pkg/listquery"
	logpkg "github.com/suncrestlabs/nester/apps/api/pkg/logger"
	"github.com/suncrestlabs/nester/apps/api/pkg/response"
)

// ActivityLister is the read side ActivityHandler depends on — satisfied by
// *service.ActivityService, kept as an interface so handler tests can stub
// it without a database.
type ActivityLister interface {
	List(ctx context.Context, userID uuid.UUID, filter activity.ListFilter) ([]activity.Item, string, string, error)
	Summary(ctx context.Context, userID uuid.UUID, filter activity.ListFilter) ([]activity.AssetSummary, error)
}

// ActivityHandler serves GET /api/v1/activity, the unified transaction-
// history feed the dApp's history page consumes, and its totals.
type ActivityHandler struct {
	svc ActivityLister
}

func NewActivityHandler(svc ActivityLister) *ActivityHandler {
	return &ActivityHandler{svc: svc}
}

func (h *ActivityHandler) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/activity", h.list)
	mux.HandleFunc("GET /api/v1/activity/summary", h.summary)
}

// activityItemDTO matches the frontend's fixed Transaction contract
// (apps/dapp/frontend/app/dashboard/history/page.tsx) — Title-Case
// type/status strings, not the internal activity.Item shape or the shared
// response.Response envelope. Amount is decimal.Decimal (serialises to an
// exact JSON string, see shopspring/decimal's MarshalJSON) rather than
// float64: it used to be converted with Float64(), which silently discarded
// precision on the way out of the API (#1223).
type activityItemDTO struct {
	ID        string          `json:"id"`
	Timestamp string          `json:"timestamp"`
	Type      string          `json:"type"`
	VaultName string          `json:"vaultName"`
	Amount    decimal.Decimal `json:"amount"`
	Asset     string          `json:"asset"`
	Status    string          `json:"status"`
	TxHash    string          `json:"txHash,omitempty"`
	// Shares and SharePrice are omitted for rows that did not record them
	// (yield earned, and older deposits).
	Shares     *decimal.Decimal `json:"shares,omitempty"`
	SharePrice *decimal.Decimal `json:"sharePrice,omitempty"`
}

// activityListResponse is a deliberate, documented exception to the shared
// response.Response envelope: it matches the frontend's pre-existing,
// already-coded ActivityResponse contract literally, since that contract is
// fixed and there's no reason to force a frontend rewrite to adopt it.
type activityListResponse struct {
	Data       []activityItemDTO `json:"data"`
	NextCursor string            `json:"nextCursor,omitempty"`
	PrevCursor string            `json:"prevCursor,omitempty"`
}

var activityTypeInternalToDisplay = map[activity.EventType]string{
	activity.EventDeposit:     "Deposit",
	activity.EventWithdrawal:  "Withdrawal",
	activity.EventRebalance:   "Rebalance",
	activity.EventYieldEarned: "Yield Earned",
}

var activityStatusInternalToDisplay = map[activity.Status]string{
	activity.StatusCompleted: "Confirmed",
	activity.StatusPending:   "Pending",
	activity.StatusFailed:    "Failed",
}

func (h *ActivityHandler) list(w http.ResponseWriter, r *http.Request) {
	userID, filter, ok := parseActivityRequest(w, r)
	if !ok {
		return
	}

	items, nextCursor, prevCursor, err := h.svc.List(r.Context(), userID, filter)
	if err != nil {
		if errors.Is(err, listquery.ErrInvalidQuery) {
			response.WriteJSON(w, http.StatusBadRequest, response.ValidationErr(err.Error()))
			return
		}
		logpkg.FromContext(r.Context()).Error("activity list failed", "user_id", userID, "error", err)
		response.WriteJSON(w, http.StatusInternalServerError, response.Err(http.StatusInternalServerError, "INTERNAL_ERROR", "internal server error"))
		return
	}

	dtos := make([]activityItemDTO, len(items))
	for i, it := range items {
		typeLabel, knownType := activityTypeInternalToDisplay[it.Type]
		if !knownType {
			typeLabel = string(it.Type)
		}
		statusLabel, knownStatus := activityStatusInternalToDisplay[it.Status]
		if !knownStatus {
			statusLabel = string(it.Status)
		}
		dtos[i] = activityItemDTO{
			ID:         it.ID.String(),
			Timestamp:  it.CreatedAt.UTC().Format(time.RFC3339),
			Type:       typeLabel,
			VaultName:  it.VaultName,
			Amount:     it.Amount,
			Asset:      it.Currency,
			Status:     statusLabel,
			TxHash:     it.Ref,
			Shares:     it.Shares,
			SharePrice: it.SharePrice,
		}
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(activityListResponse{
		Data:       dtos,
		NextCursor: nextCursor,
		PrevCursor: prevCursor,
	})
}

// summary serves per-asset totals over the whole filtered range. It takes the
// same query parameters as list and ignores cursor and limit.
func (h *ActivityHandler) summary(w http.ResponseWriter, r *http.Request) {
	userID, filter, ok := parseActivityRequest(w, r)
	if !ok {
		return
	}

	totals, err := h.svc.Summary(r.Context(), userID, filter)
	if err != nil {
		response.WriteJSON(w, http.StatusInternalServerError, response.Err(http.StatusInternalServerError, "INTERNAL_ERROR", "could not load activity summary"))
		return
	}
	response.WriteJSON(w, http.StatusOK, response.OK(totals))
}

// parseActivityRequest reads the caller and filter shared by list and summary.
// When ok is false it has already written the error response.
func parseActivityRequest(w http.ResponseWriter, r *http.Request) (userID uuid.UUID, filter activity.ListFilter, ok bool) {
	user, ok := auth.GetUserFromContext(r.Context())
	if !ok {
		response.WriteJSON(w, http.StatusUnauthorized, response.Err(http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized"))
		return uuid.Nil, activity.ListFilter{}, false
	}
	userID, err := uuid.Parse(user.ID)
	if err != nil {
		response.WriteJSON(w, http.StatusUnauthorized, response.Err(http.StatusUnauthorized, "UNAUTHORIZED", "invalid token subject"))
		return uuid.Nil, activity.ListFilter{}, false
	}

	params, err := listquery.ParseActivityList(r)
	if err != nil {
		if writeLimitError(w, err) {
			return uuid.Nil, activity.ListFilter{}, false
		}
		response.WriteJSON(w, http.StatusBadRequest, response.ValidationErr(err.Error()))
		return uuid.Nil, activity.ListFilter{}, false
	}

	types := make([]activity.EventType, len(params.Types))
	for i, t := range params.Types {
		types[i] = activity.EventType(t)
	}

	return userID, activity.ListFilter{
		Types:    types,
		Status:   activity.Status(params.Status),
		VaultID:  params.VaultID,
		From:     params.From,
		To:       params.To,
		Search:   params.Search,
		Cursor:   params.Cursor,
		Backward: params.Backward,
		Limit:    params.Limit,
	}, true
}
