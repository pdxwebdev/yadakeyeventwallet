import {
  Button,
  Card,
  Group,
  NumberInput,
  Select,
  TextInput,
  Title,
  Loader,
  Text,
} from "@mantine/core";
import { IconArrowsExchange } from "@tabler/icons-react";
import { useAppContext } from "../../context/AppContext";
import { notifications } from "@mantine/notifications";
import { ethers } from "ethers";
import { useEffect, useState, useCallback } from "react";
import { styles } from "../../shared/styles";
import {
  addresses,
  baseAddresses,
  baseProvider,
  localProvider,
  UNISWAP_V2_ROUTER_ABI,
} from "../../shared/constants";
import AmountInput from "./AmountInput";

const WYDA = addresses.yadaERC20Address;
const USDT = "0x55d398326f99059fF775485246999027B3197955"; // USDT on BSC
const WBNB = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c"; // WBNB
const NATIVE = "0x0000000000000000000000000000000000000000"; // Represents BNB

// === GET QUOTE (WYDA↔USDT, WYDA↔BNB, BNB↔WYDA) ===
const getQuote = async (router, fromToken, toToken, amountIn) => {
  if (!router || !amountIn || parseFloat(amountIn) === 0) return null;

  try {
    const amountInWei = ethers.parseUnits(amountIn, 18);

    // Build path: always go through WBNB when one side is native
    let path;
    if (fromToken === NATIVE) {
      path = [WBNB, toToken]; // BNB → Token
    } else if (toToken === NATIVE) {
      path = [fromToken, WBNB]; // Token → BNB
    } else {
      path = [fromToken, toToken]; // Token → Token
    }

    const amounts = await router.getAmountsOut(amountInWei, path);
    return ethers.formatUnits(amounts[amounts.length - 1], 18);
  } catch (e) {
    console.warn("Quote failed:", e);
    return null;
  }
};

const BASE_USDC = baseAddresses.usdcAddress;
const BASE_WYDA = baseAddresses.yadaERC20Address;
const UNISWAP_V2_ROUTER = baseAddresses.uniswapV2RouterAddress;

const ERC20_ABI = [
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
];

