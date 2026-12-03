import React, { useCallback, useEffect, useState } from "react";
import { Card, Title, Group, Button, Text } from "@mantine/core";
import { IconPlus, IconMinus } from "@tabler/icons-react";
import { notifications } from "@mantine/notifications";
import { ethers } from "ethers";
import { styles } from "../../shared/styles";
import {
  addresses,
  baseAddresses,
  baseProvider,
  PANCAKE_ROUTER_ADDRESS,
  USDT_ADDRESS,
  UNISWAP_V2_FACTORY_ABI,
  UNISWAP_V2_PAIR_ABI,
  UNISWAP_V2_ROUTER_ABI,
} from "../../shared/constants";
import AmountInput from "./AmountInput";

// === CONFIG: USDT & WYDA (Update these addresses if needed) ===
const WYDA_ADDRESS = addresses.yadaERC20Address; // Replace with actual WYDA address

const ERC20_ABI = [
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
];

export const BaseLiquidityForm = ({ appContext, walletManager }) => {
  const { privateKey } = appContext;
  const [mode, setMode] = useState("add");
  const [usdcAmount, setUsdcAmount] = useState("");
  const [wydaAmount, setWydaAmount] = useState("");
  const [lpAmount, setLpAmount] = useState("");
  const [pairAddress, setPairAddress] = useState("");
  const [lpBalance, setLpBalance] = useState(0n);
  const [loading, setLoading] = useState(false);

  const usdcAddress = baseAddresses.usdcAddress;
  const wydaAddress = baseAddresses.yadaERC20Address;
  const routerAddress = baseAddresses.uniswapV2RouterAddress;
  const factoryAddress = baseAddresses.uniswapV2FactoryAddress;

  const getSigner = useCallback(
    () => new ethers.Wallet(ethers.hexlify(privateKey.privateKey), baseProvider),
    [privateKey]
  );

  const refreshPair = useCallback(async () => {
    if (!privateKey?.privateKey) {
      setPairAddress("");
      setLpBalance(0n);
      return;
    }
    const factory = new ethers.Contract(
      factoryAddress,
      UNISWAP_V2_FACTORY_ABI,
      baseProvider
    );
    const pair = await factory.getPair(usdcAddress, wydaAddress);
    setPairAddress(pair);
    if (pair === ethers.ZeroAddress) {
      setLpBalance(0n);
      return;
    }
    const pairContract = new ethers.Contract(pair, UNISWAP_V2_PAIR_ABI, baseProvider);
    const signer = getSigner();
    setLpBalance(await pairContract.balanceOf(signer.address));
  }, [factoryAddress, getSigner, privateKey, usdcAddress, wydaAddress]);

  useEffect(() => {
    refreshPair().catch(() => {
      setPairAddress("");
      setLpBalance(0n);
    });
  }, [refreshPair]);

  const fillMax = async (tokenAddress, decimals, setAmount) => {
    if (!privateKey?.privateKey) return;
    const signer = getSigner();
    const token = new ethers.Contract(tokenAddress, ERC20_ABI, baseProvider);
    const balance = await token.balanceOf(signer.address);
    setAmount(ethers.formatUnits(balance, decimals));
  };

  const addLiquidity = async () => {
    if (!privateKey?.privateKey || !usdcAmount || !wydaAmount) return;
    setLoading(true);
    try {
      const signer = getSigner();
      const usdcWei = ethers.parseUnits(usdcAmount, 6);
      const wydaWei = ethers.parseUnits(wydaAmount, 18);
      if (usdcWei === 0n || wydaWei === 0n) return;

      const usdc = new ethers.Contract(usdcAddress, ERC20_ABI, signer);
      const wyda = new ethers.Contract(wydaAddress, ERC20_ABI, signer);
      if ((await usdc.allowance(signer.address, routerAddress)) < usdcWei) {
        await (await usdc.approve(routerAddress, usdcWei)).wait();
      }
      if ((await wyda.allowance(signer.address, routerAddress)) < wydaWei) {
        await (await wyda.approve(routerAddress, wydaWei)).wait();
      }

      const router = new ethers.Contract(routerAddress, UNISWAP_V2_ROUTER_ABI, signer);
      const deadline = Math.floor(Date.now() / 1000) + 1200;
      const minUsdc = (usdcWei * 995n) / 1000n;
      const minWyda = (wydaWei * 995n) / 1000n;
      const tx = await router.addLiquidity(
        usdcAddress,
        wydaAddress,
        usdcWei,
        wydaWei,
        minUsdc,
        minWyda,
        signer.address,
        deadline
      );
      await tx.wait();
      await refreshPair();
      await walletManager.fetchBalance(appContext);
      notifications.show({ title: "Liquidity added", color: "green" });
    } catch (error) {
      notifications.show({
        title: "Add liquidity failed",
        message: error.shortMessage || error.message,
        color: "red",
      });
    } finally {
      setLoading(false);
    }
  };

  const removeLiquidity = async () => {
    if (!privateKey?.privateKey || !lpAmount) return;
    setLoading(true);
    try {
      if (!pairAddress || pairAddress === ethers.ZeroAddress) {
        throw new Error("Uniswap V2 pair not found");
      }
      const signer = getSigner();
      const lpWei = ethers.parseUnits(lpAmount, 18);
      if (lpWei === 0n) return;

      const pair = new ethers.Contract(pairAddress, UNISWAP_V2_PAIR_ABI, signer);
      if ((await pair.allowance(signer.address, routerAddress)) < lpWei) {
        await (await pair.approve(routerAddress, lpWei)).wait();
      }

      const router = new ethers.Contract(routerAddress, UNISWAP_V2_ROUTER_ABI, signer);
      const deadline = Math.floor(Date.now() / 1000) + 1200;
      const tx = await router.removeLiquidity(
        usdcAddress,
        wydaAddress,
        lpWei,
        0n,
        0n,
        signer.address,
        deadline
      );
      await tx.wait();
      await refreshPair();
      await walletManager.fetchBalance(appContext);
      notifications.show({ title: "Liquidity removed", color: "green" });
    } catch (error) {
      notifications.show({
        title: "Remove liquidity failed",
        message: error.shortMessage || error.message,
        color: "red",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card withBorder mt="md" radius="md" p="md" style={styles.card}>
      <Title order={4}>USDC / WYDA Liquidity (Uniswap V2)</Title>
      <Text size="sm" c="dimmed" mt="xs">
        Router {routerAddress}. Pair{" "}
        {pairAddress && pairAddress !== ethers.ZeroAddress ? pairAddress : "not created"}. LP{" "}
        {ethers.formatUnits(lpBalance, 18)}.
      </Text>

      <Group mt="sm" justify="center">
        <Button
          size="xs"
          variant={mode === "add" ? "filled" : "light"}
          onClick={() => setMode("add")}
          leftSection={<IconPlus size={14} />}
        >
          Add
        </Button>
        <Button
          size="xs"
          variant={mode === "remove" ? "filled" : "light"}
          onClick={() => setMode("remove")}
          leftSection={<IconMinus size={14} />}
        >
          Remove
        </Button>
      </Group>

      {mode === "add" ? (
        <>
          <Group mt="md" grow align="flex-end">
            <div>
              <Button
                size="xs"
                variant="subtle"
                onClick={() => fillMax(usdcAddress, 6, setUsdcAmount)}
              >
                Max USDC
              </Button>
              <AmountInput
                label="USDC"
                value={usdcAmount}
                onChange={(v) => setUsdcAmount(v?.toString() ?? "")}
                min={0}
                decimalScale={6}
              />
            </div>
            <div>
              <Button
                size="xs"
                variant="subtle"
                onClick={() => fillMax(wydaAddress, 18, setWydaAmount)}
              >
                Max WYDA
              </Button>
              <AmountInput
                label="WYDA"
                value={wydaAmount}
                onChange={(v) => setWydaAmount(v?.toString() ?? "")}
                min={0}
                decimalScale={18}
              />
            </div>
          </Group>
          <Button
            mt="md"
            fullWidth
            loading={loading}
            onClick={addLiquidity}
            disabled={!usdcAmount || !wydaAmount}
            leftSection={<IconPlus size={16} />}
          >
            Approve and add liquidity
          </Button>
        </>
      ) : (
        <>
          <AmountInput
            mt="md"
            label="LP Amount to Remove"
            value={lpAmount}
            onChange={(v) => setLpAmount(v?.toString() ?? "")}
            placeholder="0.0"
            min={0}
            decimalScale={18}
          />
          <Button
            size="xs"
            variant="subtle"
            mt="xs"
            onClick={() => setLpAmount(ethers.formatUnits(lpBalance, 18))}
          >
            Max LP
          </Button>
          <Button
            mt="md"
            fullWidth
            color="orange"
            loading={loading}
            onClick={removeLiquidity}
            disabled={!lpAmount || lpBalance === 0n}
            leftSection={<IconMinus size={16} />}
          >
            Remove liquidity
          </Button>
        </>
      )}
    </Card>
  );
};

export const LiquidityForm = ({ appContext, webcamRef, walletManager }) => {
  const router = appContext.getPancakeRouter?.();
  const { parsedData } = appContext;

  const [amountUSDT, setAmountUSDT] = useState("");
  const [amountWYDA, setAmountWYDA] = useState("");
  const [lpAmount, setLpAmount] = useState("");
  const [mode, setMode] = useState("add");
  const [loading, setLoading] = useState(false);

  const deadline = Math.floor(Date.now() / 1000) + 60 * 20;

  // Helper: Refresh balance/history
  const refreshAfterTx = async () => {
    await walletManager.fetchBalance(appContext);
    await walletManager.buildTransactionHistory(appContext);
  };

  // === ADD LIQUIDITY (USDT + WYDA) ===
  const addLiquidity = async () => {
    if (!router || !amountUSDT || !amountWYDA) return;
    setLoading(true);
    try {
      const amountUSDTWei = ethers.parseUnits(amountUSDT, 18);
      const amountWYDAWei = ethers.parseUnits(amountWYDA, 18);
      const minUSDT = (amountUSDTWei * 95n) / 100n;
      const minWYDA = (amountWYDAWei * 95n) / 100n;

      // Approve USDT
      const usdt = new ethers.Contract(
        USDT_ADDRESS,
        ["function approve(address,uint256) external"],
        router.runner
      );
      await (await usdt.approve(PANCAKE_ROUTER_ADDRESS, amountUSDTWei)).wait();

      // Approve WYDA
      const wyda = new ethers.Contract(
        WYDA_ADDRESS,
        ["function approve(address,uint256) external"],
        router.runner
      );
      await (await wyda.approve(PANCAKE_ROUTER_ADDRESS, amountWYDAWei)).wait();

      // Add liquidity
      const tx = await router.addLiquidity(
        USDT_ADDRESS,
        WYDA_ADDRESS,
        amountUSDTWei,
        amountWYDAWei,
        minUSDT,
        minWYDA,
        parsedData?.publicKeyHash,
        deadline
      );

      //await walletManager.signTransaction(appContext, webcamRef, tx);
      await refreshAfterTx();
      notifications.show({ title: "USDT/WYDA LP Added", color: "green" });
    } catch (e) {
      notifications.show({
        title: "Add Failed",
        message: e.message || "Check amounts or approvals",
        color: "red",
      });
    } finally {
      setLoading(false);
    }
  };

  // === REMOVE LIQUIDITY ===
  const removeLiquidity = async () => {
    if (!router || !lpAmount) return;
    setLoading(true);
    try {
      const lpWei = ethers.parseUnits(lpAmount, 18);
      const minUSDT = 0n;
      const minWYDA = 0n;

      // Get pair address
      const factory = new ethers.Contract(
        "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73",
        ["function getPair(address,address) external view returns (address)"],
        router.runner
      );
      const pairAddr = await factory.getPair(USDT_ADDRESS, WYDA_ADDRESS);

      // Approve LP token
      const pair = new ethers.Contract(
        pairAddr,
        ["function approve(address,uint256) external"],
        router.runner
      );
      await (await pair.approve(PANCAKE_ROUTER_ADDRESS, lpWei)).wait();

      // Remove
      const tx = await router.removeLiquidity(
        USDT_ADDRESS,
        WYDA_ADDRESS,
        lpWei,
        minUSDT,
        minWYDA,
        parsedData?.publicKeyHash,
        deadline
      );

      //await walletManager.signTransaction(appContext, webcamRef, tx);
      await refreshAfterTx();
      notifications.show({ title: "USDT/WYDA LP Removed", color: "green" });
    } catch (e) {
      notifications.show({
        title: "Remove Failed",
        message: e.message || "Check LP balance",
        color: "red",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card withBorder mt="md" radius="md" p="md" style={styles.card}>
      <Title order={4}>USDT / WYDA Liquidity</Title>

      <Group mt="sm" justify="center">
        <Button
          size="xs"
          variant={mode === "add" ? "filled" : "light"}
          onClick={() => setMode("add")}
          leftSection={<IconPlus size={14} />}
        >
          Add
        </Button>
        <Button
          size="xs"
          variant={mode === "remove" ? "filled" : "light"}
          onClick={() => setMode("remove")}
          leftSection={<IconMinus size={14} />}
        >
          Remove
        </Button>
      </Group>

      {mode === "add" ? (
        <>
          <Group mt="md" grow align="flex-end">
            <div>
              <Text size="sm" weight={500}>
                USDT Amount
              </Text>
              <AmountInput
                value={amountUSDT}
                onChange={(v) => setAmountUSDT(v?.toString() ?? "")}
                placeholder="0.0"
                min={0}
                decimalScale={18}
                style={{ width: "100%" }}
              />
            </div>
            <div>
              <Text size="sm" weight={500}>
                WYDA Amount
              </Text>
              <AmountInput
                value={amountWYDA}
                onChange={(v) => setAmountWYDA(v?.toString() ?? "")}
                placeholder="0.0"
                min={0}
                decimalScale={18}
                style={{ width: "100%" }}
              />
            </div>
          </Group>

          <Button
            mt="md"
            fullWidth
            color="teal"
            onClick={addLiquidity}
            loading={loading}
            disabled={
              !amountUSDT ||
              !amountWYDA ||
              parseFloat(amountUSDT) === 0 ||
              parseFloat(amountWYDA) === 0
            }
            leftSection={<IconPlus size={16} />}
          >
            Add USDT/WYDA Liquidity
          </Button>
        </>
      ) : (
        <>
          <AmountInput
            mt="md"
            label="LP Amount to Remove"
            value={lpAmount}
            onChange={(v) => setLpAmount(v?.toString() ?? "")}
            placeholder="0.0"
            min={0}
            decimalScale={18}
          />

          <Button
            mt="md"
            fullWidth
            color="orange"
            onClick={removeLiquidity}
            loading={loading}
            disabled={!lpAmount || parseFloat(lpAmount) === 0}
            leftSection={<IconMinus size={16} />}
          >
            Remove USDT/WYDA Liquidity
          </Button>
        </>
      )}
    </Card>
  );
};
