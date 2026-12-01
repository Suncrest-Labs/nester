package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/redis/go-redis/v9"
	"github.com/shopspring/decimal"

	"github.com/golang-migrate/migrate/v4"
	migratedb "github.com/golang-migrate/migrate/v4/database/postgres"
	_ "github.com/golang-migrate/migrate/v4/source/file"
	"github.com/suncrestlabs/nester/apps/api/internal/auth"
	"github.com/suncrestlabs/nester/apps/api/internal/breaker"
	"github.com/suncrestlabs/nester/apps/api/internal/cache"
	"github.com/suncrestlabs/nester/apps/api/internal/config"
	cryptopkg "github.com/suncrestlabs/nester/apps/api/internal/crypto"
	"github.com/suncrestlabs/nester/apps/api/internal/domain/caps"
	"github.com/suncrestlabs/nester/apps/api/internal/domain/jobqueue"
	"github.com/suncrestlabs/nester/apps/api/internal/domain/ledger"
	"github.com/suncrestlabs/nester/apps/api/internal/domain/nudge"
	"github.com/suncrestlabs/nester/apps/api/internal/domain/outbox"
	"github.com/suncrestlabs/nester/apps/api/internal/domain/transaction"
	"github.com/suncrestlabs/nester/apps/api/internal/domain/usersignal"
	"github.com/suncrestlabs/nester/apps/api/internal/domain/vault"
	"github.com/suncrestlabs/nester/apps/api/internal/flags"
	"github.com/suncrestlabs/nester/apps/api/internal/freshness"
	"github.com/suncrestlabs/nester/apps/api/internal/handler"
	"github.com/suncrestlabs/nester/apps/api/internal/harvest"
	"github.com/suncrestlabs/nester/apps/api/internal/metrics"
	"github.com/suncrestlabs/nester/apps/api/internal/middleware"
	"github.com/suncrestlabs/nester/apps/api/internal/notifications"
	"github.com/suncrestlabs/nester/apps/api/internal/oracle"
	"github.com/suncrestlabs/nester/apps/api/internal/reconciliation"
	"github.com/suncrestlabs/nester/apps/api/internal/repository"
	"github.com/suncrestlabs/nester/apps/api/internal/repository/postgres"
	"github.com/suncrestlabs/nester/apps/api/internal/retry"
	"github.com/suncrestlabs/nester/apps/api/internal/rpcbudget"
	"github.com/suncrestlabs/nester/apps/api/internal/scheduler"
	"github.com/suncrestlabs/nester/apps/api/internal/service"
	performancesvc "github.com/suncrestlabs/nester/apps/api/internal/service/performance"
	tvlsvc "github.com/suncrestlabs/nester/apps/api/internal/service/tvl"
	"github.com/suncrestlabs/nester/apps/api/internal/services"
	stellarpkg "github.com/suncrestlabs/nester/apps/api/internal/stellar"
	"github.com/suncrestlabs/nester/apps/api/internal/telemetry"
	"github.com/suncrestlabs/nester/apps/api/internal/valuation"
	"github.com/suncrestlabs/nester/apps/api/internal/ws"
	logpkg "github.com/suncrestlabs/nester/apps/api/pkg/logger"
)

// version and commit identify the running build. Both are injected at link
// time (see the ldflags in the Dockerfile and the release workflow); the
// defaults are what a plain `go build` or `go run` produces locally.
//
// commit falls back to the VCS revision Go stamps into the build info, so a
// binary built without explicit ldflags still reports what it was built from
// rather than "unknown" (issue #1117).
var (
	version = "dev"
	commit  = ""
)

// buildCommit returns the commit the binary was built from, preferring the
// ldflags value and falling back to the VCS stamp Go records automatically.
func buildCommit() string {
	if commit != "" {
		return commit
	}
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return "unknown"
	}
	var revision, modified string
	for _, setting := range info.Settings {
		switch setting.Key {
		case "vcs.revision":
			revision = setting.Value
		case "vcs.modified":
			modified = setting.Value
		}
	}
	if revision == "" {
		return "unknown"
	}
	if modified == "true" {
		return revision + "-dirty"
	}
	return revision
}

func main() {
	if err := run(); err != nil {
		os.Stderr.WriteString(err.Error() + "\n")
		os.Exit(1)
	}
}

// stellarNetworkLabel maps a Stellar network passphrase to a short, stable
// label for logs. The passphrase is a public chain identifier rather than a
// credential, but logging it verbatim trips go/clear-text-logging because of
// the name, and the label is the more useful thing to read in a startup line
// anyway. An unrecognised network is reported as "custom" so a misconfigured
// passphrase is never echoed into the log.
func stellarNetworkLabel(passphrase string) string {
	switch passphrase {
	case config.StellarMainnetPassphrase:
		return "pubnet"
	case config.StellarTestnetPassphrase:
		return "testnet"
	case "Test SDF Future Network ; October 2022":
		return "futurenet"
	case "Standalone Network ; February 2017":
		return "standalone"
	case "":
		return "unset"
	default:
		return "custom"
	}
}

