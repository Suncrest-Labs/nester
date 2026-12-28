package handler

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/suncrestlabs/nester/apps/api/internal/domain/analytics"
	perfdom "github.com/suncrestlabs/nester/apps/api/internal/domain/performance"
	"github.com/suncrestlabs/nester/apps/api/internal/middleware"
	"github.com/suncrestlabs/nester/apps/api/internal/service/performance"
)

// stubSnapshotRepo leaves every method nil. GetUserAnalytics only reaches the
// snapshot repo when the user holds vaults, so the authorization tests below
// (a vault-less caller) never call into it.
type stubSnapshotRepo struct {
	perfdom.SnapshotRepository
}

func newUserAnalyticsTestServer(t *testing.T, userID uuid.UUID) *httptest.Server {
	t.Helper()
	svc := performance.NewService(&stubSnapshotRepo{}, newHandlerRepository(userID))
	handler := NewAnalyticsHandler(svc)
	mux := http.NewServeMux()
	handler.Register(mux)
	return httptest.NewServer(
		fakeAuthMiddleware(userID)(middleware.Logging(slog.New(slog.NewTextHandler(io.Discard, nil)))(mux)),
	)
}

// The /analytics/me route resolves the caller from the auth context, so the
// connected user always gets their own data (nester#1101).
func TestGetMyAnalyticsReturns200ForSelf(t *testing.T) {
	userID := uuid.New()
	server := newUserAnalyticsTestServer(t, userID)
	defer server.Close()

	resp, err := http.Get(server.URL + "/api/v1/analytics/me")
	if err != nil {
		t.Fatalf("GET /api/v1/analytics/me error = %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for self analytics, got %d", resp.StatusCode)
	}

	data := decodeAPIData[analytics.AnalyticsResponse](t, resp.Body)
	if data.DailySnapshots == nil || data.CurrentAllocation == nil || data.Vaults == nil {
		t.Errorf("expected populated slice fields in the envelope, got %+v", data)
	}
}

// A caller asking for another user's analytics by path must get 404, not the
// other user's portfolio (IDOR).
func TestGetUserAnalyticsIDORReturns404ForOtherUser(t *testing.T) {
	callerID := uuid.New()
	otherID := uuid.New()
	server := newUserAnalyticsTestServer(t, callerID)
	defer server.Close()

	resp, err := http.Get(server.URL + "/api/v1/analytics/users/" + otherID.String())
	if err != nil {
		t.Fatalf("GET /api/v1/analytics/users/{id} error = %v", err)
	}
	defer resp.Body.Close()

	// 404 rather than 403: the response must not reveal that another user
	// exists. See #1101 — a 403 here is an existence oracle.
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for cross-user analytics access, got %d", resp.StatusCode)
	}
}

// Passing your own ID in the path stays valid for backwards compatibility.
func TestGetUserAnalyticsReturns200ForSelf(t *testing.T) {
	userID := uuid.New()
	server := newUserAnalyticsTestServer(t, userID)
	defer server.Close()

	resp, err := http.Get(server.URL + "/api/v1/analytics/users/" + userID.String())
	if err != nil {
		t.Fatalf("GET /api/v1/analytics/users/{id} error = %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for self reading own analytics, got %d", resp.StatusCode)
	}
}
