// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {FeeManager} from "../src/FeeManager.sol";
import {MigrationManager} from "../src/MigrationManager.sol";
import {UniswapV4Adapter} from "../src/adapters/UniswapV4Adapter.sol";
import {LockeyPoolGate} from "../src/adapters/LockeyPoolGate.sol";
import {LaunchpadFactory} from "../src/LaunchpadFactory.sol";
import {NativeRouter} from "../src/NativeRouter.sol";

/// @title DeployElysium
/// @notice LOCKEY launchpad on Elysium (chain 99901, gas HYPE). Quote asset = WHYPE,
///         traders use native HYPE through NativeRouter, graduation goes to Uniswap v4.
///
/// CURVE SIZING (quote = WHYPE, 18 decimals; ~$71/HYPE on 13 Nov 2026):
///   initial MC   I = 50 HYPE   (~$3.5k)
///   graduation   G = 650 HYPE  (~$46k), G/I = 13
///   raised at graduation Q = sqrt(I*G) - I ≈ 130 HYPE, ≈72% of the curve sold.
///   G/I ≈ 13.1 makes the v4 pool price (Q / 20% supply) equal the last curve price,
///   so there is no jump for arbitrage at migration.
contract DeployElysium is Script {
    address constant ELYSIUM_WHYPE = 0xbA876237B0F021A6c6D852d6c26E107997cC5E81;
    address constant ELYSIUM_POOL_MANAGER = 0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1;
    address constant ELYSIUM_POSITION_MANAGER = 0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;

    uint160 constant HOOK_FLAG_MASK = uint160((1 << 14) - 1);
    uint160 constant BEFORE_INITIALIZE_FLAG = 1 << 13;

    uint256 constant VIRTUAL_TOKEN_PER_BILLION = 1_000_000_000 * 1e18;
    uint256 constant DEFAULT_INITIAL_MC = 50 * 1e18;
    uint256 constant DEFAULT_GRAD_MC = 650 * 1e18;
    uint256 constant DEFAULT_MAX_CREATOR_FEE_BPS = 200; // creators pick 0-2% at launch
    uint256 constant DEFAULT_PROTOCOL_FEE_BPS = 30;

    struct Deployed {
        LockeyPoolGate gate;
        UniswapV4Adapter adapter;
        FeeManager feeManager;
        MigrationManager migrationManager;
        LaunchpadFactory factory;
        NativeRouter router;
    }

    function run() external returns (Deployed memory d) {
        address whype = vm.envOr("WHYPE_ADDRESS", ELYSIUM_WHYPE);
        address poolManager = vm.envOr("UNISWAP_V4_POOL_MANAGER", ELYSIUM_POOL_MANAGER);
        address positionManager = vm.envOr("UNISWAP_V4_POSITION_MANAGER", ELYSIUM_POSITION_MANAGER);
        uint256 initialMc = vm.envOr("INITIAL_MARKET_CAP", DEFAULT_INITIAL_MC);
        uint256 gradMc = vm.envOr("GRADUATION_MARKET_CAP", DEFAULT_GRAD_MC);
        uint256 creatorBps = vm.envOr("MAX_CREATOR_FEE_BPS", DEFAULT_MAX_CREATOR_FEE_BPS);
        uint256 protocolBps = vm.envOr("PROTOCOL_FEE_BPS", DEFAULT_PROTOCOL_FEE_BPS);

        require(poolManager.code.length > 0, "no Uniswap v4 PoolManager on this chain");
        require(whype.code.length > 0, "no WHYPE on this chain");
        require(CREATE2_DEPLOYER.code.length > 0, "no CREATE2 deployer on this chain");

        vm.startBroadcast();
        address deployer = tx.origin;
        address treasury = vm.envOr("PROTOCOL_FEE_RECIPIENT", deployer);

        // 1. Pool gate hook at an address carrying only the BEFORE_INITIALIZE flag
        bytes32 salt = _mineGateSalt(deployer);
        d.gate = new LockeyPoolGate{salt: salt}(deployer);
        require(uint160(address(d.gate)) & HOOK_FLAG_MASK == BEFORE_INITIALIZE_FLAG, "gate address flags");

        // 2. Adapter, then wire the gate to it
        d.adapter = new UniswapV4Adapter(poolManager, positionManager, PERMIT2, address(d.gate));
        d.gate.setAdapter(address(d.adapter));

        // 3. Fee + migration managers, adapter only accepts pool creation from the migration manager
        d.feeManager = new FeeManager(deployer);
        d.migrationManager = new MigrationManager(deployer, address(d.adapter));
        d.adapter.setMigrationManager(address(d.migrationManager));

        // 4. Factory
        d.factory = new LaunchpadFactory(
            deployer,
            address(d.feeManager),
            address(d.migrationManager),
            whype,
            treasury,
            creatorBps,
            protocolBps,
            initialMc, // virtual quote per 1B supply = initial market cap
            VIRTUAL_TOKEN_PER_BILLION,
            initialMc,
            gradMc
        );
        d.factory.setWrappedNative(whype);
        d.feeManager.transferOwnership(address(d.factory));
        d.migrationManager.transferOwnership(address(d.factory));

        // 5. Native HYPE router for buy/sell
        d.router = new NativeRouter(whype, address(d.factory), address(d.migrationManager), address(d.adapter));

        vm.stopBroadcast();

        console2.log("=== LOCKEY on Elysium ===");
        console2.log("NEXT_PUBLIC_ELY_FACTORY=", address(d.factory));
        console2.log("NEXT_PUBLIC_ELY_ROUTER=", address(d.router));
        console2.log("NEXT_PUBLIC_ELY_FEE_MANAGER=", address(d.feeManager));
        console2.log("NEXT_PUBLIC_ELY_MIGRATION_MANAGER=", address(d.migrationManager));
        console2.log("NEXT_PUBLIC_ELY_ADAPTER=", address(d.adapter));
        console2.log("NEXT_PUBLIC_ELY_POOL_GATE=", address(d.gate));
        console2.log("NEXT_PUBLIC_ELY_DEPLOY_BLOCK=", block.number);
    }

    function _mineGateSalt(address admin) internal pure returns (bytes32) {
        bytes32 initCodeHash = keccak256(abi.encodePacked(type(LockeyPoolGate).creationCode, abi.encode(admin)));
        for (uint256 i = 0; i < 500_000; i++) {
            bytes32 salt = bytes32(i);
            address predicted = address(
                uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), CREATE2_DEPLOYER, salt, initCodeHash))))
            );
            if (uint160(predicted) & HOOK_FLAG_MASK == BEFORE_INITIALIZE_FLAG) return salt;
        }
        revert("no gate salt found");
    }
}
