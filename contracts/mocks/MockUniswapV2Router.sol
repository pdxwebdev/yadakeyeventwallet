// SPDX-License-Identifier: YadaCoin Open Source License (YOSL) v1.1
pragma solidity 0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract MockUniswapV2Factory {
    mapping(address => mapping(address => address)) private _pairs;

    function setPair(address tokenA, address tokenB, address pair) external {
        _pairs[tokenA][tokenB] = pair;
        _pairs[tokenB][tokenA] = pair;
    }

    function getPair(address tokenA, address tokenB)
        external
        view
        returns (address)
    {
        return _pairs[tokenA][tokenB];
    }
}

contract MockUniswapV2Router {
    address public factory;
    uint256 public rateNumerator = 2;
    uint256 public rateDenominator = 1;

    constructor(address factory_) {
        factory = factory_;
    }

    function setRate(uint256 numerator, uint256 denominator) external {
        require(denominator != 0, "denominator");
        rateNumerator = numerator;
        rateDenominator = denominator;
    }

    function amountOut(uint256 amountIn) public view returns (uint256) {
        return (amountIn * rateNumerator) / rateDenominator;
    }

    function getAmountsOut(uint256 amountIn, address[] calldata path)
        external
        view
        returns (uint256[] memory amounts)
    {
        require(path.length == 2, "path");
        amounts = new uint256[](2);
        amounts[0] = amountIn;
        amounts[1] = amountOut(amountIn);
    }

    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256
    ) external returns (uint256[] memory amounts) {
        require(path.length == 2, "path");
        uint256 out = amountOut(amountIn);
        require(out >= amountOutMin, "minOut");

        require(
            IERC20(path[0]).transferFrom(msg.sender, address(this), amountIn),
            "in"
        );
        require(IERC20(path[1]).transfer(to, out), "out");

        amounts = new uint256[](2);
        amounts[0] = amountIn;
        amounts[1] = out;
    }
}
