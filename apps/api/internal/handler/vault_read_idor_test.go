package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	perfdom "github.com/suncrestlabs/nester/apps/api/internal/domain/performance"
	tvldom "github.com/suncrestlabs/nester/apps/api/internal/domain/tvl"
)

type fakePerfService struct{}

func (f *fakePerfService) Summary(_ context.Context, vaultID uuid.UUID) (perfdom.PerformanceSummary, error) {
	return perfdom.PerformanceSummary{VaultID: vaultID}, nil
}

func (f *fakePerfService) History(_ context.Context, _ uuid.UUID, _ time.Time) ([]perfdom.Snapshot, error) {
	return []perfdom.Snapshot{}, nil
}

func (f *fakePerfService) APY(_ context.Context, _ uuid.UUID) (map[perfdom.Period]float64, error) {
	return map[perfdom.Period]float64{}, nil
}

func (f *fakePerfService) GetAPYHistory(_ context.Context, vaultID uuid.UUID, period, interval string) (perfdom.APYHistoryResponse, error) {
	return perfdom.APYHistoryResponse{VaultID: vaultID.String(), Period: period, Interval: interval}, nil
}

type fakeTVLService struct{}

func (f *fakeTVLService) GetVaultTVL(_ context.Context, vaultID uuid.UUID) (tvldom.VaultTVL, error) {
	return tvldom.VaultTVL{VaultID: vaultID}, nil
}

func (f *fakeTVLService) GetAggregateTVL(_ context.Context) (tvldom.AggregateTVL, error) {
	return tvldom.AggregateTVL{}, nil
}

func TestVaultReadRoutesEnforceOwnership(t *testing.T) {
	ownerID := uuid.New()
	otherID := uuid.New()
	vaultID := uuid.New()

	ownerChecker := &fakeVaultOwnerChecker{ownerID: ownerID}
	mux := http.NewServeMux()
	NewPerformanceHandler(&fakePerfService{}, ownerChecker).Register(mux)
	NewTVLHandler(&fakeTVLService{}, ownerChecker).Register(mux)
	NewVaultAnalyticsHandler(&fakeAnalyticsQuerier{}, nil, ownerChecker).Register(mux)
	NewRiskHandler(nil, ownerChecker).Register(mux)

	ownerServer := httptest.NewServer(fakeAuthMiddleware(ownerID)(mux))
	defer ownerServer.Close()
	otherServer := httptest.NewServer(fakeAuthMiddleware(otherID)(mux))
	defer otherServer.Close()

	// Aggregate TVL stays public even without vault ownership.
	aggResp, err := http.Get(otherServer.URL + "/api/v1/vaults/tvl")
	if err != nil {
		t.Fatalf("GET /api/v1/vaults/tvl error = %v", err)
	}
	aggResp.Body.Close()
	if aggResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for aggregate TVL, got %d", aggResp.StatusCode)
	}

	routes := []struct {
		path       string
		checkOwner bool
	}{
		{"/api/v1/vaults/" + vaultID.String() + "/performance", true},
		{"/api/v1/vaults/" + vaultID.String() + "/performance/history", true},
		{"/api/v1/vaults/" + vaultID.String() + "/performance/apy", true},
		{"/api/v1/vaults/" + vaultID.String() + "/apy-history", true},
		{"/api/v1/vaults/" + vaultID.String() + "/tvl", true},
		{"/api/v1/vaults/" + vaultID.String() + "/analytics", true},
		{"/api/v1/vaults/" + vaultID.String() + "/risk", false},
		{"/api/v1/vaults/" + vaultID.String() + "/risk/history", false},
	}

	for _, tc := range routes {
		resp, err := http.Get(otherServer.URL + tc.path)
		if err != nil {
			t.Fatalf("non-owner GET %s error = %v", tc.path, err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("non-owner GET %s: expected 404, got %d", tc.path, resp.StatusCode)
		}

		if tc.checkOwner {
			ownerResp, err := http.Get(ownerServer.URL + tc.path)
			if err != nil {
				t.Fatalf("owner GET %s error = %v", tc.path, err)
			}
			ownerResp.Body.Close()
			if ownerResp.StatusCode != http.StatusOK {
				t.Fatalf("owner GET %s: expected 200, got %d", tc.path, ownerResp.StatusCode)
			}
		}
	}
}
