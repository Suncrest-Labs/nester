package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/shopspring/decimal"

	"github.com/suncrestlabs/nester/apps/api/internal/domain/activity"
	"github.com/suncrestlabs/nester/apps/api/pkg/listquery"
	logpkg "github.com/suncrestlabs/nester/apps/api/pkg/logger"
)

type stubActivityLister struct {
	items      []activity.Item
	nextCursor string
	prevCursor string
	err        error
	gotFilter  activity.ListFilter
	summary    []activity.AssetSummary
}

func (s *stubActivityLister) Summary(_ context.Context, _ uuid.UUID, filter activity.ListFilter) ([]activity.AssetSummary, error) {
	s.gotFilter = filter
	return s.summary, s.err
}

func (s *stubActivityLister) List(_ context.Context, _ uuid.UUID, filter activity.ListFilter) ([]activity.Item, string, string, error) {
	s.gotFilter = filter
	if s.err != nil {
		return nil, "", "", s.err
	}
	return s.items, s.nextCursor, s.prevCursor, nil
}

func TestActivityHandler_List_RequiresAuth(t *testing.T) {
	h := NewActivityHandler(&stubActivityLister{})
	mux := http.NewServeMux()
	h.Register(mux)
	server := httptest.NewServer(mux)
	defer server.Close()

	resp, err := http.Get(server.URL + "/api/v1/activity")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", resp.StatusCode)
	}
}

func TestActivityHandler_List_MapsToFrontendContract(t *testing.T) {
	userID := uuid.New()
	itemID := uuid.New()
	vaultID := uuid.New()
	createdAt := time.Date(2026, 1, 15, 12, 0, 0, 0, time.UTC)

	stub := &stubActivityLister{
		items: []activity.Item{
			{
				ID:        itemID,
				Type:      activity.EventDeposit,
				Amount:    decimal.RequireFromString("123.45"),
				Currency:  "USDC",
				Status:    activity.StatusCompleted,
				CreatedAt: createdAt,
				VaultID:   vaultID,
				VaultName: "USDC Vault",
				Ref:       "txhash-1",
			},
		},
		nextCursor: "next-token",
		prevCursor: "",
	}
	h := NewActivityHandler(stub)
	mux := http.NewServeMux()
	h.Register(mux)
	server := httptest.NewServer(withAuthUser(mux, userID))
	defer server.Close()

	resp, err := http.Get(server.URL + "/api/v1/activity?type=Deposit,Withdrawal&status=Confirmed&limit=10")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}

	var body struct {
		Data []struct {
			ID        string `json:"id"`
			Timestamp string `json:"timestamp"`
			Type      string `json:"type"`
			VaultName string `json:"vaultName"`
			Amount    string `json:"amount"`
			Asset     string `json:"asset"`
			Status    string `json:"status"`
			TxHash    string `json:"txHash"`
		} `json:"data"`
		NextCursor string `json:"nextCursor"`
		PrevCursor string `json:"prevCursor"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}

	if len(body.Data) != 1 {
		t.Fatalf("got %d items, want 1", len(body.Data))
	}
	got := body.Data[0]
	if got.Type != "Deposit" {
		t.Fatalf("Type = %q, want %q", got.Type, "Deposit")
	}
	if got.Status != "Confirmed" {
		t.Fatalf("Status = %q, want %q", got.Status, "Confirmed")
	}
	if got.Amount != "123.45" {
		t.Fatalf("Amount = %v, want %q", got.Amount, "123.45")
	}
	if got.VaultName != "USDC Vault" || got.Asset != "USDC" || got.TxHash != "txhash-1" {
		t.Fatalf("unexpected item shape: %+v", got)
	}
	if body.NextCursor != "next-token" || body.PrevCursor != "" {
		t.Fatalf("cursors = next=%q prev=%q, want next=%q prev=empty", body.NextCursor, body.PrevCursor, "next-token")
	}

	if len(stub.gotFilter.Types) != 2 || stub.gotFilter.Types[0] != activity.EventDeposit || stub.gotFilter.Types[1] != activity.EventWithdrawal {
		t.Fatalf("type filter not parsed correctly: %+v", stub.gotFilter.Types)
	}
	if stub.gotFilter.Status != activity.StatusCompleted {
		t.Fatalf("status filter = %q, want %q", stub.gotFilter.Status, activity.StatusCompleted)
	}
}

// TestActivityHandler_List_AmountSurvivesFloat64Precision is the regression
// test for #1223: amount used to leave the API as float64
// (it.Amount.Float64()), which silently rounds a value with more significant
// digits than float64 can hold exactly. "1234567890123.456789" is such a
// value — converting it through float64 and back yields
// "1234567890123.4568" instead. The DTO now carries decimal.Decimal end to
// end, which marshals to the exact decimal string.
func TestActivityHandler_List_AmountSurvivesFloat64Precision(t *testing.T) {
	userID := uuid.New()
	const preciseAmount = "1234567890123.456789"

	stub := &stubActivityLister{
		items: []activity.Item{
			{
				ID:        uuid.New(),
				Type:      activity.EventDeposit,
				Amount:    decimal.RequireFromString(preciseAmount),
				Currency:  "USDC",
				Status:    activity.StatusCompleted,
				CreatedAt: time.Date(2026, 1, 15, 12, 0, 0, 0, time.UTC),
				VaultID:   uuid.New(),
				VaultName: "USDC Vault",
			},
		},
	}
	h := NewActivityHandler(stub)
	mux := http.NewServeMux()
	h.Register(mux)
	server := httptest.NewServer(withAuthUser(mux, userID))
	defer server.Close()

	resp, err := http.Get(server.URL + "/api/v1/activity")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body struct {
		Data []struct {
			Amount string `json:"amount"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if len(body.Data) != 1 {
		t.Fatalf("got %d items, want 1", len(body.Data))
	}
	if body.Data[0].Amount != preciseAmount {
		t.Fatalf("Amount = %q, want %q (exact, not float64-rounded)", body.Data[0].Amount, preciseAmount)
	}
}

