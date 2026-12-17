package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestParseLimit_SharedContract pins the single `limit` contract every list
// endpoint follows (issue #1735): missing → default, 1..max → accepted,
// anything else → 400 INVALID_LIMIT with the same message shape.
func TestParseLimit_SharedContract(t *testing.T) {
	cases := []struct {
		query      string
		wantLimit  int
		wantStatus int
	}{
		{"", 50, http.StatusOK},
		{"?limit=1", 1, http.StatusOK},
		{"?limit=200", 200, http.StatusOK},
		{"?limit=0", 0, http.StatusBadRequest},
		{"?limit=-5", 0, http.StatusBadRequest},
		{"?limit=201", 0, http.StatusBadRequest},
		{"?limit=ten", 0, http.StatusBadRequest},
	}
	for _, tc := range cases {
		r := httptest.NewRequest(http.MethodGet, "/x"+tc.query, nil)
		w := httptest.NewRecorder()
		limit, err := parseLimit(r, 50, 200)
		if err == nil {
			if tc.wantStatus != http.StatusOK || limit != tc.wantLimit {
				t.Errorf("%q: got limit %d, want status %d limit %d", tc.query, limit, tc.wantStatus, tc.wantLimit)
			}
			continue
		}
		if !writeLimitError(w, err) {
			t.Fatalf("%q: writeLimitError did not recognise %v", tc.query, err)
		}
		assertInvalidLimit(t, tc.query, w.Code, w.Body.Bytes(), "limit must be an integer between 1 and 200")
	}
}

func assertInvalidLimit(t *testing.T, label string, status int, body []byte, wantMsg string) {
	t.Helper()
	if status != http.StatusBadRequest {
		t.Errorf("%s: status = %d, want 400", label, status)
		return
	}
	var env struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &env); err != nil {
		t.Fatalf("%s: decode body: %v", label, err)
	}
	if env.Error.Code != "INVALID_LIMIT" {
		t.Errorf("%s: code = %q, want INVALID_LIMIT", label, env.Error.Code)
	}
	if wantMsg != "" && env.Error.Message != wantMsg {
		t.Errorf("%s: message = %q, want %q", label, env.Error.Message, wantMsg)
	}
}

func TestWriteLimitError_IgnoresOtherErrors(t *testing.T) {
	w := httptest.NewRecorder()
	if writeLimitError(w, http.ErrNoCookie) {
		t.Fatal("writeLimitError must not handle unrelated errors")
	}
}
