// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";

/// @title LockeyPoolGate
/// @notice Uniswap v4 hook whose only job is to let the LOCKEY adapter be the one
///         that initializes a graduation pool.
///
/// WHY:
///   Token addresses are public from the moment a curve launches. Without a gate,
///   anyone could initialize the (token, quote, fee, tickSpacing, no-hook) pool at a
///   bogus price before graduation. The migration would then either revert forever
///   (curve stuck) or deposit liquidity at the attacker's price (liquidity drained).
///
/// The hook address must carry exactly the BEFORE_INITIALIZE flag (bit 13) in its
/// low 14 bits, so it is deployed through CREATE2 with a mined salt. Every other
/// callback is disabled by the address flags and is never called by the PoolManager.
contract LockeyPoolGate is IHooks {
    error PoolGate__Unauthorized();
    error PoolGate__AdapterAlreadySet();
    error PoolGate__ZeroAddress();
    error PoolGate__HookNotImplemented();

    event AdapterSet(address indexed adapter);

    /// @notice Account allowed to set the adapter once (the deployer).
    address public immutable admin;

    /// @notice The only address allowed to initialize pools that use this hook.
    address public adapter;

    constructor(address admin_) {
        if (admin_ == address(0)) revert PoolGate__ZeroAddress();
        admin = admin_;
    }

    /// @notice One-time wiring: the adapter is deployed after the hook (it stores the hook address).
    function setAdapter(address adapter_) external {
        if (msg.sender != admin) revert PoolGate__Unauthorized();
        if (adapter != address(0)) revert PoolGate__AdapterAlreadySet();
        if (adapter_ == address(0)) revert PoolGate__ZeroAddress();
        adapter = adapter_;
        emit AdapterSet(adapter_);
    }

    function beforeInitialize(address sender, PoolKey calldata, uint160) external view override returns (bytes4) {
        if (sender != adapter || adapter == address(0)) revert PoolGate__Unauthorized();
        return IHooks.beforeInitialize.selector;
    }

    // ─── Disabled callbacks (flags not set in the hook address) ───────────────

    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure override returns (bytes4) {
        revert PoolGate__HookNotImplemented();
    }

    function beforeAddLiquidity(address, PoolKey calldata, IPoolManager.ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        override
        returns (bytes4)
    {
        revert PoolGate__HookNotImplemented();
    }

    function afterAddLiquidity(
        address,
        PoolKey calldata,
        IPoolManager.ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure override returns (bytes4, BalanceDelta) {
        revert PoolGate__HookNotImplemented();
    }

    function beforeRemoveLiquidity(address, PoolKey calldata, IPoolManager.ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        override
        returns (bytes4)
    {
        revert PoolGate__HookNotImplemented();
    }

    function afterRemoveLiquidity(
        address,
        PoolKey calldata,
        IPoolManager.ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure override returns (bytes4, BalanceDelta) {
        revert PoolGate__HookNotImplemented();
    }

    function beforeSwap(address, PoolKey calldata, IPoolManager.SwapParams calldata, bytes calldata)
        external
        pure
        override
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        revert PoolGate__HookNotImplemented();
    }

    function afterSwap(address, PoolKey calldata, IPoolManager.SwapParams calldata, BalanceDelta, bytes calldata)
        external
        pure
        override
        returns (bytes4, int128)
    {
        revert PoolGate__HookNotImplemented();
    }

    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        override
        returns (bytes4)
    {
        revert PoolGate__HookNotImplemented();
    }

    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        override
        returns (bytes4)
    {
        revert PoolGate__HookNotImplemented();
    }
}
