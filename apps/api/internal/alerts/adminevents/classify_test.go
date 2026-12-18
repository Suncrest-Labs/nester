package adminevents

import (
	"bufio"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// eventsDocPath is the contract event schema, relative to this package
// (apps/api/internal/alerts/adminevents).
const eventsDocPath = "../../../../../packages/contracts/EVENTS.md"

var topicsLine = regexp.MustCompile(`\(\s*([A-Za-z_]+)\s*,\s*([A-Za-z_]+)`)

// adminContracts are the control contracts whose topics are admin type even
// when the signature names no `admin:` address.
var adminContracts = map[string]bool{
	"ACCESS": true, "BREAKER": true, "FACTORY": true,
	"TIMELOCK": true, "UPGRADE": true, "STRATEGY": true,
}

type docTopic struct {
	contract string
	symbol   string
	admin    bool // the signature includes an admin: address
}

func readEventsDoc(t *testing.T) []docTopic {
	t.Helper()
	f, err := os.Open(filepath.Clean(eventsDocPath))
	if err != nil {
		t.Fatalf("open EVENTS.md: %v", err)
	}
	defer f.Close()

	var out []docTopic
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := sc.Text()
		if !strings.Contains(line, "**Topics**") {
			continue
		}
		m := topicsLine.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		out = append(out, docTopic{
			contract: m[1],
			symbol:   m[2],
			admin:    strings.Contains(line, "admin:"),
		})
	}
	if err := sc.Err(); err != nil {
		t.Fatalf("read EVENTS.md: %v", err)
	}
	if len(out) == 0 {
		t.Fatal("found no topic signatures in EVENTS.md; the parser or the doc format changed")
	}
	return out
}

// isAdminType is the rule the doc comment describes. The registry source
// events are configuration changes, so they count too.
func isAdminType(d docTopic) bool {
	if d.admin || adminContracts[d.contract] {
		return true
	}
	return d.contract == "REGISTRY" && strings.HasPrefix(d.symbol, "SOURCE_")
}

// TestClassificationCoversEventsDoc fails when EVENTS.md gains an admin-type
// topic the classifier does not cover, or when the classifier keeps a symbol
// the doc no longer defines.
func TestClassificationCoversEventsDoc(t *testing.T) {
	doc := readEventsDoc(t)

	docSymbols := map[string]bool{}
	var wantAdmin []string
	for _, d := range doc {
		sym := strings.ToLower(d.symbol)
		docSymbols[sym] = true
		if isAdminType(d) {
			wantAdmin = append(wantAdmin, sym)
		}
	}

	seen := map[string]bool{}
	for _, sym := range wantAdmin {
		if seen[sym] {
			continue
		}
		seen[sym] = true
		if !IsAdminTopic(sym) {
			t.Errorf("EVENTS.md admin-type topic %q is not classified", sym)
		}
	}

	for _, sym := range AdminTopicSymbols() {
		if !docSymbols[sym] {
			t.Errorf("classifier keeps %q but EVENTS.md no longer defines it", sym)
		}
	}
}

func TestClassifyIsCaseInsensitiveAndRejectsUserEvents(t *testing.T) {
	cases := map[string]bool{
		"CAP_CHG":      true,
		"cap_chg":      true,
		" Pause ":      true,
		"ROLE_GRANTED": true,
		"DEPOSIT":      false,
		"WITHDRAW":     false,
		"HARVEST":      false,
		"EMRG_WD":      false,
		"VAL_ATT":      false,
		"":             false,
	}
	for sym, want := range cases {
		if got := IsAdminTopic(sym); got != want {
			t.Errorf("IsAdminTopic(%q) = %v, want %v", sym, got, want)
		}
	}
}

func TestAdminTopicSymbolsAreSorted(t *testing.T) {
	got := AdminTopicSymbols()
	if !sort.StringsAreSorted(got) {
		t.Fatalf("AdminTopicSymbols not sorted: %v", got)
	}
}
