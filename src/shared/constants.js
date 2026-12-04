import { ethers } from "ethers";
import BridgeArtifact from "../utils/abis/Bridge.json";
import KeyLogRegistryArtifact from "../utils/abis/KeyLogRegistry.json";
import WrappedTokenArtifact from "../utils/abis/WrappedToken.json";
import WrappedNativeTokenArtifact from "../utils/abis/WrappedNativeToken.json";
import MockERC20Artifact from "../utils/abis/MockERC20.json";
import AgentRegistryArtifact from "../utils/abis/AgentRegistry.json";
import baseDeployment from "./baseDeployment.json";
export const BRIDGE_ABI = BridgeArtifact.abi;
export const BRIDGE_UPGRADE_ABI = BridgeArtifact.abi;
export const KEYLOG_REGISTRY_ABI = KeyLogRegistryArtifact.abi;
export const KEYLOG_REGISTRY_UPGRADE_ABI = KeyLogRegistryArtifact.abi;
export const WRAPPED_TOKEN_ABI = WrappedTokenArtifact.abi;
export const WRAPPED_TOKEN_UPGRADE_ABI = WrappedTokenArtifact.abi;
export const WRAPPED_NATIVE_TOKEN_ABI = WrappedNativeTokenArtifact.abi;
export const ERC20_ABI = MockERC20Artifact.abi;
export const ERC20_UPGRADE_ABI = MockERC20Artifact.abi;
export const AGENT_REGISTRY_ABI = AgentRegistryArtifact.abi;

export const DEPLOY_ENV = "mainnet"; //import.meta.env.VITE_DEPLOY_ENV;
export const bscProvider =
  DEPLOY_ENV === "mainnet"
    ? new ethers.JsonRpcProvider(
        "https://bsc-dataseed1.binance.org/", // BSC Mainnet RPC URL
        {
          chainId: 56, // BSC Mainnet chain ID
          name: "mainnet",
        },
        { batchMaxCount: 1 }
      )
    : DEPLOY_ENV === "testnet"
    ? new ethers.JsonRpcProvider(
        "https://data-seed-prebsc-1-s1.binance.org:8545/",
        {
          chainId: 97,
          name: "testnet",
        },
        { batchMaxCount: 1 }
      )
    : new ethers.JsonRpcProvider("http://127.0.0.1:8545/", {
        chainId: 31337,
        name: "hardhat",
      });
export const BASE_RPC_URL = import.meta.env.DEV
  ? `${window.location.origin}/base-rpc`
  : "https://mainnet.base.org";
export const baseProvider = new ethers.JsonRpcProvider(
  BASE_RPC_URL,
  { chainId: 8453, name: "base" }
);
export let localProvider = baseProvider;
export const setLocalProviderForChain = (chain) => {
  localProvider = chain?.id === "bsc" ? bscProvider : chain?.id === "base" ? baseProvider : localProvider;
};
export let localSwapProvider =
  DEPLOY_ENV === "mainnet"
    ? new ethers.JsonRpcProvider(
        "https://bscrpc.pancakeswap.finance/", // BSC Mainnet RPC URL
        {
          chainId: 56, // BSC Mainnet chain ID
          name: "mainnet",
        },
        { batchMaxCount: 1 }
      )
    : DEPLOY_ENV === "testnet"
    ? new ethers.JsonRpcProvider(
        "https://data-seed-prebsc-1-s1.binance.org:8545/",
        {
          chainId: 97,
          name: "testnet",
        },
        { batchMaxCount: 1 }
      )
    : new ethers.JsonRpcProvider("http://127.0.0.1:8545/", {
        chainId: 31337,
        name: "hardhat",
      });

export const HARDHAT_MNEMONIC =
  "test test test test test test test test test test test junk";

const BSC_CHAIN =
  DEPLOY_ENV === "mainnet"
    ? {
        id: "bsc",
        name: "Binance Smart Chain (BSC)",
        chainId: 56, // BSC Mainnet
        isBridge: true,
        providerUrl: "https://bsc-dataseed1.binance.org/", // BSC Mainnet RPC URL
        hardwareInstruction: "Select BSC on your device.",
        color: "yellow",
        isKeyEventLog: true,
      }
    : DEPLOY_ENV === "testnet"
    ? {
        id: "bsc",
        name: "Binance Smart Chain (BSC)",
        chainId: 97, // BSC testnet
        isBridge: true, // Replace with actual BSC bridge address
        providerUrl: "https://data-seed-prebsc-1-s1.binance.org:8545", // BSC RPC URL
        hardwareInstruction: "Select BSC on your device.",
        color: "yellow",
        isKeyEventLog: true,
      }
    : {
        id: "bsc",
        name: "Binance Smart Chain (BSC)",
        chainId: 31337, // BSC mainnet
        isBridge: true, // Replace with actual BSC bridge address
        providerUrl: "http://localhost:8545", // BSC RPC URL,
        hardwareInstruction: "Select BSC on your device.",
        color: "yellow",
        isKeyEventLog: true,
      };

