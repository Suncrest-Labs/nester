package handler

import (
	"net/http"

	"github.com/suncrestlabs/nester/apps/api/pkg/listquery"
	"github.com/suncrestlabs/nester/apps/api/pkg/response"
)

// parseLimit reads the `limit` query parameter shared by every list endpoint
// (issue #1735). A missing value yields def; anything that is not an integer
// in [1, max] returns a *listquery.LimitError, which writeLimitError renders
// as 400 INVALID_LIMIT.
func parseLimit(r *http.Request, def, max int) (int, error) {
	return listquery.ParseLimit(r.URL.Query().Get("limit"), def, max)
}

// writeLimitError writes the standard 400 INVALID_LIMIT response if err is a
// limit validation error and reports whether it did.
func writeLimitError(w http.ResponseWriter, err error) bool {
	le, ok := listquery.AsLimitError(err)
	if !ok {
		return false
	}
	response.WriteJSON(w, http.StatusBadRequest, response.Err(http.StatusBadRequest, listquery.LimitErrorCode, le.Error()))
	return true
}

// Per-endpoint defaults and caps for `limit`. Admin endpoints reuse
// defaultAdminPerPage / maxAdminPerPage and the yield comparison endpoint uses
// maxYieldComparisonLimit; see docs/openapi-contract.md for the full table.
const (
	defaultRiskHistoryLimit       = 20
	maxRiskHistoryLimit           = 100
	defaultTransactionListLimit   = 20
	maxTransactionListLimit       = 100
	defaultWebhookDeliveriesLimit = 50
	maxWebhookDeliveriesLimit     = 200
	defaultHarvestListLimit       = 20
	maxHarvestListLimit           = 100
)
