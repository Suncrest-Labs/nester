package handler

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	perfdom "github.com/suncrestlabs/nester/apps/api/internal/domain/performance"
	"github.com/suncrestlabs/nester/apps/api/internal/domain/projection"
	tvldom "github.com/suncrestlabs/nester/apps/api/internal/domain/tvl"
	"github.com/suncrestlabs/nester/apps/api/internal/domain/vault"
	"github.com/suncrestlabs/nester/apps/api/internal/harvest"
	"github.com/suncrestlabs/nester/apps/api/internal/middleware"
	"github.com/suncrestlabs/nester/apps/api/internal/service"
	"github.com/suncrestlabs/nester/apps/api/internal/services"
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

type fakeRiskService struct{}

func (f *fakeRiskService) Score(_ context.Context, vaultID uuid.UUID) (*services.RiskScore, error) {
	return &services.RiskScore{VaultID: vaultID, Overall: 85, Tier: "low"}, nil
}

func (f *fakeRiskService) GetHistory(_ context.Context, vaultID uuid.UUID, _ int) (*services.RiskScoreHistory, error) {
	return &services.RiskScoreHistory{
		Scores: []services.RiskScore{{VaultID: vaultID, Overall: 85, Tier: "low"}},
		Trend:  "stable",
	}, nil
}

func (f *fakeRiskService) ScoreOnDemand(_ context.Context, vaultID uuid.UUID) (*services.RiskScore, error) {
	return &services.RiskScore{VaultID: vaultID, Overall: 85, Tier: "low"}, nil
}

type fakeFairExitReader struct{}

func (f *fakeFairExitReader) ListEmergencyQueue(_ context.Context, _ string) ([]vault.EmergencyQueueEntry, error) {
	return []vault.EmergencyQueueEntry{}, nil
}

func (f *fakeFairExitReader) ListPenaltyEvents(_ context.Context, _ string, _ int) ([]vault.PenaltyEvent, error) {
	return []vault.PenaltyEvent{}, nil
}

func (f *fakeFairExitReader) ListPenaltyDistributions(_ context.Context, _ string, _ int) ([]vault.PenaltyDistribution, error) {
	return []vault.PenaltyDistribution{}, nil
}

func (f *fakeFairExitReader) ListRebalanceLegs(_ context.Context, _ string, _ int) ([]vault.RebalanceLeg, error) {
	return []vault.RebalanceLeg{}, nil
}

func (f *fakeFairExitReader) ListRebalanceCompletions(_ context.Context, _ string, _ int) ([]vault.RebalanceCompletion, error) {
	return []vault.RebalanceCompletion{}, nil
}

type fakeHarvestStatusService struct {
	ownerID uuid.UUID
	vaultID uuid.UUID
}

func (f *fakeHarvestStatusService) VaultStatusForUser(_ context.Context, vaultID, userID uuid.UUID) (harvest.Status, error) {
	if vaultID != f.vaultID {
		return harvest.Status{}, errors.New("vault not found")
	}
	if userID != f.ownerID {
		return harvest.Status{}, harvest.ErrForbidden
	}
	return harvest.Status{VaultID: vaultID}, nil
}

type fakeProjectionService struct{}

func (f *fakeProjectionService) CalculateCompoundProjection(_ context.Context, _ projection.ProjectionInput) (*projection.ProjectionOutput, error) {
	return &projection.ProjectionOutput{}, nil
}

func (f *fakeProjectionService) CalculateVaultProjection(_ context.Context, _ projection.VaultProjectionInput) (*projection.ProjectionOutput, error) {
	return &projection.ProjectionOutput{}, nil
}

func (f *fakeProjectionService) SimulateVaultProjection(_ context.Context, _ uuid.UUID, _ projection.SimulationInput) (*projection.SimulationOutput, error) {
	return &projection.SimulationOutput{}, nil
}