func TestActivityHandler_List_RejectsUnknownType(t *testing.T) {
	userID := uuid.New()
	h := NewActivityHandler(&stubActivityLister{})
	mux := http.NewServeMux()
	h.Register(mux)
	server := httptest.NewServer(withAuthUser(mux, userID))
	defer server.Close()

	resp, err := http.Get(server.URL + "/api/v1/activity?type=NotAType")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", resp.StatusCode)
	}
}

func TestActivityHandler_InvalidLimitReturnsInvalidLimit(t *testing.T) {
	userID := uuid.New()
	h := NewActivityHandler(&stubActivityLister{})
	mux := http.NewServeMux()
	h.Register(mux)
	server := httptest.NewServer(withAuthUser(mux, userID))
	defer server.Close()

	for _, limit := range []string{"0", "abc", "101"} {
		resp, err := http.Get(server.URL + "/api/v1/activity?limit=" + limit)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		assertInvalidLimit(t, "activity limit="+limit, resp.StatusCode, body, "limit must be an integer between 1 and 100")
	}
}

func getActivitySummary(t *testing.T, stub *stubActivityLister, query string) (int, string) {
	t.Helper()
	mux := http.NewServeMux()
	NewActivityHandler(stub).Register(mux)
	server := httptest.NewServer(withAuthUser(mux, uuid.New()))
	defer server.Close()

	resp, err := http.Get(server.URL + "/api/v1/activity/summary" + query)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, strings.TrimSpace(string(body))
}

func TestActivityHandler_Summary_ReturnsExactPerAssetStrings(t *testing.T) {
	stub := &stubActivityLister{summary: []activity.AssetSummary{{
		Asset:     "USDC",
		Deposited: decimal.RequireFromString("1234567890123.456789"),
		Withdrawn: decimal.RequireFromString("40"),
	}}}
	status, body := getActivitySummary(t, stub, "?type=Deposit&status=Confirmed&from=2026-01-01&to=2026-01-31")
	if status != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", status, body)
	}
	want := `{"success":true,"data":[{"asset":"USDC","deposited":"1234567890123.456789","withdrawn":"40","yield":"0"}]}`
	if body != want {
		t.Fatalf("body = %s, want %s", body, want)
	}

	f := stub.gotFilter
	if len(f.Types) != 1 || f.Types[0] != activity.EventDeposit || f.Status != activity.StatusCompleted || f.From == nil || f.To == nil {
		t.Fatalf("filters were not passed on: %+v", f)
	}
}

func TestActivityHandler_Summary_Errors(t *testing.T) {
	if status, _ := getActivitySummary(t, &stubActivityLister{}, "?type=NotAType"); status != http.StatusBadRequest {
		t.Errorf("unknown type: status = %d, want 400", status)
	}
	status, body := getActivitySummary(t, &stubActivityLister{err: errors.New("secret db detail")}, "")
	if status != http.StatusInternalServerError || strings.Contains(body, "secret") {
		t.Errorf("repository failure: status = %d, body = %s", status, body)
	}
}

