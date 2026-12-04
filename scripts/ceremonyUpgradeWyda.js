import fs from "fs";
import pkg from "hardhat";
import { walletFromEnv, parseWif } from "./baseSigner.js";
import { runWydaUpgradeCeremony } from "./lib/ownerCeremony.js";

const { ethers } = pkg;

const STATE = "./deployments-base-fix.json";
const WYDA = "0x1E9c172610b6251A1e3Bf916b9Ea47f506072651";
const EXPECTED_OWNER = "0xcAaC842120AF5667c8C88Af9205171b7e2F54c3a";
const REGISTRY = "0x9E47882d784c17cD7b91dad45F2A97e461DEE117";

const load = () => JSON.parse(fs.readFileSync(STATE, "utf8"));
const save = (data) => fs.writeFileSync(STATE, `${JSON.stringify(data, null, 2)}\n`);

function readNextKeys(path) {
  const lines = fs.readFileSync(path, "utf8").split("\n").map((l) => l.split("|")[0].trim()).filter(Boolean);
  if (lines.length < 3) throw new Error("CEREMONY_NEXT_KEYS_FILE needs three keys (K2, K3, K4), one per line");
  return lines.slice(0, 3).map((k) => new ethers.Wallet(k.startsWith("0x") ? k : parseWif(k), ethers.provider));
}

async function main() {
  const state = load();
  if (!state.bridgeAddress) throw new Error("no bridgeAddress in state; run deployBaseBridgeFix.js first");

  const owner = await walletFromEnv(ethers.provider);
  if (!owner) throw new Error("no owner key: set KEY_FILE, KEY_STDIN, KEY_QR, or BASE_DEPLOYER_KEY");
  if (owner.address !== EXPECTED_OWNER) throw new Error(`signer ${owner.address} is not ${EXPECTED_OWNER}`);

  const keysPath = process.env.CEREMONY_NEXT_KEYS_FILE;
  if (!keysPath) throw new Error("set CEREMONY_NEXT_KEYS_FILE to the file holding K2 (the key committed by the chain head), K3, K4");
  const [k2, k3, k4] = readNextKeys(keysPath);

  const broadcast = process.env.CEREMONY_BROADCAST === "yes";
  const expectK3 = process.env.CEREMONY_EXPECT_K3;
  const expectK4 = process.env.CEREMONY_EXPECT_K4;
  console.log(`K2 ${k2.address}\nK3 ${k3.address}\nK4 ${k4.address}`);
  if (broadcast && (!expectK3 || !expectK4)) {
    throw new Error("broadcast needs CEREMONY_EXPECT_K3 and CEREMONY_EXPECT_K4 set to the addresses the device reports");
  }
  if (expectK3 && expectK3.toLowerCase() !== k3.address.toLowerCase()) {
    throw new Error(`K3 ${k3.address} does not match CEREMONY_EXPECT_K3`);
  }
  if (expectK4 && expectK4.toLowerCase() !== k4.address.toLowerCase()) {
    throw new Error(`K4 ${k4.address} does not match CEREMONY_EXPECT_K4`);
  }

  const bridge = await ethers.getContractAt("Bridge", state.bridgeAddress, owner);
  const wyda = await ethers.getContractAt("MockERC20", WYDA, owner);
  const registry = await ethers.getContractAt("KeyLogRegistry", state.registry || REGISTRY, owner);

  let newImplAddr = state.wydaImplAddress;
  if (!newImplAddr) {
    const Impl = await ethers.getContractFactory("MockERC20", owner);
    const impl = await Impl.deploy();
    await impl.waitForDeployment();
    newImplAddr = await impl.getAddress();
    state.wydaImplAddress = newImplAddr;
    state.wydaImplTx = impl.deploymentTransaction().hash;
    save(state);
    console.log("new MockERC20 implementation:", newImplAddr);
  }
  const newImpl = await ethers.getContractAt("MockERC20", newImplAddr, owner);

  console.log(broadcast ? "MODE: BROADCAST" : "MODE: dry run (set CEREMONY_BROADCAST=yes to send)");
  const result = await runWydaUpgradeCeremony({ ethers, bridge, wyda, registry, owner, k2, k3, k4, newImpl, broadcast });

  if (broadcast) {
    state.ceremony = { ...result, at: new Date().toISOString() };
    save(state);
    console.log("ceremony tx:", result.txHash);
    console.log("Bridge owner is now:", result.newOwner, "(custody of this key is now required for all admin actions)");
  } else {
    console.log("would rotate Bridge owner to:", result.newOwner);
  }
}

main().catch((e) => {
  console.error("ceremony aborted:", e.shortMessage || e.message);
  process.exit(1);
});
