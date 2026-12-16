package txlimit

import (
	"errors"
	"fmt"
	"os"
	"strconv"
)

const (
	// DefaultMaxSingleDepositStroops is 10,000 XLM/USDC equivalent in 7-decimal stroops.
	DefaultMaxSingleDepositStroops int64 = 100_000_000_000
	// DefaultMaxSingleWithdrawalStroops is 5,000 XLM/USDC equivalent in 7-decimal stroops.
	DefaultMaxSingleWithdrawalStroops int64 = 50_000_000_000
)

var ErrSingleTxLimitExceeded = errors.New("amount exceeds maximum single-transaction limit")

type Limits struct {
	MaxDepositStroops    int64
	MaxWithdrawalStroops int64
}

func LoadFromEnv() (Limits, error) {
	dep, err := parsePositiveInt64Env("MAX_SINGLE_DEPOSIT_STROOPS", DefaultMaxSingleDepositStroops)
	if err != nil {
		return Limits{}, err
	}
	wd, err := parsePositiveInt64Env("MAX_SINGLE_WITHDRAWAL_STROOPS", DefaultMaxSingleWithdrawalStroops)
	if err != nil {
		return Limits{}, err
	}
	return Limits{
		MaxDepositStroops:    dep,
		MaxWithdrawalStroops: wd,
	}, nil
}

func (l Limits) ValidateDeposit(amountStroops int64) error {
	if amountStroops <= 0 {
		return errors.New("deposit amount must be positive")
	}
	if l.MaxDepositStroops > 0 && amountStroops > l.MaxDepositStroops {
		return fmt.Errorf("%w: deposit %d > max %d", ErrSingleTxLimitExceeded, amountStroops, l.MaxDepositStroops)
	}
	return nil
}

func (l Limits) ValidateWithdrawal(amountStroops int64) error {
	if amountStroops <= 0 {
		return errors.New("withdrawal amount must be positive")
	}
	if l.MaxWithdrawalStroops > 0 && amountStroops > l.MaxWithdrawalStroops {
		return fmt.Errorf("%w: withdrawal %d > max %d", ErrSingleTxLimitExceeded, amountStroops, l.MaxWithdrawalStroops)
	}
	return nil
}

func parsePositiveInt64Env(key string, fallback int64) (int64, error) {
	raw := os.Getenv(key)
	if raw == "" {
		return fallback, nil
	}
	val, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || val <= 0 {
		return 0, fmt.Errorf("invalid %s=%q: must be a positive integer", key, raw)
	}
	return val, nil
}
