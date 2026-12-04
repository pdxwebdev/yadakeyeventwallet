import fs from "fs";
import pkg from "hardhat";
import { walletFromEnv, parseWif } from "./baseSigner.js";

const { ethers, network } = pkg;

const OUT = "./deployments-base-fix.json";
const APP_DEPLOYMENT = "./src/shared/baseDeployment.json";

const OLD_BRIDGE = "0x762D33a4cc7cCd3102028eab25D1Fb73Beae5cB2";
const REGISTRY = "0x9E47882d784c17cD7b91dad45F2A97e461DEE117";
const WYDA = "0x1E9c172610b6251A1e3Bf916b9Ea47f506072651";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WRAPPED_TOKEN_IMPL = "0x6CAD92725F3DD4E12108DEa5144Dbc0B2a3e30F6";
const FEE_SIGNER = "0xBf9BDa18210cD7e98cF451f8a900C36e457c4bDd";
const EXPECTED_OWNER = "0xcAaC842120AF5667c8C88Af9205171b7e2F54c3a";

const load = (path, fallback = {}) =>
  fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, "utf8")) : fallback;
const save = (path, data) =>
  fs.writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);

async function resolveSigner() {
  let signer = await walletFromEnv(ethers.provider);
  if (!signer && process.env.WIF) {
    signer = new ethers.Wallet(parseWif(process.env.WIF), ethers.provider);
  }
  return signer;
}

async function retryView(fn, tries = 6) {
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (error) {
      const message = String(error?.shortMessage || error?.message || "");
      if (i === tries - 1) throw error;
      if (!/BAD_DATA|could not decode|network|timeout|TIMEOUT|ECONNRESET|rate limit/i.test(message)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 1200 * (i + 1)));
    }
  }
  throw new Error("retryView exhausted");
}

