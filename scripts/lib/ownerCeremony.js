const IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const PARAMS_TYPE = "tuple(uint256,bytes,address,address,address,address)";
const UPGRADE_TYPES = ["address", "address", PARAMS_TYPE, "uint256", "uint256", "address"];

export const publicKeyBytes = (wallet) => "0x" + wallet.signingKey.publicKey.slice(4);

export function buildWydaUpgradeParams({ owner, k2, k3, k4, prev }) {
  const unconfirmed = [0n, publicKeyBytes(owner), k2.address, k3.address, prev, owner.address];
  const confirming = [0n, publicKeyBytes(k2), k3.address, k4.address, owner.address, k3.address];
  return { unconfirmed, confirming };
}

export async function resolveRevealPoint({ registry, owner, k2 }) {
  const [, revealed] = await registry["getLatestEntry(address)"](owner.address);
  if (revealed) throw new Error("owner is already revealed in the key log; the reveal has already run");

  const [entry, committed] = await registry.getLatestEntryByPrerotatedKeyHash(owner.address);
  if (!committed) throw new Error("owner is not committed in the key log; it is not the chain's next key");
  if (entry.prerotatedKeyHash.toLowerCase() !== owner.address.toLowerCase()) {
    throw new Error("owner is only twice-prerotated in the key log; the chain must reveal the next key first");
  }
  if (entry.twicePrerotatedKeyHash.toLowerCase() !== k2.address.toLowerCase()) {
    throw new Error("K2 does not match the twice-prerotated hash committed by the chain head");
  }

  const [latest, exists] = await registry["getLatestChainEntry(address)"](entry.publicKeyHash);
  if (!exists || latest.publicKeyHash.toLowerCase() !== entry.publicKeyHash.toLowerCase()) {
    throw new Error("chain head is not the latest entry of its chain");
  }
  return entry.publicKeyHash;
}

export function upgradeDigest({ ethers, token, newImpl, params, nonce, chainId, bridge }) {
  const coder = ethers.AbiCoder.defaultAbiCoder();
  return ethers.keccak256(
    coder.encode(UPGRADE_TYPES, [token, newImpl, params, nonce, chainId, bridge])
  );
}

export async function runWydaUpgradeCeremony({
  ethers,
  bridge,
  wyda,
  registry,
  owner,
  k2,
  k3,
  k4,
  newImpl,
  broadcast,
  log = console.log,
}) {
  const ownerAddr = owner.address;
  const bridgeAddr = await bridge.getAddress();
  const wydaAddr = await wyda.getAddress();
  const implAddr = await newImpl.getAddress();
  const { chainId } = await ethers.provider.getNetwork();

  if ((await bridge.owner()).toLowerCase() !== ownerAddr.toLowerCase()) {
    throw new Error("ceremony signer is not the current Bridge owner");
  }
  if ((await wyda.bridge()).toLowerCase() !== bridgeAddr.toLowerCase()) {
    throw new Error("WYDA.bridge is not the Bridge being upgraded; run deployBaseBridgeFix first");
  }
  if ((await registry.authorizedCaller()).toLowerCase() !== bridgeAddr.toLowerCase()) {
    throw new Error("registry.authorizedCaller is not the Bridge being upgraded");
  }
  const prev = await resolveRevealPoint({ registry, owner, k2 });
  const keys = [ownerAddr, k2.address, k3.address, k4.address].map((a) => a.toLowerCase());
  if (new Set(keys).size !== 4) throw new Error("owner and next keys must all be distinct");
  if (newImpl.interface.getFunction("setBridge")) {
    throw new Error("new implementation still exposes setBridge");
  }

  const { unconfirmed, confirming } = buildWydaUpgradeParams({ owner, k2, k3, k4, prev });
  const nonce = await bridge.nonces(ownerAddr);
  const unconfirmedHash = upgradeDigest({ ethers, token: wydaAddr, newImpl: implAddr, params: unconfirmed, nonce, chainId, bridge: bridgeAddr });
  const confirmingHash = upgradeDigest({ ethers, token: wydaAddr, newImpl: implAddr, params: confirming, nonce: nonce + 1n, chainId, bridge: bridgeAddr });
  const sig1 = await owner.signMessage(ethers.getBytes(unconfirmedHash));
  const sig2 = await k2.signMessage(ethers.getBytes(confirmingHash));

  const bridgeAsOwner = bridge.connect(owner);
  await bridgeAsOwner.upgradeToken.staticCall(wydaAddr, implAddr, unconfirmed, sig1, confirming, sig2);
  log(`dry run ok: upgradeToken(${wydaAddr} -> ${implAddr}) will succeed; new owner will be ${k3.address}`);

  if (!broadcast) {
    return { broadcast: false, newOwner: k3.address, newImpl: implAddr };
  }

  const tx = await bridgeAsOwner.upgradeToken(wydaAddr, implAddr, unconfirmed, sig1, confirming, sig2);
  const receipt = await tx.wait();
  const newOwner = await bridge.owner();
  const slot = await ethers.provider.getStorage(wydaAddr, IMPLEMENTATION_SLOT);
  const implNow = ethers.getAddress("0x" + slot.slice(-40));
  if (newOwner.toLowerCase() !== k3.address.toLowerCase()) throw new Error("post-check failed: Bridge owner was not rotated");
  if (implNow.toLowerCase() !== implAddr.toLowerCase()) throw new Error("post-check failed: WYDA implementation slot not updated");
  if ((await wyda.owner()).toLowerCase() !== k3.address.toLowerCase()) throw new Error("post-check failed: WYDA owner mismatch");
  return { broadcast: true, txHash: receipt.hash, newOwner, newImpl: implNow };
}
