import pkg from "hardhat";
import { expect } from "chai";
import { runWydaUpgradeCeremony } from "../scripts/lib/ownerCeremony.js";

const { ethers, upgrades } = pkg;

describe("H-03 owner ceremony (WYDA upgrade through Bridge.upgradeToken)", () => {
  let funder, K1, K2, K3, K4, bridge, registry, wyda, newImpl, bridgeAddr, wydaAddr;

  beforeEach(async () => {
    [funder] = await ethers.getSigners();
    K1 = ethers.Wallet.createRandom().connect(ethers.provider);
    K2 = ethers.Wallet.createRandom().connect(ethers.provider);
    K3 = ethers.Wallet.createRandom().connect(ethers.provider);
    K4 = ethers.Wallet.createRandom().connect(ethers.provider);
    await (await funder.sendTransaction({ to: K1.address, value: ethers.parseEther("20") })).wait();
    registry = await (await ethers.getContractFactory("KeyLogRegistry", K1)).deploy(K1.address);
    await registry.waitForDeployment();
    bridge = await (await ethers.getContractFactory("Bridge", K1)).deploy(await registry.getAddress(), ethers.ZeroAddress, ethers.ZeroAddress);
    await bridge.waitForDeployment();
    bridgeAddr = await bridge.getAddress();
    await (await registry.setAuthorizedCaller(bridgeAddr)).wait();
    const H = ethers.Wallet.createRandom();
    const H2 = ethers.Wallet.createRandom();
    const pub = (w) => "0x" + w.signingKey.publicKey.slice(4);
    await (await registry.registerKeyLogPair(
      { publicKey: pub(H), prerotatedKeyHash: H2.address, twicePrerotatedKeyHash: K1.address, prevPublicKeyHash: ethers.ZeroAddress, outputAddress: H2.address },
      { publicKey: pub(H2), prerotatedKeyHash: K1.address, twicePrerotatedKeyHash: K2.address, prevPublicKeyHash: H.address, outputAddress: K1.address }
    )).wait();
    wyda = await upgrades.deployProxy(await ethers.getContractFactory("MockERC20", K1), ["Wrapped YadaCoin", "WYDA", bridgeAddr], { kind: "uups", initializer: "initialize" });
    await wyda.waitForDeployment();
    wydaAddr = await wyda.getAddress();
    newImpl = await (await ethers.getContractFactory("MockERC20", K1)).deploy();
    await newImpl.waitForDeployment();
  });

  const args = (broadcast, signer = K1) => ({ ethers, bridge, wyda, registry, owner: signer, k2: K2, k3: K3, k4: K4, newImpl, broadcast, log: () => {} });

  it("dry run passes and changes nothing", async () => {
    const before = await upgrades.erc1967.getImplementationAddress(wydaAddr);
    const r = await runWydaUpgradeCeremony(args(false));
    expect(r.broadcast).to.equal(false);
    expect(r.newOwner).to.equal(K3.address);
    expect(await upgrades.erc1967.getImplementationAddress(wydaAddr)).to.equal(before);
    expect(await bridge.owner()).to.equal(K1.address);
  });

  it("broadcast rotates ownership and upgrades WYDA", async () => {
    const r = await runWydaUpgradeCeremony(args(true));
    expect(r.broadcast).to.equal(true);
    expect(await bridge.owner()).to.equal(K3.address);
    expect(await wyda.owner()).to.equal(K3.address);
    expect(await upgrades.erc1967.getImplementationAddress(wydaAddr)).to.equal(await newImpl.getAddress());
    expect(newImpl.interface.getFunction("setBridge")).to.equal(null);
  });

  it("refuses a K2 that the chain head does not commit to", async () => {
    let err;
    try { await runWydaUpgradeCeremony({ ...args(false), k2: K3 }); } catch (e) { err = e; }
    expect(String(err?.message)).to.include("K2 does not match");
  });

  it("refuses a signer that is not the current owner", async () => {
    let err;
    try { await runWydaUpgradeCeremony(args(false, K2)); } catch (e) { err = e; }
    expect(String(err?.message)).to.include("not the current Bridge owner");
  });

  it("refuses when WYDA is still bound to a different bridge", async () => {
    const other = await upgrades.deployProxy(await ethers.getContractFactory("MockERC20", K1), ["Other", "OTH", funder.address], { kind: "uups", initializer: "initialize" });
    await other.waitForDeployment();
    let err;
    try { await runWydaUpgradeCeremony({ ...args(false), wyda: other }); } catch (e) { err = e; }
    expect(String(err?.message)).to.include("WYDA.bridge is not the Bridge being upgraded");
  });
});
