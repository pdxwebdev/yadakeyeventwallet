// SPDX-License-Identifier: YadaCoin Open Source License (YOSL) v1.1
pragma solidity 0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IUniswapV2Router02 {
    function factory() external view returns (address);

    function getAmountsOut(uint256 amountIn, address[] calldata path)
        external
        view
        returns (uint256[] memory amounts);

    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts);
}

interface IUniswapV2Factory {
    function getPair(address tokenA, address tokenB)
        external
        view
        returns (address pair);
}

interface IUniswapV2Pair {
    function getReserves()
        external
        view
        returns (
            uint112 reserve0,
            uint112 reserve1,
            uint32 blockTimestampLast
        );

    function token0() external view returns (address);
}

/// @notice Routes the bridge's USDC -> WYDA relay swap through Uniswap V2.
/// @dev Exposes the same swapUsdcForWyda interface the Bridge already calls,
/// so the deployed Bridge does not need to be upgraded.
contract UniswapV2SwapAdapter {
    using SafeERC20 for IERC20;

    address public immutable router;
    address public immutable usdc;
    address public immutable wyda;
    address public immutable factory;

    constructor(address router_, address usdc_, address wyda_) {
        require(router_ != address(0), "router");
        require(usdc_ != address(0) && wyda_ != address(0), "token");
        require(usdc_ != wyda_, "same token");
        router = router_;
        usdc = usdc_;
        wyda = wyda_;
        factory = IUniswapV2Router02(router_).factory();
    }

    /// @notice Pulls USDC from the caller, swaps it on Uniswap V2, and sends
    /// the WYDA output directly to the caller.
    function swapUsdcForWyda(uint256 amountIn, uint256 minOut)
        external
        returns (uint256 amountOut)
    {
        require(amountIn > 0, "amount");

        IERC20(usdc).safeTransferFrom(msg.sender, address(this), amountIn);
        IERC20(usdc).forceApprove(router, amountIn);

        address[] memory path = new address[](2);
        path[0] = usdc;
        path[1] = wyda;

        uint256[] memory amounts = IUniswapV2Router02(router)
            .swapExactTokensForTokens(
                amountIn,
                minOut,
                path,
                msg.sender,
                block.timestamp
            );

        amountOut = amounts[amounts.length - 1];
        IERC20(usdc).forceApprove(router, 0);
    }

    function quoteUsdcForWyda(uint256 amountIn)
        external
        view
        returns (uint256)
    {
        address[] memory path = new address[](2);
        path[0] = usdc;
        path[1] = wyda;
        uint256[] memory amounts = IUniswapV2Router02(router).getAmountsOut(
            amountIn,
            path
        );
        return amounts[amounts.length - 1];
    }

    function pair() public view returns (address) {
        return IUniswapV2Factory(factory).getPair(usdc, wyda);
    }

    function reserves()
        public
        view
        returns (uint256 usdcReserve, uint256 wydaReserve)
    {
        address pairAddress = pair();
        if (pairAddress == address(0)) return (0, 0);

        (uint112 reserve0, uint112 reserve1, ) = IUniswapV2Pair(pairAddress)
            .getReserves();
        if (IUniswapV2Pair(pairAddress).token0() == usdc) {
            return (uint256(reserve0), uint256(reserve1));
        }
        return (uint256(reserve1), uint256(reserve0));
    }

    function reserveUsdc() external view returns (uint256) {
        (uint256 reserve, ) = reserves();
        return reserve;
    }

    function reserveWyda() external view returns (uint256) {
        (, uint256 reserve) = reserves();
        return reserve;
    }
}
