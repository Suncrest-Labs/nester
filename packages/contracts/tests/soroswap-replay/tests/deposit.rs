//! Run each route against the same XLM/USDC reserves.
use kanatoko::soroban_sdk::{token, vec, xdr::ScError, Address, Vec};
use kanatoko::{mainnet, ScenarioFork};

const ADAPTER: &[u8] = include_bytes!(
    "../../../target/wasm32-unknown-unknown/release/adapter_soroswap.optimized.wasm"
);
const ROUTER: &str = "CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH";
const PAIR: &str = "CAM7DY53G63XA4AJRS24Z6VFYAFSSF76C3RZ45BE5YU3FQS5255OOABP";
const XLM: &str = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";
const USDC: &str = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const TEN_USDC: i128 = 100_000_000;
const LP_UNITS: i128 = 121_802_663;

fn funded_vault(fork: &ScenarioFork<'_>, usdc: &Address) -> Address {
    let vault = fork.local_account("nester-demo");
    fork.fund_local_account(&vault, 1_000_000_000);
    fork.invoke::<()>(usdc, "trust", (vault.clone(),));
    fork.invoke::<()>(usdc, "set_authorized", (vault.clone(), true));
    fork.invoke::<()>(usdc, "mint", (vault.clone(), TEN_USDC));
    vault
}

#[test]
fn adapter_mints_and_redeems_the_position() {
    mainnet()
        .cache("fixtures/xlm-usdc.json")
        .offline()
        .run(|fork| {
            fork.mock_all_auths();
            let env = fork.env();
            let xlm = fork.contract(XLM);
            let usdc = fork.contract(USDC);
            let pair = fork.contract(PAIR);
            let router = fork.contract(ROUTER);
            let vault = funded_vault(fork, &usdc);
            let adapter = fork.deploy(ADAPTER, ());
            fork.invoke::<()>(
                &adapter,
                "initialize",
                (
                    vault.clone(),
                    router,
                    pair.clone(),
                    usdc.clone(),
                    xlm.clone(),
                ),
            );

            // A minimum one unit above the direct quote must undo both legs.
            let asset = token::Client::new(env, &usdc);
            let lp = token::Client::new(env, &pair);
            let reserves = || fork.invoke::<(i128, i128)>(&pair, "get_reserves", ());
            let before = reserves();
            let failure = fork
                .try_invoke::<i128>(&adapter, "deposit", (vault.clone(), TEN_USDC, LP_UNITS + 1))
                .expect_err("the LP minimum should bind");
            assert_eq!(failure.error, Some(ScError::Contract(17))); // SlippageExceeded
            assert_eq!(asset.balance(&vault), TEN_USDC);
            assert_eq!(reserves(), before);

            let minted =
                fork.invoke::<i128>(&adapter, "deposit", (vault.clone(), TEN_USDC, LP_UNITS));
            assert_eq!(minted, LP_UNITS);
            // Only the vault needed external authorization. The adapter granted
            // the nested transfers itself.
            assert!(matches!(env.auths().as_slice(), [(address, _)] if address == &vault));
            assert_eq!(lp.balance(&adapter), minted);
            assert_eq!(asset.balance(&vault), 0);
            // The router uses only the XLM required at the post-swap ratio.
            assert_eq!(token::Client::new(env, &xlm).balance(&adapter), 576_392);
            // USDC is token 1. The LP share is worth 99,999,999 raw USDC
            // units and the unused XLM adds 69,215 at the pool's reserve ratio.
            let value = || fork.invoke::<i128>(&adapter, "position_value", (vault.clone(),));
            assert_eq!(value(), 100_069_214);

            let returned =
                fork.invoke::<i128>(&adapter, "withdraw", (vault.clone(), minted, 1_i128));
            assert_eq!(returned, 99_701_752);
            assert!(matches!(env.auths().as_slice(), [(address, _)] if address == &vault));
            assert_eq!(asset.balance(&vault), returned);
            assert_eq!(lp.balance(&adapter), 0);
            assert_eq!(token::Client::new(env, &xlm).balance(&adapter), 0);
            assert_eq!(value(), 0);
        })
        .unwrap();
}

#[test]
fn direct_router_deposit() {
    mainnet()
        .cache("fixtures/xlm-usdc.json")
        .offline()
        .run(|fork| {
            fork.mock_all_auths();
            let env = fork.env();
            let xlm = fork.contract(XLM);
            let usdc = fork.contract(USDC);
            let pair = fork.contract(PAIR);
            let router = fork.contract(ROUTER);
            let vault = funded_vault(fork, &usdc);
            let half = TEN_USDC / 2;
            let deadline = env.ledger().timestamp() + 300;
            let path = vec![env, usdc.clone(), xlm.clone()];
            let amounts: Vec<i128> = fork.invoke(
                &router,
                "swap_exact_tokens_for_tokens",
                (half, 0_i128, path, vault.clone(), deadline),
            );
            let received = amounts.last().unwrap();
            let (used_a, used_b, units): (i128, i128, i128) = fork.invoke(
                &router,
                "add_liquidity",
                (
                    usdc.clone(),
                    xlm.clone(),
                    half,
                    received,
                    0_i128,
                    0_i128,
                    vault.clone(),
                    deadline,
                ),
            );
            assert_eq!(received, 416_950_770);
            assert_eq!((used_a, used_b), (half, 416_374_378));
            assert_eq!(units, LP_UNITS);
            assert_eq!(token::Client::new(env, &pair).balance(&vault), units);
        })
        .unwrap();
}
