// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IBondingCurve} from "./interfaces/IBondingCurve.sol";
import {UniswapV4Adapter} from "./adapters/UniswapV4Adapter.sol";
import {MigrationManager} from "./MigrationManager.sol";

interface IWrappedNativeToken {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
}

interface ILaunchpadFactoryView {
    function getCurve(address token) external view returns (address);
}

/// @title NativeRouter
/// @notice Lets traders use native HYPE for LOCKEY tokens whose quote asset is WHYPE.
///         Before graduation it trades on the bonding curve, after graduation on the
///         Uniswap v4 pool through the LOCKEY adapter. Holds no funds between calls.
contract NativeRouter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    error Router__ZeroAmount();
    error Router__UnknownToken();
    error Router__WrongQuote();
    error Router__NativeTransferFailed();
    error Router__SlippageExceeded(uint256 got, uint256 minimum);
    error Router__DeadlineExpired();
    error Router__OnlyWrappedNative();

    event NativeBuy(address indexed token, address indexed buyer, uint256 nativeIn, uint256 tokensOut, bool graduated);
    event NativeSell(address indexed token, address indexed seller, uint256 tokensIn, uint256 nativeOut, bool graduated);

    address public immutable wrappedNative;
    ILaunchpadFactoryView public immutable factory;
    MigrationManager public immutable migrationManager;
    UniswapV4Adapter public immutable adapter;

    constructor(address wrappedNative_, address factory_, address migrationManager_, address adapter_) {
        wrappedNative = wrappedNative_;
        factory = ILaunchpadFactoryView(factory_);
        migrationManager = MigrationManager(migrationManager_);
        adapter = UniswapV4Adapter(adapter_);
    }

    /// @dev Only WHYPE unwraps send native here; anything else would be stranded.
    receive() external payable {
        if (msg.sender != wrappedNative) revert Router__OnlyWrappedNative();
    }

    /// @notice Buy `token` with msg.value HYPE.
    function buy(address token, uint256 minTokensOut, uint256 deadline)
        external
        payable
        nonReentrant
        returns (uint256 tokensOut)
    {
        if (msg.value == 0) revert Router__ZeroAmount();
        if (block.timestamp > deadline) revert Router__DeadlineExpired();
        (IBondingCurve curve, bool graduated, uint24 feeTier) = _route(token);

        IWrappedNativeToken(wrappedNative).deposit{value: msg.value}();

        if (!graduated) {
            IERC20(wrappedNative).forceApprove(address(curve), msg.value);
            // buyFor checks minTokensOut and sends the tokens straight to the buyer
            tokensOut = curve.buyFor(msg.value, minTokensOut, deadline, msg.sender);
        } else {
            IERC20(wrappedNative).forceApprove(address(adapter), msg.value);
            tokensOut = adapter.swap(wrappedNative, token, feeTier, msg.value, minTokensOut, msg.sender);
        }
        emit NativeBuy(token, msg.sender, msg.value, tokensOut, graduated);
    }

    /// @notice Sell `tokenAmountIn` of `token` for HYPE. Requires token approval to this router.
    function sell(address token, uint256 tokenAmountIn, uint256 minNativeOut, uint256 deadline)
        external
        nonReentrant
        returns (uint256 nativeOut)
    {
        if (tokenAmountIn == 0) revert Router__ZeroAmount();
        if (block.timestamp > deadline) revert Router__DeadlineExpired();
        (IBondingCurve curve, bool graduated, uint24 feeTier) = _route(token);

        IERC20(token).safeTransferFrom(msg.sender, address(this), tokenAmountIn);

        if (!graduated) {
            IERC20(token).forceApprove(address(curve), tokenAmountIn);
            nativeOut = curve.sell(tokenAmountIn, minNativeOut, deadline);
        } else {
            IERC20(token).forceApprove(address(adapter), tokenAmountIn);
            nativeOut = adapter.swap(token, wrappedNative, feeTier, tokenAmountIn, minNativeOut, address(this));
        }
        if (nativeOut < minNativeOut) revert Router__SlippageExceeded(nativeOut, minNativeOut);

        IWrappedNativeToken(wrappedNative).withdraw(nativeOut);
        (bool ok,) = msg.sender.call{value: nativeOut}("");
        if (!ok) revert Router__NativeTransferFailed();
        emit NativeSell(token, msg.sender, tokenAmountIn, nativeOut, graduated);
    }

    function _route(address token) internal view returns (IBondingCurve curve, bool graduated, uint24 feeTier) {
        address curveAddr = factory.getCurve(token);
        if (curveAddr == address(0)) revert Router__UnknownToken();
        curve = IBondingCurve(curveAddr);
        if (curve.quoteToken() != wrappedNative) revert Router__WrongQuote();
        MigrationManager.TokenMigrationInfo memory info = migrationManager.getTokenInfo(token);
        graduated = info.migrated;
        feeTier = info.feeTier;
    }
}
