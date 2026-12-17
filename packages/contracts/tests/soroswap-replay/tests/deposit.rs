//! Compare the current adapter's deposit with the same two operations on Soroswap.
use kanatoko::mainnet;
use kanatoko::soroban_sdk::{
    token, vec,
    xdr::{ScError, ScErrorCode},
    Vec,
};

const ADAPTER: &[u8] = include_bytes!(
    "../../../target/wasm32-unknown-unknown/release/adapter_soroswap.optimized.wasm"
);
const ROUTER: &str = "CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH";
const PAIR: &str = "CAM7DY53G63XA4AJRS24Z6VFYAFSSF76C3RZ45BE5YU3FQS5255OOABP";
const XLM: &str = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";
const USDC: &str = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const TEN_USDC: i128 = 100_000_000;

#[test]
fn compare_adapter_deposit_with_router_settlement() {
    mainnet()
        .cache("fixtures/xlm-usdc.json")
        .offline()
        .run(|fork| {
            fork.mock_all_auths();
            let env = fork.env();
            // A local account stands in for the vault. Only the adapter is built here.
            let vault = fork.local_account("nester-demo");
            fork.fund_local_account(&vault, 1_000_000_000);
            let xlm = fork.contract(XLM);
            let usdc = fork.contract(USDC);
            let pair = fork.contract(PAIR);
            let router = fork.contract(ROUTER);
            fork.invoke::<()>(&usdc, "trust", (vault.clone(),));
            fork.invoke::<()>(&usdc, "set_authorized", (vault.clone(), true));
            fork.invoke::<()>(&usdc, "mint", (vault.clone(), TEN_USDC));
            let adapter = fork.deploy(ADAPTER, ());
            fork.invoke::<()>(
                &adapter,
                "initialize",
                (
                    vault.clone(),
                    router.clone(),
                    pair.clone(),
                    usdc.clone(),
                    xlm.clone(),
                ),
            );
            let reserves = || fork.invoke::<(i128, i128)>(&pair, "get_reserves", ());
            let before = reserves();

            // The adapter pre-funds the pair. The deployed router still calls
            // transfer from the adapter, unlike MockSoroswapRouter.
            let failure = fork
                .try_invoke::<i128>(&adapter, "deposit", (vault.clone(), TEN_USDC, 0_i128))
                .expect_err("current adapter unexpectedly minted LP units");
            assert_eq!(
                failure.error,
                Some(ScError::Context(ScErrorCode::InvalidAction))
            );
            assert_eq!(token::Client::new(env, &usdc).balance(&vault), TEN_USDC);
            assert_eq!(reserves(), before);

            // Repeat the operations directly, starting from the same reserves.
            // The router pulls both inputs from the local account.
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
            assert_eq!(received, 415_613_774);
            assert_eq!((used_a, used_b), (half, 415_042_101));
            assert_eq!(units, 121_610_470);
            assert_eq!(token::Client::new(env, &pair).balance(&vault), units);
        })
        .unwrap();
}