func run() error {
	startedAt := time.Now()

	cfg, err := config.Load()
	if err != nil {
		return err
	}

	baseLogger, err := logpkg.New(cfg.Log(), version)
	if err != nil {
		return err
	}

	// Stamp the build into the first log line so what is deployed can be read
	// straight off the logs, not only from /health/detailed (issue #1117).
	baseLogger.Info("starting nester api", "version", version, "commit", buildCommit())

	// Created early (rather than just before ListenAndServe, as before) so
	// components that need to release resources as soon as shutdown begins —
	// notably scheduler leadership below — can hook directly into it instead
	// of only unwinding via defer after the HTTP server finishes draining.
	shutdownCtx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// Every long-lived background worker below (schedulers, trackers, the
	// event indexer, the transaction poller, notifier jobs) registers on
	// this WaitGroup so shutdown can wait for them to actually observe
	// cancellation and return, not just cancel their contexts and hope
	// (issue #786). A one-shot goroutine that already bounds its own
	// lifetime (e.g. the yield-cache warm below) does not need to join it.
	var workers sync.WaitGroup

	// Distributed tracing (#1054). Installed before any dependency is opened
	// so the pool, cache and HTTP clients below are all created against a
	// configured provider. Disabled by default: Init then installs a no-op
	// provider, dials no collector, and every instrumentation call site
	// becomes a cheap no-op.
	tracingCfg := cfg.Tracing()
	_, shutdownTracing, err := telemetry.Init(shutdownCtx, telemetry.Config{
		Enabled:          tracingCfg.Enabled(),
		Endpoint:         tracingCfg.OTLPEndpoint(),
		Insecure:         tracingCfg.OTLPInsecure(),
		ServiceName:      tracingCfg.ServiceName(),
		ServiceVersion:   version,
		Environment:      cfg.Environment(),
		ExporterTimeout:  tracingCfg.ExporterTimeout(),
		SampleRatio:      tracingCfg.SampleRatio(),
		LatencyThreshold: tracingCfg.LatencyThreshold(),
	}, baseLogger)
	if err != nil {
		return err
	}
	defer func() {
		// Bounded independently of shutdownCtx, which is already cancelled by
		// the time this runs; without a fresh context the final flush would
		// abort and drop the spans from the shutdown itself.
		flushCtx, cancelFlush := context.WithTimeout(context.Background(), tracingCfg.ExporterTimeout())
		defer cancelFlush()
		if err := shutdownTracing(flushCtx); err != nil {
			baseLogger.Warn("tracing shutdown reported an error", "error", err)
		}
	}()

	// The traced pool is chosen up front so every repository built from it
	// emits query spans; NewPostgresDB remains the untraced default.
	newPool := repository.NewPostgresDB
	if tracingCfg.Enabled() {
		newPool = repository.NewPostgresDBTraced
	}

	pgPool, err := newPool(cfg.Database())
	if err != nil {
		return err
	}
	defer pgPool.Pool.Close()

	db := stdlib.OpenDBFromPool(pgPool.Pool)
	defer db.Close()

	if cfg.Startup().EnableAutoMigrate() {
		baseLogger.Info("running database migrations", "dir", cfg.Startup().MigrationsDir())

		// Dedicated *sql.DB for the migrator: m.Close() closes the instance
		// passed to WithInstance, so it must not be the one repositories use.
		migDB := stdlib.OpenDBFromPool(pgPool.Pool)

		driver, err := migratedb.WithInstance(migDB, &migratedb.Config{})
		if err != nil {
			_ = migDB.Close()
			return fmt.Errorf("auto-migrate: init driver: %w", err)
		}

		m, err := migrate.NewWithDatabaseInstance(
			"file://"+cfg.Startup().MigrationsDir(),
			"postgres", driver)
		if err != nil {
			_ = migDB.Close()
			return fmt.Errorf("auto-migrate: new migrate instance: %w", err)
		}

		if err := m.Up(); err != nil && !errors.Is(err, migrate.ErrNoChange) {
			_, _ = m.Close()
			return fmt.Errorf("auto-migrate: up: %w", err)
		}

		if srcErr, dbErr := m.Close(); srcErr != nil || dbErr != nil {
			return fmt.Errorf("auto-migrate: close: source=%v db=%v", srcErr, dbErr)
		}

		baseLogger.Info("database migrations complete")
	} else {
		baseLogger.Info("auto-migrate disabled; skipping migrations")
	}

	if err := pingStellarDependencies(baseLogger, cfg); err != nil {
		return err
	}

	// Scheduler leader election (#846): elects one instance to run the five
	// singleton background job loops below (rebalancer, recurring deposits,
	// APY deviation, goal deadline reminders, protocol health). See
	// internal/scheduler/leadership.go for the advisory-lock design and
	// failover semantics. Hooked directly into shutdownCtx (created above,
	// before the OS signal fires) rather than an independent context, so the
	// lock releases as soon as shutdown begins instead of only once the HTTP
	// server finishes draining — letting another instance take over sooner.
	schedulerLeadership := scheduler.NewLeadership(
		db,
		scheduler.LeadershipConfig{
			LockKey:           cfg.SchedulerLeadership().LockKey(),
			HeartbeatInterval: cfg.SchedulerLeadership().HeartbeatInterval(),
		},
		baseLogger.WithGroup("scheduler-leadership"),
	)
	workers.Add(1)
	go func() {
		defer workers.Done()
		schedulerLeadership.Run(shutdownCtx)
	}()

	systemStateRepository := postgres.NewSystemStateRepository(db)

	// The Prometheus registry is constructed here rather than further down
	// because the vault service takes it for the deposit and withdrawal SLIs
	// (nester#1056), and it must exist before the first instrumented service.
	// Additional collectors still attach to it below.
	appMetrics := metrics.New()

	// Balance freshness (nester#1088). One tracker is the source of truth for
	// the lag metrics, the staleness alert, and the freshness headers the API
	// returns, so the pager and the UI can never disagree about whether
	// balances are current. It is created here because the middleware chain
	// below and the indexer goroutine further down both read it.
	indexerFreshness := freshness.NewTracker(cfg.Indexer().StalenessBudget())
	if err := appMetrics.RegisterFreshness(indexerFreshness); err != nil {
		// Non-fatal: losing the freshness metrics must not stop the API from
		// serving, and the API still reports staleness in its own headers.
		baseLogger.Error("failed to register indexer freshness collector", "error", err)
	}

	// Circuit breakers for the chain upstreams (nester#1087). Built before the
	// first chain client because every one of them is wired through
	// chainHTTPClient below.
	chainBreakers, err := newChainBreakers(cfg, appMetrics, baseLogger)
	if err != nil {
		return fmt.Errorf("init chain circuit breakers: %w", err)
	}

	// The bounded, jittered retry policy every Soroban RPC call site shares
	// (nester#1086). One Runner and one policy for the whole process: a
	// per-call-site policy is how behaviour drifted between call sites in the
	// first place. Only idempotent reads are retried — the stellar package
	// decides that per RPC method, and sendTransaction is never among them.
	sorobanRPCOptions := stellarpkg.RPCOptions{
		Runner:       retry.New(),
		Policy:       cfg.RPCRetry().Policy(),
		Observer:     appMetrics.RPCRecorderFor(metrics.UpstreamSorobanRPC),
		SecondaryURL: cfg.Stellar().SecondaryRPCURL(),
	}
	baseLogger.Info("soroban rpc retry policy",
		"max_attempts", sorobanRPCOptions.Policy.MaxAttempts,
		"base_delay", sorobanRPCOptions.Policy.BaseDelay.String(),
		"max_delay", sorobanRPCOptions.Policy.MaxDelay.String(),
		"budget", sorobanRPCOptions.Policy.Budget.String(),
		"secondary_configured", sorobanRPCOptions.SecondaryURL != "",
	)

	vaultRepository := postgres.NewVaultRepository(db)
	vaultService := service.NewVaultService(vaultRepository)
	// Deposit and withdrawal SLIs (nester#1056).
	vaultService.SetMetrics(appMetrics)
	vaultService.SetHarvestDefaultCompound(cfg.Stellar().HarvestDefaultCompound())
	// Mainnet-only hard TVL cap per vault (nester#1376): never enforced off
	// mainnet, and only enforced on mainnet when a positive cap is configured.
	isMainnet := cfg.Stellar().NetworkPassphrase() == "Public Global Stellar Network ; September 2015"
	tvlCap, err := decimal.NewFromString(cfg.Stellar().MainnetVaultTVLCap())
	if err != nil {
		return fmt.Errorf("parse STELLAR_MAINNET_VAULT_TVL_CAP: %w", err)
	}
	vaultService.SetTVLCapManager(service.NewMainnetTVLCapManager(isMainnet, tvlCap))
	// Withdrawal circuit breaker (nester#1377): configurable threshold and
	// window instead of the hardcoded default.
	breakerThreshold, err := decimal.NewFromString(cfg.Stellar().WithdrawalBreakerThresholdPercent())
	if err != nil {
		return fmt.Errorf("parse WITHDRAWAL_BREAKER_THRESHOLD_PERCENT: %w", err)
	}
	vaultService.SetOutflowBreakerConfig(vault.OutflowBreakerConfig{
		Enabled:          cfg.Stellar().WithdrawalBreakerEnabled(),
		ThresholdPercent: breakerThreshold,
		Window:           cfg.Stellar().WithdrawalBreakerWindow(),
	})
	vaultHandler := handler.NewVaultHandler(vaultService)

	yieldHarvestRepository := postgres.NewYieldHarvestRepository(db)
	yieldHarvestService := service.NewYieldHarvestService(yieldHarvestRepository)
	vaultService.SetYieldHarvestRecorder(yieldHarvestService)

	// Ledger: authoritative double-entry bookkeeping source of truth
	ledgerRepository := postgres.NewLedgerRepository(db)
	ledgerService := service.NewLedgerService(ledgerRepository, db)
	_ = ledgerService // wired for future use; portfolio reads via repo, postings via vault repo helpers

	portfolioService := service.NewPortfolioService(vaultRepository)
	portfolioService.SetLedgerRepository(ledgerRepository)
	portfolioHandler := handler.NewPortfolioHandler(portfolioService)

	transactionRepository := postgres.NewTransactionRepository(db)
	transactionService := service.NewTransactionService(transactionRepository, cfg.Stellar().HorizonURL())
	// Confirmation polling is the steadiest Horizon caller, so it is the
	// traffic most worth shedding when Horizon degrades (nester#1087).
	transactionService.SetHTTPClient(chainBreakers.client(appMetrics, 10*time.Second, metrics.UpstreamHorizon))
	// Balance is moved only after a deposit/withdrawal is confirmed on-chain
	// (issue #496); the vault repository applies it idempotently by tx hash.
	transactionService.SetBalanceApplier(vaultRepository)
	// A successful hash is not proof it paid this vault. The lookup supplies
	// the vault's real contract address and currency so a confirmation is
	// checked against the transaction's actual operations, and the credited
	// amount is taken from the chain rather than the request body
	// (nester#1145).
	transactionService.SetVaultLookup(vaultRepository)
	transactionHandler := handler.NewTransactionHandler(transactionService)
	transactionHandler.SetVaultRepository(vaultRepository)

	var accountCipher *cryptopkg.AccountCipher
	if ac := cfg.AccountCipher(); ac.Configured() {
		cipher, cipherErr := cryptopkg.NewAccountCipherWithKeys(ac.ActiveVersion(), ac.Keys(), ac.FingerprintKey())
		if cipherErr != nil {
			return fmt.Errorf("account cipher: %w", cipherErr)
		}
		accountCipher = cipher
	}

	userRepository := postgres.NewUserRepository(db)
	userService := service.NewUserService(userRepository)
	userHandler := handler.NewUserHandler(userService)

	notificationRepository := postgres.NewNotificationRepository(db)
	notificationHandler := handler.NewNotificationHandler(notificationRepository)

	adminRepository := postgres.NewAdminRepository(db)
	goalTemplateRepo := postgres.NewGoalTemplateRepository(db)

	// Signing custody. Two configurations are supported, and which one is
	// active is logged at startup so the deployed posture is visible rather
	// than assumed.
	//
	//   - Isolated (recommended): SIGNER_SOCKET_PATH is set, the operator key
	//     lives in the separate signer process, and this process holds none.
	//   - Local: STELLAR_OPERATOR_SECRET is set here. Retained for local
	//     development; see docs/security/signing-isolation.md for why it is not
	//     the recommended production configuration.
	// Durable chain-submission records (nester#1085). Created before any
	// invoker, because every chain write is required to persist an intent
	// through this store before it is sent.
	submissionStore := stellarpkg.NewPostgresSubmissionStore(db)

	var chainInvoker service.VaultChainInvoker
	switch {
	case cfg.Stellar().SigningIsolated():
		operatorAddress := cfg.Stellar().OperatorAddress()
		if operatorAddress == "" {
			return errors.New("STELLAR_OPERATOR_ADDRESS is required when signing is delegated to the signer process")
		}
		if cfg.Stellar().OperatorSecret() != "" {
			// Holding the key while also delegating defeats the isolation: the
			// key would still be extractable from this process. Refuse rather
			// than silently preferring one path.
			return errors.New("STELLAR_OPERATOR_SECRET must not be set when SIGNER_SOCKET_PATH is configured")
		}
		inv, err := service.NewIsolatedSorobanVaultChainInvoker(
			cfg.Stellar().RPCURL(),
			cfg.Stellar().HorizonURL(),
			cfg.Stellar().NetworkPassphrase(),
			operatorAddress,
			cfg.Stellar().SignerSocketPath(),
			cfg.Stellar().WithdrawalSlippageBps(),
		)
		if err != nil {
			return fmt.Errorf("init isolated chain invoker: %w", err)
		}
		// The invoker calls Soroban RPC and Horizon through one client; the
		// breaker routes per request URL, so the two stay independent.
		inv.SetHTTPClient(chainBreakers.client(appMetrics, 30*time.Second, metrics.UpstreamSorobanRPC))
		inv.SetRPCOptions(sorobanRPCOptions)
		// Durable submission records (nester#1085): every chain write now
		// persists an intent before it is sent, so a lost RPC response can
		// never leave a transaction the system knows nothing about.
		inv.SetSubmissionStore(submissionStore, baseLogger.WithGroup("chain-submission"))
		chainInvoker = inv
		vaultService.SetDepositInvoker(inv)
		baseLogger.Info("signing is isolated: this process holds no operator key",
			"signer_socket", cfg.Stellar().SignerSocketPath(),
			"operator_address", operatorAddress)

	case cfg.Stellar().OperatorSecret() != "":
		inv, err := service.NewSorobanVaultChainInvoker(
			cfg.Stellar().RPCURL(),
			cfg.Stellar().HorizonURL(),
			cfg.Stellar().NetworkPassphrase(),
			cfg.Stellar().OperatorSecret(),
			cfg.Stellar().WithdrawalSlippageBps(),
		)
		if err != nil {
			return fmt.Errorf("init chain invoker: %w", err)
		}
		inv.SetHTTPClient(chainBreakers.client(appMetrics, 30*time.Second, metrics.UpstreamSorobanRPC))
		inv.SetRPCOptions(sorobanRPCOptions)
		// Durable submission records (nester#1085): every chain write now
		// persists an intent before it is sent, so a lost RPC response can
		// never leave a transaction the system knows nothing about.
		inv.SetSubmissionStore(submissionStore, baseLogger.WithGroup("chain-submission"))
		chainInvoker = inv
		vaultService.SetDepositInvoker(inv)
		baseLogger.Warn("signing key is held in the API process; " +
			"see docs/security/signing-isolation.md for the isolated configuration")

	default:
		baseLogger.Info("no signing configured: chain write operations are unavailable")
	}

	// Operator-funded deposits (nester#1152).
	//
	// A deposit with no user-signed tx_hash is submitted with the operator as
	// both caller and depositing user, so it spends platform funds on the
	// caller's behalf. Disabled unless explicitly configured, and even then
	// only for allowlisted vaults under a per-deposit cap, with every use
	// logged. A nil policy would refuse everything, but it is always
	// installed so the refusals are logged rather than silent.
	operatorFundedVaults, err := service.ParseOperatorFundedVaultIDs(cfg.Stellar().OperatorFundedDepositVaults())
	if err != nil {
		return fmt.Errorf("parse operator-funded deposit allowlist: %w", err)
	}
	operatorFundedCap, err := decimal.NewFromString(cfg.Stellar().OperatorFundedDepositMaxAmount())
	if err != nil {
		return fmt.Errorf("parse operator-funded deposit cap: %w", err)
	}
	vaultService.SetOperatorFundedDepositPolicy(service.NewOperatorFundedDepositPolicy(
		cfg.Stellar().OperatorFundedDepositsEnabled(),
		operatorFundedVaults,
		operatorFundedCap,
		baseLogger.WithGroup("operator-funded-deposits"),
	))
	if cfg.Stellar().OperatorFundedDepositsEnabled() {
		baseLogger.Warn("operator-funded deposits are ENABLED: the API can spend platform funds on a user's behalf",
			"allowlisted_vaults", len(operatorFundedVaults),
			"per_deposit_cap", operatorFundedCap.String())
	}

	if cfg.Stellar().RPCURL() != "" {
		vaultService.SetChainEventVerifier(service.NewStellarChainEventVerifier(cfg.Stellar().RPCURL()))
	}

	adminService := service.NewAdminService(
		adminRepository,
		vaultRepository,
		chainInvoker,
		cfg.Stellar().HorizonURL(),
		cfg.Stellar().AllocationStrategyAddress(),
		cfg.Allocation().MinWeightPercent(),
	)
	adminService.SetTemplateRepository(goalTemplateRepo)
	adminHandler := handler.NewAdminHandler(adminService, userService)
	// DepositObserver is attached below, once savingsGamificationSvc exists
	// (this EventSyncer is held by pointer, so setting the field later still
	// reaches the same instance the admin handler holds).
	adminEventSyncer := &stellarpkg.EventSyncer{
		DB:         db,
		SysRepo:    systemStateRepository,
		RPCURL:     cfg.Stellar().RPCURL(),
		Logger:     baseLogger,
		RPCOptions: sorobanRPCOptions,
	}
	adminHandler.SetEventSyncer(adminEventSyncer)
	adminHandler.SetLeadership(schedulerLeadership)

	// Historical chain backfill/resync tool (#840): operator-triggered via
	// the admin endpoints below. Reuses applyIndexedEvent (same package,
	// see internal/stellar/backfill.go's doc comment) so backfilled and
	// live-indexed events are processed identically.
	backfillRepo := postgres.NewBackfillRepository(db)
	backfillRunner := &stellarpkg.Runner{
		DB:         db,
		Repo:       backfillRepo,
		RPCURL:     cfg.Stellar().RPCURL(),
		Logger:     baseLogger.WithGroup("backfill"),
		RPCOptions: sorobanRPCOptions,
	}
	adminHandler.SetBackfillRunner(backfillRunner, backfillRepo)

	// A single shared Redis client (nil when REDIS_ADDR is unset) powers both the
	// challenge store and the distributed rate limiters. When nil, both fall back
	// to in-memory implementations suitable for single-instance deployments.
	var redisClient *redis.Client
	if addr := cfg.Redis().Addr(); addr != "" {
		redisClient = redis.NewClient(&redis.Options{Addr: addr})
		// Command-name-only spans; keys and values are never recorded.
		redisClient = cache.InstrumentRedis(redisClient, cfg.Tracing().Enabled())
	}

	// The remaining collectors attach to appMetrics, which is constructed
	// above. Nothing in the request path registers a collector: registration
	// takes the registry lock, and doing it per request would be both a
	// hot-path cost and an unbounded-series risk.
	//
	// The registry is populated before any traffic is served so a scrape that
	// lands during startup returns a consistent set of series rather than a
	// metric appearing partway through.

	// pgxpool and go-redis both maintain their own counters, so these are
	// pull collectors read at scrape time rather than gauges on a ticker.
	if err := appMetrics.RegisterPool(pgPool.Pool); err != nil {
		return fmt.Errorf("register db pool metrics: %w", err)
	}
	appMetrics.InstrumentRedis(redisClient)

	var challengeStore service.ChallengeStore
	var revocationCache service.RevocationCache
	if redisClient != nil {
		challengeStore = service.NewRedisChallengeStore(redisClient, cfg.Auth().ChallengeExpiry())
		revocationCache = service.NewRedisRevocationCache(redisClient)
		baseLogger.Info("challenge store: redis", "addr", cfg.Redis().Addr())
		baseLogger.Info("revocation cache: redis", "addr", cfg.Redis().Addr())
	} else {
		challengeStore = service.NewInMemoryChallengeStore(cfg.Auth().ChallengeExpiry())
		revocationCache = service.NewInMemoryRevocationCache()
		baseLogger.Info("challenge store: in-memory (single-instance only)")
		baseLogger.Info("revocation cache: in-memory (single-instance only)")
	}

	sessionRepository := postgres.NewSessionRepository(db)
	auditLogger := postgres.NewPostgresAuditLogger(db)
	anomalyDetector := service.NoopAnomalyDetector{}

	// Mainnet deposit allowlist gate (#1389): controlled rollout of mainnet
	// deposits via a feature flag (cohort allowlist or percentage rollout).
	// Fails closed — if the flag store is unreachable or the flag is
	// unconfigured, deposits are blocked, not allowed (see
	// FlagDepositAllowlistGate's RegisterFailSafe(..., false) call).
	flagStore, err := flags.NewStore(db, flagAuditAdapter{auditLogger}, nil)
	if err != nil {
		baseLogger.Error("failed to initialize feature flag store", "error", err)
		os.Exit(1)
	}
	flagEvaluator := flags.NewEvaluator(flagStore)
	vaultService.SetDepositAllowlist(service.NewFlagDepositAllowlistGate(flagEvaluator))

	// Issue #1141: support tooling to inspect a user's money-path state.
	adminHandler.SetMoneyPathServices(portfolioService, transactionService, auditLogger)

	// Global pause switch for the money path (#1120). Gates deposits and
	// withdrawals independently, persisted so an engaged switch survives a
	// restart, and audit-logged on every change.
	//
	// Attached to vaultService rather than passed through its constructor so
	// the many services built for tests and tooling keep working unchanged:
	// a service with no gate allows everything, exactly as before.
	moneyPathSwitchService := service.NewMoneyPathSwitchService(
		postgres.NewMoneyPathSwitchRepository(db), auditLogger)
	vaultService.SetMoneyPathSwitches(moneyPathSwitchService)

	// Launch caps: per-user deposit cap and global TVL cap (#1119).
	// Config-driven (LAUNCH_PER_USER_DEPOSIT_CAP / LAUNCH_GLOBAL_TVL_CAP env
	// vars) so operators can raise, lower, or disable either cap by changing
	// the env var and restarting — no code change. Blank or "0" explicitly
	// disables a cap; any other malformed or negative value fails startup
	// (nester CodeRabbit finding) rather than silently disabling the cap.
	{
		// Blank/"0" explicitly disables a cap; anything else must parse as a
		// non-negative decimal or startup fails loudly rather than silently
		// disabling the cap on a typo (nester CodeRabbit finding).
		perUserCap, err := caps.ParseCapValue(cfg.LaunchCaps().PerUserDepositCap())
		if err != nil {
			return fmt.Errorf("LAUNCH_PER_USER_DEPOSIT_CAP: %w", err)
		}
		globalCap, err := caps.ParseCapValue(cfg.LaunchCaps().GlobalTVLCap())
		if err != nil {
			return fmt.Errorf("LAUNCH_GLOBAL_TVL_CAP: %w", err)
		}
		capsChecker := caps.NewChecker(caps.Config{
			PerUserCap:        perUserCap,
			GlobalCap:         globalCap,
			WarnThresholdsPct: cfg.LaunchCaps().WarnThresholdsPct(),
		}, vaultRepository, func(ctx context.Context, w caps.Warning) {
			logpkg.FromContext(ctx).Warn("launch cap approaching threshold",
				"kind", w.Kind,
				"user_id", w.UserID,
				"cap", w.Cap.String(),
				"new_total", w.NewTotal.String(),
				"threshold_pct", w.ThresholdPct,
			)
		})
		vaultService.SetCapsChecker(capsChecker)
		// Same caps enforced on the confirmed on-chain path, so a deposit that
		// only gets caps-checked once it lands can't silently skip the check
		// (nester CodeRabbit finding). See TransactionService.SetCapsChecker's
		// doc comment for why this warns rather than blocks.
		transactionService.SetCapsChecker(capsChecker)
	}

	// Append-only balance-change audit trail (#1124).
	vaultService.SetBalanceAuditRecorder(postgres.NewBalanceAuditRepository(db))

	// Per-vault pause switches (#1322): the global switches above stop an
	// operation everywhere, which is too blunt when one vault is misbehaving.
	// These scope the same control to one vault, and are exposed through the
	// admin handler so an operator can pause it without a full system halt.
	// Wired the same way (setter, optional) so services built for tests keep
	// working unchanged.
	vaultMoneyPathSwitchService := service.NewVaultMoneyPathSwitchService(
		postgres.NewVaultMoneyPathSwitchRepository(db), auditLogger)
	vaultService.SetVaultMoneyPathSwitches(vaultMoneyPathSwitchService)
	adminHandler.SetVaultMoneyPathSwitches(vaultMoneyPathSwitchService)

	activityEventRepo := postgres.NewActivityEventRepository(db)
	nudgeHistoryRepo := postgres.NewNudgeHistoryRepository(db)
	nudgeOutcomeService := service.NewNudgeOutcomeService(nudgeHistoryRepo)

	oracleService := oracle.NewRateService(cfg.Stellar().HorizonURL(), cfg.Stellar().USDCIssuer())

	// Each rate provider is instrumented with the upstream it actually
	// calls, matched on the provider's own Name() rather than on its
	// concrete type, so adding a provider does not silently go unmeasured —
	// it lands in "other" and shows up as an unattributed series.
	xlmProviders, fiatProvider := oracleService.Providers()
	for _, provider := range xlmProviders {
		instrumentRateProvider(appMetrics, chainBreakers, provider)
	}
	instrumentRateProvider(appMetrics, chainBreakers, fiatProvider)
	rateHandler := handler.NewRateHandler(oracleService)

	// maxWSConnsPerIP bounds simultaneous WebSocket connections from one
	// client IP (nester#828), mirroring the per-route rate limits already
	// applied via middleware.NewLimiter below. 0 would mean unlimited.
	const maxWSConnsPerIP = 20

	wsHub := ws.NewHub(baseLogger.WithGroup("websocket"), func(token string) (userID, sessionID string, err error) {
		if token == "" {
			return "", "", fmt.Errorf("missing token")
		}
		claims, err := auth.ParseJWT(token, cfg.Auth().Secret())
		if err != nil {
			return "", "", fmt.Errorf("invalid token: %w", err)
		}
		if claims.SessionID != "" {
			revoked, err := revocationCache.IsRevoked(context.Background(), claims.SessionID)
			if err != nil {
				return "", "", fmt.Errorf("session verification unavailable: %w", err)
			}
			if revoked {
				return "", "", fmt.Errorf("session revoked")
			}
		}
		return claims.Subject, claims.SessionID, nil
	}, cfg.AllowedOrigins(), redisClient, maxWSConnsPerIP)

	wsCtx, wsCancel := context.WithCancel(shutdownCtx)
	defer wsCancel()
	workers.Add(1)
	go func() {
		defer workers.Done()
		wsHub.Run(wsCtx)
	}()
	vaultHandler.SetWSHub(wsHub)

	// Real-time portfolio valuation (#832): aggregates each user's positions,
	// pending deposits, accrued yield, goal allocations, and claimable rewards to
	// the stroop, prices multi-asset holdings through an oracle with confidence
	// propagation, caches per user, and pushes fresh valuations over WebSocket on
	// event-driven invalidation.
	valuationService := valuation.NewService(valuation.Deps{
		Positions: valuation.NewVaultPositionSource(vaultRepository),
		Pending:   valuation.NewTxPendingSource(transactionRepository),
		Goals:     valuation.NewGoalAllocationSource(postgres.NewSavingsGoalRepository(db)),
		Oracle:    valuation.NewStaticOracle(nil),
		Cache:     valuation.NewCache(30 * time.Second),
		Notifier:  valuation.NewWSNotifier(wsHub, baseLogger.WithGroup("valuation")),
		Logger:    baseLogger.WithGroup("valuation"),
		// Balance staleness (nester#1109): the same indexer freshness tracker
		// that backs the lag metrics and alert (nester#1088) so the
		// valuation's staleness verdict can never disagree with them.
		Freshness: indexerFreshness,
	})
	valuationHandler := handler.NewValuationHandler(valuationService)

	authService := service.NewAuthService(challengeStore, userService, sessionRepository, revocationCache, anomalyDetector, auditLogger, wsHub, cfg.Auth())
	authHandler := handler.NewAuthHandler(authService, cfg.Environment() != "development", userService, nudgeOutcomeService, activityEventRepo)

	performanceRepository := postgres.NewPerformanceRepository(db)
	vaultRepository = postgres.NewVaultRepository(db)
	performanceService := performancesvc.NewService(performanceRepository, vaultRepository)
	performanceHandler := handler.NewPerformanceHandler(performanceService, handler.NewVaultOwnerAdapter(vaultRepository))

	// Projection service for compound interest calculations, plus the Monte
	// Carlo savings forecast (#843), which needs the goal/schedule repos to
	// ground contribution behavior in the user's own history.
	projectionCalculator := service.NewCompoundInterestCalculator()
	projectionService := service.NewProjectionService(
		projectionCalculator,
		vaultRepository,
		performanceRepository,
		postgres.NewSavingsGoalRepository(db),
		postgres.NewSavingsScheduleRepository(db),
	)
	projectionHandler := handler.NewProjectionHandler(projectionService)

	contractReader := stellarpkg.NewContractReader(
		cfg.Stellar().RPCURL(),
		cfg.Stellar().NetworkPassphrase(),
		"",
	)
	contractReader.SetHTTPClient(
		chainBreakers.client(appMetrics, 30*time.Second, metrics.UpstreamSorobanRPC),
	)
	contractReader.SetRPCOptions(sorobanRPCOptions)

	tracker := performancesvc.NewTracker(
		performanceRepository,
		vaultRepository,
		contractReader,
		cfg.Performance().SnapshotInterval(),
	)
	trackerCtx, cancelTracker := context.WithCancel(shutdownCtx)
	defer cancelTracker()
	workers.Add(1)
	go func() {
		defer workers.Done()
		if err := tracker.Run(trackerCtx); err != nil && !errors.Is(err, context.Canceled) {
			baseLogger.Error("performance tracker stopped", "error", err.Error())
		}
	}()

	tvlRepository := postgres.NewTVLRepository(db)
	tvlService := tvlsvc.NewService(tvlRepository, vaultRepository)
	tvlHandler := handler.NewTVLHandler(tvlService)

	tvlTracker := tvlsvc.NewTracker(
		tvlRepository,
		vaultRepository,
		contractReader,
		cfg.TVL().RefreshInterval(),
	).WithLogger(baseLogger.WithGroup("tvl-tracker"))
	tvlCtx, cancelTVL := context.WithCancel(shutdownCtx)
	defer cancelTVL()
	workers.Add(1)
	go func() {
		defer workers.Done()
		if err := tvlTracker.Run(tvlCtx); err != nil && !errors.Is(err, context.Canceled) {
			baseLogger.Error("tvl tracker stopped", "error", err.Error())
		}
	}()

	apyRefresher := performancesvc.NewAPYRefresher(
		performancesvc.APYRefresherConfig{
			Interval:              cfg.APYRefresh().RefreshInterval(),
			BroadcastThresholdBPS: cfg.APYRefresh().BroadcastThresholdBPS(),
			RegistryAddress:       cfg.Stellar().YieldRegistryContract(),
		},
		performanceRepository,
		vaultRepository,
		&performancesvc.RegistryReader{
			Reader:  contractReader,
			Address: cfg.Stellar().YieldRegistryContract(),
		},
		func(vaultID uuid.UUID, previousBPS, currentBPS uint32) {
			wsHub.BroadcastEvent(ws.Event{
				Channel: "vaults:global",
				Type:    ws.EventYieldAccrued,
				Data: map[string]any{
					"vault_id":     vaultID.String(),
					"previous_bps": previousBPS,
					"current_bps":  currentBPS,
				},
			})
		},
	).WithLogger(baseLogger.WithGroup("apy-refresher"))
	apyCtx, cancelAPY := context.WithCancel(shutdownCtx)
	defer cancelAPY()
	workers.Add(1)
	go func() {
		defer workers.Done()
		if err := apyRefresher.Run(apyCtx); err != nil && !errors.Is(err, context.Canceled) {
			baseLogger.Error("apy refresher stopped", "error", err.Error())
		}
	}()

	// Background reconciliation of pending transactions: polls Horizon so a
	// transaction's status is confirmed even when the client never calls
	// GET /api/v1/transactions/{hash}. Broadcasts a WebSocket event on change.
	var nudgeEngineSvc *service.NudgeEngineService

	txPoller := service.NewTransactionPoller(
		service.TransactionPollerConfig{
			Enabled:  cfg.TransactionPoller().Enabled(),
			Interval: cfg.TransactionPoller().Interval(),
			MinAge:   cfg.TransactionPoller().MinAge(),
		},
		transactionService,
		func(ctx context.Context, tx transaction.Transaction) {
			wsHub.BroadcastEvent(transactionStatusEvent(tx))
			// A confirmed deposit/withdrawal changes settled net worth: drop the
			// cached valuation and push a fresh one (#832 event-driven invalidation).
			if v, err := vaultRepository.GetVault(ctx, tx.VaultID); err == nil {
				valuationService.Invalidate(v.UserID)
			}
			if tx.Status == transaction.StatusCompleted && tx.Type == transaction.TypeDeposit {
				if v, err := vaultRepository.GetVault(ctx, tx.VaultID); err == nil {
					_ = nudgeOutcomeService.RecordDeposit(ctx, v.UserID, time.Now())
					if nudgeEngineSvc != nil {
						_ = nudgeEngineSvc.EvaluateAndDispatch(ctx, v.UserID)
					}
				}
			}
		},
		baseLogger.WithGroup("tx-poller"),
	)
	// Reconciliation and pending-submission metrics (#1108). Without this the
	// poller's findings reach the log only, so a divergence — a balance that
	// disagrees with the chain — is invisible to alerting.
	txPoller.SetMetrics(appMetrics)
	pollerCtx, cancelPoller := context.WithCancel(shutdownCtx)
	defer cancelPoller()
	workers.Add(1)
	go func() {
		defer workers.Done()
		txPoller.Run(pollerCtx)
	}()

	// Age the reconcile gauge between passes (#1108). RecordReconcileRun
	// resets it to zero on each completed pass; nothing else would move it, so
	// a poller that dies would leave the gauge frozen at zero and read as
	// "just reconciled" forever — the same failure mode the indexer's
	// lag_last_sample_age gauge exists to prevent.
	workers.Add(1)
	go func() {
		defer workers.Done()
		const reconcileAgeInterval = 15 * time.Second
		ticker := time.NewTicker(reconcileAgeInterval)
		defer ticker.Stop()
		for {
			select {
			case <-pollerCtx.Done():
				return
			case <-ticker.C:
				last := txPoller.LastTickEnd()
				if last.IsZero() {
					continue
				}
				appMetrics.SetReconcileLastRunAge(time.Since(last))
			}
		}
	}()

	// notificationRateLimit/-Window bound how many notifications a user can
	// receive per category in a burst (#829's "a burst of deposits does not
	// produce a burst of near-identical notifications"). Safety-category
	// events bypass this entirely (see notifications.Category doc comment).
	const notificationRateLimit = 20
	const notificationRateWindow = 5 * time.Minute
	notificationRateLimiter := middleware.NewLimiter(redisClient, "notifications", notificationRateLimit, notificationRateWindow)

	// notificationDedup is process-local when Redis isn't configured, and
	// Redis-backed (cross-instance) otherwise — same dual-mode pattern as
	// middleware.NewLimiter above.
	var notificationDedup notifications.Deduplicator = notifications.NewInMemoryDeduplicator()
	if redisClient != nil {
		notificationDedup = notifications.NewRedisDeduplicator(redisClient)
	}

	notificationDispatcher := notifications.New(
		[]notifications.Channel{
			notifications.NewWebSocketChannel(wsHub),
		},
		notificationRepository,
		nil,
		notifications.WithDeduplicator(notificationDedup),
		notifications.WithRateLimiter(notificationRateLimiter),
	)

	// notificationDispatcher2 carries the real Push channel — separate from
	// notificationDispatcher above (WebSocket-only) because a failed
	// WebSocket delivery is never retried by design (see
	// notifications.RetryEnqueuer's doc comment), while a failed Push send
	// is. NoopPushSender is the same placeholder nudgeNotificationDispatcher
	// already uses below — a real provider integration is deliberately
	// deferred (see #829's commit message).
	notificationDispatcher2 := notifications.New(
		[]notifications.Channel{
			notifications.NewPushChannel(notifications.NoopPushSender{}, notificationRepository),
		},
		notificationRepository,
		nil,
		notifications.WithDeduplicator(notificationDedup),
		notifications.WithRateLimiter(notificationRateLimiter),
	)

	var ready atomic.Bool
	ready.Store(true)

	depHTTPClient := &http.Client{Timeout: cfg.Startup().DependencyTimeout()}

	healthDependencies := healthDeps{
		ready:           &ready,
		pingDB:          pgPool.Ping,
		poolStats:       pgxPoolStats(pgPool),
		probeTimeout:    cfg.Database().ConnectionTimeout(),
		httpClient:      depHTTPClient,
		horizonURL:      cfg.Stellar().HorizonURL(),
		rpcURL:          cfg.Stellar().RPCURL(),
		secondaryRPCURL: cfg.Stellar().SecondaryRPCURL(),
		startedAt:       startedAt,
		environment:     cfg.Environment(),
		buildVersion:    version,
		buildCommit:     buildCommit(),
		breakers:        chainBreakers.readers(),
		freshnessReader: indexerFreshness,
		// Readiness gets its own probe rather than reusing the breaker-wrapped
		// clients built for the invokers below: a health check is a
		// diagnostic, and an open breaker must not be able to report RPC as
		// unreachable when it has in fact recovered (see the comment on
		// healthDeps.breakers).
		pingRPC: func(ctx context.Context) error {
			result := stellarpkg.PingSorobanRPC(ctx, depHTTPClient, cfg.Stellar().RPCURL())
			if !result.OK {
				return errors.New(result.Error)
			}
			return nil
		},
	}
	// Left nil when Redis is unconfigured, so readiness does not fail an
	// instance that is deliberately running on the in-memory fallbacks.
	if redisClient != nil {
		healthDependencies.pingRedis = func(ctx context.Context) error {
			return redisClient.Ping(ctx).Err()
		}
	}

	mux := http.NewServeMux()
	registerHealthRoutes(mux, healthDependencies)
	yieldHarvestHandler := handler.NewYieldHarvestHandler(yieldHarvestService)
	yieldHarvestHandler.Register(mux)

	vaultHandler.Register(mux)

	// Read-only history for the fair-exit queue (#814), penalty escrow
	// (#805), and slippage-safe rebalance (#810) event projections.
	fairExitRepo := postgres.NewFairExitRepository(db)
	fairExitHandler := handler.NewFairExitHandler(vaultService, fairExitRepo)
	fairExitHandler.Register(mux)

	portfolioHandler.Register(mux)
	valuationHandler.Register(mux)
	transactionHandler.Register(mux)

	// Unified activity feed (deposits/withdrawals/rebalances/yield harvests)
	// backing the dApp's transaction-history page.
	activityRepository := postgres.NewActivityRepository(db)
	activityService := service.NewActivityService(activityRepository)
	activityHandler := handler.NewActivityHandler(activityService)
	activityHandler.Register(mux)
	userHandler.Register(mux)
	notificationHandler.Register(mux)
	adminHandler.Register(mux)
	handler.NewMoneyPathSwitchHandler(moneyPathSwitchService).Register(mux)
	authHandler.Register(mux)
	rateHandler.Register(mux)
	performanceHandler.Register(mux)
	tvlHandler.Register(mux)
	projectionHandler.Register(mux)
	analyticsHandler := handler.NewAnalyticsHandler(performanceService)
	analyticsHandler.Register(mux)

	// Protocol-level yield comparison over time (#1324).
	protocolComparisonRepo := postgres.NewAnalyticsComparisonRepository(db)
	protocolComparisonService := service.NewProtocolComparisonService(protocolComparisonRepo)
	protocolComparisonHandler := handler.NewProtocolComparisonHandler(protocolComparisonService)
	protocolComparisonHandler.Register(mux)

	// System-wide maintenance mode (#1328): halt or read-only, gated to admins.
	maintenanceHandler := handler.NewMaintenanceHandler(systemStateRepository)
	maintenanceHandler.Register(mux)
	maintenanceGate := middleware.NewMaintenanceGate(systemStateRepository, 5*time.Second)

	// Risk service
	riskService := services.NewRiskService(vaultRepository, db)
	riskHandler := handler.NewRiskHandler(riskService)
	riskHandler.Register(mux)

	// Yield opportunities (DeFiLlama Stellar pools)
	yieldSvc := service.NewYieldService("")
	yieldSvc.SetHTTPClient(appMetrics.InstrumentClient(
		&http.Client{Timeout: 15 * time.Second}, metrics.UpstreamDeFiLlama,
	))
	// Warm the Stellar yield cache in the background so the first user request
	// doesn't pay the DeFiLlama round-trip (#667). Failure is non-fatal: the
	// lazy-load path still works.
	go func() {
		warmCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		start := time.Now()
		if pools, err := yieldSvc.WarmCache(warmCtx); err != nil {
			baseLogger.Warn("yield cache warm failed", "error", err)
		} else {
			baseLogger.Info("yield cache warmed", "chain", "Stellar", "pools", pools, "duration_ms", time.Since(start).Milliseconds())
		}
	}()
	yieldBookmarkSvc := service.NewYieldBookmarkService(db, yieldSvc)
	protocolTVLRepo := postgres.NewProtocolTVLRepository(db)
	yieldHandler := handler.NewYieldHandler(yieldSvc, yieldBookmarkSvc)
	yieldHandler.SetTVLRepository(protocolTVLRepo)
	yieldHandler.Register(mux)
	yieldBookmarkHandler := handler.NewYieldBookmarkHandler(yieldBookmarkSvc)
	yieldBookmarkHandler.Register(mux)

	// APY drift detector (#613): compares each vault's current allocation
	// APY against the yield registry above and, once the durable job queue
	// is wired in further down (SetJobEnqueuer), enqueues a rebalance job on
	// threshold drift. Constructed here (rather than down with the job
	// queue) so the read-only GetDriftState path is available for the vault
	// analytics endpoint immediately; jobs is nil until SetJobEnqueuer runs,
	// during which CheckAll safely no-ops (see NewAPYDriftDetector's doc).
	apyDriftDetector := service.NewAPYDriftDetector(
		vaultRepository,
		service.NewYieldServiceRegistryAdapter(yieldSvc),
		nil,
		cfg.Rebalancer().APYDriftThresholdBPS(),
		0,
		baseLogger.WithGroup("apy-drift"),
	)
	apyDriftDetector.SetLeaderChecker(schedulerLeadership)

	// Vault analytics (APY volatility, Sharpe, Sortino, drawdown, win rate,
	// plus live APY-drift state from apyDriftDetector above).
	vaultAnalyticsSvc := service.NewVaultAnalyticsService(performanceRepository)
	vaultAnalyticsHandler := handler.NewVaultAnalyticsHandler(vaultAnalyticsSvc, apyDriftDetector)
	vaultAnalyticsHandler.Register(mux)

	// Protocol health checker — alerts users when a protocol's TVL drops >20% in 24h.
	protocolHealthChecker := scheduler.NewProtocolHealthChecker(
		scheduler.ProtocolHealthConfig{
			Enabled:        true,
			Interval:       30 * time.Minute,
			AnomalyDropPct: cfg.ProtocolTVLAnomalyDropPct(),
		},
		vaultRepository,
		yieldSvc,
		protocolTVLRepo,
		scheduler.DispatcherProtocolHealthNotifier{Dispatcher: notificationDispatcher},
		baseLogger.WithGroup("protocol-health"),
	)
	protocolHealthChecker.SetLeaderChecker(schedulerLeadership)

	// Predictive deterioration scoring (#857): a continuous, graduated
	// signal alongside the fixed 24h/20%-drop check above. apySnapshotRepo
	// is hoisted here (rather than where it's constructed further down,
	// alongside the APY history endpoint) since the deterioration engine
	// needs both TVL and APY snapshot history to compute indicators.
	apySnapshotRepo := postgres.NewAPYSnapshotRepository(db)
	deteriorationRepo := postgres.NewDeteriorationRepository(db)
	deteriorationEngine := scheduler.NewDeteriorationEngine(
		protocolTVLRepo,
		apySnapshotRepo,
		deteriorationRepo,
		adminService,
		notificationDispatcher,
		baseLogger.WithGroup("protocol-deterioration"),
	)
	protocolHealthChecker.SetDeteriorationEngine(deteriorationEngine)

	protocolHealthCtx, cancelProtocolHealth := context.WithCancel(shutdownCtx)
	defer cancelProtocolHealth()
	workers.Add(1)
	go func() {
		defer workers.Done()
		protocolHealthChecker.Run(protocolHealthCtx)
	}()

	// APY deviation alert (#846): notifies a vault's users when its APY drops
	// >20% from its 30-day mean. Notification-only, but gated behind
	// scheduler leadership like the other four jobs (see
	// APYDeviationJob.SetLeaderChecker for the shared dedup-race rationale).
	// Previously built and tested (apy_deviation.go/apy_deviation_adapters.go)
	// but never wired into main.go before #846.
	apyDeviationJob := scheduler.NewAPYDeviationJob(
		scheduler.APYDeviationJobFromEnv(),
		scheduler.VaultAPYListerFunc(func(ctx context.Context) ([]scheduler.APYVaultInfo, error) {
			infos, err := vaultRepository.ListActiveVaultsForAPYCheck(ctx)
			if err != nil {
				return nil, err
			}
			out := make([]scheduler.APYVaultInfo, len(infos))
			for i, v := range infos {
				out[i] = scheduler.APYVaultInfo{
					ID:                 v.ID,
					UserID:             v.UserID,
					Currency:           v.Currency,
					LastAPYAlertSentAt: v.LastAPYAlertSentAt,
				}
			}
			return out, nil
		}),
		performanceRepository,
		vaultRepository,
		notificationDispatcher,
		baseLogger.WithGroup("apy-deviation"),
	)
	apyDeviationJob.SetLeaderChecker(schedulerLeadership)
	apyDeviationCtx, cancelAPYDeviation := context.WithCancel(shutdownCtx)
	defer cancelAPYDeviation()
	workers.Add(1)
	go func() {
		defer workers.Done()
		apyDeviationJob.Run(apyDeviationCtx)
	}()

	// User watchlist
	watchlistSvc := service.NewWatchlistService(db)
	watchlistHandler := handler.NewWatchlistHandler(watchlistSvc)
	watchlistHandler.Register(mux)

	// Savings goals
	savingsGoalRepo := postgres.NewSavingsGoalRepository(db)
	nudgeCopyGen := service.CompositeCopyGenerator{
		Template: nudge.TemplateCopyGenerator{},
	}

	savingsStreakRepo := postgres.NewSavingsStreakRepository(db)

	// Nudges dispatch over their own push-enabled dispatcher: the shared
	// `notificationDispatcher` above is constructed with zero channels
	// (websocket is still disabled), so nudges need their own live channel
	// rather than silently persisting-but-never-delivering.
	nudgeNotificationDispatcher := notifications.New(
		[]notifications.Channel{
			notifications.NewPushChannel(notifications.NoopPushSender{}, notificationRepository),
		},
		notificationRepository,
		nil,
		notifications.WithDeduplicator(notificationDedup),
		notifications.WithRateLimiter(notificationRateLimiter),
	)
	nudgeEngineSvc = service.NewNudgeEngineService(
		savingsGoalRepo,
		savingsStreakRepo,
		transactionRepository,
		userRepository,
		usersignal.HeuristicSegmentProvider{UserRepo: userRepository, GoalRepo: savingsGoalRepo},
		usersignal.HeuristicEngagementProvider{UserRepo: userRepository},
		usersignal.HeuristicTimingProvider{Activity: activityEventRepo, UserRepo: userRepository},
		nudgeHistoryRepo,
		nudgeHistoryRepo,
		nudgeHistoryRepo,
		nudgeCopyGen,
		service.DispatcherNudgeNotifier{Dispatcher: nudgeNotificationDispatcher},
	)

	nudgeEngineJob := scheduler.NewNudgeEngineJob(
		scheduler.NudgeEngineConfig{
			Enabled:  true,
			Interval: 1 * time.Hour,
		},
		savingsGoalRepo,
		nudgeEngineSvc,
		baseLogger.WithGroup("nudge-engine"),
	)
	nudgeCtx, cancelNudge := context.WithCancel(shutdownCtx)
	defer cancelNudge()
	workers.Add(1)
	go func() {
		defer workers.Done()
		nudgeEngineJob.Run(nudgeCtx)
	}()

	// Durable async job queue (#824): the shared worker pool and producer
	// client. Hoisted here (rather than further down where the harvest/
	// recurring-deposit producers are wired) so the webhook delivery
	// producer below can also enqueue onto it; handlers are registered on
	// jobWorker further down, before the worker starts.
	jobQueueRepo := postgres.NewJobRepository(db)
	jobQueueMetrics := jobqueue.NewStdMetrics()
	jobQueueClient := jobqueue.NewClient(jobQueueRepo, jobQueueMetrics)

	// APY drift detector (#613), continued from its construction above: the
	// durable job queue it needs to actually enqueue rebalances now exists,
	// so wire it in and start the periodic sweep. The job handler itself is
	// registered further down, alongside jobWorker's other handlers (jobWorker
	// isn't constructed yet at this point in main). adminService (constructed
	// earlier) satisfies service.RebalanceTrigger directly.
	apyDriftDetector.SetJobEnqueuer(jobQueueClient)
	apyDriftCtx, cancelAPYDrift := context.WithCancel(shutdownCtx)
	defer cancelAPYDrift()
	workers.Add(1)
	go func() {
		defer workers.Done()
		apyDriftDetector.Run(apyDriftCtx)
	}()

	// Outbound webhooks (#836): subscriptions with SSRF-validated targets and
	// encrypted signing secrets; delivery goes through the durable job queue
	// above (WebhookDeliveryJobHandler, registered on jobWorker further down)
	// rather than the old ad-hoc goroutine+sleep retry, so it gets the same
	// at-least-once/backoff/dead-letter guarantees as harvest and recurring
	// deposits. accountCipher may be nil (unconfigured deployment) — Register
	// then fails with service.ErrWebhookCipherNotConfigured rather than
	// panicking.
	webhookRepo := postgres.NewWebhookRepository(db)
	webhookDeliveryRepo := postgres.NewWebhookDeliveryRepository(db)
	webhookSvc := service.NewWebhookService(webhookRepo, webhookDeliveryRepo, accountCipher, jobQueueClient)
	webhookSvc.SetLogger(baseLogger.WithGroup("webhook-service"))
	webhookHandler := handler.NewWebhookHandler(webhookSvc)
	webhookHandler.Register(mux)
	webhookLimiter := middleware.NewLimiter(redisClient, "webhook-delivery", cfg.JobQueue().DefaultConcurrency()*2, time.Minute)
	webhookDeliveryHandler := service.NewWebhookDeliveryJobHandler(
		webhookRepo,
		webhookDeliveryRepo,
		accountCipher,
		webhookLimiter,
		service.DispatcherSuspensionNotifier{Dispatcher: notificationDispatcher2},
		baseLogger.WithGroup("webhook-delivery"),
	)

	// Per-goal notification preferences (mute/digest frequency).
	goalNotificationRepo := postgres.NewGoalNotificationRepository(db)
	goalNotificationPrefSvc := service.NewGoalNotificationPreferenceService(goalNotificationRepo, savingsGoalRepo)
	// The milestone notifier chain. Since #1049 it is driven by the outbox
	// relay's queue job (registered on jobWorker further down) rather than
	// called inline, so every member is handed the milestone's dedupe key
	// and must be idempotent with respect to it — see GoalMilestoneNotifier.
	goalMilestoneNotifier := service.CompositeGoalMilestoneNotifier{
		Notifiers: []service.GoalMilestoneNotifier{
			service.DispatcherGoalMilestoneNotifier{
				Dispatcher:  notificationDispatcher2,
				Preferences: goalNotificationRepo,
			},
			service.NudgeEngineGoalMilestoneNotifier{NudgeEngine: nudgeEngineSvc},
			service.WebhookGoalMilestoneNotifier{
				Svc:    webhookSvc,
				Logger: baseLogger.WithGroup("webhook-milestone"),
			},
		},
	}
	savingsGoalSvc := service.NewSavingsGoalService(
		savingsGoalRepo,
		vaultRepository,
		goalMilestoneNotifier,
	)
	savingsGoalSvc.SetOutcomeRecorder(nudgeOutcomeService)
	savingsGoalSvc.SetStreakRepository(savingsStreakRepo)
	savingsGoalSvc.SetStreakNotifier(service.DispatcherStreakMilestoneNotifier{Dispatcher: notificationDispatcher2})
	savingsGamificationRepo := postgres.NewSavingsGamificationRepository(db)
	savingsGamificationSvc := service.NewSavingsGamificationService(
		savingsGamificationRepo,
		service.DispatcherGamificationNotifier{Dispatcher: notificationDispatcher2},
	)
	savingsGoalSvc.SetGamificationRecorder(savingsGamificationSvc)
	// General vault deposits (not just goal-tied ones) also drive the streak
	// engine, via the chain indexer's post-commit deposit notification.
	// Wired into both the live poller and the admin one-shot sync so whichever
	// applies a given event first is also the one that notifies it.
	adminEventSyncer.DepositObserver = savingsGamificationSvc
	savingsGamificationHandler := handler.NewSavingsGamificationHandler(savingsGamificationSvc)
	savingsGamificationHandler.Register(mux)
	savingsGoalSvc.SetTemplateRepository(goalTemplateRepo)
	// Honor each goal's auto_compound preference when its vault is harvested (#task1).
	vaultService.SetGoalYieldRouter(savingsGoalSvc)

	minDeposit, _ := decimal.NewFromString(cfg.RecurringDeposit().MinDepositAmount())
	savingsScheduleRepo := postgres.NewSavingsScheduleRepository(db)
	savingsScheduleSvc := service.NewSavingsScheduleService(savingsScheduleRepo, savingsGoalRepo, vaultRepository, minDeposit)
	savingsGoalHandler := handler.NewSavingsGoalHandler(savingsGoalSvc, savingsScheduleSvc)
	savingsGoalHandler.SetNotificationPreferenceManager(goalNotificationPrefSvc)
	savingsGoalHandler.Register(mux)

	goalNotificationDigestJob := scheduler.NewGoalNotificationDigestJob(
		scheduler.GoalNotificationDigestConfig{
			Enabled:  cfg.GoalNotificationDigest().Enabled(),
			Interval: cfg.GoalNotificationDigest().Interval(),
		},
		goalNotificationRepo,
		notificationDispatcher2,
		baseLogger.WithGroup("goal-notification-digest"),
	)
	goalDigestCtx, cancelGoalDigest := context.WithCancel(shutdownCtx)
	defer cancelGoalDigest()
	workers.Add(1)
	go func() {
		defer workers.Done()
		goalNotificationDigestJob.Run(goalDigestCtx)
	}()

	savingsScheduleHandler := handler.NewSavingsScheduleHandler(savingsScheduleSvc)
	savingsScheduleHandler.Register(mux)

	// Goal deadline reminders are handled by the unified nudge engine
	// (nudge.NudgeTypeDeadlineReminder / EvaluateDeadlineReminderTrigger)
	// rather than a dedicated scheduler job — see nudgeEngineJob below.

	// Scheduled and recurring deposits run through their own vault service
	// instance. They are real user deposits, so they carry the same SLI
	// instrumentation: excluding them would understate both the numerator and
	// the denominator of the deposit success rate.
	ledgerVaultService := service.NewVaultService(vaultRepository)
	ledgerVaultService.SetMetrics(appMetrics)
	// Recurring deposits are still deposits: subject to the same launch
	// caps and the same balance-change audit trail as the interactive path
	// (#1119, #1124).
	ledgerVaultService.SetCapsChecker(vaultService.CapsChecker())
	ledgerVaultService.SetBalanceAuditRecorder(postgres.NewBalanceAuditRepository(db))
	scheduledDepositSvc := service.NewScheduledDepositService(ledgerVaultService)
	goalProgressSvc := service.NewGoalProgressService(savingsGoalRepo)

	// jobQueueRepo / jobQueueMetrics / jobQueueClient (#824) are constructed
	// earlier, alongside the webhook subscription wiring (#836), since that
	// producer needs jobQueueClient too. Handlers (including the webhook
	// delivery handler) are registered on jobWorker below, before it starts.

	// Durable retry for failed notification deliveries (#829), now that the
	// job queue client exists. Only notificationDispatcher2 gets a
	// RetryEnqueuer: it's the only one of the two dispatchers above with a
	// real Push channel registered. notificationDispatcher only has
	// WebSocket registered, and WebSocket failures are never retried by
	// design (see notifications.RetryEnqueuer's doc comment) — wiring retry
	// there would only ever enqueue jobs for Email/Push that it has no
	// adapter to actually redeliver.
	notificationDispatcher2.SetRetryEnqueuer(notifications.NewJobQueueRetryEnqueuer(jobQueueClient))

	// Dead-letter inspection and manual retry (#1329), gated to admins.
	jobQueueAdminHandler := handler.NewJobQueueAdminHandler(jobQueueRepo)
	jobQueueAdminHandler.Register(mux)

	// Recurring deposit sweep (#846): classified SINGLETON (money-moving —
	// see RecurringDepositJob's doc comment). The sweep loop itself only
	// enqueues a durable per-occurrence job onto jobQueueClient rather than
	// recording the deposit inline; RecurringDepositJobHandler (registered
	// on jobWorker below) does the actual ledger write, giving it the same
	// lease/retry/backoff at-least-once guarantees as the harvest engine.
	recurringDepositJob := scheduler.NewRecurringDepositJob(
		scheduler.RecurringDepositConfig{
			Enabled:  cfg.RecurringDeposit().Enabled(),
			Interval: cfg.RecurringDeposit().Interval(),
		},
		savingsScheduleRepo,
		jobQueueClient,
		goalProgressSvc,
		baseLogger.WithGroup("recurring-deposit"),
	)
	recurringDepositJob.SetLeaderChecker(schedulerLeadership)
	recurringCtx, cancelRecurring := context.WithCancel(shutdownCtx)
	defer cancelRecurring()
	workers.Add(1)
	go func() {
		defer workers.Done()
		recurringDepositJob.Run(recurringCtx)
	}()

	// Savings goal soft-delete recovery purge (#924): hard-deletes goals
	// whose deleted_at is older than savingsgoal.SavingsGoalRecoveryWindow.
	// Runs daily; leader-elected like the other sweep jobs to avoid every
	// instance racing to purge the same rows.
	savingsGoalPurgeJob := scheduler.NewSavingsGoalPurgeJob(
		savingsGoalRepo,
		baseLogger.WithGroup("savings-goal-purge"),
	)
	savingsGoalPurgeJob.SetLeaderChecker(schedulerLeadership)
	savingsGoalPurgeCtx, cancelSavingsGoalPurge := context.WithCancel(shutdownCtx)
	defer cancelSavingsGoalPurge()
	workers.Add(1)
	go func() {
		defer workers.Done()
		savingsGoalPurgeJob.Run(savingsGoalPurgeCtx, 24*time.Hour)
	}()

	// Data retention sweep (#1226): hard-deletes activity_events and
	// nudge_dispatch_log (nudge_outcomes cascades) rows past their retention
	// window — see docs/data-retention.md for the policy and
	// DataRetentionConfig's defaults. Deliberately does NOT touch audit_logs,
	// KYC records, or processed_events — the policy doc explains why each of
	// those is out of scope for this job. Runs daily, leader-elected like the
	// other sweep jobs, and audit-logs every deletion via the same
	// auditLogger every other audited action in this file uses.
	dataRetentionJob := scheduler.NewDataRetentionJob(
		activityEventRepo,
		nudgeHistoryRepo,
		auditLogger,
		scheduler.DataRetentionConfig{},
		baseLogger.WithGroup("data-retention"),
	)
	dataRetentionJob.SetLeaderChecker(schedulerLeadership)
	dataRetentionCtx, cancelDataRetention := context.WithCancel(shutdownCtx)
	defer cancelDataRetention()
	workers.Add(1)
	go func() {
		defer workers.Done()
		dataRetentionJob.Run(dataRetentionCtx, 24*time.Hour)
	}()

	// Synthetic mainnet deposit/withdraw canary (#1390): probes a dedicated
	// canary vault on a fixed schedule so an alert fires before users report
	// problems. Disabled by default (CANARY_ENABLED) since it moves real
	// funds; the invoker below is a stub that logs and errors rather than
	// touching the chain — wiring a real on-chain probe implementation is
	// tracked as a mainnet-launch follow-up, but the scheduled-job
	// infrastructure runs end to end so enabling it is a config flip once
	// that invoker lands.
	canaryJob := scheduler.NewCanaryJob(
		scheduler.CanaryConfig{
			Enabled:          cfg.Canary().Enabled(),
			Interval:         cfg.Canary().Interval(),
			VaultID:          cfg.Canary().VaultID(),
			Amount:           cfg.Canary().Amount(),
			LatencyThreshold: cfg.Canary().LatencyThreshold(),
		},
		stubCanaryInvoker{},
		appMetrics,
		baseLogger.WithGroup("canary"),
	)
	canaryJob.SetLeaderChecker(schedulerLeadership)
	canaryCtx, cancelCanary := context.WithCancel(context.Background())
	defer cancelCanary()
	go canaryJob.Run(canaryCtx)

	jobWorker := jobqueue.NewWorker(
		jobQueueRepo,
		jobqueue.Config{
			Enabled:            cfg.JobQueue().Enabled(),
			PollInterval:       cfg.JobQueue().PollInterval(),
			Lease:              cfg.JobQueue().Lease(),
			HeartbeatInterval:  cfg.JobQueue().HeartbeatInterval(),
			JobTimeout:         cfg.JobQueue().JobTimeout(),
			DefaultConcurrency: cfg.JobQueue().DefaultConcurrency(),
			Backoff: jobqueue.BackoffConfig{
				Base: cfg.JobQueue().BackoffBase(),
				Max:  cfg.JobQueue().BackoffMax(),
			},
			StatsInterval: cfg.JobQueue().StatsInterval(),
			DrainTimeout:  cfg.JobQueue().DrainTimeout(),
		},
		baseLogger.WithGroup("job-queue"),
		jobQueueMetrics,
	)
	// Yield harvest orchestration engine (#845): evaluates vaults on a cadence,
	// applies the economic gate (harvest iff accrued yield > gas + margin),
	// defers under network congestion, and submits harvests as idempotent jobs
	// on the queue above. Its job handler is registered on the worker before Run.
	harvestMargin, err := decimal.NewFromString(cfg.Harvest().Margin())
	if err != nil {
		return fmt.Errorf("HARVEST_ENGINE_MARGIN: %w", err)
	}
	harvestGasFee, err := decimal.NewFromString(cfg.Harvest().GasFee())
	if err != nil {
		return fmt.Errorf("HARVEST_ENGINE_GAS_FEE: %w", err)
	}
	// The harvest preview reports net yield after gas, so it must use the same
	// fee estimate the engine gates on; otherwise the modal would tell users a
	// harvest is profitable when the engine would defer it (#949).
	vaultService.SetHarvestGasFee(harvestGasFee)
	harvestExecutor := harvest.NewServiceExecutor(vaultService, userService)
	jobWorker.Register(harvest.DefaultJobType,
		harvest.NewJobHandler(harvestExecutor, baseLogger.WithGroup("harvest-job")), 0)

	// Notification retry (#829): redelivers a failed Push notification via
	// notificationDispatcher2 (see the RetryEnqueuer wiring above for why
	// only that dispatcher is used here).
	jobWorker.Register(notifications.NotificationRetryJobType,
		notifications.NewNotificationRetryJobHandler(notificationDispatcher2), 0)

	// Recurring-deposit occurrence handler (#846): processes the jobs
	// recurringDepositJob (above) enqueues. Fixes the #846 idempotency bug —
	// see scheduled_deposit_adapters.go's RecordScheduledDeposit doc comment.
	jobWorker.Register(scheduler.RecurringDepositJobType,
		scheduler.NewRecurringDepositJobHandler(
			scheduledDepositSvc,
			savingsScheduleRepo,
			scheduler.NotificationDepositNotifier{Dispatcher: notificationDispatcher},
			baseLogger.WithGroup("recurring-deposit-handler"),
		), 0)

	// APY drift rebalance (#613): processes the jobs apyDriftDetector (above)
	// enqueues, by driving the same admin rebalance path
	// POST /api/v1/admin/vaults/{id}/rebalance uses.
	jobWorker.Register(service.RebalanceDriftJobType,
		service.NewAPYDriftRebalanceJobHandler(adminService, auditLogger, baseLogger.WithGroup("apy-drift-rebalance-handler")), 0)

	// Webhook delivery (#836): one attempt per job invocation; the queue's
	// own retry/backoff/dead-letter drives everything past that (see
	// WebhookDeliveryJobHandler's doc comment). Concurrency uses the
	// worker's default rather than a dedicated limit — per-subscription
	// throttling is handled inside the handler via webhookLimiter, so a
	// wide worker-level concurrency here is safe.
	jobWorker.Register(service.WebhookDeliveryJobType, webhookDeliveryHandler, 0)

	// Transactional outbox (#1049). The relay hands outbox rows to this same
	// worker pool; these three handlers are the side effects it can route
	// to. Registering them here — before Run — is what makes an event type
	// routable at all: the relay dead-letters anything it has no route for,
	// on the grounds that retrying cannot conjure a handler.
	jobWorker.Register(service.GoalMilestoneJobType,
		service.NewGoalMilestoneJobHandler(goalMilestoneNotifier, baseLogger.WithGroup("goal-milestone-job")), 0)
	jobWorker.Register(service.WebhookFanoutJobType,
		service.NewWebhookFanoutJobHandler(webhookSvc, baseLogger.WithGroup("webhook-fanout")), 0)
	jobWorker.Register(notifications.NotificationSendJobType,
		notifications.NewNotificationSendJobHandler(notificationDispatcher2), 0)

	outboxRepo := postgres.NewOutboxRepository(db)
	outboxMetrics := outbox.NewStdMetrics()
	// Every relay instance runs: ClaimDue takes row locks with SKIP LOCKED,
	// so instances divide the backlog rather than duplicating it, and a
	// leader election here would only turn a horizontal scale-out into a
	// single point of failure for every side effect in the system.
	outboxRelay := outbox.NewRelay(
		outboxRepo,
		jobQueueClient,
		jobQueueRepo,
		outbox.Routes{
			service.OutboxEventGoalMilestone:          service.GoalMilestoneJobType,
			service.OutboxEventWebhookFanout:          service.WebhookFanoutJobType,
			notifications.OutboxEventNotificationSend: notifications.NotificationSendJobType,
		},
		outbox.RelayConfig{
			Enabled:       cfg.Outbox().Enabled(),
			PollInterval:  cfg.Outbox().PollInterval(),
			BatchSize:     cfg.Outbox().BatchSize(),
			Lease:         cfg.Outbox().Lease(),
			Backoff:       cfg.Outbox().Backoff(),
			StatsInterval: cfg.Outbox().StatsInterval(),
		},
		baseLogger.WithGroup("outbox-relay"),
		outboxMetrics,
	)
	outboxCtx, cancelOutbox := context.WithCancel(shutdownCtx)
	defer cancelOutbox()
	workers.Add(1)
	go func() {
		defer workers.Done()
		_ = outboxRelay.Run(outboxCtx)
	}()

	// Retention: without it the outbox only ever grows, on the write path of
	// every domain transaction that inserts into it. Leader-gated because
	// pruning from every instance is correct but wasteful.
	outboxRetentionJob := outbox.NewRetentionJob(outboxRepo, outbox.RetentionConfig{
		DispatchedRetention: cfg.Outbox().DispatchedRetention(),
		DeadRetention:       cfg.Outbox().DeadRetention(),
	}, baseLogger.WithGroup("outbox-retention"), outboxMetrics)
	outboxRetentionJob.SetLeaderChecker(schedulerLeadership)
	outboxRetentionCtx, cancelOutboxRetention := context.WithCancel(shutdownCtx)
	defer cancelOutboxRetention()
	workers.Add(1)
	go func() {
		defer workers.Done()
		outboxRetentionJob.Run(outboxRetentionCtx, cfg.Outbox().RetentionInterval())
	}()

	harvestEngine := harvest.New(
		harvest.Config{
			Enabled:  cfg.Harvest().Enabled(),
			Interval: cfg.Harvest().Interval(),
			Margin:   harvestMargin,
			Window:   cfg.Harvest().Window(),
		},
		harvest.NewRepoSource(vaultRepository),
		harvest.NewStaticGasOracle(harvestGasFee),
		jobQueueClient,
		baseLogger.WithGroup("harvest-engine"),
	)
	harvestHandler := handler.NewHarvestHandler(harvestEngine)
	harvestHandler.Register(mux)
	harvestCtx, cancelHarvest := context.WithCancel(shutdownCtx)
	defer cancelHarvest()
	workers.Add(1)
	go func() {
		defer workers.Done()
		harvestEngine.Run(harvestCtx)
	}()

	jobQueueCtx, cancelJobQueue := context.WithCancel(shutdownCtx)
	defer cancelJobQueue()
	workers.Add(1)
	go func() {
		defer workers.Done()
		if err := jobWorker.Run(jobQueueCtx); err != nil && !errors.Is(err, context.Canceled) {
			baseLogger.Error("job queue worker stopped", "error", err.Error())
		}
	}()

	// User vault rebalance (suggestions + execution)
	vaultRebalanceSvc := service.NewVaultRebalanceService(vaultRepository, adminService)
	vaultHandler.SetRebalanceService(vaultRebalanceSvc)

	// Rebalance rate limiter (3 per hour per user)
	rebalanceRateLimiter := middleware.WalletRateLimiter(
		cfg.RateLimit().RebalanceLimit(),
		cfg.RateLimit().RebalanceWindow(),
		walletKeyFromContext,
	)
	vaultHandler.SetRebalanceRateLimiter(rebalanceRateLimiter)

	// Ledger balance verification job: recomputes balances from raw entries and asserts equality
	ledgerVerificationJob := scheduler.NewLedgerBalanceVerificationJob(
		scheduler.VerificationConfig{Enabled: true, Interval: 10 * time.Minute},
		ledgerRepository,
		baseLogger.WithGroup("ledger-verification"),
	)
	ledgerVerificationJob.SetLeaderChecker(schedulerLeadership)
	verificationCtx, cancelVerification := context.WithCancel(shutdownCtx)
	defer cancelVerification()
	workers.Add(1)
	go func() {
		defer workers.Done()
		ledgerVerificationJob.Run(verificationCtx)
	}()

	// Ledger reconciliation job: compares ledger vault-pool vs on-chain and sum
	// user positions vs share price.
	chainReaderForLedger := &ledgerChainReaderAdapter{
		contractReader: stellarpkg.NewContractReader(
			cfg.Stellar().RPCURL(),
			cfg.Stellar().NetworkPassphrase(),
			"",
		),
	}
	ledgerReconciliationJob := scheduler.NewLedgerReconciliationJob(scheduler.LedgerReconciliationDeps{
		LedgerRepo:  ledgerRepository,
		VaultLister: &reconciliationVaultListerAdapter{vaultRepo: vaultRepository},
		ChainReader: chainReaderForLedger,
		Logger:      baseLogger.WithGroup("ledger-reconciliation"),
		Config:      ledgerDomainConfig(),
	})
	ledgerReconciliationJob.SetLeaderChecker(schedulerLeadership)
	reconciliationCtx, cancelReconciliation := context.WithCancel(shutdownCtx)
	defer cancelReconciliation()
	workers.Add(1)
	go func() {
		defer workers.Done()
		ledgerReconciliationJob.Run(reconciliationCtx)
	}()

	performanceSnapshotsHandler := handler.NewPerformanceSnapshotsHandler(performanceService)
	performanceSnapshotsHandler.Register(mux)

	mux.HandleFunc("GET /ws", wsHub.ServeWs)
	// POST /api/v1/ws/ticket — issues a single-use, 30-second ticket so the
	// WS upgrade never needs a long-lived JWT in the query string (#1519).
	mux.HandleFunc("POST /api/v1/ws/ticket", func(w http.ResponseWriter, r *http.Request) {
		user, ok := auth.GetUserFromContext(r.Context())
		if !ok {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		ticket, err := wsHub.IssueTicket(r.Context(), user.ID, user.SessionID)
		if err != nil {
			http.Error(w, "could not issue ticket", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"ticket":%q}`, ticket)
	})

	// APY snapshot scheduler and history endpoint (apySnapshotRepo is
	// constructed earlier, alongside the deterioration engine wiring above).
	apySvc := service.NewAPYService(apySnapshotRepo)
	apyHandler := handler.NewAPYHandler(apySvc)
	apyHandler.Register(mux)

	// Public incident status for the dapp's degraded-mode banner. Cached for
	// 10s and limited to 60 requests/minute per IP.
	platformStatus := service.NewPlatformStatusService(systemStateRepository, moneyPathSwitchService, func(ctx context.Context) (uint64, error) {
		res := stellarpkg.PingSorobanRPC(ctx, depHTTPClient, cfg.Stellar().RPCURL())
		if !res.OK {
			return 0, errors.New(res.Error)
		}
		return res.LatestLedger, nil
	})
	handler.NewStatusHandler(platformStatus, 10*time.Second, 60, time.Minute).Register(mux)
	apySchedulerCtx, cancelAPYScheduler := context.WithCancel(shutdownCtx)
	defer cancelAPYScheduler()
	workers.Add(1)
	go func() {
		defer workers.Done()
		apySvc.StartScheduler(apySchedulerCtx)
	}()

	// walletBindingCacheTTL bounds how long a stale wallet binding can still
	// be accepted after the account's wallet changes. Short enough that a
	// relink takes effect promptly, long enough to keep the check off the
	// database on the hot path.
	const walletBindingCacheTTL = 60 * time.Second

	// Defined in the middleware package so the authorization matrix test
	// exercises the same table the server serves, rather than a copy of it.
	authRules := middleware.ProductionAuthRules()
	authenticator := middleware.Authenticate(cfg.Auth().Secret(), cfg.Auth().ServiceAPIKey(), authRules, revocationCache)
	// walletBinding ties a session to the wallet it was issued for (#1102). It
	// rejects a token replayed against a different wallet's endpoints, and a
	// token whose wallet is no longer the one linked to the account, so
	// relinking a wallet invalidates sessions minted before the change.
	//
	// The resolver memoises the account's wallet briefly: the check runs on
	// every authenticated request, and the lookup behind it is a row read.
	// The TTL bounds how long a superseded binding can still be honoured.
	walletBinding := middleware.WalletBindingCheck(
		middleware.NewCachedWalletResolver(userRepository, walletBindingCacheTTL),
	)
	// Tell the rate-limit client-IP extractor how many trusted proxies sit in
	// front of the API so it derives the originating client IP from
	// X-Forwarded-For instead of collapsing all traffic onto the proxy address.
	middleware.ConfigureClientIP(cfg.RateLimit().TrustedProxyCount())

	// globalLimiter bounds every request per client IP, but skips liveness /
	// readiness / metrics endpoints so orchestrators can always reach them. It is
	// distributed across instances when Redis is configured.
	globalLimiter := middleware.GlobalRateLimiter(
		middleware.NewLimiter(redisClient, "global", cfg.RateLimit().GlobalLimit(), cfg.RateLimit().GlobalWindow()),
		[]string{"/health", "/healthz", "/readyz", "/metrics"},
	)
	// apiKeyLimiter bounds every request per bearer credential (nester#1343),
	// independent of globalLimiter's per-IP budget -- a single compromised or
	// misbehaving integration holding the shared service API key cannot
	// exhaust the IP-based budget for other clients on the same address, and
	// cannot evade its own limit by rotating source IPs. Requests with no
	// bearer token (anonymous, or JWT-authenticated -- those already get
	// per-user isolation elsewhere) pass through untouched.
	apiKeyLimiter := middleware.APIKeyRateLimiter(
		middleware.NewLimiter(redisClient, "apikey", cfg.RateLimit().APIKeyLimit(), cfg.RateLimit().APIKeyWindow()),
		[]string{"/health", "/healthz", "/readyz", "/metrics"},
	)
	// authRouteLimiter applies a strict per-IP limit to the unauthenticated auth
	// handshake to blunt credential-stuffing. Keyed by IP because no user exists
	// yet at challenge/verify time.
	authRouteLimiter := middleware.SensitiveRouteLimiter(
		middleware.NewLimiter(redisClient, "auth", cfg.RateLimit().AuthLimit(), cfg.RateLimit().AuthWindow()),
		[]middleware.RouteMatch{
			{Method: http.MethodPost, Path: "/api/v1/auth/challenge"},
			{Method: http.MethodPost, Path: "/api/v1/auth/verify"},
		},
		"authentication rate limit exceeded",
	)
	// authGuard hardens the same handshake beyond request rate (nester#1104):
	// a per-wallet limit (the limiter above keys only on IP, so a distributed
	// client could flood the challenge store for one wallet without tripping
	// it), and a progressive lockout on repeated FAILURES tracked per wallet
	// and per IP. Slowing down does not evade the lockout, because the backoff
	// escalates with the failure count rather than resetting with time.
	authLockoutCfg := middleware.AuthLockoutConfig{
		Threshold: cfg.RateLimit().AuthFailureThreshold(),
		Window:    cfg.RateLimit().AuthFailureWindow(),
		Base:      cfg.RateLimit().AuthLockoutBase(),
		Max:       cfg.RateLimit().AuthLockoutMax(),
	}
	authGuard := middleware.NewAuthGuard(
		middleware.NewLimiter(redisClient, "authwallet", cfg.RateLimit().AuthLimit(), cfg.RateLimit().AuthWindow()),
		middleware.NewAuthLockout(redisClient, "wallet", authLockoutCfg),
		middleware.NewAuthLockout(redisClient, "ip", authLockoutCfg),
		appMetrics,
		[]middleware.AuthGuardStage{
			{Stage: metrics.AuthStageChallenge, Route: middleware.RouteMatch{Method: http.MethodPost, Path: "/api/v1/auth/challenge"}},
			{Stage: metrics.AuthStageVerify, Route: middleware.RouteMatch{Method: http.MethodPost, Path: "/api/v1/auth/verify"}},
		},
	).Middleware()
	// idempotencyMiddleware (#835) makes the designated write endpoints safe
	// to retry: a client-supplied Idempotency-Key header is required on
	// them, and a repeated key returns the original stored response instead
	// of re-executing the handler. Explicit per-route rather than blanket,
	// per the issue's own guidance — starting with the two endpoints most
	// exposed to "client retried after a lost response" (a deposit/withdraw
	// posted as a transaction, and creating a savings goal). Requires auth
	// context, so it must sit after authenticator.
	idempotencyStore := postgres.NewIdempotencyRepository(db)
	idempotencyRoutes := []middleware.RouteMatch{
		{Method: http.MethodPost, Path: "/api/v1/transactions"},
		{Method: http.MethodPost, Path: "/api/v1/users/savings-goals"},
	}
	idempotencyRoutes = append(idempotencyRoutes, middleware.VaultMoneyPathIdempotencyRoutes()...)
	idempotencyMiddleware := middleware.IdempotencyMiddleware(idempotencyStore, idempotencyRoutes)
	idempotencyPurgeCtx, cancelIdempotencyPurge := context.WithCancel(shutdownCtx)
	defer cancelIdempotencyPurge()
	workers.Add(1)
	go func() {
		defer workers.Done()
		runIdempotencyPurge(idempotencyPurgeCtx, idempotencyStore, baseLogger.WithGroup("idempotency-purge"))
	}()

	// costQuota meters downstream *work* per authenticated user, where the
	// limiters above meter request *count* per IP. Both apply: a caller can
	// sit well inside 100 requests/minute while saturating DeFiLlama and
	// Soroban RPC, because an expensive call and a profile read are not the
	// same request.
	//
	// Placed after the authenticator so it keys by user (falling back to IP
	// for anything still anonymous), and after idempotencyMiddleware so a
	// replayed idempotent write — which returns a stored response and calls
	// nothing downstream — is not charged as though it did.
	costQuotaLimiter := middleware.NewQuotaLimiter(
		redisClient,
		"cost",
		cfg.RateLimit().QuotaLimit(),
		cfg.RateLimit().QuotaWindow(),
		baseLogger.WithGroup("ratelimit-quota"),
	)
	if cfg.RateLimit().QuotaBypassToken() != "" && cfg.Environment() == "production" {
		baseLogger.Warn("RATELIMIT_QUOTA_BYPASS_TOKEN is set in production; " +
			"any caller holding it can bypass cost quotas entirely")
	}
	// A quota below the priciest route makes that route permanently
	// unreachable: the bucket can never hold enough tokens to pay for one
	// call, and the Retry-After we hand back would be a lie. Refuse to start
	// rather than serve an API with a silently dead endpoint.
	if cfg.RateLimit().QuotaEnabled() && cfg.RateLimit().QuotaLimit() < middleware.MaxRouteCost() {
		return fmt.Errorf(
			"RATELIMIT_QUOTA_LIMIT is %d but the most expensive route costs %d; "+
				"every call to it would be rejected forever",
			cfg.RateLimit().QuotaLimit(), middleware.MaxRouteCost())
	}
	if !cfg.RateLimit().QuotaEnabled() {
		baseLogger.Warn("cost-weighted rate limit quotas are disabled; " +
			"expensive routes are bounded only by request-rate limits")
	}
	costQuota := middleware.CostQuota(costQuotaLimiter, middleware.QuotaConfig{
		Enabled:         cfg.RateLimit().QuotaEnabled(),
		BypassToken:     cfg.RateLimit().QuotaBypassToken(),
		ExcludePrefixes: []string{"/health", "/healthz", "/readyz", "/metrics"},
		Logger:          baseLogger.WithGroup("ratelimit-quota"),
	})

	writeLimiter := middleware.WriteMethodRateLimiter(cfg.RateLimit().WriteLimit(), cfg.RateLimit().WriteWindow())
	walletLimiter := middleware.WalletRateLimiter(
		cfg.RateLimit().WalletLimit(),
		cfg.RateLimit().WalletWindow(),
		walletKeyFromContext,
	)
	cors := middleware.CORS(cfg.AllowedOrigins())

	server := &http.Server{
		Addr: cfg.Server().Address(),
		// cors is outermost of the request-processing middleware (after only
		// SecurityHeaders/RecoverPanic) so that rate-limit 429 responses from
		// globalLimiter and authRouteLimiter still carry CORS headers and remain
		// readable to browser clients. OPTIONS preflights are short-circuited by
		// cors and never reach the limiters.
		// The metrics middleware sits directly inside RecoverPanic and
		// outside every other layer, so that latency and status include time
		// spent in CORS, rate limiting, and auth. A 429 from the limiter or a
		// 401 from the authenticator is a real outcome of a real request; a
		// metrics layer placed further in would report the service as
		// healthy while the edge rejected everything.
		//
		// It resolves the route label from mux, which performs the same match
		// ServeHTTP will. r.Pattern is not usable here: the mux populates it
		// only on the request it hands to the matched handler, so at this
		// depth it is still empty.
		Handler: middleware.SecurityHeaders(cfg.Environment())(
			middleware.RecoverPanic(baseLogger)(
				appMetrics.Middleware(mux)(
					cors(
						// Inside cors so its Access-Control-Expose-Headers
						// covers the freshness headers, and outside every
						// rejection layer so a rate-limited or unauthorised
						// response still tells the client how current the
						// indexed data is.
						middleware.IndexerFreshness(indexerFreshness)(
							globalLimiter(
								apiKeyLimiter(
									authRouteLimiter(
										// Inside the per-IP limiter so an already
										// rate-limited request never reaches the
										// lockout bookkeeping (nester#1104).
										authGuard(
											writeLimiter(
												authenticator(
													maintenanceGate.Middleware(authRules)(
														walletBinding(
															idempotencyMiddleware(
																costQuota(
																	walletLimiter(
																		middleware.LimitRequestBody(1 * 1024 * 1024)(
																			middleware.Logging(baseLogger)(
																				middleware.Tracing(
																					cfg.Tracing().ServiceName(),
																					cfg.Tracing().LatencyThreshold(),
																				)(mux),
																			),
																		),
																	),
																),
															),
														),
													),
												),
											),
										),
									),
								),
							),
						),
					),
				),
			),
		),
		ReadTimeout:       cfg.Server().ReadTimeout(),
		ReadHeaderTimeout: cfg.Server().ReadHeaderTimeout(),
		WriteTimeout:      cfg.Server().WriteTimeout(),
		IdleTimeout:       cfg.Server().IdleTimeout(),
		MaxHeaderBytes:    cfg.Server().MaxHeaderBytes(),
	}

	baseLogger.Info("starting server",
		"addr", cfg.Server().Address(),
		"environment", cfg.Environment(),
		"version", version,
		"horizon_url", cfg.Stellar().HorizonURL(),
		"rpc_url", cfg.Stellar().RPCURL(),
		"network", stellarNetworkLabel(cfg.Stellar().NetworkPassphrase()),
		"auto_migrate", cfg.Startup().EnableAutoMigrate(),
	)

	// Submission reconciler (nester#1085). It resolves pending chain writes
	// by asking the chain about a specific transaction hash — the only thing
	// in the system permitted to decide that a submission ended.
	//
	// Its chain lookup is a read-only invoker (nil signer), deliberately
	// independent of whether this deployment can sign: submissions left
	// pending by a previous deployment still need resolving, and reconciling
	// requires no key material.
	if reconcileLookup, err := stellarpkg.NewContractInvokerWithSigner(
		cfg.Stellar().RPCURL(),
		cfg.Stellar().HorizonURL(),
		cfg.Stellar().NetworkPassphrase(),
		nil,
	); err != nil {
		baseLogger.Error("failed to build submission reconciler chain lookup", "error", err)
	} else {
		reconcileLookup.SetHTTPClient(chainBreakers.client(appMetrics, 30*time.Second, metrics.UpstreamSorobanRPC))
		reconcileLookup.SetRPCOptions(sorobanRPCOptions)

		submissionReconciler := stellarpkg.NewSubmissionReconciler(
			submissionStore, reconcileLookup, baseLogger.WithGroup("submission-reconciler"),
		)
		// Same leader gate the rebalancer and protocol-health jobs use, so
		// one instance sweeps rather than every replica.
		submissionReconciler.SetLeaderChecker(schedulerLeadership)
		workers.Add(1)
		go func() {
			defer workers.Done()
			submissionReconciler.Run(shutdownCtx)
		}()
	}

	// Vault-balance reconciliation (nester#1082). The scheduled safety net for
	// the money path: reads the authoritative balance from each vault contract
	// and compares it against vaults.current_balance, recording — never
	// correcting — any divergence to the reconciliation audit tables, the log,
	// and the divergence metric the ReconciliationDivergence alert pages on.
	//
	// The comparison happens in RAW STROOPS, the unit the event indexer stores
	// (docs/event-indexer-replay.md; migration 103) — see
	// stellarpkg.ContractReader.TotalAssetsStroops for why rescaling either
	// side would hide bookkeeping errors.
	//
	// Like the submission reconciler above it needs no key material, runs on
	// the shared leader gate so one instance sweeps, and stops the moment
	// shutdown begins. RECONCILE_DRY_RUN rehearses a pass against production
	// data without writing or alerting anything.
	// Chain-vs-chain check (#1547): total_assets must equal the vault's USDC
	// balance plus deployed adapter positions. Needs the USDC issuer to
	// derive the SAC address; without it the check is skipped, not faked.
	var compositionComparators []reconciliation.Comparator
	if issuer := cfg.Stellar().USDCIssuer(); issuer != "" {
		usdcSAC, sacErr := stellarpkg.USDCContractAddress(issuer, cfg.Stellar().NetworkPassphrase())
		if sacErr != nil {
			return fmt.Errorf("vault asset composition: %w", sacErr)
		}
		compositionComparators = append(compositionComparators, reconciliation.VaultAssetCompositionComparator{
			Vaults:        vaultRepository,
			Chain:         stellarpkg.StroopsBalanceReader{Reader: contractReader},
			USDCReader:    stellarpkg.USDCBalanceReader{Reader: contractReader, USDCContractAddress: usdcSAC},
			AdapterReader: stellarpkg.AdapterPositionReader{Reader: contractReader},
			Classifier: reconciliation.Classifier{
				DustTolerance:     decimal.RequireFromString("0.5"),
				WarningThreshold:  decimal.NewFromInt(1),
				CriticalThreshold: decimal.NewFromInt(10_000_000),
			},
			Logger: baseLogger.WithGroup("composition-reconciler"),
		})
	} else {
		baseLogger.Warn("vault asset composition check disabled: USDC issuer not configured")
	}

	balanceReconciler := reconciliation.NewRunner(
		reconciliation.RunnerConfig{
			Enabled:  cfg.Reconciliation().Enabled(),
			Interval: cfg.Reconciliation().Interval(),
			DryRun:   cfg.Reconciliation().DryRun(),
		},
		reconciliation.NewPostgresRepository(db),
		append([]reconciliation.Comparator{
			reconciliation.BalanceComparator{
				Vaults: vaultRepository,
				Chain:  stellarpkg.StroopsBalanceReader{Reader: contractReader},
				// Severity thresholds are stroop-denominated because the
				// comparison is: warn on any nonzero disagreement (with exact
				// integer bookkeeping there is no acceptable dust), escalate
				// to critical at 1 USDC (1e7 stroops). The dust tolerance is
				// sub-integer so no whole-stroop difference can be waved off.
				Classifier: reconciliation.Classifier{
					DustTolerance:     decimal.RequireFromString("0.5"),
					WarningThreshold:  decimal.NewFromInt(1),
					CriticalThreshold: decimal.NewFromInt(10_000_000),
				},
				Logger: baseLogger.WithGroup("balance-reconciler"),
			},
		}, compositionComparators...),
		reconciliation.NewLogAlerter(baseLogger.WithGroup("balance-reconciler")),
		baseLogger.WithGroup("balance-reconciler"),
	)
	balanceReconciler.SetLeaderChecker(schedulerLeadership)
	balanceReconciler.SetMetrics(appMetrics)
	// Liveness is a scrape-time series (freshness-collector pattern): a dead
	// reconciler's age keeps climbing on the clock, and a non-leader replica
	// emits nothing rather than a misleading idle age.
	if err := appMetrics.RegisterBalanceReconcileAge(balanceReconciler.AgeSample); err != nil {
		baseLogger.Error("failed to register balance reconcile age collector", "error", err)
	}
	workers.Add(1)
	go func() {
		defer workers.Done()
		balanceReconciler.Run(shutdownCtx)
	}()

	// Stellar operational account reserve monitoring (nester#1392): poll the
	// operator's native XLM balance from Horizon on a fixed interval and
	// expose it as a scrape-time series (freshness-collector pattern) so
	// monitoring/alerts/stellar_reserve.yml can page before the account runs
	// dry of the reserve it needs for trustlines/sponsorships.
	if operatorAddress := cfg.Stellar().OperatorAddress(); operatorAddress != "" {
		safeReserveXLM := 5.0
		if v := os.Getenv("STELLAR_OPERATIONAL_ACCOUNT_SAFE_RESERVE_XLM"); v != "" {
			if parsed, err := strconv.ParseFloat(v, 64); err == nil && parsed > 0 {
				safeReserveXLM = parsed
			}
		}
		reserveMonitor := stellarpkg.NewAccountReserveSampler(
			&http.Client{Timeout: 10 * time.Second},
			cfg.Stellar().HorizonURL(),
			operatorAddress,
			safeReserveXLM,
			baseLogger.WithGroup("stellar-reserve-monitor"),
		)
		if err := appMetrics.RegisterStellarAccountReserve("operator", reserveMonitor.Sample); err != nil {
			baseLogger.Error("failed to register stellar account reserve collector", "error", err)
		}
		go reserveMonitor.Run(shutdownCtx, time.Minute)
	} else {
		baseLogger.Warn("STELLAR_OPERATOR_ADDRESS unset: stellar account reserve monitoring disabled")
	}

	// Balance-freshness SLI (nester#1056, nester#1088): the indexer samples
	// its own position against the network tip on every tick and publishes it
	// to the freshness tracker, which the metrics collector and the API
	// freshness headers both read.
	stellarpkg.StartEventIndexer(shutdownCtx, baseLogger, db, systemStateRepository, stellarpkg.IndexerOptions{
		RPCURL:          cfg.Stellar().RPCURL(),
		HTTPClient:      chainBreakers.client(appMetrics, stellarpkg.IndexerRequestTimeout, metrics.UpstreamSorobanRPC),
		RPCOptions:      sorobanRPCOptions,
		Recorder:        indexerFreshness,
		DepositObserver: savingsGamificationSvc,
	}, &workers)

	// The metrics endpoint runs on its own listener so it is never reachable
	// through the public port. It is not registered on mux at any point, so
	// a request for /metrics on the public interface 404s like any unknown
	// path — there is no rule to misorder and no auth bypass to get wrong.
	var metricsServer *metrics.Server
	if cfg.Metrics().Enabled() {
		metricsServer = metrics.NewServer(
			cfg.Metrics().Addr(),
			appMetrics.Handler(),
			baseLogger.WithGroup("metrics"),
		)
		go metricsServer.Start()
	}

	serverErr := make(chan error, 1)
	go func() {
		err := server.ListenAndServe()
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			serverErr <- err
			return
		}
		serverErr <- nil
	}()

	select {
	case err := <-serverErr:
		return err
	case <-shutdownCtx.Done():
		baseLogger.Info("shutdown signal received, draining")
	}

	stop()

	ready.Store(false)

	ctx, cancel := context.WithTimeout(context.Background(), cfg.Server().GracefulShutdown())
	defer cancel()

	if err := server.Shutdown(ctx); err != nil {
		baseLogger.Error("graceful shutdown timed out", "error", err.Error())
		return err
	}

	// Stopped after the public server so that a scrape during the drain
	// still reports the in-flight requests being drained. A failure to shut
	// it down cleanly is logged, not returned: the process is exiting and
	// losing the metrics listener is not worth a non-zero exit code.
	if metricsServer != nil {
		if err := metricsServer.Shutdown(ctx); err != nil {
			baseLogger.Error("metrics listener shutdown failed", "error", err.Error())
		}
	}

	if err := <-serverErr; err != nil {
		return err
	}

	// Every background worker above shares shutdownCtx (or a context derived
	// from it), so stop() at the top of this function already told all of
	// them to return. This just waits for that to actually finish, instead
	// of exiting the process while one is still mid-cycle (issue #786): the
	// scenario that risks a partial write, or, for the event indexer
	// specifically, a cursor that advanced past an event whose mutation did
	// not land.
	//
	// Bounded by the same graceful-shutdown deadline as the HTTP drain
	// above rather than waiting a second time: a worker that ignores
	// cancellation is a bug to fix, not something worth doubling the
	// shutdown budget for.
	workersDone := make(chan struct{})
	go func() {
		workers.Wait()
		close(workersDone)
	}()
	select {
	case <-workersDone:
		baseLogger.Info("background workers drained")
	case <-ctx.Done():
		baseLogger.Warn("background workers did not finish draining before the shutdown deadline; exiting anyway")
	}

	baseLogger.Info("server stopped",
		"uptime", time.Since(startedAt).String(),
	)
	return nil
}

// transactionStatusEvent maps a reconciled transaction to the WebSocket event
// the dApp listens for on the "vaults:global" channel. Confirmed deposits and
// withdrawals get their dedicated event type; everything else (failures, other
// types) uses the generic status_changed event.
func transactionStatusEvent(tx transaction.Transaction) ws.Event {
	eventType := ws.EventStatusChanged
	if tx.Status == transaction.StatusCompleted {
		switch tx.Type {
		case transaction.TypeDeposit:
			eventType = ws.EventDepositConfirmed
		case transaction.TypeWithdrawal:
			eventType = ws.EventWithdrawalConfirmed
		}
	}
	return ws.Event{
		Channel: "vaults:global",
		Type:    eventType,
		Data:    tx,
	}
}

// idempotencyPurgeInterval bounds how often expired idempotency keys are
// swept, so the table stays bounded without a purge running on every
// request (#835's TTL requirement).
const idempotencyPurgeInterval = 15 * time.Minute

// runIdempotencyPurge periodically deletes idempotency_keys rows past
// their expires_at. Runs until ctx is cancelled (server shutdown).
func runIdempotencyPurge(ctx context.Context, store *postgres.IdempotencyRepository, logger *slog.Logger) {
	ticker := time.NewTicker(idempotencyPurgeInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			n, err := store.PurgeExpired(ctx)
			if err != nil {
				logger.Error("idempotency key purge failed", "error", err)
				continue
			}
			if n > 0 {
				logger.Info("purged expired idempotency keys", "count", n)
			}
		}
	}
}

func walletKeyFromContext(r *http.Request) string {
	u, ok := auth.GetUserFromContext(r.Context())
	if !ok {
		return ""
	}
	return u.WalletAddress
}

// httpClientSetter is implemented by the outbound clients that accept an
// instrumented transport at startup.
type httpClientSetter interface {
	SetHTTPClient(*http.Client)
}

// chainBreakerSet holds the circuit breakers guarding Soroban RPC and Horizon,
// plus the router that dispatches an outbound request to the right one
// (nester#1087).
//
// A nil set means the breakers are disabled, and every method on it degrades
// to "no guard" so no call site needs to branch.
type chainBreakerSet struct {
	router       *breaker.Router
	budgetRouter *rpcbudget.Router
}

// newChainBreakers builds one breaker per chain upstream, wires them to the
// metrics collector, and returns the router the HTTP clients are built on.
//
// Two breakers, not one: Soroban RPC and Horizon fail independently, and a
// Horizon outage shedding Soroban traffic would take deposits offline for a
// dependency they do not need. They share a *policy* by default because both
// degrade the same way, but never state — and either one's thresholds can be
// overridden independently via CIRCUIT_BREAKER_SOROBAN_RPC_*/
// CIRCUIT_BREAKER_HORIZON_* (nester#1314) when an upstream's actual SLA
// warrants different numbers.
func newChainBreakers(cfg *config.Config, m *metrics.Metrics, logger *slog.Logger) (*chainBreakerSet, error) {
	var router *breaker.Router
	if !cfg.CircuitBreaker().Enabled() {
		logger.Warn("chain circuit breakers are disabled; a degraded Soroban RPC or Horizon will not be shed")
	} else {
		sorobanPolicy := cfg.CircuitBreaker().SorobanRPCPolicy()
		horizonPolicy := cfg.CircuitBreaker().HorizonPolicy()
		onTransition := chainBreakerLogger(logger.WithGroup("circuit-breaker"))

		sorobanBreaker := breaker.New(string(metrics.UpstreamSorobanRPC), sorobanPolicy, onTransition)
		horizonBreaker := breaker.New(string(metrics.UpstreamHorizon), horizonPolicy, onTransition)

		router = breaker.NewRouter()
		if err := router.Register(cfg.Stellar().RPCURL(), sorobanBreaker); err != nil {
			return nil, err
		}
		if err := router.Register(cfg.Stellar().HorizonURL(), horizonBreaker); err != nil {
			return nil, err
		}

		registeredBreakers := map[metrics.Upstream]metrics.BreakerReader{
			metrics.UpstreamSorobanRPC: sorobanBreaker,
			metrics.UpstreamHorizon:    horizonBreaker,
		}
		if secondaryURL := cfg.Stellar().SecondaryRPCURL(); secondaryURL != "" {
			sorobanSecondaryBreaker := breaker.New(string(metrics.UpstreamSorobanRPCSecondary), sorobanPolicy, onTransition)
			if err := router.Register(secondaryURL, sorobanSecondaryBreaker); err != nil {
				return nil, err
			}
			registeredBreakers[metrics.UpstreamSorobanRPCSecondary] = sorobanSecondaryBreaker
		}

		if err := m.RegisterBreakers(registeredBreakers); err != nil {
			// Non-fatal, for the same reason as the freshness collector: losing
			// the metric must not stop the API serving, and the breakers still
			// protect the upstreams and still appear in /health/detailed.
			logger.Error("failed to register circuit breaker collector", "error", err)
		}

		logger.Info("chain circuit breakers enabled",
			"soroban_rpc_failure_ratio", sorobanPolicy.FailureRatio,
			"soroban_rpc_min_requests", sorobanPolicy.MinRequests,
			"soroban_rpc_window", sorobanPolicy.Window.String(),
			"soroban_rpc_open_duration", sorobanPolicy.OpenDuration.String(),
			"horizon_failure_ratio", horizonPolicy.FailureRatio,
			"horizon_min_requests", horizonPolicy.MinRequests,
			"horizon_window", horizonPolicy.Window.String(),
			"horizon_open_duration", horizonPolicy.OpenDuration.String(),
		)
	}

	var budgetRouter *rpcbudget.Router
	if cfg.RPCBudget().Enabled() {
		sorobanBudget := rpcbudget.New(string(metrics.UpstreamSorobanRPC), cfg.RPCBudget().SorobanRPCPolicy())
		horizonBudget := rpcbudget.New(string(metrics.UpstreamHorizon), cfg.RPCBudget().HorizonPolicy())

		budgetRouter = rpcbudget.NewRouter()
		if err := budgetRouter.Register(cfg.Stellar().RPCURL(), sorobanBudget); err != nil {
			return nil, err
		}
		if err := budgetRouter.Register(cfg.Stellar().HorizonURL(), horizonBudget); err != nil {
			return nil, err
		}

		registeredBudgets := map[metrics.Upstream]metrics.RPCBudgetReader{
			metrics.UpstreamSorobanRPC: sorobanBudget,
			metrics.UpstreamHorizon:    horizonBudget,
		}
		// The secondary is a different provider with its own rate limit, so it
		// gets its own bucket rather than sharing the primary's.
		if secondaryURL := cfg.Stellar().SecondaryRPCURL(); secondaryURL != "" {
			secondaryBudget := rpcbudget.New(string(metrics.UpstreamSorobanRPCSecondary), cfg.RPCBudget().SorobanRPCPolicy())
			if err := budgetRouter.Register(secondaryURL, secondaryBudget); err != nil {
				return nil, err
			}
			registeredBudgets[metrics.UpstreamSorobanRPCSecondary] = secondaryBudget
		}

		if err := m.RegisterRPCBudgets(registeredBudgets); err != nil {
			logger.Error("failed to register rpc budget collector", "error", err)
		}

		logger.Info("outbound rpc budget limiters enabled",
			"soroban_rpc_rps", cfg.RPCBudget().SorobanRPCPolicy().RefillRate,
			"soroban_rpc_burst", cfg.RPCBudget().SorobanRPCPolicy().Burst,
			"horizon_rps", cfg.RPCBudget().HorizonPolicy().RefillRate,
			"horizon_burst", cfg.RPCBudget().HorizonPolicy().Burst,
		)
	}

	if router == nil && budgetRouter == nil {
		return nil, nil
	}
	return &chainBreakerSet{router: router, budgetRouter: budgetRouter}, nil
}

// chainBreakerLogger logs state transitions only.
//
// Rejections are deliberately not logged: an open breaker can reject thousands
// of calls a second, and logging each one turns an upstream outage into a
// logging outage. The rejection counter metric carries that volume instead.
func chainBreakerLogger(logger *slog.Logger) breaker.TransitionFunc {
	return func(name string, from, to breaker.State, snapshot breaker.Snapshot) {
		attrs := []any{
			"upstream", name,
			"from", from.String(),
			"to", to.String(),
			"failure_ratio", snapshot.FailureRatio,
			"observed_requests", snapshot.Total,
		}

		// Opening is the operator-visible event: chain calls are now being
		// shed. Recovery and probing are informational.
		if to == breaker.StateOpen {
			logger.Warn("circuit breaker opened; shedding calls to upstream", attrs...)
			return
		}
		logger.Info("circuit breaker state changed", attrs...)
	}
}

// readers exposes the breakers for the health response, keyed by upstream.
func (s *chainBreakerSet) readers() map[metrics.Upstream]*breaker.Breaker {
	if s == nil || s.router == nil {
		return nil
	}
	out := make(map[metrics.Upstream]*breaker.Breaker, len(s.router.Breakers()))
	for _, b := range s.router.Breakers() {
		out[metrics.Upstream(b.Name())] = b
	}
	return out
}

// client returns an HTTP client for one chain upstream: metrics innermost,
// circuit breaker middle, rpcbudget outermost.
//
// The order matters. A budget-shed or breaker-rejected call never reaches the
// metrics transport, so it is not counted as an outbound request, and a
// budget-shed call never trips the circuit breaker.
func (s *chainBreakerSet) client(m *metrics.Metrics, timeout time.Duration, upstream metrics.Upstream) *http.Client {
	client := m.InstrumentClient(&http.Client{Timeout: timeout}, upstream)
	if s == nil {
		return client
	}
	if s.router != nil {
		client.Transport = s.router.Transport(client.Transport)
	}
	if s.budgetRouter != nil {
		client.Transport = s.budgetRouter.Transport(client.Transport)
	}
	return client
}

// instrumentRateProvider installs a metrics-instrumented, circuit-broken HTTP
// client on an exchange-rate provider.
//
// The upstream label is derived from the provider's own Name(), which returns
// a fixed string per implementation, so the label set stays bounded by the
// number of provider types rather than by anything at runtime. An unknown
// provider is still instrumented, under "other", so a new one is never
// silently invisible.
func instrumentRateProvider(m *metrics.Metrics, breakers *chainBreakerSet, provider oracle.Provider) {
	setter, ok := provider.(httpClientSetter)
	if !ok {
		return
	}

	upstream := metrics.UpstreamOther
	switch provider.Name() {
	case "horizon":
		upstream = metrics.UpstreamHorizon
	case "defillama":
		upstream = metrics.UpstreamDeFiLlama
	case "coingecko":
		upstream = metrics.UpstreamCoinGecko
	}

	// Every provider gets the same client factory. Only the chain upstreams
	// have a breaker registered, so the router passes CoinGecko and DeFiLlama
	// straight through — this issue scopes the breaker to Soroban and Horizon.
	setter.SetHTTPClient(breakers.client(m, 10*time.Second, upstream))
}

func livenessHandler(ready *atomic.Bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		if !ready.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte("draining"))
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	}
}

// healthProbe reports whether one dependency is reachable, returning nil when
// it is.
//
// The health handlers take probes rather than concrete clients so the endpoint
// contract can be exercised deterministically: a stub standing in for a
// stopped PostgreSQL or Redis is enough, and no test has to actually stop one.
type healthProbe func(ctx context.Context) error

// poolStats is the subset of pgxpool.Stat that /health/detailed reports. Taken
// as a snapshot function for the same reason as healthProbe: the handler never
// needs a live pool, only the numbers.
type poolStats struct {
	MaxConns      int32
	AcquiredConns int32
	IdleConns     int32
	TotalConns    int32
}

// healthDeps is everything the four health endpoints need.
type healthDeps struct {
	ready  *atomic.Bool
	pingDB healthProbe
	// pingRedis is nil when REDIS_ADDR is unset and the in-memory fallbacks
	// are in use (see the redisClient construction in run): readiness then has
	// no Redis to be blocked on.
	pingRedis healthProbe
	// poolStats may be nil, in which case /health/detailed reports zeroed pool
	// counters rather than panicking.
	poolStats    func() poolStats
	probeTimeout time.Duration

	httpClient      *http.Client
	horizonURL      string
	rpcURL          string
	secondaryRPCURL string
	startedAt       time.Time
	environment     string
	buildVersion    string
	buildCommit     string

	// breakers is keyed by upstream; nil entries mean that dependency is not
	// guarded. The probes below deliberately do NOT go through these clients:
	// a health check is a diagnostic, and an open breaker must not be able to
	// report the upstream as unreachable when it has in fact recovered. The
	// probe result and the breaker state are two independent facts, and seeing
	// "reachable, but breaker still open" is exactly what tells an operator
	// recovery is one probe away.
	breakers map[metrics.Upstream]*breaker.Breaker

	// freshnessReader backs the readiness staleness gate (nester#1107). It is
	// the same freshness.Tracker the indexer publishes to and the API
	// freshness headers read, so /readyz can never disagree with what a
	// response's own X-Indexer-Stale header says. nil means no reader was
	// wired (a build that never started the indexer, or a test that does not
	// care about this axis), and indexerStale treats that as "not stale"
	// rather than pulling every such instance out of rotation.
	freshnessReader freshness.Reader

	// pingRPC probes Soroban RPC for readiness (nester#1107). Unlike
	// pingRedis, this is never nil in production — the API cannot serve a
	// single deposit or withdrawal route without RPC — so, unlike Redis, its
	// absence is not treated as "not configured" and skipped; readinessHandler
	// requires it to be set.
	pingRPC healthProbe
}

// indexerStale reports whether the indexed view is beyond its staleness
// budget. A nil reader — no freshness tracker wired — is reported as not
// stale rather than unknown: readiness has no positive evidence of staleness
// to act on, and failing every such instance closed would turn a missing
// collector into an outage instead of the diagnostic gap it actually is.
func indexerStale(reader freshness.Reader) bool {
	if reader == nil {
		return false
	}
	return reader.Snapshot().Stale
}

// registerHealthRoutes wires the liveness, readiness, and diagnostic health
// endpoints onto mux.
//
// /healthz is the canonical liveness path (#1042). It is the sibling of
// /readyz, and the path the internal metrics listener already serves on its
// own port (metrics.NewServer), so the whole fleet answers liveness at one
// name. /health is a permanent alias — it is what the compose healthcheck, the
// staging smoke tests, and the deployed probes were pointed at, and both paths
// are the same handler, so they cannot drift apart.
//
// Routing lives in one function, called by run and by the contract test, so a
// route that moves in production cannot leave the test asserting the old one.
func registerHealthRoutes(mux *http.ServeMux, deps healthDeps) {
	mux.HandleFunc("GET /healthz", livenessHandler(deps.ready))
	mux.HandleFunc("GET /health", livenessHandler(deps.ready))
	mux.HandleFunc("GET /readyz", readinessHandler(deps))
	mux.HandleFunc("GET /health/detailed", detailedHealthHandler(deps))
}

// readinessHandler reports whether this instance should be sent traffic.
//
// It fails closed on every dependency the instance cannot serve correct
// responses without: PostgreSQL; Redis, when configured, which backs the
// token-revocation cache and the distributed rate limiters, so an instance
// that has lost it would honour revoked sessions and under-count limits;
// Soroban RPC, without which no deposit, withdrawal, or vault route can
// complete (nester#1107); and the indexed view's own staleness budget, since
// an instance serving balances it knows are stale should not be the one
// taking traffic either. A pool that is saturated rather than down surfaces
// identically to a hard failure: the ping blocks waiting for a free
// connection and probeTimeout turns that into one.
//
// Horizon is deliberately not part of this list — see detailedHealthHandler's
// "degraded" branch, which is where Horizon and (redundantly) Soroban RPC
// outages are reported without evicting the instance from rotation for a
// dependency degradation this handler treats as fatal to the whole instance.
// The two checks answer different questions: detailedHealthHandler asks
// "what, if anything, is wrong", readinessHandler asks "should this instance
// receive traffic at all".
func readinessHandler(deps healthDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		if !deps.ready.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte("draining"))
			return
		}
		dbCtx, dbCancel := context.WithTimeout(r.Context(), deps.probeTimeout)
		dbErr := deps.pingDB(dbCtx)
		dbCancel()
		if dbErr != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte("database unavailable"))
			return
		}
		// Each probe gets its own budget. Sharing one deadline would let a
		// slow-but-healthy database consume it and report Redis as down.
		if deps.pingRedis != nil {
			redisCtx, redisCancel := context.WithTimeout(r.Context(), deps.probeTimeout)
			redisErr := deps.pingRedis(redisCtx)
			redisCancel()
			if redisErr != nil {
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte("redis unavailable"))
				return
			}
		}
		if deps.pingRPC != nil {
			rpcCtx, rpcCancel := context.WithTimeout(r.Context(), deps.probeTimeout)
			rpcErr := deps.pingRPC(rpcCtx)
			rpcCancel()
			if rpcErr != nil {
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte("soroban rpc unavailable"))
				return
			}
		}
		if indexerStale(deps.freshnessReader) {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte("indexer stale"))
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	}
}

// pgxPoolStats adapts the live pgxpool statistics to the snapshot
// /health/detailed reports.
func pgxPoolStats(db *repository.PostgresDB) func() poolStats {
	return func() poolStats {
		stat := db.Pool.Stat()
		return poolStats{
			MaxConns:      stat.MaxConns(),
			AcquiredConns: stat.AcquiredConns(),
			IdleConns:     stat.IdleConns(),
			TotalConns:    stat.TotalConns(),
		}
	}
}

type dependencyStatus struct {
	OK            bool   `json:"ok"`
	Endpoint      string `json:"endpoint,omitempty"`
	LatencyMillis int64  `json:"latency_ms,omitempty"`
	Error         string `json:"error,omitempty"`
	LatestLedger  uint64 `json:"latest_ledger,omitempty"`

	// CircuitBreaker reports whether calls to this dependency are currently
	// being shed (nester#1087): "closed", "half_open", or "open". Omitted when
	// the breakers are disabled, so the field's absence means "not guarded"
	// rather than "guarded and healthy".
	CircuitBreaker *breakerStatus `json:"circuit_breaker,omitempty"`
}

// breakerStatus is one breaker's state as it appears in the health response.
//
// It reports the ratio and sample size alongside the state because "open" on
// its own does not tell an operator whether the upstream is badly broken or
// marginally over the threshold, and that is the first thing they need.
type breakerStatus struct {
	State        string  `json:"state"`
	FailureRatio float64 `json:"failure_ratio"`
	Observed     int     `json:"observed_requests"`
	Rejected     uint64  `json:"rejected_total"`
	RetrySeconds float64 `json:"retry_in_seconds,omitempty"`
}

// breakerDegraded reports whether a breaker is shedding or about to probe.
// Half-open counts: calls are still being rejected while the single probe runs.
func breakerDegraded(s *breakerStatus) bool {
	return s != nil && s.State != breaker.StateClosed.String()
}

func newBreakerStatus(b *breaker.Breaker) *breakerStatus {
	if b == nil {
		return nil
	}

	snapshot := b.Snapshot()
	return &breakerStatus{
		State:        snapshot.State.String(),
		FailureRatio: snapshot.FailureRatio,
		Observed:     snapshot.Total,
		Rejected:     snapshot.Rejected,
		RetrySeconds: snapshot.RetryIn.Seconds(),
	}
}

type dbStatus struct {
	OK            bool   `json:"ok"`
	LatencyMillis int64  `json:"latency_ms,omitempty"`
	Error         string `json:"error,omitempty"`
	MaxConns      int32  `json:"max_conns"`
	AcquiredConns int32  `json:"acquired_conns"`
	IdleConns     int32  `json:"idle_conns"`
	TotalConns    int32  `json:"total_conns"`
}

// redisStatus is reported separately from dependencyStatus because Redis is
// optional: an instance with REDIS_ADDR unset runs on in-memory fallbacks and
// is healthy, which "ok" alone cannot distinguish from a Redis that answered.
type redisStatus struct {
	OK            bool   `json:"ok"`
	Configured    bool   `json:"configured"`
	LatencyMillis int64  `json:"latency_ms,omitempty"`
	Error         string `json:"error,omitempty"`
}

type detailedHealthResponse struct {
	Status              string            `json:"status"`
	Environment         string            `json:"environment"`
	Version             string            `json:"version"`
	Commit              string            `json:"commit"`
	UptimeSecs          int64             `json:"uptime_seconds"`
	Database            dbStatus          `json:"database"`
	Redis               redisStatus       `json:"redis"`
	Horizon             dependencyStatus  `json:"horizon"`
	SorobanRPC          dependencyStatus  `json:"soroban_rpc"`
	SorobanRPCSecondary *dependencyStatus `json:"soroban_rpc_secondary,omitempty"`
	GeneratedAt         time.Time         `json:"generated_at"`
}

// safeDependencyError reduces a dependency failure to a coarse reason that
// reveals nothing about how this service reaches that dependency.
//
// /health/detailed is unauthenticated (see middleware.ProductionAuthRules), and
// driver errors are not fit to publish: a pgx dial failure carries the DSN's
// user, host, and database name; a go-redis failure carries the resolved
// address; an upstream HTTP probe echoes back up to 512 bytes of the remote
// body. The operator reads the real error in the logs — the public payload
// says only whether the dependency answered, and whether it ran out of time.
func safeDependencyError(err error) string {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, context.Canceled):
		return "timeout"
	default:
		return "unavailable"
	}
}

// safeProbeError is safeDependencyError for the Stellar probes, which report
// failure as a pre-formatted string rather than an error. That string can
// contain the upstream's own response body, so none of it is echoed.
func safeProbeError(res stellarpkg.HealthResult) string {
	if res.OK {
		return ""
	}
	return "unavailable"
}

func detailedHealthHandler(deps healthDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		resp := detailedHealthResponse{
			Status:      "ok",
			Environment: deps.environment,
			Version:     deps.buildVersion,
			Commit:      deps.buildCommit,
			UptimeSecs:  int64(time.Since(deps.startedAt).Seconds()),
			GeneratedAt: time.Now().UTC(),
		}

		// A nil pingDB means "no database wired into this handler" rather than
		// "the database is healthy": report it as unavailable instead of
		// dereferencing nil, so a misconfigured build fails the probe loudly
		// rather than serving a 200 that claims a database it never checked.
		dbStart := time.Now()
		dbErr := errors.New("database probe unavailable")
		if deps.pingDB != nil {
			dbCtx, dbCancel := context.WithTimeout(r.Context(), deps.probeTimeout)
			dbErr = deps.pingDB(dbCtx)
			dbCancel()
		}
		var stat poolStats
		if deps.poolStats != nil {
			stat = deps.poolStats()
		}
		resp.Database = dbStatus{
			OK:            dbErr == nil,
			LatencyMillis: time.Since(dbStart).Milliseconds(),
			Error:         safeDependencyError(dbErr),
			MaxConns:      stat.MaxConns,
			AcquiredConns: stat.AcquiredConns,
			IdleConns:     stat.IdleConns,
			TotalConns:    stat.TotalConns,
		}

		// An unconfigured Redis is a supported single-instance mode, not a
		// fault: report it as healthy but unconfigured rather than probing nil.
		resp.Redis = redisStatus{OK: true, Configured: deps.pingRedis != nil}
		if deps.pingRedis != nil {
			redisCtx, redisCancel := context.WithTimeout(r.Context(), deps.probeTimeout)
			redisStart := time.Now()
			redisErr := deps.pingRedis(redisCtx)
			redisCancel()
			resp.Redis.OK = redisErr == nil
			resp.Redis.LatencyMillis = time.Since(redisStart).Milliseconds()
			resp.Redis.Error = safeDependencyError(redisErr)
		}

		hStart := time.Now()
		hRes := stellarpkg.PingHorizon(r.Context(), deps.httpClient, deps.horizonURL)
		resp.Horizon = dependencyStatus{
			OK:             hRes.OK,
			Endpoint:       hRes.Endpoint,
			Error:          safeProbeError(hRes),
			LatencyMillis:  time.Since(hStart).Milliseconds(),
			LatestLedger:   hRes.LatestLedger,
			CircuitBreaker: newBreakerStatus(deps.breakers[metrics.UpstreamHorizon]),
		}

		rStart := time.Now()
		rRes := stellarpkg.PingSorobanRPC(r.Context(), deps.httpClient, deps.rpcURL)
		resp.SorobanRPC = dependencyStatus{
			OK:             rRes.OK,
			Endpoint:       rRes.Endpoint,
			Error:          safeProbeError(rRes),
			LatencyMillis:  time.Since(rStart).Milliseconds(),
			LatestLedger:   rRes.LatestLedger,
			CircuitBreaker: newBreakerStatus(deps.breakers[metrics.UpstreamSorobanRPC]),
		}

		secondaryDegraded := false
		if deps.secondaryRPCURL != "" {
			sStart := time.Now()
			sRes := stellarpkg.PingSorobanRPC(r.Context(), deps.httpClient, deps.secondaryRPCURL)
			secStatus := dependencyStatus{
				OK:             sRes.OK,
				Endpoint:       sRes.Endpoint,
				Error:          safeProbeError(sRes),
				LatencyMillis:  time.Since(sStart).Milliseconds(),
				LatestLedger:   sRes.LatestLedger,
				CircuitBreaker: newBreakerStatus(deps.breakers[metrics.UpstreamSorobanRPCSecondary]),
			}
			resp.SorobanRPCSecondary = &secStatus
			secondaryDegraded = !secStatus.OK || breakerDegraded(secStatus.CircuitBreaker)
		}

		// Redis only counts against this instance when it is configured; the
		// in-memory fallback path has nothing to lose.
		redisDown := resp.Redis.Configured && !resp.Redis.OK
		// An open breaker is "degraded" even when the probe alongside it
		// succeeded, because callers are still being shed until the next probe
		// closes it. It does not affect the HTTP status: chain dependencies
		// have never gated readiness here, and making an open breaker return
		// 503 would evict the pod from its load balancer over an upstream
		// outage — turning the partial failure into the total one this feature
		// exists to prevent. Only the database, Redis, and draining do that.
		degraded := !resp.Database.OK || redisDown || !resp.Horizon.OK || !resp.SorobanRPC.OK ||
			secondaryDegraded ||
			breakerDegraded(resp.Horizon.CircuitBreaker) ||
			breakerDegraded(resp.SorobanRPC.CircuitBreaker)
		draining := !deps.ready.Load()
		switch {
		case draining:
			resp.Status = "draining"
		case degraded:
			resp.Status = "degraded"
		}

		// The 503 set matches /readyz: Postgres and (when configured) Redis are
		// the dependencies this instance cannot serve correct responses without.
		// Horizon and Soroban RPC degrade individual routes, so they report
		// "degraded" at 200 rather than pulling the instance out of rotation.
		status := http.StatusOK
		if draining || !resp.Database.OK || redisDown {
			status = http.StatusServiceUnavailable
		}

		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(resp)
	}
}

func pingStellarDependencies(logger *slog.Logger, cfg *config.Config) error {
	timeout := cfg.Startup().DependencyTimeout()
	client := &http.Client{Timeout: timeout}

	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if res := stellarpkg.PingHorizon(ctx, client, cfg.Stellar().HorizonURL()); !res.OK {
		return fmt.Errorf("horizon unreachable at %s: %s", cfg.Stellar().HorizonURL(), res.Error)
	} else {
		logger.Info("horizon reachable", "url", cfg.Stellar().HorizonURL(), "latest_ledger", res.LatestLedger)
	}

	rpcCtx, rpcCancel := context.WithTimeout(context.Background(), timeout)
	defer rpcCancel()
	primaryRes := stellarpkg.PingSorobanRPC(rpcCtx, client, cfg.Stellar().RPCURL())
	if primaryRes.OK {
		logger.Info("soroban rpc reachable", "url", cfg.Stellar().RPCURL(), "latest_ledger", primaryRes.LatestLedger)
	}

	if secondaryURL := cfg.Stellar().SecondaryRPCURL(); secondaryURL != "" {
		secCtx, secCancel := context.WithTimeout(context.Background(), timeout)
		defer secCancel()
		secRes := stellarpkg.PingSorobanRPC(secCtx, client, secondaryURL)
		if secRes.OK {
			logger.Info("soroban secondary rpc reachable", "url", secondaryURL, "latest_ledger", secRes.LatestLedger)
		} else if primaryRes.OK {
			logger.Warn("soroban secondary rpc unreachable; automatic failover degraded", "url", secondaryURL, "error", secRes.Error)
		} else {
			return fmt.Errorf("soroban primary rpc unreachable at %s (%s) and secondary rpc unreachable at %s (%s)",
				cfg.Stellar().RPCURL(), primaryRes.Error, secondaryURL, secRes.Error)
		}
		if !primaryRes.OK {
			logger.Warn("soroban primary rpc unreachable at startup; secondary rpc is healthy for failover",
				"primary_url", cfg.Stellar().RPCURL(),
				"primary_error", primaryRes.Error,
				"secondary_url", secondaryURL,
			)
		}
	} else if !primaryRes.OK {
		return fmt.Errorf("soroban rpc unreachable at %s: %s", cfg.Stellar().RPCURL(), primaryRes.Error)
	}

	return nil
}

// ledgerChainReaderAdapter wraps stellar ContractReader to implement
// ledger.ChainReader for the reconciliation job.
type ledgerChainReaderAdapter struct {
	contractReader *stellarpkg.ContractReader
}

func (a *ledgerChainReaderAdapter) ReadVaultBalance(ctx context.Context, contractAddress string) (int64, error) {
	if a.contractReader == nil {
		return 0, fmt.Errorf("contract reader not configured")
	}
	dec, err := a.contractReader.VaultBalance(ctx, contractAddress)
	if err != nil {
		return 0, err
	}
	// Convert decimal USDC to stroops int64.
	return dec.Mul(decimal.NewFromInt(10_000_000)).Round(0).IntPart(), nil
}

func (a *ledgerChainReaderAdapter) ReadTotalSharesTimesPrice(ctx context.Context, contractAddress string) (int64, error) {
	if a.contractReader == nil {
		return 0, nil
	}
	// total_shares*share_price is total assets, which the contract exposes
	// directly.
	dec, err := a.contractReader.TotalAssets(ctx, contractAddress)
	if err != nil {
		return 0, nil // skip this check if not available
	}
	return dec.Mul(decimal.NewFromInt(10_000_000)).Round(0).IntPart(), nil
}

// reconciliationVaultListerAdapter adapts the vault repository to
// scheduler.ReconciliationVaultLister.
type reconciliationVaultListerAdapter struct {
	vaultRepo *postgres.VaultRepository
}

func (a *reconciliationVaultListerAdapter) ListActiveForReconciliation(ctx context.Context) ([]scheduler.ReconcileVaultInfo, error) {
	if a.vaultRepo == nil {
		return nil, nil
	}
	vaults, err := a.vaultRepo.ListActive(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]scheduler.ReconcileVaultInfo, 0, len(vaults))
	for _, v := range vaults {
		out = append(out, scheduler.ReconcileVaultInfo{
			ID:              v.ID,
			ContractAddress: v.ContractAddress,
			Currency:        v.Currency,
		})
	}
	return out, nil
}

// flagAuditAdapter adapts service.AuditLogger to flags.AuditRecorder so
// every feature-flag change (including flips of the mainnet deposit
// allowlist) is traceable through the platform's existing audit log.
type flagAuditAdapter struct {
	logger service.AuditLogger
}

func (a flagAuditAdapter) RecordFlagChange(ctx context.Context, actor, name string, before, after *flags.Flag) error {
	return a.logger.Log(ctx, service.AuditEntry{
		Action:     "flag.change",
		EntityType: "feature_flag",
		OldValue:   before,
		NewValue:   after,
	})
}

// stubCanaryInvoker is a placeholder scheduler.CanaryInvoker. It keeps the
// canary job's scheduling/leader-election/metrics infrastructure running
// end to end without touching the chain. It must be replaced with an
// implementation that performs a real deposit/withdraw round trip against
// the configured canary vault before CANARY_ENABLED is turned on for a
// mainnet environment (nester#1390 follow-up).
type stubCanaryInvoker struct{}

func (stubCanaryInvoker) CanaryDeposit(ctx context.Context, vaultID uuid.UUID, amount string) (string, error) {
	return "", fmt.Errorf("canary: no real invoker configured (stubCanaryInvoker); see nester#1390 follow-up")
}

func (stubCanaryInvoker) CanaryWithdraw(ctx context.Context, vaultID uuid.UUID, txHash string) (string, error) {
	return "", fmt.Errorf("canary: no real invoker configured (stubCanaryInvoker); see nester#1390 follow-up")
}

func ledgerDomainConfig() ledger.ReconciliationConfig {
	return scheduler.LedgerReconciliationConfigFromEnv(true, 5*time.Minute, 1_000_000) // 0.1 USDC tolerance
}
