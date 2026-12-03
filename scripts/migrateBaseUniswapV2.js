import pkg from "hardhat";
import fs from "fs";
import { walletFromEnv } from "./baseSigner.js";

const { ethers, network } = pkg;

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WYDA = "0x1E9c172610b6251A1e3Bf916b9Ea47f506072651";
const UNISWAP_V2_ROUTER = "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24";
const UNISWAP_V2_FACTORY = "0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6";
const BRIDGE = "0x762D33a4cc7cCd3102028eab25D1Fb73Beae5cB2";
const FEE_SIGNER = "0xBf9BDa18210cD7e98cF451f8a900C36e457c4bDd";
const OUT = "./deployments-base.local.json";
const UI_OUT = "./src/shared/baseDeployment.json";

const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function decimals() view returns (uint8)",
];

const FACTORY_ABI = [
  "function getPair(address,address) view returns (address)",
  "function createPair(address,address) returns (address)",
];

const ROUTER_ABI = [
  "function addLiquidity(address,address,uint256,uint256,uint256,uint256,address,uint256) returns (uint256,uint256,uint256)",
  "function getAmountsOut(uint256,address[]) view returns (uint256[])",
];

const load = () =>
  fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : {};

const save = (deployments) => {
  fs.writeFileSync(OUT, JSON.stringify(deployments, null, 2));
};

const loadUi = () =>
  fs.existsSync(UI_OUT) ? JSON.parse(fs.readFileSync(UI_OUT, "utf8")) : {};

const saveUi = (deployment) => {
  fs.writeFileSync(UI_OUT, JSON.stringify(deployment, null, 2));
};

const parseAmount = (value, decimals) => {
  if (value === undefined || value === null || value === "") return null;
  return ethers.parseUnits(String(value), decimals);
};