export const BLOCKCHAINS = [
  {
    id: "base",
    name: "Base (Coinbase)",
    chainId: 8453,
    isBridge: true,
    providerUrl: BASE_RPC_URL,
    hardwareInstruction: "Select Base on your device.",
    color: "blue",
    isKeyEventLog: true,
  },
  BSC_CHAIN,
  {
    id: "btc",
    name: "Bitcoin",
    chainId: 657, // Ethereum mainnet
    providerUrl: "https://blockchain.info", // Ethereum RPC URL
    hardwareInstruction: "Bitcoin coming soon!",
    color: "orange",
    isKeyEventLog: false,
    disabled: true,
  },
  // {
  //   id: 'eth',
  //   name: 'Ethereum',
  //   chainId: 1, // Ethereum mainnet
  //   bridgeAddress: contractAddresses.bridgeAddress, // Replace with actual ETH bridge address
  //   keyLogRegistryAddress: '0xYourETHKeyLogRegistryAddressHere',
  //   providerUrl: 'https://mainnet.infura.io/v3/YOUR_INFURA_KEY', // Ethereum RPC URL
  // },
  {
    id: "yda",
    name: "YadaCoin",
    chainId: 657, // Ethereum mainnet
    providerUrl: "https://yadacoin.io", // Ethereum RPC URL
    hardwareInstruction: "Select YadaCoin on your device.",
    color: "teal",
    isKeyEventLog: true,
  },
];

export const chainById = (chainOrId) =>
  typeof chainOrId === "string"
    ? BLOCKCHAINS.find((chain) => chain.id === chainOrId)
    : chainOrId;

export const providerForChain = (chainOrId) => {
  const id =
    typeof chainOrId === "string" ? chainOrId : chainOrId?.id;
  if (id === "bsc") return bscProvider;
  if (id === "base") return baseProvider;
  return localProvider;
};

export const baseAddresses = {
  keyLogRegistryAddress:
    baseDeployment.keyLogRegistryAddress ||
    "0x9E47882d784c17cD7b91dad45F2A97e461DEE117",
  bridgeAddress:
    baseDeployment.bridgeAddress ||
    "0x862187E6038139d68D3A2eAdD2098368f414dB57",
  wrappedTokenImplementation:
    baseDeployment.wrappedTokenImplementation ||
    "0x6CAD92725F3DD4E12108DEa5144Dbc0B2a3e30F6",
  beaconAddress:
    baseDeployment.beaconAddress ||
    "0x139603E3a036Ea45E9c891fbb38c19e93358c0fd",
  factoryAddress: baseDeployment.factoryAddress || "",
  yadaERC20Address:
    baseDeployment.yadaERC20Address ||
    "0x1E9c172610b6251A1e3Bf916b9Ea47f506072651",
  poolAddress:
    baseDeployment.poolAddress ||
    "0x7beCd9Bbe91DE47eD60da5DE70eb280f947Dd44B",
  usdcAddress:
    baseDeployment.usdcAddress ||
    "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  uniswapV2RouterAddress:
    baseDeployment.uniswapV2RouterAddress ||
    "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24",
  uniswapV2FactoryAddress:
    baseDeployment.uniswapV2FactoryAddress ||
    "0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6",
  // Set by scripts/migrateBaseUniswapV2.js after the adapter is deployed.
  swapAdapterAddress: baseDeployment.swapAdapterAddress || "",
  // Discovered at runtime from the factory; set after the pair is created.
  uniswapV2PairAddress: baseDeployment.uniswapV2PairAddress || "",
  // Set by scripts/deployBaseBridgeFix.js after the replacement bridge is live.
  legacyBridgeAddress:
    baseDeployment.legacyBridgeAddress ||
    "0x762D33a4cc7cCd3102028eab25D1Fb73Beae5cB2",
  wrappedWydaAddress:
    baseDeployment.wrappedWydaAddress ||
    "0x0842f69c42817CB14F4C6dc923289C159fd9e28e",
  wrappedUsdcAddress:
    baseDeployment.wrappedUsdcAddress ||
    "0x23b5dd0Cc40298ad7Cd54ACB07eE0906A7baD136",
  bridgeStartBlock: baseDeployment.bridgeStartBlock || 65787041,
  configured: true,
};

