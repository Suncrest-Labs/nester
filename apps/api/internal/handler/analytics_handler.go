package handler

import (
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/suncrestlabs/nester/apps/api/internal/auth"
	"github.com/suncrestlabs/nester/apps/api/internal/service/performance"
	"github.com/suncrestlabs/nester/apps/api/pkg/logger"
	"github.com/suncrestlabs/nester/apps/api/pkg/response"
)

// Analytics response payloads live in internal/domain/analytics, which models
// monetary values as decimal.Decimal. The duplicate float64 copies that used to
// sit here were unreferenced and reintroduced precision loss on the amount path
// (nester#1121).

// AnalyticsHandler handles analytics-related HTTP requests
type AnalyticsHandler struct {
	performanceService *performance.Service
}

// NewAnalyticsHandler creates a new AnalyticsHandler
func NewAnalyticsHandler(performanceService *performance.Service) *AnalyticsHandler {
	return &AnalyticsHandler{
		performanceService: performanceService,
	}
}

// Register registers the analytics routes on the given ServeMux
func (h *AnalyticsHandler) Register(mux *http.ServeMux) {
	// Registered under /analytics to avoid ServeMux conflicts with literal
	// /api/v1/users/... routes (wallet, savings-goals).
	//
	// /analytics/me resolves the caller from the auth context and is what the
	// dashboard reads. /analytics/users/{id} stays for self-lookups but answers
	// 404 for anyone else so the path can't be used to read another user's
	// portfolio (IDOR).
	mux.HandleFunc("GET /api/v1/analytics/me", h.getMyAnalytics)
	mux.HandleFunc("GET /api/v1/analytics/users/{id}", h.getUserAnalytics)
}

// getMyAnalytics handles GET /api/v1/analytics/me?from=YYYY-MM-DD&to=YYYY-MM-DD
// and serves analytics for the authenticated caller only — the user comes from
// the auth context, never from the request.
func (h *AnalyticsHandler) getMyAnalytics(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.GetUserFromContext(r.Context())
	if !ok {
		response.WriteJSON(w, http.StatusUnauthorized, response.Err(http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized"))
		return
	}

	userID, err := uuid.Parse(user.ID)
	if err != nil {
		response.WriteJSON(w, http.StatusUnauthorized, response.Err(http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized"))
		return
	}

	h.serveAnalytics(w, r, userID)
}

// getUserAnalytics handles GET /api/v1/analytics/users/{id}?from=YYYY-MM-DD&to=YYYY-MM-DD.
//
// The path ID must equal the caller: analytics are per-user financial data, so
// a non-owner gets 404 (not 403) so the endpoint cannot be used to probe which
// user IDs exist (nester#1101).
func (h *AnalyticsHandler) getUserAnalytics(w http.ResponseWriter, r *http.Request) {
	user, ok := auth.GetUserFromContext(r.Context())
	if !ok {
		response.WriteJSON(w, http.StatusUnauthorized, response.Err(http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized"))
		return
	}

	idStr := r.PathValue("id")
	userID, err := uuid.Parse(idStr)
	if err != nil {
		response.WriteJSON(w, http.StatusBadRequest, response.ValidationErr("invalid user ID"))
		return
	}

	if userID.String() != user.ID {
		response.WriteJSON(w, http.StatusNotFound, response.NotFound("user"))
		return
	}

	h.serveAnalytics(w, r, userID)
}

// serveAnalytics parses the date range and writes the analytics payload for
// userID. Shared by the self and path-addressed handlers so both agree on the
// response shape and defaults.
func (h *AnalyticsHandler) serveAnalytics(w http.ResponseWriter, r *http.Request, userID uuid.UUID) {
	fromTime, toTime, err := parseAnalyticsRange(r)
	if err != nil {
		response.WriteJSON(w, http.StatusBadRequest, response.ValidationErr(err.Error()))
		return
	}

	analyticsData, err := h.performanceService.GetUserAnalytics(r.Context(), userID, fromTime, toTime)
	if err != nil {
		logger.FromContext(r.Context()).Error("failed to get user analytics", "error", err.Error(), "user_id", userID)
		response.WriteJSON(w, http.StatusInternalServerError, response.Err(http.StatusInternalServerError, "INTERNAL_ERROR", "internal server error"))
		return
	}

	response.WriteJSON(w, http.StatusOK, response.OK(analyticsData))
}

// parseAnalyticsRange reads the from/to query params. Both default when absent
// (from = 30 days ago, to = now) and must be YYYY-MM-DD when present. Range
// ordering (inverted ranges, an exclusive `to`) is validated separately.
func parseAnalyticsRange(r *http.Request) (time.Time, time.Time, error) {
	query := r.URL.Query()

	fromTime := time.Now().AddDate(0, 0, -30)
	if fromParam := query.Get("from"); fromParam != "" {
		parsed, err := time.Parse("2006-01-02", fromParam)
		if err != nil {
			return time.Time{}, time.Time{}, errors.New("invalid 'from' date format, expected YYYY-MM-DD")
		}
		fromTime = parsed
	}

	toTime := time.Now()
	if toParam := query.Get("to"); toParam != "" {
		parsed, err := time.Parse("2006-01-02", toParam)
		if err != nil {
			return time.Time{}, time.Time{}, errors.New("invalid 'to' date format, expected YYYY-MM-DD")
		}
		toTime = parsed
	}

	return fromTime, toTime, nil
}