async function main() {
  if (network.name !== "base") {
    throw new Error(`Refusing to deploy on ${network.name}`);
  }

  const signer0 = await resolveSigner();
  if (!signer0) {
    throw new Error(
      "No owner key found. Set KEY_FILE, KEY_STDIN=1, KEY_QR=1, BASE_DEPLOYER_KEY, or WIF."
    );
  }
  if (signer0.address.toLowerCase() !== EXPECTED_OWNER.toLowerCase()) {
    throw new Error(
      `Signer ${signer0.address} is not the current bridge owner ${EXPECTED_OWNER}.`
    );
  }
  const owner = signer0.address;
  // Sequential Base transactions can reuse stale nonces on public RPCs.
  let signer = new ethers.NonceManager(signer0);
  const oldBridge = await ethers.getContractAt("Bridge", OLD_BRIDGE, signer);
  const oldOwner = await oldBridge.owner();
  if (oldOwner.toLowerCase() !== owner.toLowerCase()) {
    throw new Error(`Old bridge owner is ${oldOwner}, not the signer.`);
  }

  const balance = await ethers.provider.getBalance(owner);
  console.log("Owner:", owner);
  console.log("Balance:", ethers.formatEther(balance), "ETH");
  if (balance === 0n) {
    throw new Error("Owner has 0 Base ETH for gas.");
  }

  const state = load(OUT);
  state.oldBridge = OLD_BRIDGE;
  state.registry = REGISTRY;
  state.wyda = WYDA;
  state.usdc = USDC;
  state.owner = owner;
  save(OUT, state);

  if (!state.bridgeAddress) {
    const Bridge = await ethers.getContractFactory("Bridge", signer);
    const bridge = await Bridge.deploy(REGISTRY, ethers.ZeroAddress, ethers.ZeroAddress);
    await bridge.waitForDeployment();
    const receipt = await bridge.deploymentTransaction().wait();
    state.bridgeAddress = await bridge.getAddress();
    state.bridgeTx = receipt.hash;
    state.bridgeStartBlock = receipt.blockNumber;
    save(OUT, state);
    console.log("New bridge:", state.bridgeAddress, "block", state.bridgeStartBlock);
  }

  const bridge = await ethers.getContractAt("Bridge", state.bridgeAddress, signer);
  if ((await retryView(() => bridge.owner())).toLowerCase() !== owner.toLowerCase()) {
    throw new Error("New bridge owner mismatch.");
  }
  if ((await retryView(() => bridge.keyLogRegistry())).toLowerCase() !== REGISTRY.toLowerCase()) {
    throw new Error("New bridge registry mismatch.");
  }

  if (!state.beaconAddress) {
    const Beacon = await ethers.getContractFactory("WrappedTokenBeacon", signer);
    const beacon = await Beacon.deploy(
      WRAPPED_TOKEN_IMPL,
      state.bridgeAddress,
      owner
    );
    await beacon.waitForDeployment();
    const receipt = await beacon.deploymentTransaction().wait();
    state.beaconAddress = await beacon.getAddress();
    state.beaconTx = receipt.hash;
    save(OUT, state);
    console.log("New beacon:", state.beaconAddress);
  }

  if ((await retryView(() => bridge.wrappedTokenBeacon())).toLowerCase() !== state.beaconAddress.toLowerCase()) {
    const tx = await bridge.setWrappedTokenBeacon(state.beaconAddress);
    await tx.wait();
    state.setBeaconTx = tx.hash;
    save(OUT, state);
    console.log("setWrappedTokenBeacon:", tx.hash);
  }

  if ((await retryView(() => bridge.feeSigner())).toLowerCase() !== FEE_SIGNER.toLowerCase()) {
    const tx = await bridge.setFeeSigner(FEE_SIGNER);
    await tx.wait();
    state.setFeeSignerTx = tx.hash;
    save(OUT, state);
    console.log("setFeeSigner:", tx.hash);
  }

  const pairs = [
    { original: WYDA, name: "Wrapped YadaCoin", symbol: "WYDA", key: "wrappedWyda" },
    { original: USDC, name: "Wrapped USD Coin", symbol: "wUSDC", key: "wrappedUsdc" },
  ];

  for (const pair of pairs) {
    const before = await retryView(() => bridge.tokenPairs(pair.original));
    if (before[1] === ethers.ZeroAddress) {
      const tx = await bridge.seedTokenPair(pair.original, pair.name, pair.symbol);
      await tx.wait();
      state[`${pair.key}Tx`] = tx.hash;
      save(OUT, state);
      console.log(`seedTokenPair ${pair.symbol}:`, tx.hash);
    }
    const after = await retryView(() => bridge.tokenPairs(pair.original));
    if (after[1] === ethers.ZeroAddress) {
      throw new Error(`Token pair ${pair.original} was not registered.`);
    }
    state[pair.key] = after[1];
    state[`${pair.key}Original`] = after[0];
    save(OUT, state);
    console.log(`${pair.symbol} wrapped token:`, after[1]);
  }

  for (const key of ["wrappedWyda", "wrappedUsdc"]) {
    const token = await ethers.getContractAt("WrappedToken", state[key], signer);
    if ((await retryView(() => token.bridge())).toLowerCase() !== state.bridgeAddress.toLowerCase()) {
      throw new Error(`${key} is not bound to the new bridge.`);
    }
  }

  const registry = await ethers.getContractAt("KeyLogRegistry", REGISTRY, signer);
  if ((await retryView(() => registry.authorizedCaller())).toLowerCase() !== state.bridgeAddress.toLowerCase()) {
    const tx = await registry.setAuthorizedCaller(state.bridgeAddress);
    await tx.wait();
    state.setAuthorizedCallerTx = tx.hash;
    save(OUT, state);
    console.log("registry.setAuthorizedCaller:", tx.hash);
  }

  const wyda = await ethers.getContractAt("MockERC20", WYDA, signer);
  if ((await retryView(() => wyda.bridge())).toLowerCase() !== state.bridgeAddress.toLowerCase()) {
    const tx = await wyda.setBridge(state.bridgeAddress);
    await tx.wait();
    state.setWydaBridgeTx = tx.hash;
    save(OUT, state);
    console.log("WYDA.setBridge:", tx.hash);
  }

  if ((await retryView(() => registry.authorizedCaller())).toLowerCase() !== state.bridgeAddress.toLowerCase()) {
    throw new Error("Registry authorization did not switch.");
  }
  if ((await retryView(() => wyda.bridge())).toLowerCase() !== state.bridgeAddress.toLowerCase()) {
    throw new Error("WYDA minter did not switch.");
  }

  const app = load(APP_DEPLOYMENT);
  app.bridgeAddress = state.bridgeAddress;
  app.beaconAddress = state.beaconAddress;
  app.wrappedTokenImplementation = WRAPPED_TOKEN_IMPL;
  app.keyLogRegistryAddress = REGISTRY;
  app.yadaERC20Address = WYDA;
  app.usdcAddress = USDC;
  app.legacyBridgeAddress = OLD_BRIDGE;
  app.wrappedWydaAddress = state.wrappedWyda;
  app.wrappedUsdcAddress = state.wrappedUsdc;
  app.bridgeStartBlock = state.bridgeStartBlock;
  save(APP_DEPLOYMENT, app);

  console.log("\nMigration complete.");
  console.log(JSON.stringify(state, null, 2));
  console.log(
    "\nNext: run `npm run copy-abis` and rebuild the app. Update the off-repo backend to the new bridge and wrapped-token addresses."
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