export const addressesForChain = (chainId) =>
  chainId === "base" ? baseAddresses : addresses;

export const addresses =
  DEPLOY_ENV === "mainnet"
    ? {
        keyLogRegistryAddress: "0xaF230c7BE49a9ce41e5592B40833a8e6dc4dd484",
        bridgeAddress: "0xFFedae898798aeb9Ba54A320639A56F33868Dc46",
        wrappedTokenImplementation:
          "0x191E7A36214186d90aD827d9769a053539D0C76D",
        beaconAddress: "0x51E38E4CA68734BC35587af5a10A7C80c674f3B5",
        factoryAddress: "0xAa5e83c729A4411871D08310BE0b1125DB3a2C8d",
        yadaERC20Address: "0xD84B7E8b295d9Fa9656527AC33Bf4F683aE7d2C4",
        agentRegistryAddress: "", // Set after deploying AgentRegistry to BSC mainnet
        yadaPriceMarketAddress: "", // Set after deploying YadaPriceMarket to BSC mainnet
        yadaMarginVaultAddress: "", // Set after deploying YadaMarginVault to BSC mainnet
        configured: true,
      }
    : {
        keyLogRegistryAddress: "0x37c3dBF6c28abEAf4D21c66F9D47347bDf4f0D70",
        bridgeAddress: "0x21383ed1D118b5D691d19716a72e806D8Cc3947A",
        wrappedTokenImplementation:
          "0x47E7FE3537013E069c9BbA828288541f1c2a3f55",
        beaconAddress: "0x554A1c97a049F1d442cc876d569eB55737a4DCdc",
        factoryAddress: "0x76E9E0Fd7F1EeBA70221990E82BD4cD89c3C43BA",
        yadaERC20Address: "0x6147dBD0980f3203c14BCD667F547c1264911d7d",
        agentRegistryAddress: "", // Set after deploying AgentRegistry to BSC testnet
        yadaPriceMarketAddress: "0x0165878A594ca255338adfa4d48449f69242Eb8F",
        yadaMarginVaultAddress: "0x9A676e781A523b5d0C0e43731313A708CB607508",
        configured: true,
      };

export const deployed = true;

export const nativeTokenForChain = (chainId) => {
  if (chainId === "bsc") {
    return {
      address: ethers.ZeroAddress,
      name: "Binance Coin",
      symbol: "BNB",
      decimals: 18,
    };
  }
  if (chainId === "base") {
    return {
      address: ethers.ZeroAddress,
      name: "Ether",
      symbol: "ETH",
      decimals: 18,
    };
  }
  return null;
};

export const knownTokensForChain = (chainId) => {
  if (chainId === "base") {
    return [
      {
        address: baseAddresses.yadaERC20Address,
        name: "Wrapped YadaCoin",
        symbol: "WYDA",
        decimals: 18,
      },
      {
        address: baseAddresses.usdcAddress,
        name: "USD Coin",
        symbol: "USDC",
        decimals: 6,
      },
    ];
  }
  if (chainId === "bsc") {
    return [
      {
        address: addresses.yadaERC20Address,
        name: "Wrapped YadaCoin",
        symbol: "WYDA",
        decimals: 18,
      },
    ];
  }
  return [];
};

export const tokensForChain = (chainId) => {
  if (!["base", "bsc"].includes(chainId)) return [];
  return [
    ...(nativeTokenForChain(chainId) ? [nativeTokenForChain(chainId)] : []),
    ...knownTokensForChain(chainId),
  ];
};

export const PANCAKE_ROUTER_ADDRESS =
  "0x10ED43C718714eb63d5aA57B78B54704E256024E"; // PancakeSwap V2 Router
export const USDT_ADDRESS =
  DEPLOY_ENV === "mainnet" || DEPLOY_ENV === "testnet"
    ? "0x55d398326f99059fF775485246999027B3197955"
    : "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512"; // local mock from deployYadaPriceMarket
export const PANCAKESWAP_V2_FACTORY =
  "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73";
export const INIT_CODE_HASH =
  "0x00fb7f630766e6a3661694c255c275e23d2c7f538d16a7f3b0a0d4d5f0b8d8d8"; // BSC mainnet

export const LP_ADDRESS = "0x2E85E2f5842f51c6C2115525Eb752ECe8912DF52";