func TestVaultReadRoutesEnforceOwnership(t *testing.T) {
	ownerID := uuid.New()
	otherID := uuid.New()

	repository := newHandlerRepository(ownerID, otherID)
	vaultService := service.NewVaultService(repository)
	vaultHandler := NewVaultHandler(vaultService)
	vaultHandler.SetRebalanceService(service.NewVaultRebalanceService(repository, nil))

	mux := http.NewServeMux()
	vaultHandler.Register(mux)

	discard := slog.New(slog.NewTextHandler(io.Discard, nil))
	ownerServer := httptest.NewServer(fakeAuthMiddleware(ownerID)(middleware.Logging(discard)(mux)))
	defer ownerServer.Close()

	// Create a real vault owned by ownerID so VaultHandler routes and
	// VaultOwnerAdapter exercise full ownership resolution.
	createBody := bytes.NewBufferString(`{"contract_address":"` + testAddrGeneric + `","currency":"USDC"}`)
	createResp, err := http.Post(ownerServer.URL+"/api/v1/vaults", "application/json", createBody)
	if err != nil {
		t.Fatalf("POST /api/v1/vaults error = %v", err)
	}
	defer createResp.Body.Close()
	if createResp.StatusCode != http.StatusCreated {
		t.Fatalf("create vault: expected 201, got %d", createResp.StatusCode)
	}
	created := decodeAPIData[vault.Vault](t, createResp.Body)
	vaultID := created.ID

	ownerChecker := NewVaultOwnerAdapter(repository)
	NewPerformanceHandler(&fakePerfService{}, ownerChecker).Register(mux)
	NewTVLHandler(&fakeTVLService{}, ownerChecker).Register(mux)
	NewVaultAnalyticsHandler(&fakeAnalyticsQuerier{}, nil, ownerChecker).Register(mux)
	NewRiskHandler(&fakeRiskService{}, ownerChecker).Register(mux)
	NewFairExitHandler(vaultService, &fakeFairExitReader{}).Register(mux)
	NewHarvestHandler(&fakeHarvestStatusService{ownerID: ownerID, vaultID: vaultID}).Register(mux)
	NewProjectionHandler(&fakeProjectionService{}, ownerChecker).Register(mux)

	otherServer := httptest.NewServer(fakeAuthMiddleware(otherID)(middleware.Logging(discard)(mux)))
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

	// Covers all per-vault user routes (GETs + POST /risk/refresh).
	// Admin-only GET /api/v1/vaults/{id}/rebalance-history is excluded because
	// it is gated by admin role middleware rather than vault ownership.
	routes := []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String()},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/allocations"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/harvest/preview"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/my-position"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/preview-deposit?amount=10"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/preview-withdraw?shares=10"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/rebalance-suggestion"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/share-price"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/convert?shares=10"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/performance"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/performance/history"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/performance/apy"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/apy-history"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/tvl"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/analytics"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/risk"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/risk/history"},
		{http.MethodPost, "/api/v1/vaults/" + vaultID.String() + "/risk/refresh"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/emergency-queue"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/penalty-events"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/penalty-distributions"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/rebalance-legs"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/rebalance-completions"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/harvest/status"},
		{http.MethodGet, "/api/v1/vaults/" + vaultID.String() + "/projection?deposit=100&period=12m"},
	}

	client := &http.Client{}
	for _, tc := range routes {
		req, err := http.NewRequest(tc.method, otherServer.URL+tc.path, nil)
		if err != nil {
			t.Fatalf("new non-owner request %s %s: %v", tc.method, tc.path, err)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("non-owner %s %s error = %v", tc.method, tc.path, err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("non-owner %s %s: expected 404, got %d", tc.method, tc.path, resp.StatusCode)
		}

		ownerReq, err := http.NewRequest(tc.method, ownerServer.URL+tc.path, nil)
		if err != nil {
			t.Fatalf("new owner request %s %s: %v", tc.method, tc.path, err)
		}
		ownerResp, err := client.Do(ownerReq)
		if err != nil {
			t.Fatalf("owner %s %s error = %v", tc.method, tc.path, err)
		}
		ownerResp.Body.Close()
		if ownerResp.StatusCode != http.StatusOK {
			t.Fatalf("owner %s %s: expected 200, got %d", tc.method, tc.path, ownerResp.StatusCode)
		}
	}
}