async function main() {
  if (network.name !== "base") {
    throw new Error(`Refusing to migrate on ${network.name}`);
  }

  const [hardhatSigner] = await ethers.getSigners();
  const signer = (await walletFromEnv(ethers.provider)) || hardhatSigner;
  if (!signer) {
    throw new Error(
      "No Base signer. Set BASE_DEPLOYER_KEY, KEY_FILE, or KEY_STDIN before running."
    );
  }

  const bridge = new ethers.Contract(
    BRIDGE,
    [
      "function owner() view returns (address)",
      "function feeSigner() view returns (address)",
      "function setFeeSigner(address)",
    ],
    signer
  );
  const bridgeOwner = await bridge.owner();
  if (bridgeOwner.toLowerCase() === signer.address.toLowerCase()) {
    const currentFeeSigner = await bridge.feeSigner();
    if (currentFeeSigner.toLowerCase() !== FEE_SIGNER.toLowerCase()) {
      await (await bridge.setFeeSigner(FEE_SIGNER)).wait();
      console.log(`Set Base bridge feeSigner to ${FEE_SIGNER}`);
    }
  }

  const deployments = load();
  deployments.chainId = 8453;
  deployments.uniswapV2Router = UNISWAP_V2_ROUTER;
  deployments.uniswapV2Factory = UNISWAP_V2_FACTORY;
  save(deployments);

  if (!deployments.swapAdapterAddress) {
    const Adapter = await ethers.getContractFactory(
      "UniswapV2SwapAdapter",
      signer
    );
    const adapter = await Adapter.deploy(UNISWAP_V2_ROUTER, USDC, WYDA);
    await adapter.waitForDeployment();
    deployments.swapAdapterAddress = await adapter.getAddress();
    save(deployments);
    const uiDeployment = loadUi();
    uiDeployment.swapAdapterAddress = deployments.swapAdapterAddress;
    saveUi(uiDeployment);
    console.log(`Deployed UniswapV2SwapAdapter: ${deployments.swapAdapterAddress}`);
  } else {
    console.log(`Using existing adapter: ${deployments.swapAdapterAddress}`);
  }

  const factory = new ethers.Contract(UNISWAP_V2_FACTORY, FACTORY_ABI, signer);
  let pairAddress = await factory.getPair(USDC, WYDA);
  if (pairAddress === ethers.ZeroAddress) {
    const tx = await factory.createPair(USDC, WYDA);
    await tx.wait();
    pairAddress = await factory.getPair(USDC, WYDA);
    console.log(`Created Uniswap V2 pair: ${pairAddress}`);
  } else {
    console.log(`Using existing Uniswap V2 pair: ${pairAddress}`);
  }
  deployments.uniswapV2PairAddress = pairAddress;
  save(deployments);
  const uiDeployment = loadUi();
  uiDeployment.uniswapV2PairAddress = pairAddress;
  saveUi(uiDeployment);

  const usdc = new ethers.Contract(USDC, ERC20_ABI, signer);
  const wyda = new ethers.Contract(WYDA, ERC20_ABI, signer);
  const usdcBalance = await usdc.balanceOf(signer.address);
  const wydaBalance = await wyda.balanceOf(signer.address);

  console.log(`Signer: ${signer.address}`);
  console.log(`USDC balance: ${ethers.formatUnits(usdcBalance, 6)}`);
  console.log(`WYDA balance: ${ethers.formatUnits(wydaBalance, 18)}`);

  const seedUsdc = parseAmount(process.env.SEED_USDC, 6);
  const seedWyda = parseAmount(process.env.SEED_WYDA, 18);

  if (seedUsdc === null || seedWyda === null) {
    console.log(
      "\nNo SEED_USDC / SEED_WYDA provided, so the pair was created but not seeded."
    );
    console.log(
      "The legacy YadaUsdcPool holds all existing WYDA and has no withdraw function;"
    );
    console.log(
      "mint new WYDA through the bridge (or the wallet's Mint WYDA flow), fund USDC,"
    );
    console.log(
      "then rerun with: SEED_USDC=<amount> SEED_WYDA=<amount> npx hardhat run ./scripts/migrateBaseUniswapV2.js --network base"
    );
  } else {
    if (seedUsdc > usdcBalance) {
      throw new Error(
        `Not enough USDC: need ${ethers.formatUnits(seedUsdc, 6)}, have ${ethers.formatUnits(usdcBalance, 6)}`
      );
    }
    if (seedWyda > wydaBalance) {
      throw new Error(
        `Not enough WYDA: need ${ethers.formatUnits(seedWyda, 18)}, have ${ethers.formatUnits(wydaBalance, 18)}`
      );
    }

    const slippageBps = BigInt(process.env.SEED_SLIPPAGE_BPS || "100");
    const minUsdc = seedUsdc - (seedUsdc * slippageBps) / 10000n;
    const minWyda = seedWyda - (seedWyda * slippageBps) / 10000n;

    if ((await usdc.allowance(signer.address, UNISWAP_V2_ROUTER)) < seedUsdc) {
      await (await usdc.approve(UNISWAP_V2_ROUTER, seedUsdc)).wait();
    }
    if ((await wyda.allowance(signer.address, UNISWAP_V2_ROUTER)) < seedWyda) {
      await (await wyda.approve(UNISWAP_V2_ROUTER, seedWyda)).wait();
    }

    const router = new ethers.Contract(UNISWAP_V2_ROUTER, ROUTER_ABI, signer);
    const deadline = Math.floor(Date.now() / 1000) + 1200;
    const tx = await router.addLiquidity(
      USDC,
      WYDA,
      seedUsdc,
      seedWyda,
      minUsdc,
      minWyda,
      signer.address,
      deadline
    );
    const receipt = await tx.wait();

    deployments.uniswapV2Liquidity = {
      txHash: receipt.hash,
      usdc: seedUsdc.toString(),
      wyda: seedWyda.toString(),
      addedAt: new Date().toISOString(),
    };
    save(deployments);
    console.log(`Added liquidity in ${receipt.hash}`);
  }

  console.log("\nSaved adapter/pair to src/shared/baseDeployment.json. Restart Vite.");
  console.log("Uniswap V2 router:", UNISWAP_V2_ROUTER);
  console.log("Uniswap V2 factory:", UNISWAP_V2_FACTORY);
  console.log("Swap adapter:", deployments.swapAdapterAddress);
  console.log("Pair:", pairAddress);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
