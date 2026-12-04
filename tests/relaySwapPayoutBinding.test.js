import pkg from "hardhat";
const { ethers } = pkg;
import { expect } from "chai";

const TS_VECTOR = {
  owner: "0x018b0e372ee4eaa0e9b1c58f146435ac509b516c",
  signature:
    "0x98b03b82b5736a65efb73d2b65e2c00c87f9c8e2a4745af99f5c01fabe6d841609de093d48b2d73beee1ccbdc37dbc4e2f9cebacacda416b641902cea00f709b1b",
  r: "0xabababababababababababababababababababababababababababababababab",
  yadacoin: "16UtestK0Address",
};

const bindingMessage = (wallet, yadacoin, r) =>
  [
    "Yada payout binding",
    `wallet: ${wallet.toLowerCase()}`,
    `yadacoin: ${yadacoin}`,
    `permit: ${r.toLowerCase()}`,
  ].join("\n");

describe("Bridge.relaySwap payout binding", () => {
  let bridge;
  let owner;
  let user;
  let stranger;

  const request = (overrides) => ({
    usdc: user.address,
    pool: user.address,
    wyda: user.address,
    user: user.address,
    amount: 1n,
    minOut: 0n,
    deadline: 0n,
    v: 27,
    r: ethers.ZeroHash,
    s: ethers.ZeroHash,
    yadacoinAddress: "16UtestK0Address",
    payoutSig: "0x",
    ...overrides,
  });

  const rejectionFor = async (req) => {
    let err;
    try {
      await bridge.relaySwap(req);
    } catch (e) {
      err = e;
    }
    return err ? String(err.message) : "";
  };

  beforeEach(async () => {
    [owner, user, stranger] = await ethers.getSigners();
    const Bridge = await ethers.getContractFactory("Bridge", owner);
    bridge = await Bridge.deploy(owner.address, owner.address, owner.address);
    await bridge.waitForDeployment();
    await (await bridge.setYadaCoinOriginal(user.address)).wait();
    await (await bridge.setSwapRoute(user.address, user.address)).wait();
  });

  it("accepts a binding signed by the permit owner", async () => {
    const r = ethers.hexlify(ethers.randomBytes(32));
    const payoutSig = await user.signMessage(bindingMessage(user.address, "16UtestK0Address", r));
    const message = await rejectionFor(request({ r, payoutSig }));
    expect(message).to.not.equal("");
    expect(message).to.not.include("InvalidPayoutBinding");
  });

  it("rejects a redirected YadaCoin address", async () => {
    const r = ethers.hexlify(ethers.randomBytes(32));
    const payoutSig = await user.signMessage(bindingMessage(user.address, "16UtestK0Address", r));
    const message = await rejectionFor(request({ r, payoutSig, yadacoinAddress: "16UattackerAddr" }));
    expect(message).to.include("InvalidPayoutBinding");
  });

  it("rejects a binding signed by another key", async () => {
    const r = ethers.hexlify(ethers.randomBytes(32));
    const payoutSig = await stranger.signMessage(bindingMessage(user.address, "16UtestK0Address", r));
    const message = await rejectionFor(request({ r, payoutSig }));
    expect(message).to.include("InvalidPayoutBinding");
  });

  it("rejects a binding for a different permit", async () => {
    const r = ethers.hexlify(ethers.randomBytes(32));
    const payoutSig = await user.signMessage(bindingMessage(user.address, "16UtestK0Address", r));
    const message = await rejectionFor(request({ r: ethers.hexlify(ethers.randomBytes(32)), payoutSig }));
    expect(message).to.include("InvalidPayoutBinding");
  });

  it("rejects a malformed signature", async () => {
    const message = await rejectionFor(request({ r: ethers.hexlify(ethers.randomBytes(32)), payoutSig: "0x1234" }));
    expect(message).to.include("InvalidPayoutBinding");
  });

  it("accepts the binding produced by the TypeScript signer", async () => {
    const message = await rejectionFor(
      request({
        user: TS_VECTOR.owner,
        usdc: user.address,
        pool: user.address,
        wyda: user.address,
        r: TS_VECTOR.r,
        yadacoinAddress: TS_VECTOR.yadacoin,
        payoutSig: TS_VECTOR.signature,
      })
    );
    expect(message).to.not.include("InvalidPayoutBinding");
  });
});
