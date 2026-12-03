import pkg from "hardhat";
import { walletFromEnv } from "./baseSigner.js";

const { ethers, network } = pkg;

const BRIDGE = "0x762D33a4cc7cCd3102028eab25D1Fb73Beae5cB2";
const FEE_SIGNER = "0xBf9BDa18210cD7e98cF451f8a900C36e457c4bDd";
const ABI = [
  "function owner() view returns (address)",
  "function feeSigner() view returns (address)",
  "function setFeeSigner(address)",
];

async function main() {
  if (network.name !== "base") {
    throw new Error(`Refusing to run on ${network.name}`);
  }

  const [hardhatSigner] = await ethers.getSigners();
  const signer = (await walletFromEnv(ethers.provider)) || hardhatSigner;
  if (!signer) {
    throw new Error(
      "No Base signer. Set BASE_DEPLOYER_KEY, KEY_FILE, or KEY_STDIN before running."
    );
  }

  const bridge = new ethers.Contract(BRIDGE, ABI, signer);
  const owner = await bridge.owner();
  if (owner.toLowerCase() !== signer.address.toLowerCase()) {
    throw new Error(
      `Signer ${signer.address} is not the bridge owner (${owner}).`
    );
  }

  const current = await bridge.feeSigner();
  console.log(`Signer: ${signer.address}`);
  console.log(`Current feeSigner: ${current}`);

  if (current.toLowerCase() === FEE_SIGNER.toLowerCase()) {
    console.log("Fee signer already set. Nothing to do.");
    return;
  }

  const tx = await bridge.setFeeSigner(FEE_SIGNER);
  const receipt = await tx.wait();
  console.log(`feeSigner set to ${FEE_SIGNER}`);
  console.log(`Transaction: ${receipt.hash}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
