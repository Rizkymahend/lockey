// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IDexAdapter} from "../../src/interfaces/IDexAdapter.sol";
import {IBondingCurve} from "../../src/interfaces/IBondingCurve.sol";
import {FeeManager} from "../../src/FeeManager.sol";
import {MigrationManager} from "../../src/MigrationManager.sol";
import {UniswapV4Adapter} from "../../src/adapters/UniswapV4Adapter.sol";
import {LockeyPoolGate} from "../../src/adapters/LockeyPoolGate.sol";
import {LaunchpadFactory} from "../../src/LaunchpadFactory.sol";
import {NativeRouter} from "../../src/NativeRouter.sol";

/// @notice End-to-end on a fork of Elysium mainnet (real WHYPE + Uniswap v4).
///         Run: ELYSIUM_RPC_URL=https://rpc.elysium.kinetiq.xyz forge test --match-path test/fork/*
contract ElysiumForkTest is Test {
    address constant WHYPE = 0xbA876237B0F021A6c6D852d6c26E107997cC5E81;
    address constant POOL_MANAGER = 0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1;
    address constant POSITION_MANAGER = 0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    uint160 constant HOOK_FLAG_MASK = uint160((1 << 14) - 1);
    uint160 constant BEFORE_INITIALIZE_FLAG = 1 << 13;

    uint256 constant INITIAL_MC = 50 ether;
    uint256 constant GRAD_MC = 650 ether;

    address admin = makeAddr("admin");
    address treasury = makeAddr("treasury");
    address creator = makeAddr("creator");
    address trader = makeAddr("trader");
    address attacker = makeAddr("attacker");

    LockeyPoolGate gate;
    UniswapV4Adapter adapter;
    FeeManager feeManager;
    MigrationManager migrationManager;
    LaunchpadFactory factory;
    NativeRouter router;

    bool forked;

    function setUp() public {
        string memory rpc = vm.envOr("ELYSIUM_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        forked = true;

        vm.startPrank(admin);
        gate = new LockeyPoolGate{salt: _mineSalt()}(admin);
        assertEq(uint160(address(gate)) & HOOK_FLAG_MASK, BEFORE_INITIALIZE_FLAG, "gate flags");
        adapter = new UniswapV4Adapter(POOL_MANAGER, POSITION_MANAGER, PERMIT2, address(gate));
        gate.setAdapter(address(adapter));
        feeManager = new FeeManager(admin);
        migrationManager = new MigrationManager(admin, address(adapter));
        adapter.setMigrationManager(address(migrationManager));
        factory = new LaunchpadFactory(
            admin, address(feeManager), address(migrationManager), WHYPE, treasury,
            200, 30, INITIAL_MC, 1_000_000_000 ether, INITIAL_MC, GRAD_MC
        );
        factory.setWrappedNative(WHYPE);
        feeManager.transferOwnership(address(factory));
        migrationManager.transferOwnership(address(factory));
        router = new NativeRouter(WHYPE, address(factory), address(migrationManager), address(adapter));
        vm.stopPrank();

        vm.deal(creator, 1_000 ether);
        vm.deal(trader, 1_000 ether);
        vm.deal(attacker, 1_000 ether);
    }

    modifier onlyFork() {
        if (!forked) return;
        _;
    }

    function _mineSalt() internal view returns (bytes32) {
        bytes32 initCodeHash = keccak256(abi.encodePacked(type(LockeyPoolGate).creationCode, abi.encode(admin)));
        for (uint256 i; i < 500_000; i++) {
            address predicted = address(uint160(uint256(keccak256(
                abi.encodePacked(bytes1(0xff), admin, bytes32(i), initCodeHash)
            ))));
            if (uint160(predicted) & HOOK_FLAG_MASK == BEFORE_INITIALIZE_FLAG) return bytes32(i);
        }
        revert("no salt");
    }

    function _params(uint24 fee) internal pure returns (LaunchpadFactory.TokenParams memory) {
        return _params(fee, 70);
    }

    function _params(uint24 fee, uint16 royaltyBps) internal pure returns (LaunchpadFactory.TokenParams memory) {
        return LaunchpadFactory.TokenParams({
            name: "Fork Coin", symbol: "FORK", totalSupply: 1_000_000_000 ether,
            metadataURI: "ipfs://fork", quoteToken: WHYPE, poolFeeTier: fee, creatorFeeBps: royaltyBps
        });
    }

    function _launch(uint256 devBuy) internal returns (address token, IBondingCurve curve) {
        vm.prank(creator);
        (address t, address c,) = factory.createTokenAndBuy{value: devBuy}(_params(10000), devBuy, 0);
        vm.warp(block.timestamp + 10); // past the snipe-tax window
        return (t, IBondingCurve(c));
    }

    function _poolKey(address token) internal view returns (PoolKey memory) {
        (address c0, address c1) = WHYPE < token ? (WHYPE, token) : (token, WHYPE);
        return PoolKey(Currency.wrap(c0), Currency.wrap(c1), 10000, 200, IHooks(address(gate)));
    }

    // ─── Create ──────────────────────────────────────────────────────────────

    function test_createWithNativeDevBuy() public onlyFork {
        (address token, IBondingCurve curve) = _launch(1 ether);
        assertGt(IERC20(token).balanceOf(creator), 0, "creator got dev buy");
        assertEq(address(factory).balance, 0, "no HYPE stuck in factory");
        assertEq(IERC20(WHYPE).balanceOf(address(factory)), 0, "no WHYPE stuck in factory");
        assertEq(curve.quoteToken(), WHYPE);
        // initial MC is ~50 HYPE, slightly higher after the dev buy
        assertGt(curve.getMarketCap(), INITIAL_MC);
        assertLt(curve.getMarketCap(), INITIAL_MC + 3 ether);
    }

    function test_createRejectsMismatchedNativeValue() public onlyFork {
        vm.prank(creator);
        vm.expectRevert(LaunchpadFactory.Factory__NativeValueMismatch.selector);
        factory.createTokenAndBuy{value: 1 ether}(_params(10000), 2 ether, 0);
    }

    function test_createRejectsInvalidPoolFee() public onlyFork {
        vm.prank(creator);
        vm.expectRevert(LaunchpadFactory.Factory__InvalidPoolFee.selector);
        factory.createToken(_params(1_000_000));
    }

    // ─── Trade on the curve with native HYPE ─────────────────────────────────

    function test_routerBuyAndSellOnCurve() public onlyFork {
        (address token,) = _launch(0);

        vm.prank(trader);
        uint256 got = router.buy{value: 5 ether}(token, 1, block.timestamp + 60);
        assertEq(IERC20(token).balanceOf(trader), got);

        uint256 hypeBefore = trader.balance;
        vm.startPrank(trader);
        IERC20(token).approve(address(router), got);
        uint256 out = router.sell(token, got, 1, block.timestamp + 60);
        vm.stopPrank();

        assertEq(trader.balance - hypeBefore, out, "seller received native HYPE");
        assertGt(out, 4.8 ether, "round trip loses only fees");
        assertLt(out, 5 ether);
        assertEq(address(router).balance, 0);
        assertEq(IERC20(WHYPE).balanceOf(address(router)), 0);
    }

    function test_routerRejectsStrayNative() public onlyFork {
        vm.prank(trader);
        (bool ok,) = address(router).call{value: 1 ether}("");
        assertFalse(ok);
    }

    // ─── Graduation pool can't be hijacked ───────────────────────────────────

    function test_attackerCannotPreInitializePool() public onlyFork {
        (address token,) = _launch(0);

        // control: the same PoolManager accepts a pool without our hook, so the revert below is the gate
        PoolKey memory open = _poolKey(token);
        open.hooks = IHooks(address(0));
        vm.prank(attacker);
        IPoolManager(POOL_MANAGER).initialize(open, uint160(1 << 96));

        vm.prank(attacker);
        vm.expectRevert();
        IPoolManager(POOL_MANAGER).initialize(_poolKey(token), uint160(1 << 96));
    }

    function test_attackerCannotCreatePoolThroughAdapter() public onlyFork {
        (address token,) = _launch(0);
        vm.prank(attacker);
        router.buy{value: 1 ether}(token, 1, block.timestamp + 60);

        vm.startPrank(attacker);
        IERC20(token).approve(address(adapter), type(uint256).max);
        vm.expectRevert(UniswapV4Adapter.UniswapV4Adapter__Unauthorized.selector);
        adapter.createPoolAndAddLiquidity(IDexAdapter.AddLiquidityParams({
            token: token, quoteToken: WHYPE, tokenAmount: 1 ether, quoteAmount: 0,
            feeTier: 10000, sqrtPriceX96: uint160(1 << 96), lpRecipient: attacker, deadline: block.timestamp
        }));
        vm.stopPrank();
    }

    // ─── Graduation to Uniswap v4, then trading on the pool ──────────────────

    function test_graduatesToUniswapV4AndTradesAfter() public onlyFork {
        (address token, IBondingCurve curve) = _launch(1 ether);

        // keep buying until the curve migrates
        uint256 lastPrice;
        for (uint256 i; i < 40 && curve.status() == IBondingCurve.Status.BONDING; i++) {
            lastPrice = curve.getCurrentPrice();
            vm.prank(trader);
            router.buy{value: 10 ether}(token, 1, block.timestamp + 60);
        }
        assertEq(uint8(curve.status()), uint8(IBondingCurve.Status.GRADUATED), "graduated");
        MigrationManager.TokenMigrationInfo memory info = migrationManager.getTokenInfo(token);
        assertTrue(info.migrated);

        // the pool holds the migrated liquidity
        assertGt(IERC20(token).balanceOf(POOL_MANAGER), 150_000_000 ether, "20% reserve in pool");
        assertGt(IERC20(WHYPE).balanceOf(POOL_MANAGER), 100 ether, "raised HYPE in pool");
        assertEq(IERC20(token).balanceOf(address(curve)), 0);

        // post-graduation buy through the router: price within 15% of the last curve price
        uint256 spend = 1 ether;
        vm.prank(trader);
        uint256 got = router.buy{value: spend}(token, 1, block.timestamp + 60);
        uint256 poolPrice = (spend * 1e18) / got; // HYPE per token, 1e18 scale
        assertApproxEqRel(poolPrice, lastPrice, 0.15e18, "pool price continues the curve");

        // and sell back for native HYPE
        uint256 before = trader.balance;
        vm.startPrank(trader);
        IERC20(token).approve(address(router), got);
        uint256 out = router.sell(token, got, 1, block.timestamp + 60);
        vm.stopPrank();
        assertEq(trader.balance - before, out);
        assertGt(out, 0.95 ether);
    }

    // ─── Fees ────────────────────────────────────────────────────────────────

    function test_creatorPicksTwoPercentRoyalty() public onlyFork {
        vm.prank(creator);
        (address token,,) = factory.createTokenAndBuy(_params(10000, 200), 0, 0);
        vm.warp(block.timestamp + 10);
        vm.prank(trader);
        router.buy{value: 100 ether}(token, 1, block.timestamp + 60);
        assertEq(feeManager.claimableCreatorFees(token, creator), 2 ether, "2% of 100 HYPE");
        assertEq(feeManager.claimableProtocolFees(token), 0.3 ether, "protocol stays 0.3%");
    }

    function test_royaltyAboveCapReverts() public onlyFork {
        vm.prank(creator);
        vm.expectRevert(LaunchpadFactory.Factory__CreatorFeeTooHigh.selector);
        factory.createToken(_params(10000, 201));
    }

    function test_zeroRoyaltyLaunch() public onlyFork {
        vm.prank(creator);
        (address token,,) = factory.createTokenAndBuy(_params(10000, 0), 0, 0);
        vm.warp(block.timestamp + 10);
        vm.prank(trader);
        router.buy{value: 10 ether}(token, 1, block.timestamp + 60);
        assertEq(feeManager.claimableCreatorFees(token, creator), 0);
    }

    function test_creatorClaimsFeesInWhype() public onlyFork {
        (address token,) = _launch(0);
        vm.prank(trader);
        router.buy{value: 100 ether}(token, 1, block.timestamp + 60);

        uint256 claimable = feeManager.claimableCreatorFees(token, creator);
        assertEq(claimable, 0.7 ether, "0.7% of 100 HYPE");
        vm.prank(creator);
        feeManager.claimCreatorFees(token);
        assertEq(IERC20(WHYPE).balanceOf(creator), 0.7 ether);
    }
}
