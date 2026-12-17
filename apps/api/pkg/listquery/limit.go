package listquery

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// LimitErrorCode is the error code every list endpoint returns when the
// `limit` query parameter is invalid (issue #1735).
const LimitErrorCode = "INVALID_LIMIT"

// ErrInvalidLimit marks an invalid `limit` query parameter. It wraps
// ErrInvalidQuery, so callers that only check ErrInvalidQuery still match.
var ErrInvalidLimit = fmt.Errorf("%w: invalid limit", ErrInvalidQuery)

// LimitError is the typed validation error returned by ParseLimit. Max is the
// largest value the endpoint accepts.
type LimitError struct {
	Max int
}

func (e *LimitError) Error() string {
	return fmt.Sprintf("limit must be an integer between 1 and %d", e.Max)
}

func (e *LimitError) Unwrap() error { return ErrInvalidLimit }

// ParseLimit validates a raw `limit` value. An empty value yields def. A
// non-integer, a value below 1 or a value above max is rejected with a
// *LimitError; values are never silently clamped or replaced.
func ParseLimit(raw string, def, max int) (int, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return def, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > max {
		return 0, &LimitError{Max: max}
	}
	return n, nil
}

// AsLimitError reports whether err is (or wraps) a *LimitError.
func AsLimitError(err error) (*LimitError, bool) {
	var le *LimitError
	if errors.As(err, &le) {
		return le, true
	}
	return nil, false
}