const BasePoolSwap = ({ appContext, walletManager }) => {
  const { privateKey, parsedData } = appContext;
  const [amountIn, setAmountIn] = useState("");
  const [amountOut, setAmountOut] = useState("");
  const [quoting, setQuoting] = useState(false);
  const [loading, setLoading] = useState(false);
  const routerAddress = UNISWAP_V2_ROUTER;

  const quote = useCallback(async () => {
    if (!amountIn || Number(amountIn) <= 0) {
      setAmountOut("");
      return;
    }
    setQuoting(true);
    try {
      const router = new ethers.Contract(
        routerAddress,
        UNISWAP_V2_ROUTER_ABI,
        baseProvider
      );
      const inWei = ethers.parseUnits(amountIn, 6);
      const amounts = await router.getAmountsOut(inWei, [
        BASE_USDC,
        BASE_WYDA,
      ]);
      setAmountOut(ethers.formatUnits(amounts[amounts.length - 1], 18));
    } catch (error) {
      console.warn("Base Uniswap quote failed:", error);
      setAmountOut("");
    } finally {
      setQuoting(false);
    }
  }, [amountIn, routerAddress]);

  useEffect(() => {
    const timer = setTimeout(quote, 400);
    return () => clearTimeout(timer);
  }, [quote]);

  const executeSwap = async () => {
    if (!privateKey?.privateKey) return;
    setLoading(true);
    try {
      const signer = new ethers.Wallet(
        ethers.hexlify(privateKey.privateKey),
        baseProvider
      );
      const amount = ethers.parseUnits(amountIn, 6);
      const amountOutWei = ethers.parseUnits(amountOut || "0", 18);
      const minOut = (amountOutWei * 995n) / 1000n;
      const deadline = Math.floor(Date.now() / 1000) + 1200;

      const usdc = new ethers.Contract(BASE_USDC, ERC20_ABI, signer);
      const allowance = await usdc.allowance(signer.address, routerAddress);
      if (allowance < amount) {
        await (await usdc.approve(routerAddress, amount)).wait();
      }

      const router = new ethers.Contract(
        routerAddress,
        UNISWAP_V2_ROUTER_ABI,
        signer
      );
      const tx = await router.swapExactTokensForTokens(
        amount,
        minOut,
        [BASE_USDC, BASE_WYDA],
        signer.address,
        deadline
      );
      await tx.wait();
      await walletManager.fetchBalance(appContext);
      await walletManager.buildTransactionHistory?.(appContext);
      notifications.show({ title: "Swap successful", color: "green" });
    } catch (error) {
      notifications.show({
        title: "Swap failed",
        message: error.shortMessage || error.message || "Unknown error",
        color: "red",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card withBorder mt="md" radius="md" p="md" style={styles.card}>
      <Title order={4}>Swap USDC / WYDA via Uniswap V2</Title>
      <Text size="sm" c="dimmed" mt="xs">
        Router {routerAddress}. Wallet {parsedData?.publicKeyHash || ""}
      </Text>
      <Group mt="md" grow>
        <AmountInput
          label="USDC in"
          value={amountIn}
          onChange={(v) => setAmountIn(v?.toString() ?? "")}
          placeholder="0.0"
          min={0}
          decimalScale={6}
        />
        <TextInput
          label="WYDA out (est.)"
          value={amountOut}
          disabled
          placeholder={quoting ? "…" : "Enter amount"}
          rightSection={quoting ? <Loader size="xs" /> : null}
        />
      </Group>
      <Button
        mt="md"
        fullWidth
        onClick={executeSwap}
        loading={loading}
        disabled={!amountIn || !amountOut || amountOut === "0"}
      >
        Approve USDC, then swap on Uniswap V2
      </Button>
    </Card>
  );
};

export const SwapForm = ({ appContext, walletManager }) => {
  const { pancakeRouter, parsedData, webcamRef, selectedBlockchain } =
    appContext;

  const tokenOptions = [
    { value: WYDA, label: "WYDA" },
    { value: USDT, label: "USDT" },
    { value: NATIVE, label: "BNB" },
  ];

  const refreshAfterTx = async () => {
    await walletManager.fetchBalance(appContext);
    await walletManager.buildTransactionHistory(appContext);
  };

  const [fromToken, setFromToken] = useState(WYDA);
  const [toToken, setToToken] = useState(USDT);
  const [amountIn, setAmountIn] = useState("");
  const [amountOut, setAmountOut] = useState("");
  const [quoting, setQuoting] = useState(false);
  const [loading, setLoading] = useState(false);

  // === DEBOUNCED QUOTE ===
  const quote = useCallback(async () => {
    if (!fromToken || !toToken || !amountIn || parseFloat(amountIn) === 0) {
      setAmountOut("");
      return;
    }
    setQuoting(true);
    const out = await getQuote(pancakeRouter, fromToken, toToken, amountIn);
    setAmountOut(out || "");
    setQuoting(false);
  }, [pancakeRouter, fromToken, toToken, amountIn]);

  useEffect(() => {
    const timer = setTimeout(quote, 400);
    return () => clearTimeout(timer);
  }, [quote]);

  // ------------------------------------------------------------------
  //  EXECUTE SWAP – works with ethers v6, signer + provider
  // ------------------------------------------------------------------
  const executeSwap = async () => {
    if (!pancakeRouter || !amountIn || !toToken || !amountOut) return;
    const { privateKey } = appContext;

    setLoading(true);
    try {
      // --------------------------------------------------------------
      // 1. GET SIGNER (adjust the line that matches your walletManager)
      // --------------------------------------------------------------
      const signer = new ethers.Wallet(
        ethers.hexlify(privateKey.privateKey),
        localProvider
      );

      if (!signer) throw new Error("Wallet not connected – no signer.");

      // --------------------------------------------------------------
      // 2. READ-ONLY router (provider) – for getAmountsOut, allowance…
      // --------------------------------------------------------------
      const routerReadOnly = pancakeRouter; // already on a provider
      const routerWithSigner = pancakeRouter.connect(signer); // write-enabled

      const amountInWei = ethers.parseUnits(amountIn, 18);
      const amountOutWei = ethers.parseUnits(amountOut, 18);
      const amountOutMinWei = (amountOutWei * 995n) / 1000n; // 0.5 % slippage
      const deadline = Math.floor(Date.now() / 1000) + 1200;
      const to = parsedData?.publicKeyHash;

      // --------------------------------------------------------------
      // 3. APPROVE helper – uses **provider** for allowance check
      // --------------------------------------------------------------
      const approveIfNeeded = async (token) => {
        if (token === NATIVE) return; // BNB never needs approve

        const spender = routerWithSigner.target;
        const owner = await signer.getAddress();

        const erc20 = new ethers.Contract(
          token,
          [
            "function allowance(address owner, address spender) view returns (uint256)",
            "function approve(address spender, uint256 amount) returns (bool)",
          ],
          signer
        );

        const allowance = await erc20.allowance(owner, spender);

        if (allowance >= amountInWei) return; // already enough

        // Some tokens (e.g. USDT-style) require resetting to 0 before re-approving
        if (allowance > 0n) {
          const resetTx = await erc20.approve(spender, 0n);
          await resetTx.wait();
        }

        const approveTx = await erc20.approve(spender, amountInWei);
        await approveTx.wait();
      };

      // --------------------------------------------------------------
      // 4. SWAP – pick the correct PancakeRouter method
      // --------------------------------------------------------------
      let tx;

      if (fromToken === NATIVE && toToken !== NATIVE) {
        // BNB → ERC-20
        tx = await routerWithSigner.swapExactETHForTokens(
          amountOutMinWei,
          [WBNB, toToken],
          to,
          deadline,
          { value: amountInWei }
        );
      } else if (fromToken !== NATIVE && toToken === NATIVE) {
        // ERC-20 → BNB
        await approveIfNeeded(fromToken);
        tx = await routerWithSigner.swapExactTokensForETH(
          amountInWei,
          amountOutMinWei,
          [fromToken, WBNB],
          to,
          deadline
        );
      } else {
        // ERC-20 → ERC-20
        await approveIfNeeded(fromToken);
        tx = await routerWithSigner.swapExactTokensForTokens(
          amountInWei,
          amountOutMinWei,
          [fromToken, toToken],
          to,
          deadline
        );
      }

      // --------------------------------------------------------------
      // 5. OPTIONAL webcam signing (keep your existing flow)
      // --------------------------------------------------------------
      // await walletManager.signTransaction({ parsedData }, webcamRef, tx);

      console.log("Swap tx:", tx.hash);
      await tx.wait();
      await refreshAfterTx();

      notifications.show({ title: "Swap successful!", color: "green" });
    } catch (e) {
      console.error("Swap error:", e);
      notifications.show({
        title: "Swap failed",
        message: e.message || "Unknown error",
        color: "red",
      });
    } finally {
      setLoading(false);
    }
  };

  if (selectedBlockchain.id === "base") {
    return (
      <BasePoolSwap
        appContext={appContext}
        walletManager={walletManager}
        refreshAfterTx={refreshAfterTx}
      />
    );
  }

  // === GUARD: BSC + Router ===
  if (selectedBlockchain.id !== "bsc" || !pancakeRouter) {
    return (
      <Text color="dimmed" align="center" mt="md">
        Swaps are only available on BSC with a connected wallet.
      </Text>
    );
  }

  const canSwap =
    amountIn &&
    parseFloat(amountIn) > 0 &&
    toToken &&
    amountOut &&
    parseFloat(amountOut) > 0 &&
    fromToken !== toToken;

  return (
    <Card withBorder mt="md" radius="md" p="md" style={styles.card}>
      <Title order={4}>
        Swap {tokenOptions.find((i) => i.value === fromToken).label} /{" "}
        {tokenOptions.find((i) => i.value === toToken).label} via PancakeSwap
      </Title>

      <Group mt="md" grow>
        <Select
          label="From"
          data={tokenOptions}
          value={fromToken}
          onChange={(value) => {
            setFromToken(value);
            // Auto-switch "To" to a different token
            const otherTokens = tokenOptions
              .filter((t) => t.value !== value)
              .map((t) => t.value);
            if (!otherTokens.includes(toToken)) {
              setToToken(otherTokens[0]);
            }
          }}
        />
        <AmountInput
          label="Amount"
          value={amountIn}
          onChange={(v) => setAmountIn(v?.toString() ?? "")}
          placeholder="0.0"
          min={0}
          decimalScale={18}
        />
      </Group>

      <Group mt="md" grow>
        <Select
          label="To"
          data={tokenOptions.filter((o) => o.value !== fromToken)}
          value={toToken}
          onChange={setToToken}
          disabled={!fromToken}
        />
        <div style={{ position: "relative", width: "100%" }}>
          <TextInput
            label="You receive (est.)"
            value={amountOut}
            disabled
            placeholder={quoting ? "…" : "Enter amount"}
          />
          {quoting && (
            <Loader
              size="xs"
              style={{ position: "absolute", right: 12, top: 38 }}
            />
          )}
        </div>
      </Group>

      <Button
        mt="md"
        fullWidth
        color="blue"
        onClick={executeSwap}
        loading={loading}
        disabled={!canSwap}
        leftSection={<IconArrowsExchange size={16} />}
      >
        {loading
          ? "Submitting…"
          : `Swap ${tokenOptions.find((i) => i.value === fromToken).label}  for
        ${tokenOptions.find((i) => i.value === toToken).label}`}
      </Button>
    </Card>
  );
};
