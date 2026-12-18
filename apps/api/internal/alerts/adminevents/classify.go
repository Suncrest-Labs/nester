// Package adminevents classifies on-chain admin and configuration events and
// turns each one into a high-priority alert (nester#1548).
//
// The classification follows packages/contracts/EVENTS.md. A topic is admin
// type when it is signed by an `admin:` address, or when it belongs to a
// control contract: access (roles), breaker, factory, timelock, upgrade, or
// strategy. The registry source events are configuration changes too.
// TestClassificationCoversEventsDoc keeps this table in step with the doc.
package adminevents

import (
	"sort"
	"strings"
)

// Category groups admin events by what they change.
type Category string

const (
	CategoryRole     Category = "role"     // grants, revokes, admin and role transfers
	CategoryConfig   Category = "config"   // caps, weights, sources, harvest runs
	CategoryPause    Category = "pause"    // vault pause and unpause
	CategoryBreaker  Category = "breaker"  // circuit breaker trips and recoveries
	CategoryFactory  Category = "factory"  // vault creation, deprecation, wasm hash
	CategoryTimelock Category = "timelock" // proposals, executions, cancellations
	CategoryUpgrade  Category = "upgrade"  // contract upgrade proposals and execution
)

// Classification is the alert category and a short description for one topic.
type Classification struct {
	Category    Category
	Description string
}

// adminTopics is keyed by the lower-cased topic symbol, matching the
// indexer's normalisation.
var adminTopics = map[string]Classification{
	// Vault admin and configuration
	"harv_vlt": {CategoryConfig, "harvest run by admin"},
	"cap_chg":  {CategoryConfig, "deposit cap changed"},
	"pause":    {CategoryPause, "vault paused"},
	"unpause":  {CategoryPause, "vault unpaused"},

	// Allocation strategy
	"weights_updated": {CategoryConfig, "allocation weights updated"},

	// Yield registry sources
	"source_added":   {CategoryConfig, "yield source added"},
	"source_updated": {CategoryConfig, "yield source updated"},
	"source_removed": {CategoryConfig, "yield source removed"},

	// Access control
	"role_granted":   {CategoryRole, "role granted"},
	"role_revoked":   {CategoryRole, "role revoked"},
	"admin_transfer": {CategoryRole, "admin transferred"},
	"rl_xfr_p":       {CategoryRole, "role transfer proposed"},
	"rl_xfr_a":       {CategoryRole, "role transfer accepted"},
	"rl_xfr_c":       {CategoryRole, "role transfer cancelled"},
	"rl_exp":         {CategoryRole, "time-bounded role expired"},

	// Circuit breaker
	"brk_trip": {CategoryBreaker, "circuit breaker tripped"},
	"sev_chg":  {CategoryBreaker, "breaker severity changed"},
	"brk_rcvr": {CategoryBreaker, "circuit breaker recovered"},

	// Vault factory
	"vlt_new":  {CategoryFactory, "vault created"},
	"vlt_dep":  {CategoryFactory, "vault deprecated"},
	"wasm_set": {CategoryFactory, "vault wasm hash applied"},

	// Timelock
	"propose": {CategoryTimelock, "timelock proposal created"},
	"execute": {CategoryTimelock, "timelock proposal executed"},
	"cancel":  {CategoryTimelock, "timelock proposal cancelled"},

	// Upgrades
	"prop_upg": {CategoryUpgrade, "upgrade proposed"},
	"can_upg":  {CategoryUpgrade, "upgrade cancelled"},
	"exec_upg": {CategoryUpgrade, "upgrade executed"},
}

// Classify reports whether a topic symbol is admin type and, if so, how it
// is categorised. Matching is case-insensitive.
func Classify(symbol string) (Classification, bool) {
	c, ok := adminTopics[normalize(symbol)]
	return c, ok
}

// IsAdminTopic reports whether a topic symbol is admin type.
func IsAdminTopic(symbol string) bool {
	_, ok := Classify(symbol)
	return ok
}

// AdminTopicSymbols returns every admin topic symbol, lower-cased and sorted.
// Used by the EVENTS.md coverage test.
func AdminTopicSymbols() []string {
	out := make([]string, 0, len(adminTopics))
	for s := range adminTopics {
		out = append(out, s)
	}
	sort.Strings(out)
	return out
}

func normalize(symbol string) string {
	return strings.ToLower(strings.TrimSpace(symbol))
}
