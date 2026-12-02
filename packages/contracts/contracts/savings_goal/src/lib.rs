//! Nester Savings Goal Registry
//!
//! Lightweight on-chain record binding a savings goal to an owner, a target
//! amount, a deadline, and a vault, plus milestone attestations emitted as
//! the goal progresses. This is deliberately not a ledger: deposits still
//! flow through the vault, and the backend remains the system of record for
//! presentation data (emoji, colour, description). This contract records
//! only what needs to be trustless: who owns the goal, what they committed
//! to, how far along they are, and whether they finished.
//!
//! # Custody
//! The registry **never holds funds**. `contribute` only updates accounting
//! and emits attestations; it never moves a token. A registry bug can
//! therefore never lose funds.
//!
//! # Milestone idempotency
//! Each goal stores a bitmask of the 25/50/75/100% thresholds already
//! attested. `contribute` only emits `goal_milestone_reached` for a
//! threshold the first time its bit transitions from unset to set, so
//! retried or repeated calls can never double-attest the same milestone —
//! matching the backend notifier's own `notified_milestones` dedup.
//!
//! # Vault validation
//! `create_goal` cross-calls the deployed [`nester_vault_factory`]'s
//! `is_nester_vault` to reject goals pointing at an arbitrary contract.

#![no_std]

soroban_sdk::contractmeta!(key = "name", val = "SavingsGoalContract");
soroban_sdk::contractmeta!(key = "source_repo", val = "github.com/Suncrest-Labs/nester");

use soroban_sdk::{
    contract, contractimpl, contracttype, panic_with_error, symbol_short, Address, BytesN, Env,
    IntoVal, Symbol, Vec,
};

use nester_access_control::{AccessControl, Role};
use nester_common::ContractError;

const SAVINGS_GOAL: Symbol = symbol_short!("SAV_GOAL");
const GOAL_CREATED: Symbol = symbol_short!("GOAL_NEW");
const GOAL_MILESTONE: Symbol = symbol_short!("GOAL_MS");
const GOAL_COMPLETED: Symbol = symbol_short!("GOAL_CMP");
const GOAL_EXPIRED: Symbol = symbol_short!("GOAL_EXP");
const GOAL_ABANDONED: Symbol = symbol_short!("GOAL_AB");

// Persistent records are renewed on access before their TTL becomes short.
const PERSISTENT_TTL_THRESHOLD: u32 = 17_280;
const PERSISTENT_TTL_EXTEND_TO: u32 = 518_400;

/// Percentage thresholds attested as the goal progresses. Index into this
/// array is the bit position set in [`Goal::milestones`].
pub const MILESTONE_THRESHOLDS_PCT: [u32; 4] = [25, 50, 75, 100];