func TestActivityHandler_List_Returns500AndLogsOnUnexpectedError(t *testing.T) {
	userID := uuid.New()
	injected := errors.New("pq: connection refused to vault_transactions")
	h := NewActivityHandler(&stubActivityLister{err: injected})
	mux := http.NewServeMux()
	h.Register(mux)

	var logBuf bytes.Buffer
	testLogger := slog.New(slog.NewJSONHandler(&logBuf, nil))
	handler := withAuthUser(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mux.ServeHTTP(w, r.WithContext(logpkg.WithLogger(r.Context(), testLogger)))
	}), userID)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/activity", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500 (body: %s)", rec.Code, rec.Body.String())
	}

	rawBody := rec.Body.String()
	for _, leak := range []string{"pq:", "connection refused", "vault_transactions"} {
		if strings.Contains(rawBody, leak) {
			t.Fatalf("response body leaked internal error text %q: %s", leak, rawBody)
		}
	}

	var respBody struct {
		Success bool `json:"success"`
		Error   struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &respBody); err != nil {
		t.Fatalf("decode error response: %v (body: %q)", err, rawBody)
	}
	if respBody.Success {
		t.Fatalf("expected success=false, got true")
	}
	if respBody.Error.Code != "INTERNAL_ERROR" {
		t.Fatalf("error.code = %q, want %q", respBody.Error.Code, "INTERNAL_ERROR")
	}
	if respBody.Error.Message != "internal server error" {
		t.Fatalf("error.message = %q, want %q", respBody.Error.Message, "internal server error")
	}

	var logEntry map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(logBuf.Bytes()), &logEntry); err != nil {
		t.Fatalf("expected JSON log line, got %q: %v", logBuf.String(), err)
	}
	if logEntry["level"] != "ERROR" {
		t.Fatalf("log level = %v, want ERROR", logEntry["level"])
	}
	if logEntry["msg"] != "activity list failed" {
		t.Fatalf("log msg = %v, want %q", logEntry["msg"], "activity list failed")
	}
	if logEntry["user_id"] != userID.String() {
		t.Fatalf("log user_id = %v, want %q", logEntry["user_id"], userID.String())
	}
	if logEntry["error"] != injected.Error() {
		t.Fatalf("log error = %v, want %q", logEntry["error"], injected.Error())
	}
}

func TestActivityHandler_List_Returns400OnValidationSentinel(t *testing.T) {
	userID := uuid.New()
	sentinelErr := fmt.Errorf("%w: invalid cursor timestamp", listquery.ErrInvalidQuery)
	h := NewActivityHandler(&stubActivityLister{err: sentinelErr})
	mux := http.NewServeMux()
	h.Register(mux)

	var logBuf bytes.Buffer
	testLogger := slog.New(slog.NewJSONHandler(&logBuf, nil))
	handler := withAuthUser(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mux.ServeHTTP(w, r.WithContext(logpkg.WithLogger(r.Context(), testLogger)))
	}), userID)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/activity", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 (body: %s)", rec.Code, rec.Body.String())
	}

	var respBody struct {
		Success bool `json:"success"`
		Error   struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &respBody); err != nil {
		t.Fatalf("decode error response: %v (body: %q)", err, rec.Body.String())
	}
	if respBody.Success {
		t.Fatalf("expected success=false, got true")
	}
	if respBody.Error.Code != "VALIDATION_ERROR" {
		t.Fatalf("error.code = %q, want %q", respBody.Error.Code, "VALIDATION_ERROR")
	}
	if !strings.Contains(respBody.Error.Message, "invalid cursor timestamp") {
		t.Fatalf("error.message = %q, want substring %q", respBody.Error.Message, "invalid cursor timestamp")
	}
	if logBuf.Len() != 0 {
		t.Fatalf("expected no error log for validation error, got %q", logBuf.String())
	}
}

func TestActivityHandler_List_RejectsInvalidCursor(t *testing.T) {
	userID := uuid.New()
	h := NewActivityHandler(&stubActivityLister{})
	mux := http.NewServeMux()
	h.Register(mux)
	server := httptest.NewServer(withAuthUser(mux, userID))
	defer server.Close()

	resp, err := http.Get(server.URL + "/api/v1/activity?cursor=not-a-valid-cursor!!!")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		body, _ := io.ReadAll(resp.Body)
		t.Fatalf("status = %d, want 400 (body: %s)", resp.StatusCode, string(body))
	}
}