export const PANCAKE_ROUTER_ABI = [
  // === Swap Functions ===
  "function swapExactETHForTokens(uint amountOutMin, address[] path, address to, uint deadline) payable returns (uint[] amounts)",
  "function swapExactTokensForETH(uint amountIn, uint amountOutMin, address[] path, address to, uint deadline) returns (uint[] amounts)",
  "function swapExactTokensForTokens(uint amountIn, uint amountOutMin, address[] path, address to, uint deadline) returns (uint[] amounts)",

  // === Liquidity ===
  "function addLiquidityETH (address token, uint amountTokenDesired, uint amountTokenMin, uint amountETHMin, address to, uint deadline) payable returns (uint amountToken, uint amountETH, uint liquidity)",
  "function addLiquidity(address tokenA, address tokenB, uint amountADesired, uint amountBDesired, uint amountAMin, uint amountBMin, address to, uint deadline) returns (uint amountA, uint amountB, uint liquidity)",
  "function removeLiquidityETH(address token, uint liquidity, uint amountTokenMin, uint amountETHMin, address to, uint deadline) returns (uint amountToken, uint amountETH)",
  "function removeLiquidity(address tokenA, address tokenB, uint liquidity, uint amountAMin, uint amountBMin, address to, uint deadline) returns (uint amountA, uint amountB)",

  // === CRITICAL: Add this line ===
  "function getAmountsOut(uint amountIn, address[] calldata path) external view returns (uint[] memory amounts)",
];

export const UNISWAP_V2_ROUTER_ABI = [
  "function factory() view returns (address)",
  "function getAmountsOut(uint256 amountIn, address[] calldata path) view returns (uint256[] memory amounts)",
  "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline) returns (uint256[] memory amounts)",
  "function addLiquidity(address tokenA, address tokenB, uint256 amountADesired, uint256 amountBDesired, uint256 amountAMin, uint256 amountBMin, address to, uint256 deadline) returns (uint256 amountA, uint256 amountB, uint256 liquidity)",
  "function removeLiquidity(address tokenA, address tokenB, uint256 liquidity, uint256 amountAMin, uint256 amountBMin, address to, uint256 deadline) returns (uint256 amountA, uint256 amountB)",
];

export const UNISWAP_V2_FACTORY_ABI = [
  "function getPair(address tokenA, address tokenB) view returns (address pair)",
];

export const UNISWAP_V2_PAIR_ABI = [
  "function token0() view returns (address)",
  "function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
];

export const UNISWAP_V2_SWAP_ADAPTER_ABI = [
  "function swapUsdcForWyda(uint256 amountIn, uint256 minOut) returns (uint256 amountOut)",
  "function quoteUsdcForWyda(uint256 amountIn) view returns (uint256)",
  "function reserveUsdc() view returns (uint256)",
  "function reserveWyda() view returns (uint256)",
  "function pair() view returns (address)",
];

export const YADA_PRICE_MARKET_ABI = [
  "function stakeToken() view returns (address)",
  "function spotPrice() view returns (uint256)",
  "function currentRoundId() view returns (uint256)",
  "function minBet() view returns (uint256)",
  "function getRound(uint256 roundId) view returns (tuple(uint64 startTime, uint64 endTime, uint256 strikePrice, uint256 settlementPrice, uint256 longPot, uint256 shortPot, bool settled, uint8 winningSide))",
  "function getPosition(uint256 roundId, address user) view returns (tuple(uint256 longAmount, uint256 shortAmount, bool claimed))",
  "function pendingPayout(uint256 roundId, address user) view returns (uint256)",
  "function placeBet(bool isShort, uint256 amount)",
  "function settle()",
  "function claim(uint256 roundId)",
  "function createRound(uint256 duration)",
];

export const YADA_MARGIN_VAULT_ABI = [
  "function collateralToken() view returns (address)",
  "function markPrice() view returns (uint256)",
  "function insuranceFund() view returns (uint256)",
  "function minCollateral() view returns (uint256)",
  "function getPosition(address user) view returns (tuple(bool open, bool isShort, uint256 collateral, uint256 leverage, uint256 entryPrice, uint256 notional))",
  "function pnlOf(address user) view returns (int256)",
  "function equityOf(address user) view returns (uint256)",
  "function maintenanceOf(address user) view returns (uint256)",
  "function isLiquidatable(address user) view returns (bool)",
  "function openPosition(bool isShort, uint256 collateral, uint256 leverage)",
  "function addCollateral(uint256 amount)",
  "function closePosition()",
  "function liquidate(address user)",
  "function seedInsurance(uint256 amount)",
];