/// Bound on distinct contributors tracked per goal. `contribute` is O(1) and
/// never iterates this list; only settlement/enumeration paths do.
pub const MAX_CONTRIBUTORS_PER_GOAL: u32 = 25;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GoalStatus {
    Active,
    Completed,
    Abandoned,
    Expired,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Goal {
    pub owner: Address,
    pub vault: Address,
    pub target_amount: i128,
    pub deadline: u64,
    pub contributed: i128,
    /// Bit `i` set means `MILESTONE_THRESHOLDS_PCT[i]` has been attested.
    pub milestones: u32,
    pub status: GoalStatus,
    pub contributors: Vec<Address>,
    pub created_at: u64,
}

/// A fixed-size, exact summary of a goal's contribution timeline, updated
/// incrementally by every `contribute()` call (issue #819).
///
/// This registry does not store a per-contribution history: an unbounded
/// list would grow storage rent and read cost with every deposit and would
/// need re-scanning at claim time. This summary costs the same constant
/// amount on every `contribute()` and every read, and is exact (not an
/// approximation) for every field it tracks — see
/// `goal_effort::fold_timeline` for a proof that replaying an explicit
/// contribution list produces the identical summary.
#[contracttype]
#[derive(Clone, Debug, Default)]
pub struct ContributionStats {
    /// Total number of `contribute()` calls recorded for this goal.
    pub contribution_count: u32,
    /// Number of distinct 7-day periods (since `created_at`) in which at
    /// least one contribution landed.
    pub distinct_periods: u32,
    /// Bitmask of which 7-day periods (since `created_at`) have already
    /// contributed to `distinct_periods`, so a second deposit in the same
    /// period does not double count it. Bounded to 64 periods (~1.2 years);
    /// a goal running longer than that stops gaining new distinct-period
    /// credit, which only makes the anti-gaming check harder to satisfy,
    /// never easier.
    periods_seen_mask: u64,
    /// The largest single contribution ever recorded for this goal.
    pub largest_contribution: i128,
    /// The exact time-integral of the contributed balance, in
    /// amount-seconds: sum over every interval between contributions (or
    /// between the last contribution and now) of `balance * duration`.
    /// This is the effort metric's raw input — a balance held for twice as
    /// long contributes twice the area, matching the issue's requirement
    /// that effort scale with sustained saving, not just the final total.
    pub balance_time_integral: i128,
    /// Ledger timestamp this summary was last updated at, needed to accrue
    /// the integral's final open interval.
    pub last_updated_at: u64,
    /// Ledger timestamp the goal transitioned to `Completed`, or 0 if it
    /// has not. `Goal` itself only carries current status, not history, so
    /// this is the durable record a claim contract needs to check
    /// on-time completion against the goal's deadline.
    pub completed_at: u64,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct GoalCreatedEventData {
    pub owner: Address,
    pub vault: Address,
    pub target_amount: i128,
    pub deadline: u64,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct GoalMilestoneEventData {
    pub threshold_pct: u32,
    pub contributed: i128,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct GoalCompletedEventData {
    pub contributed: i128,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct GoalExpiredEventData {
    pub contributed: i128,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct GoalAbandonedEventData {
    pub contributed: i128,
    pub timestamp: u64,
}

// ---------------------------------------------------------------------------
// Storage keys
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone)]
enum DataKey {
    /// goal_id → Goal
    Goal(soroban_sdk::BytesN<32>),
    /// (goal_id, contributor) → cumulative amount contributed by that address.
    ContributorAmount(soroban_sdk::BytesN<32>, Address),
    /// Address of the deployed vault factory, used to validate vaults.
    VaultFactory,
    /// goal_id → ContributionStats
    ContributionStats(soroban_sdk::BytesN<32>),
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct SavingsGoalContract;

#[contractimpl]
impl SavingsGoalContract {
    pub fn version(env: Env) -> soroban_sdk::String {
        soroban_sdk::String::from_str(&env, env!("CARGO_PKG_VERSION"))
    }

    /// Initialise the registry, granting `admin` the Admin role and
    /// recording the vault factory used to validate goal vaults.
    pub fn initialize(env: Env, admin: Address, vault_factory: Address) {
        AccessControl::initialize(&env, &admin);
        env.storage()
            .instance()
            .set(&DataKey::VaultFactory, &vault_factory);
    }

    /// Repoint the vault factory used for vault validation. Admin only.
    pub fn set_vault_factory(env: Env, caller: Address, vault_factory: Address) {
        caller.require_auth();
        AccessControl::require_role(&env, &caller, Role::Admin);
        env.storage()
            .instance()
            .set(&DataKey::VaultFactory, &vault_factory);
    }

    /// Register a new savings goal. `goal_id` is derived off-chain (the
    /// backend's UUID hashed) so the contract never generates identifiers.
    ///
    /// # Panics
    /// * [`ContractError::AlreadyInitialized`] if `goal_id` is already registered.
    /// * [`ContractError::InvalidAmount`] if `target_amount <= 0` or `deadline`
    ///   is not in the future.
    /// * [`ContractError::NotNesterVault`] if `vault` is not a vault recognised
    ///   by the configured vault factory.
    pub fn create_goal(
        env: Env,
        owner: Address,
        goal_id: soroban_sdk::BytesN<32>,
        vault: Address,
        target_amount: i128,
        deadline: u64,
    ) {
        owner.require_auth();

        if env
            .storage()
            .persistent()
            .has(&DataKey::Goal(goal_id.clone()))
        {
            panic_with_error!(&env, ContractError::AlreadyInitialized);
        }
        if target_amount <= 0 {
            panic_with_error!(&env, ContractError::InvalidAmount);
        }
        if deadline <= env.ledger().timestamp() {
            panic_with_error!(&env, ContractError::InvalidAmount);
        }
        if !is_known_vault(&env, &vault) {
            panic_with_error!(&env, ContractError::NotNesterVault);
        }

        let goal = Goal {
            owner: owner.clone(),
            vault: vault.clone(),
            target_amount,
            deadline,
            contributed: 0,
            milestones: 0,
            status: GoalStatus::Active,
            contributors: Vec::new(&env),
            created_at: env.ledger().timestamp(),
        };
        save_goal(&env, &goal_id, &goal);

        env.events().publish(
            (SAVINGS_GOAL, GOAL_CREATED, goal_id),
            GoalCreatedEventData {
                owner,
                vault,
                target_amount,
                deadline,
            },
        );
    }

    /// Record a contribution earmarked for `goal_id`. Called by the vault
    /// (or a user directly) when a deposit is attributed to a goal.
    ///
    /// Idempotently attests any newly-crossed 25/50/75/100% milestone via
    /// the goal's bitmask, and transitions the goal to `Completed` once
    /// `contributed >= target_amount`.
    ///
    /// # Panics
    /// * [`ContractError::InvalidAmount`] if `amount <= 0`.
    /// * [`ContractError::StrategyNotFound`] if `goal_id` is unknown.
    /// * [`ContractError::InvalidOperation`] if the goal is not `Active`.
    /// * [`ContractError::ExceedsLimit`] if `contributor` is new and the goal
    ///   already tracks [`MAX_CONTRIBUTORS_PER_GOAL`] distinct contributors.
    /// * [`ContractError::ArithmeticOverflow`] if cumulative accounting exceeds `i128::MAX`.
    pub fn contribute(
        env: Env,
        contributor: Address,
        goal_id: soroban_sdk::BytesN<32>,
        amount: i128,
    ) {
        contributor.require_auth();

        if amount <= 0 {
            panic_with_error!(&env, ContractError::InvalidAmount);
        }

        let mut goal = get_goal_or_panic(&env, &goal_id);
        if !matches!(goal.status, GoalStatus::Active) {
            panic_with_error!(&env, ContractError::InvalidOperation);
        }

        record_contribution(&env, &goal_id, &mut goal, &contributor, amount);
        record_contribution_stats(&env, &goal_id, &goal, amount);

        goal.contributed = goal
            .contributed
            .checked_add(amount)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::ArithmeticOverflow));

        attest_new_milestones(&env, &goal_id, &mut goal);

        if goal.contributed >= goal.target_amount {
            complete_goal(&env, &goal_id, &mut goal);
        }

        save_goal(&env, &goal_id, &goal);
    }

    /// Permissionlessly finalise a goal once its target has been reached.
    /// Lets any party (not just the contributor whose deposit tipped it
    /// over) settle a goal that `contribute` hasn't already completed.
    ///
    /// # Panics
    /// * [`ContractError::StrategyNotFound`] if `goal_id` is unknown.
    /// * [`ContractError::InvalidOperation`] if the goal is not `Active` or
    ///   has not yet reached its target.
    pub fn finalize_goal(env: Env, goal_id: soroban_sdk::BytesN<32>) {
        let mut goal = get_goal_or_panic(&env, &goal_id);
        if !matches!(goal.status, GoalStatus::Active) {
            panic_with_error!(&env, ContractError::InvalidOperation);
        }
        if goal.contributed < goal.target_amount {
            panic_with_error!(&env, ContractError::InvalidOperation);
        }
        complete_goal(&env, &goal_id, &mut goal);
        save_goal(&env, &goal_id, &goal);
    }

    /// Permissionlessly expire a goal whose deadline has passed without
    /// completion, so the backend can drive deadline notifications off
    /// chain state instead of guessing with a cron.
    ///
    /// # Panics
    /// * [`ContractError::StrategyNotFound`] if `goal_id` is unknown.
    /// * [`ContractError::InvalidOperation`] if the goal is not `Active` or
    ///   the deadline has not yet passed.
    pub fn expire_goal(env: Env, goal_id: soroban_sdk::BytesN<32>) {
        let mut goal = get_goal_or_panic(&env, &goal_id);
        if !matches!(goal.status, GoalStatus::Active) {
            panic_with_error!(&env, ContractError::InvalidOperation);
        }
        if env.ledger().timestamp() < goal.deadline {
            panic_with_error!(&env, ContractError::InvalidOperation);
        }

        goal.status = GoalStatus::Expired;
        save_goal(&env, &goal_id, &goal);

        env.events().publish(
            (SAVINGS_GOAL, GOAL_EXPIRED, goal_id),
            GoalExpiredEventData {
                contributed: goal.contributed,
                timestamp: env.ledger().timestamp(),
            },
        );
    }

    /// Abandon a goal. Owner only.
    ///
    /// # Panics
    /// * [`ContractError::StrategyNotFound`] if `goal_id` is unknown.
    /// * [`ContractError::Unauthorized`] if `caller` is not the goal owner.
    /// * [`ContractError::InvalidOperation`] if the goal is not `Active`.
    pub fn abandon_goal(env: Env, caller: Address, goal_id: soroban_sdk::BytesN<32>) {
        caller.require_auth();

        let mut goal = get_goal_or_panic(&env, &goal_id);
        if goal.owner != caller {
            panic_with_error!(&env, ContractError::Unauthorized);
        }
        if !matches!(goal.status, GoalStatus::Active) {
            panic_with_error!(&env, ContractError::InvalidOperation);
        }

        goal.status = GoalStatus::Abandoned;
        save_goal(&env, &goal_id, &goal);

        env.events().publish(
            (SAVINGS_GOAL, GOAL_ABANDONED, goal_id),
            GoalAbandonedEventData {
                contributed: goal.contributed,
                timestamp: env.ledger().timestamp(),
            },
        );
    }

    // -----------------------------------------------------------------------
    // Queries
    // -----------------------------------------------------------------------

    pub fn get_goal(env: Env, goal_id: soroban_sdk::BytesN<32>) -> Goal {
        get_goal_or_panic(&env, &goal_id)
    }

    pub fn has_goal(env: Env, goal_id: soroban_sdk::BytesN<32>) -> bool {
        let key = DataKey::Goal(goal_id);
        let exists = env.storage().persistent().has(&key);
        if exists {
            extend_persistent_ttl(&env, &key);
        }
        exists
    }

    pub fn get_goal_status(env: Env, goal_id: soroban_sdk::BytesN<32>) -> GoalStatus {
        get_goal_or_panic(&env, &goal_id).status
    }

    /// Cumulative amount contributed by `contributor` to `goal_id` (0 if
    /// they have never contributed).
    pub fn get_contributor_amount(
        env: Env,
        goal_id: soroban_sdk::BytesN<32>,
        contributor: Address,
    ) -> i128 {
        let key = DataKey::ContributorAmount(goal_id, contributor);
        let amount = env.storage().persistent().get(&key).unwrap_or(0);
        extend_persistent_ttl(&env, &key);
        amount
    }

    /// All distinct addresses that have contributed to `goal_id`, for
    /// fair settlement if the goal is abandoned or expired.
    pub fn get_contributors(env: Env, goal_id: soroban_sdk::BytesN<32>) -> Vec<Address> {
        get_goal_or_panic(&env, &goal_id).contributors
    }

    /// The exact, incrementally-maintained contribution-timeline summary for
    /// `goal_id` (issue #819). Defaulted (all zero) for a goal that has
    /// never received a contribution.
    pub fn get_contribution_stats(env: Env, goal_id: soroban_sdk::BytesN<32>) -> ContributionStats {
        let key = DataKey::ContributionStats(goal_id);
        let stats = env.storage().persistent().get(&key).unwrap_or_default();
        extend_persistent_ttl(&env, &key);
        stats
    }

    // -----------------------------------------------------------------------
    // Role management — delegates to nester_access_control
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // Timelocked upgrade (#1475)
    // -----------------------------------------------------------------------

    /// Proposes a new WASM upgrade for the savings goal contract.
    ///
    /// Requires Upgrader role and enforces MIN_UPGRADE_DELAY_SAVINGS_GOAL (48 hours).
    pub fn propose_upgrade(env: Env, proposer: Address, new_wasm_hash: BytesN<32>, eta: u64) {
        AccessControl::require_role(&env, &proposer, Role::Upgrader);
        nester_common::Upgrade::propose_upgrade(
            &env,
            &proposer,
            new_wasm_hash,
            nester_common::MIN_UPGRADE_DELAY_SAVINGS_GOAL,
            eta,
        );
    }

    /// Cancels a pending WASM upgrade. Requires Upgrader role.
    pub fn cancel_upgrade(env: Env, canceller: Address) {
        AccessControl::require_role(&env, &canceller, Role::Upgrader);
        nester_common::Upgrade::cancel_upgrade(&env, &canceller);
    }

    /// Executes a matured WASM upgrade. Permissionless after the ETA.
    pub fn execute_upgrade(env: Env, caller: Address, wasm_hash: BytesN<32>) {
        nester_common::Upgrade::execute_upgrade(&env, &caller, wasm_hash);
    }

    /// Returns the pending upgrade, if any.
    pub fn get_pending_upgrade(env: Env) -> Option<nester_common::PendingUpgrade> {
        nester_common::Upgrade::get_pending_upgrade(&env)
    }

    pub fn grant_role(env: Env, grantor: Address, grantee: Address, role: Role) {
        AccessControl::grant_role(&env, &grantor, &grantee, role);
    }

    pub fn revoke_role(env: Env, revoker: Address, target: Address, role: Role) {
        AccessControl::revoke_role(&env, &revoker, &target, role);
    }

    pub fn transfer_admin(env: Env, current_admin: Address, new_admin: Address) {
        AccessControl::transfer_admin(&env, &current_admin, &new_admin);
    }

    pub fn accept_admin(env: Env, new_admin: Address) {
        AccessControl::accept_admin(&env, &new_admin);
    }
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

fn extend_persistent_ttl(env: &Env, key: &DataKey) {
    if env.storage().persistent().has(key) {
        env.storage().persistent().extend_ttl(
            key,
            PERSISTENT_TTL_THRESHOLD,
            PERSISTENT_TTL_EXTEND_TO,
        );
    }
}

fn get_goal_or_panic(env: &Env, goal_id: &soroban_sdk::BytesN<32>) -> Goal {
    let key = DataKey::Goal(goal_id.clone());
    let goal = env
        .storage()
        .persistent()
        .get::<DataKey, Goal>(&key)
        .unwrap_or_else(|| panic_with_error!(env, ContractError::StrategyNotFound));
    extend_persistent_ttl(env, &key);
    goal
}

fn save_goal(env: &Env, goal_id: &soroban_sdk::BytesN<32>, goal: &Goal) {
    let key = DataKey::Goal(goal_id.clone());
    env.storage().persistent().set(&key, goal);
    extend_persistent_ttl(env, &key);
}

/// Update per-contributor accounting for `contributor`, adding them to the
/// goal's bounded contributor list the first time they contribute.
fn record_contribution(
    env: &Env,
    goal_id: &soroban_sdk::BytesN<32>,
    goal: &mut Goal,
    contributor: &Address,
    amount: i128,
) {
    let key = DataKey::ContributorAmount(goal_id.clone(), contributor.clone());
    let prev: i128 = env.storage().persistent().get(&key).unwrap_or(0);

    if prev == 0 {
        if goal.contributors.len() >= MAX_CONTRIBUTORS_PER_GOAL {
            panic_with_error!(env, ContractError::ExceedsLimit);
        }
        goal.contributors.push_back(contributor.clone());
    }

    let total = prev
        .checked_add(amount)
        .unwrap_or_else(|| panic_with_error!(env, ContractError::ArithmeticOverflow));
    env.storage().persistent().set(&key, &total);
    extend_persistent_ttl(env, &key);
}

/// Number of seconds in one contribution "period", used to bucket
/// contributions into distinct periods for #819's anti-gaming rule and to
/// bound `ContributionStats::periods_seen_mask` to a fixed 64 bits.
const CONTRIBUTION_PERIOD_SECONDS: u64 = 7 * 24 * 60 * 60;

/// Update `goal_id`'s [`ContributionStats`] for a new contribution of
/// `amount` landing at the current ledger time.
///
/// Called with the *pre-contribution* balance still in `goal.contributed`
/// (i.e. before the caller adds `amount` to it), so the time-integral
/// correctly attributes the interval since the last update to the balance
/// that was actually held during that interval, not the balance after this
/// contribution lands.
fn record_contribution_stats(
    env: &Env,
    goal_id: &soroban_sdk::BytesN<32>,
    goal: &Goal,
    amount: i128,
) {
    let key = DataKey::ContributionStats(goal_id.clone());
    let mut stats: ContributionStats = env.storage().persistent().get(&key).unwrap_or_default();
    let now = env.ledger().timestamp();

    let since = if stats.last_updated_at == 0 {
        goal.created_at
    } else {
        stats.last_updated_at
    };
    let elapsed = now.saturating_sub(since);
    stats.balance_time_integral = stats
        .balance_time_integral
        .saturating_add(goal.contributed.saturating_mul(elapsed as i128));

    stats.contribution_count += 1;
    if amount > stats.largest_contribution {
        stats.largest_contribution = amount;
    }

    let period = (now.saturating_sub(goal.created_at)) / CONTRIBUTION_PERIOD_SECONDS;
    if period < 64 {
        let bit = 1u64 << period;
        if stats.periods_seen_mask & bit == 0 {
            stats.periods_seen_mask |= bit;
            stats.distinct_periods += 1;
        }
    }

    stats.last_updated_at = now;
    env.storage().persistent().set(&key, &stats);
    extend_persistent_ttl(env, &key);
}

/// Set the bit for any milestone threshold newly crossed by `goal.contributed`
/// and emit `goal_milestone_reached` for each. A bit can only transition from
/// unset to set once, so this is idempotent across retried/duplicate calls.
fn attest_new_milestones(env: &Env, goal_id: &soroban_sdk::BytesN<32>, goal: &mut Goal) {
    for (bit, threshold_pct) in MILESTONE_THRESHOLDS_PCT.iter().enumerate() {
        let mask = 1u32 << bit;
        if goal.milestones & mask != 0 {
            continue;
        }
        // Compare against ceil(target * threshold / 100) without overflowing
        // i128 for large target amounts. The remainder is always below 100.
        let target = goal.target_amount;
        let threshold = *threshold_pct as i128;
        let required = (target / 100) * threshold + ((target % 100) * threshold + 99) / 100;
        if goal.contributed >= required {
            goal.milestones |= mask;
            env.events().publish(
                (SAVINGS_GOAL, GOAL_MILESTONE, goal_id.clone()),
                GoalMilestoneEventData {
                    threshold_pct: *threshold_pct,
                    contributed: goal.contributed,
                    timestamp: env.ledger().timestamp(),
                },
            );
        }
    }
}

fn complete_goal(env: &Env, goal_id: &soroban_sdk::BytesN<32>, goal: &mut Goal) {
    goal.status = GoalStatus::Completed;
    let now = env.ledger().timestamp();

    // Close out the time-integral's final open interval (the balance held
    // between the last contribution and this completion) and record
    // completion. Not folded into record_contribution_stats: finalize_goal
    // can complete a goal with no new contribution, potentially long after
    // the last one, so this closing interval needs its own accrual step
    // regardless of which path completed the goal.
    let key = DataKey::ContributionStats(goal_id.clone());
    let mut stats: ContributionStats = env.storage().persistent().get(&key).unwrap_or_default();
    let since = if stats.last_updated_at == 0 {
        goal.created_at
    } else {
        stats.last_updated_at
    };
    let elapsed = now.saturating_sub(since);
    stats.balance_time_integral = stats
        .balance_time_integral
        .saturating_add(goal.contributed.saturating_mul(elapsed as i128));
    stats.last_updated_at = now;
    stats.completed_at = now;
    env.storage().persistent().set(&key, &stats);
    extend_persistent_ttl(env, &key);

    env.events().publish(
        (SAVINGS_GOAL, GOAL_COMPLETED, goal_id.clone()),
        GoalCompletedEventData {
            contributed: goal.contributed,
            timestamp: now,
        },
    );
}

/// Cross-call the configured vault factory's `is_nester_vault` to confirm
/// `vault` was actually deployed through it, rather than trusting an
/// arbitrary caller-supplied address.
fn is_known_vault(env: &Env, vault: &Address) -> bool {
    let factory: Address = env
        .storage()
        .instance()
        .get(&DataKey::VaultFactory)
        .unwrap_or_else(|| panic_with_error!(env, ContractError::NotInitialized));

    env.invoke_contract(
        &factory,
        &Symbol::new(env, "is_nester_vault"),
        soroban_sdk::vec![env, vault.into_val(env)],
    )
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod test;
