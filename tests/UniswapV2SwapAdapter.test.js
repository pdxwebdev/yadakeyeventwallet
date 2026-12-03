import pkg from "hardhat";
const { ethers } = pkg;
import { expect } from "chai";

describe("UniswapV2SwapAdapter", function () {
  let user;
  let usdc, wyda, pair, factory, router, adapter;

  const usdcAmount = 1_000_000n;
  const expectedOut = 2_000_000n;

  beforeEach(async () => {
    [user] = await ethers.getSigners();

    const Token = await ethers.getContractFactory("MockERC20Simple");
    usdc = await Token.deploy("USD Coin", "USDC");
    wyda = await Token.deploy("Wrapped YadaCoin", "WYDA");
    await usdc.waitForDeployment();
    await wyda.waitForDeployment();

    const Factory = await ethers.getContractFactory("MockUniswapV2Factory");
    factory = await Factory.deploy();
    await factory.waitForDeployment();

    const Pair = await ethers.getContractFactory("MockPancakePair");
    pair = await Pair.deploy(await usdc.getAddress(), await wyda.getAddress());
    await pair.waitForDeployment();
    await pair.setReserves(10_000_000n, 20_000_000n);
    await factory.setPair(
      await usdc.getAddress(),
      await wyda.getAddress(),
      await pair.getAddress()
    );

    const Router = await ethers.getContractFactory("MockUniswapV2Router");
    router = await Router.deploy(await factory.getAddress());
    await router.waitForDeployment();

    const Adapter = await ethers.getContractFactory("UniswapV2SwapAdapter");
    adapter = await Adapter.deploy(
      await router.getAddress(),
      await usdc.getAddress(),
      await wyda.getAddress()
    );
    await adapter.waitForDeployment();

    await usdc.mint(user.address, usdcAmount);
    await wyda.mint(await router.getAddress(), expectedOut * 10n);
  });

  it("pulls USDC, swaps through the router, and pays WYDA to the caller", async () => {
    await usdc.connect(user).approve(await adapter.getAddress(), usdcAmount);

    await adapter.connect(user).swapUsdcForWyda(usdcAmount, expectedOut);

    expect(await usdc.balanceOf(user.address)).to.equal(0n);
    expect(await wyda.balanceOf(user.address)).to.equal(expectedOut);
    expect(await usdc.balanceOf(await adapter.getAddress())).to.equal(0n);
    expect(
      await usdc.allowance(await adapter.getAddress(), await router.getAddress())
    ).to.equal(0n);
  });

  it("reverts when the router output is below minOut", async () => {
    await usdc.connect(user).approve(await adapter.getAddress(), usdcAmount);

    let error;
    try {
      await adapter
        .connect(user)
        .swapUsdcForWyda(usdcAmount, expectedOut + 1n);
    } catch (e) {
      error = e;
    }
    expect(error, "expected a revert").to.not.be.undefined;
  });

  it("quotes and reads reserves in USDC/WYDA order", async () => {
    expect(await adapter.quoteUsdcForWyda(usdcAmount)).to.equal(expectedOut);

    const [reserveUsdc, reserveWyda] = await adapter.reserves();
    expect(reserveUsdc).to.equal(10_000_000n);
    expect(reserveWyda).to.equal(20_000_000n);
    expect(await adapter.reserveUsdc()).to.equal(10_000_000n);
    expect(await adapter.reserveWyda()).to.equal(20_000_000n);
  });
});
