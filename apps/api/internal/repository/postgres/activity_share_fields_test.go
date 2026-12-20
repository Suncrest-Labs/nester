package postgres

import (
	"database/sql"
	"testing"

	"github.com/shopspring/decimal"
)

// Shares and share price are nullable on vault_transactions and always NULL
// for yield rows. The parser must return nil for those, never zero.
func TestParseOptionalDecimal(t *testing.T) {
	cases := []struct {
		name string
		in   sql.NullString
		want *decimal.Decimal
	}{
		{name: "null column is nil, not zero", in: sql.NullString{}, want: nil},
		{name: "valid share price", in: sql.NullString{String: "1.02500000", Valid: true}, want: ptrDec("1.025")},
		{name: "unparseable value is nil, not an error", in: sql.NullString{String: "not-a-number", Valid: true}, want: nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := parseOptionalDecimal(tc.in)
			switch {
			case tc.want == nil && got != nil:
				t.Fatalf("want nil, got %s", got.String())
			case tc.want != nil && got == nil:
				t.Fatalf("want %s, got nil", tc.want.String())
			case tc.want != nil && !got.Equal(*tc.want):
				t.Fatalf("want %s, got %s", tc.want.String(), got.String())
			}
		})
	}
}

func ptrDec(s string) *decimal.Decimal {
	d := decimal.RequireFromString(s)
	return &d
}
