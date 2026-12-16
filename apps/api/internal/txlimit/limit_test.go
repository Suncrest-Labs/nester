package txlimit

import (
	"errors"
	"testing"
)

func TestLoadFromEnvDefaults(t *testing.T) {
	t.Setenv("MAX_SINGLE_DEPOSIT_STROOPS", "")
	t.Setenv("MAX_SINGLE_WITHDRAWAL_STROOPS", "")

	limits, err := LoadFromEnv()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if limits.MaxDepositStroops != DefaultMaxSingleDepositStroops {
		t.Fatalf("expected default deposit limit %d, got %d", DefaultMaxSingleDepositStroops, limits.MaxDepositStroops)
	}
	if limits.MaxWithdrawalStroops != DefaultMaxSingleWithdrawalStroops {
		t.Fatalf("expected default withdrawal limit %d, got %d", DefaultMaxSingleWithdrawalStroops, limits.MaxWithdrawalStroops)
	}
}

func TestValidateDepositAndWithdrawalLimits(t *testing.T) {
	t.Setenv("MAX_SINGLE_DEPOSIT_STROOPS", "1000")
	t.Setenv("MAX_SINGLE_WITHDRAWAL_STROOPS", "500")

	limits, err := LoadFromEnv()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if err := limits.ValidateDeposit(1000); err != nil {
		t.Fatalf("expected exact deposit ceiling to pass, got %v", err)
	}
	if err := limits.ValidateDeposit(1001); !errors.Is(err, ErrSingleTxLimitExceeded) {
		t.Fatalf("expected ErrSingleTxLimitExceeded for deposit, got %v", err)
	}

	if err := limits.ValidateWithdrawal(500); err != nil {
		t.Fatalf("expected exact withdrawal ceiling to pass, got %v", err)
	}
	if err := limits.ValidateWithdrawal(501); !errors.Is(err, ErrSingleTxLimitExceeded) {
		t.Fatalf("expected ErrSingleTxLimitExceeded for withdrawal, got %v", err)
	}
}
