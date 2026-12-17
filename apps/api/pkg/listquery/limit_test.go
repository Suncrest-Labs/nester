package listquery

import (
	"errors"
	"net/http/httptest"
	"testing"
)

func TestParseLimit(t *testing.T) {
	cases := []struct {
		raw     string
		want    int
		wantErr bool
	}{
		{"", 20, false},
		{"   ", 20, false},
		{"1", 1, false},
		{"100", 100, false},
		{" 42 ", 42, false},
		{"0", 0, true},
		{"-1", 0, true},
		{"101", 0, true},
		{"abc", 0, true},
		{"1.5", 0, true},
	}
	for _, tc := range cases {
		got, err := ParseLimit(tc.raw, 20, 100)
		if tc.wantErr {
			le, ok := AsLimitError(err)
			if !ok {
				t.Fatalf("ParseLimit(%q): want *LimitError, got %v", tc.raw, err)
			}
			if le.Max != 100 || le.Error() != "limit must be an integer between 1 and 100" {
				t.Errorf("ParseLimit(%q): unexpected error %q (max %d)", tc.raw, le.Error(), le.Max)
			}
			if !errors.Is(err, ErrInvalidLimit) || !errors.Is(err, ErrInvalidQuery) {
				t.Errorf("ParseLimit(%q): error must wrap ErrInvalidLimit and ErrInvalidQuery", tc.raw)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Errorf("ParseLimit(%q) = %d, %v; want %d, nil", tc.raw, got, err, tc.want)
		}
	}
}

func TestParseActivityList_RejectsLimitAboveMax(t *testing.T) {
	r := httptest.NewRequest("GET", "/api/v1/activity?limit=101", nil)
	if _, err := ParseActivityList(r); !errors.Is(err, ErrInvalidLimit) {
		t.Fatalf("want ErrInvalidLimit for limit above MaxPerPage, got %v", err)
	}
}
