import { notifications } from "@mantine/notifications";
import { ethers } from "ethers";
import { fromWIF, decompressPublicKey } from "../utils/hdWallet";
import {
  DEPLOY_ENV,
  BRIDGE_ABI,
  ERC20_ABI,
  WRAPPED_TOKEN_ABI,
  KEYLOG_REGISTRY_ABI,
} from "../shared/constants";
import WrappedTokenArtifact from "../utils/abis/WrappedToken.json";
import axios from "axios";
import { capture } from "../shared/capture";
import {
  createParamsArrayFromObject,
  signatureFields,
} from "../utils/signature";

class YadaEthShared {
  constructor(config) {
    if (!config?.id) {
      throw new Error("YadaEthShared requires a chain config");
    }
    this.config = config;
    this.chainId = config.id;
    this.provider = config.provider;
    this.addresses = config.addresses || {};
    this.nativeSymbol = config.nativeSymbol || "ETH";
    this.nativeName = config.nativeName || "Ether";
  }

  resolveAddresses(appContext) {
    const chainId = appContext?.selectedBlockchain?.id;
    const contextAddresses = appContext?.contractAddresses || {};

    if (chainId && chainId !== this.chainId) {
      return this.addresses;
    }
    if (!contextAddresses.keyLogRegistryAddress) {
      return this.addresses;
    }

    const foreignAddresses = (
      this.config.foreignKeyLogRegistryAddresses || []
    ).map((address) => address?.toLowerCase());
    const contextKeyLog = contextAddresses.keyLogRegistryAddress.toLowerCase();
    if (foreignAddresses.includes(contextKeyLog)) {
      return this.addresses;
    }

    return { ...this.addresses, ...contextAddresses };
  }

  keyLogRegistry(addresses, runner) {
    const address = addresses?.keyLogRegistryAddress;
    if (!address || address === ethers.ZeroAddress) {
      throw new Error(
        `KeyLogRegistry is not configured for ${this.config.name}. Reselect the chain and try again.`
      );
    }
    return new ethers.Contract(address, KEYLOG_REGISTRY_ABI, runner);
  }

  async readKeyLog(registry, publicKey) {
    try {
      return await registry.buildFromPublicKey(publicKey);
    } catch (error) {
      if (error?.code === "BAD_DATA") {
        throw new Error(
          `KeyLogRegistry at ${registry.target} did not return data on ${this.config.name}. ` +
            `Check that ${this.config.name} is selected and the RPC endpoint is correct.`
        );
      }
      throw error;
    }
  }

  async fetchLog(appContext) {
    const { privateKey, setLog } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);
    if (!privateKey?.privateKey || !contractAddresses?.keyLogRegistryAddress) {
      return [];
    }
    const signer = new ethers.Wallet(
      ethers.hexlify(privateKey.privateKey),
      this.provider
    );
    const keyLogRegistry = this.keyLogRegistry(contractAddresses, signer);
    const publicKey = Buffer.from(
      signer.signingKey.publicKey.slice(2),
      "hex"
    ).slice(1);
    const updatedLog = await this.readKeyLog(keyLogRegistry, publicKey);
    if (
      typeof appContext.shouldApplyLog === "function" &&
      !appContext.shouldApplyLog()
    ) {
      return updatedLog;
    }
    setLog(updatedLog);
    return updatedLog;
  }

  // Helper to generate EIP-2612 permit
  async generatePermit(
    appContext,
    tokenAddress,
    signer,
    totalAmount,
    recipients // Array of { recipientAddress, amount, wrap, unwrap }
  ) {
    const contractAddresses = this.resolveAddresses(appContext);
    const { tokenPairs } = appContext;

    if (
      tokenAddress.toLowerCase() ===
      "0x0000000000000000000000000000000000000000"
    ) {
      console.warn(
        `Permits not applicable for ${this.nativeSymbol} (${tokenAddress}). Skipping permit generation.`
      );
      return {
        token: tokenAddress,
        amount: totalAmount,
        recipients: recipients.map((r) => ({
          recipientAddress: r.recipientAddress,
          amount: r.amount,
          wrap: r.wrap || false,
          unwrap: r.unwrap || false,
          mint: r.mint || false,
          burn: r.burn || false,
        })),
        deadline: 0,
        v: 0,
        r: ethers.ZeroHash,
        s: ethers.ZeroHash,
      };
    }

    const tokenPair = tokenPairs.find(
      (pair) => pair.wrapped.toLowerCase() === tokenAddress.toLowerCase()
    );
    const isWrapped = !!tokenPair;
    const abi = isWrapped ? WRAPPED_TOKEN_ABI : ERC20_ABI;
    const token = new ethers.Contract(tokenAddress, abi, signer);

    try {
      let name = "Unknown Token";
      try {
        name = await token.name();
      } catch (error) {
        console.warn(
          `Failed to fetch name for token ${tokenAddress}: ${error.message}. Using default name: ${name}`
        );
        notifications.show({
          title: "Warning",
          message: `Token name not available for ${tokenAddress}. Using default name: ${name}.`,
          color: "yellow",
        });
      }

      let nonce;
      try {
        if (typeof token.nonces === "function") {
          nonce = await token.nonces(signer.address);
        } else {
          // Faux permit for non-EIP-2612 tokens: signals to contract to skip permit call
          // and use transferFrom (assumes prior approve if needed)
          console.warn(
            `Token ${tokenAddress} does not support EIP-2612 (nonces function missing). Generating faux permit.`
          );
          // notifications.show({
          //   title: "Warning",
          //   message: `Permit not supported for token ${tokenAddress}. Using fallback transferFrom (approve required separately).`,
          //   color: "yellow",
          // });

          const tokenContract = new ethers.Contract(
            tokenAddress,
            ERC20_ABI,
            signer
          );
          const approveTx = await tokenContract.approve(
            contractAddresses.bridgeAddress,
            totalAmount
          );
          await approveTx.wait();
          return {
            token: tokenAddress,
            amount: totalAmount,
            recipients: recipients.map((r) => ({
              recipientAddress: r.recipientAddress,
              amount: r.amount,
              wrap: r.wrap || false,
              unwrap: r.unwrap || false,
              mint: r.mint || false,
              burn: r.burn || false,
            })),
            deadline: 0, // Flag for contract: no real permit
            v: 0,
            r: ethers.ZeroHash,
            s: ethers.ZeroHash,
          };
        }
      } catch (error) {
        // Faux permit on any error (e.g., nonces reverts)
        console.warn(
          `Error checking nonces for ${tokenAddress}: ${error.message}. Generating faux permit.`
        );
        // notifications.show({
        //   title: "Warning",
        //   message: `Permit not supported for token ${tokenAddress}. Using fallback transferFrom (approve required separately).`,
        //   color: "yellow",
        // });

        const tokenContract = new ethers.Contract(
          tokenAddress,
          ERC20_ABI,
          signer
        );
        const approveTx = await tokenContract.approve(
          contractAddresses.bridgeAddress,
          totalAmount
        );
        await approveTx.wait();
        return {
          token: tokenAddress,
          amount: totalAmount,
          recipients: recipients.map((r) => ({
            recipientAddress: r.recipientAddress,
            amount: r.amount,
            wrap: r.wrap || false,
            unwrap: r.unwrap || false,
            mint: r.mint || false,
            burn: r.burn || false,
          })),
          deadline: 0, // Flag for contract: no real permit
          v: 0,
          r: ethers.ZeroHash,
          s: ethers.ZeroHash,
        };
      }

      let version = "1";
      try {
        const domainReader = new ethers.Contract(
          tokenAddress,
          [
            "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
          ],
          signer
        );
        const eip712 = await domainReader.eip712Domain();
        if (eip712.name) name = eip712.name;
        if (eip712.version) version = eip712.version;
      } catch {
        if (
          tokenAddress.toLowerCase() ===
          "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
        ) {
          version = "2";
        }
      }
      const domain = {
        name,
        version,
        chainId: (await this.provider.getNetwork()).chainId,
        verifyingContract: tokenAddress,
      };
      const types = {
        Permit: [
          { name: "owner", type: "address" },
          { name: "spender", type: "address" },
          { name: "value", type: "uint256" },
          { name: "nonce", type: "uint256" },
          { name: "deadline", type: "uint256" },
        ],
      };
      const owner = await signer.getAddress();
      const spender = contractAddresses.bridgeAddress;
      const permitDeadline = Math.floor(Date.now() / 1000) + 60 * 60;
      const message = {
        owner,
        spender,
        value: totalAmount.toString(),
        nonce: nonce.toString(),
        deadline: permitDeadline,
      };
      const signature = await signer.signTypedData(domain, types, message);
      const { v, r, s } = ethers.Signature.from(signature);
      return {
        token: tokenAddress,
        amount: totalAmount,
        recipients: recipients.map((r) => ({
          recipientAddress: r.recipientAddress,
          amount: r.amount,
          wrap: r.wrap || false,
          unwrap: r.unwrap || false,
          mint: r.mint || false,
          burn: r.burn || false,
        })),
        deadline: permitDeadline,
        v,
        r,
        s,
      };
    } catch (error) {
      console.warn(`Permit not supported for ${tokenAddress}:`, error);
      notifications.show({
        title: "Warning",
        message: `Permit not supported for token ${tokenAddress}.`,
        color: "yellow",
      });
      // Fallback to faux permit instead of null
      return {
        token: tokenAddress,
        amount: totalAmount,
        recipients: recipients.map((r) => ({
          recipientAddress: r.recipientAddress,
          amount: r.amount,
          wrap: r.wrap || false,
          unwrap: r.unwrap || false,
          mint: r.mint || false,
          burn: r.burn || false,
        })),
        deadline: 0, // Flag for contract: no real permit
        v: 0,
        r: ethers.ZeroHash,
        s: ethers.ZeroHash,
      };
    }
  }

  async generatePermitsForTokens(
    appContext,
    signer,
    tokens,
    defaultRecipient,
    excludeTokens = [],
    amountAdjustments = new Map()
  ) {
    const { tokenPairs } = appContext;

    // Filter out excluded tokens
    const filteredTokens = tokens
      .filter(({ address }) => !excludeTokens.includes(address.toLowerCase()))
      .reduce(
        (unique, token) => {
          const addr = token.address.toLowerCase();
          if (!unique.seen.has(addr)) {
            unique.seen.add(addr);
            unique.result.push(token);
          }
          return unique;
        },
        { seen: new Set(), result: [] }
      ).result;

    // Generate permits for all tokens
    const permits = [];
    for (const { address: tokenAddress } of filteredTokens) {
      if (tokenAddress.toLowerCase() === ethers.ZeroAddress) {
        const balance = await this.provider.getBalance(signer.address);
        // Skip BNB
        const permit = {
          token: ethers.ZeroAddress,
          amount: balance,
          deadline: 0,
          v: 0,
          r: ethers.zeroPadBytes("0x", 32),
          s: ethers.zeroPadBytes("0x", 32),
          recipients: [
            {
              recipientAddress: defaultRecipient,
              amount: balance,
              wrap: false,
              unwrap: false,
              mint: false,
              burn: false,
            },
          ],
        };
        permits.push(permit);
        continue;
      }
      try {
        // Determine if the token is wrapped using tokenPairs
        const isWrapped = tokenPairs.some(
          (pair) => pair.wrapped.toLowerCase() === tokenAddress.toLowerCase()
        );
        const abi = isWrapped ? WRAPPED_TOKEN_ABI : ERC20_ABI;
        const tokenContract = new ethers.Contract(tokenAddress, abi, signer);
        const balance = await tokenContract.balanceOf(signer.address);
        const adjustment =
          amountAdjustments.get(tokenAddress.toLowerCase()) || BigInt(0);
        const adjustedAmount =
          balance > adjustment ? balance - adjustment : BigInt(0);
        if (adjustedAmount > 0n) {
          const permit = await this.generatePermit(
            appContext,
            tokenAddress,
            signer,
            adjustedAmount,
            [
              {
                recipientAddress: defaultRecipient,
                amount: adjustedAmount,
                wrap: false,
                unwrap: false,
                mint: false,
                burn: false,
              },
            ]
          );
          if (permit) permits.push(permit);
        }
      } catch (error) {
        console.warn(
          `Error generating permit for token ${tokenAddress}:`,
          error
        );
      }
    }

    return permits;
  }

  // Builds transaction history from KeyLogRegistry and token transfer events
  async buildTransactionHistory(appContext) {
    const {
      privateKey,
      log,
      setLoading,
      setTransactions,
      setCombinedHistory,
      setCurrentPage,
      selectedToken,
      loading,
    } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);

    if (!privateKey || !selectedToken) {
      return;
    }

    const signer = new ethers.Wallet(
      ethers.hexlify(privateKey.privateKey),
      this.provider
    );
    let alreadyLoading = !!loading;
    try {
      setLoading(true);
      setCombinedHistory([]); // Clear previous history
      const keyLogRegistry = this.keyLogRegistry(contractAddresses, signer);

      // Fetch key log entries
      const currentPublicKey = decompressPublicKey(
        Buffer.from(privateKey.publicKey)
      ).slice(1);

      if (log.length === 0) {
        console.log(
          "No key log entries found for public key:",
          currentPublicKey
        );
      }

      const currentAddress = await signer.getAddress();
      const currentRotation = log.length;

      // Get block numbers and timestamps for each rotation
      const rotationBlocks = await Promise.all(
        log.length > 0
          ? log.map(async (entry, index) => {
              if (!entry || !entry.publicKeyHash) {
                console.warn(`Invalid log entry at index ${index}:`, entry);
                return {
                  rotation: index,
                  publicKeyHash: "0x0",
                  blockNumber: 0,
                  timestamp: null,
                };
              }
              let blockNumber = 0;
              let timestamp = null;
              try {
                const filter = keyLogRegistry.filters.KeyLogRegistered(
                  entry.publicKeyHash
                );
                const events = await keyLogRegistry.queryFilter(
                  filter,
                  0,
                  "latest"
                );
                const event = events.find(
                  (e) => e.args.publicKeyHash === entry.publicKeyHash
                );
                if (event) {
                  const block = await this.provider.getBlock(event.blockNumber);
                  blockNumber = block.number;
                  timestamp = block.timestamp;
                } else {
                  console.warn(
                    `No KeyLogRegistered event found for ${entry.publicKeyHash}`
                  );
                }
              } catch (error) {
                // console.warn(
                //   `Error fetching block for ${entry.publicKeyHash}:`,
                //   error
                // );
              }
              return {
                rotation: index,
                publicKeyHash: entry.publicKeyHash,
                blockNumber,
                timestamp,
              };
            })
          : []
      );

      // Fetch transactions for each rotation
      const keyLogWithTransactions = await Promise.all(
        rotationBlocks.map(
          async (
            { rotation, publicKeyHash, blockNumber, timestamp },
            index
          ) => {
            const nextBlockNumber =
              index < rotationBlocks.length - 1
                ? rotationBlocks[index + 1].blockNumber
                : "latest";
            const { transactions, totalReceived, totalSent } =
              await this.fetchTransactionsForKey(
                publicKeyHash,
                rotation,
                blockNumber || 0,
                nextBlockNumber,
                selectedToken
              );

            const keyEventTransaction = {
              id: `key-event-${publicKeyHash}-${rotation}`,
              outputs: [{ to: publicKeyHash, value: "0" }],
              date: timestamp
                ? new Date(timestamp * 1000).toLocaleDateString()
                : "N/A",
              status: "Confirmed",
              type: `Key Event (${rotation === 0 ? "Inception" : "Rotation"})`,
              address: publicKeyHash,
              public_key: publicKeyHash,
              rotation,
            };

            return {
              publicKeyHash, // Minimal structure since entry may be invalid
              transactions: [keyEventTransaction, ...transactions],
              totalReceived: ethers.formatEther(totalReceived),
              totalSent: ethers.formatEther(totalSent),
              type: "Key Event",
              rotation,
            };
          }
        )
      );

      // Fetch transactions for the current key
      const currentKeyPending = await this.fetchTransactionsForKey(
        currentAddress,
        currentRotation,
        rotationBlocks.length > 0
          ? rotationBlocks[rotationBlocks.length - 1].blockNumber
          : 0,
        "latest",
        selectedToken
      );

      setTransactions(keyLogWithTransactions);

      // Combine key events and transactions
      const combined = [
        ...keyLogWithTransactions.flatMap((entry) =>
          entry.transactions.map((txn) => ({
            ...txn,
            rotation: entry.rotation,
            public_key_hash: entry.publicKeyHash,
          }))
        ),
        ...currentKeyPending.transactions.map((txn) => ({
          ...txn,
          rotation: currentRotation,
          public_key_hash: currentAddress,
        })),
      ];

      // Sort by rotation and date
      combined.sort((a, b) => {
        if (a.rotation !== b.rotation) return a.rotation - b.rotation;
        if (a.type.includes("Key Event") && !b.type.includes("Key Event"))
          return -1;
        if (!b.type.includes("Key Event") && a.type.includes("Key Event"))
          return 1;
        const dateA = a.date === "N/A" ? new Date(0) : new Date(a.date);
        const dateB = b.date === "N/A" ? new Date(0) : new Date(b.date);
        return dateB - dateA;
      });

      console.log("Combined transaction history:", combined); // Debug log
      setCombinedHistory(combined);
      setCurrentPage(1);
    } catch (error) {
      console.error("Error building transaction history:", error);
      notifications.show({
        title: "Error",
        message: "Failed to load wallet history",
        color: "red",
      });
    } finally {
      if (!alreadyLoading) setLoading(false);
    }
  }

  async fetchTransactionsForKey(
    appContext,
    publicKeyHash,
    rotation,
    fromBlock,
    toBlock,
    selectedToken
  ) {
    try {
      const { privateKey, supportedTokens } = appContext;
      const contractAddresses = this.resolveAddresses(appContext);
      if (!privateKey) {
        return {
          transactions: [],
          totalReceived: BigInt(0),
          totalSent: BigInt(0),
        };
      }
      const signer = new ethers.Wallet(
        ethers.hexlify(privateKey.privateKey),
        this.provider
      );
      const bridge = new ethers.Contract(
        contractAddresses.bridgeAddress,
        BRIDGE_ABI,
        signer
      );
      let transactionsForKey = [];
      let totalReceivedForKey = BigInt(0);
      let totalSentForKey = BigInt(0);

      const toBlockNumber =
        toBlock === "latest" ? await this.provider.getBlockNumber() : toBlock;

      if (selectedToken === ethers.ZeroAddress) {
        // Fetch native ETH (BNB equivalent in Hardhat) transactions
        const filter = {
          fromBlock: fromBlock,
          toBlock: toBlockNumber,
          address: null, // No specific contract for native ETH
          topics: [],
        };

        // Get all blocks in the range and check transactions
        const blocks = [];
        for (let i = fromBlock; i <= toBlockNumber; i++) {
          try {
            const block = await this.provider.getBlock(i, true); // Include transactions
            if (block && block.transactions.length > 0) {
              blocks.push(block);
            }
          } catch (error) {
            console.warn(`Error fetching block ${i}:`, error);
          }
        }

        const token = supportedTokens.find(
          (item) => item.address === selectedToken
        );

        for (const block of blocks) {
          for (const txHash of block.transactions) {
            try {
              const tx = await this.provider.getTransaction(txHash);
              if (!tx) continue;

              const receipt = await tx.wait();
              if (receipt.status !== 1) continue; // Skip failed transactions

              const isReceived =
                tx.to && tx.to.toLowerCase() === publicKeyHash.toLowerCase();
              const isSent =
                tx.from.toLowerCase() === publicKeyHash.toLowerCase();

              if (isReceived || isSent) {
                const value = tx.value;
                if (isReceived) {
                  totalReceivedForKey += value;
                } else if (isSent) {
                  totalSentForKey += value;
                }
                transactionsForKey.push({
                  id: tx.hash,
                  outputs: [
                    {
                      to: isReceived ? publicKeyHash : tx.to,
                      value: ethers.formatEther(value),
                    },
                  ],
                  date: new Date(block.timestamp * 1000).toLocaleDateString(),
                  status: "Confirmed",
                  type: (isReceived ? "Received " : "Sent ") + token.symbol,
                  address: publicKeyHash,
                  public_key: publicKeyHash,
                  rotation,
                });
              }
            } catch (error) {
              console.warn(`Error processing transaction ${txHash}:`, error);
            }
          }
        }
      } else {
        // Fetch ERC20 token transactions
        const tokenContract = new ethers.Contract(
          selectedToken,
          ERC20_ABI,
          signer
        );
        const wrappedToken = await bridge.originalToWrapped(selectedToken);
        const isWrapped = wrappedToken !== ethers.ZeroAddress;
        const contract = isWrapped
          ? new ethers.Contract(wrappedToken, WRAPPED_TOKEN_ABI, signer)
          : tokenContract;

        const receivedFilter = contract.filters.Transfer(null, publicKeyHash);
        const sentFilter = contract.filters.Transfer(publicKeyHash, null);
        const [receivedEvents, sentEvents] = await Promise.all([
          contract.queryFilter(receivedFilter, fromBlock, toBlockNumber),
          contract.queryFilter(sentFilter, fromBlock, toBlockNumber),
        ]);

        const receivedTxns = await Promise.all(
          receivedEvents.map(async (event) => {
            try {
              const block = await this.provider.getBlock(event.blockNumber);
              const value = event.args.value;
              totalReceivedForKey += value;
              return {
                id: event.transactionHash,
                outputs: [
                  { to: publicKeyHash, value: ethers.formatEther(value) },
                ],
                date: new Date(block.timestamp * 1000).toLocaleDateString(),
                status: "Confirmed",
                type: `Received ${isWrapped ? "Wrapped Token" : "Token"}`,
                address: publicKeyHash,
                public_key: publicKeyHash,
                rotation,
              };
            } catch (error) {
              console.warn(
                `Error processing received event ${event.transactionHash}:`,
                error
              );
              return null;
            }
          })
        );

        const sentTxns = await Promise.all(
          sentEvents.map(async (event) => {
            try {
              const block = await this.provider.getBlock(event.blockNumber);
              const value = event.args.value;
              totalSentForKey += value;
              return {
                id: event.transactionHash,
                outputs: [
                  { to: event.args.to, value: ethers.formatEther(value) },
                ],
                date: new Date(block.timestamp * 1000).toLocaleDateString(),
                status: "Confirmed",
                type: `Sent ${isWrapped ? "Wrapped Token" : "Token"}`,
                address: publicKeyHash,
                public_key: publicKeyHash,
                rotation,
              };
            } catch (error) {
              console.warn(
                `Error processing sent event ${event.transactionHash}:`,
                error
              );
              return null;
            }
          })
        );

        transactionsForKey.push(
          ...receivedTxns.filter((tx) => tx !== null),
          ...sentTxns.filter((tx) => tx !== null)
        );
      }

      return {
        transactions: transactionsForKey,
        totalReceived: totalReceivedForKey,
        totalSent: totalSentForKey,
      };
    } catch (error) {
      console.error(
        `Error fetching transactions for key ${publicKeyHash}:`,
        error
      );
      notifications.show({
        title: "Error",
        message: `Failed to load transactions for key ${publicKeyHash.slice(
          0,
          8
        )}...`,
        color: "red",
      });
      return {
        transactions: [],
        totalReceived: BigInt(0),
        totalSent: BigInt(0),
      };
    }
  }

  // Checks wallet initialization status
  async checkInitializationStatus(appContext) {
    const { privateKey, setLog, parsedData } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);

    if (!privateKey || !contractAddresses.keyLogRegistryAddress) {
      return { status: "no_signer" };
    }

    const signer = new ethers.Wallet(
      ethers.hexlify(privateKey.privateKey),
      this.provider
    );

    try {
      const keyLogRegistry = this.keyLogRegistry(contractAddresses, signer);
      const address = await signer.getAddress();
      const publicKey = Buffer.from(
        signer.signingKey.publicKey.slice(2),
        "hex"
      ).slice(1);
      const fetchedLog = await this.readKeyLog(keyLogRegistry, publicKey);

      // Debug: Log raw fetchedLog
      console.log(
        "Raw fetchedLog:",
        JSON.stringify(
          fetchedLog,
          (key, value) =>
            typeof value === "bigint" ? value.toString() : value,
          2
        )
      );

      // Filter out duplicates and invalid entries
      const uniqueLog = [];
      const seenKeys = new Set();
      for (const entry of fetchedLog) {
        if (
          entry &&
          entry.publicKeyHash &&
          entry.publicKeyHash !== ethers.ZeroAddress &&
          !seenKeys.has(entry.publicKeyHash)
        ) {
          uniqueLog.push({
            twicePrerotatedKeyHash: entry.twicePrerotatedKeyHash,
            prerotatedKeyHash: entry.prerotatedKeyHash,
            publicKeyHash: entry.publicKeyHash,
            prevPublicKeyHash: entry.prevPublicKeyHash,
            outputAddress: entry.outputAddress,
            hasRelationship: entry.hasRelationship,
            isOnChain: entry.isOnChain,
            flag: Number(entry.flag), // Convert enum to number for clarity
          });
          seenKeys.add(entry.publicKeyHash);
        }
      }

      // Sort by rotation (using index as a proxy since flag may not be reliable)
      uniqueLog.sort((a, b) => {
        const rotationA =
          a.prevPublicKeyHash === ethers.ZeroAddress
            ? 0
            : uniqueLog.indexOf(a) + 1;
        const rotationB =
          b.prevPublicKeyHash === ethers.ZeroAddress
            ? 0
            : uniqueLog.indexOf(b) + 1;
        return rotationA - rotationB;
      });

      // Debug: Log filtered log and check for duplicates
      console.log(
        "Filtered uniqueLog:",
        JSON.stringify(
          uniqueLog,
          (key, value) =>
            typeof value === "bigint" ? value.toString() : value,
          2
        )
      );
      if (uniqueLog.length > 0) {
        for (let i = 0; i < uniqueLog.length - 1; i++) {
          for (let j = i + 1; j < uniqueLog.length; j++) {
            if (uniqueLog[i].publicKeyHash === uniqueLog[j].publicKeyHash) {
              console.warn(
                `Duplicate publicKeyHash detected: ${uniqueLog[i].publicKeyHash} at indices ${i} and ${j}`
              );
            }
          }
        }
      }

      if (uniqueLog.length === 0) {
        return { status: "no_transaction" };
      }
      setLog(uniqueLog);

      const latestEntry = uniqueLog[uniqueLog.length - 1];
      if (latestEntry.publicKeyHash === address) {
        return { status: "active" };
      }

      const isKeyInLog = uniqueLog.some(
        (entry) => entry.isOnChain && entry.publicKeyHash === address
      );
      if (isKeyInLog) {
        const logEntry = uniqueLog.find(
          (entry) => !entry.mempool && entry.publicKeyHash === address
        );
        return { status: "revoked" };
      }

      const lastLogEntry = uniqueLog[uniqueLog.length - 1];
      if (parsedData.prerotatedKeyHash === lastLogEntry.prerotatedKeyHash) {
        if (uniqueLog.length > 0) {
          const sameAddr = (a, b) =>
            a && b && a.toLowerCase() === b.toLowerCase();
          const isValidContinuity =
            sameAddr(lastLogEntry.publicKeyHash, parsedData.prevPublicKeyHash) &&
            sameAddr(lastLogEntry.prerotatedKeyHash, address) &&
            sameAddr(
              lastLogEntry.twicePrerotatedKeyHash,
              parsedData.prerotatedKeyHash
            );

          if (!isValidContinuity) {
            return { status: "invalid_continuity" };
          }
        } else if (parsedData.prevPublicKeyHash && parsedData.rotation !== 0) {
          return { status: "invalid_continuity" };
        } else {
          return { status: "no_transaction" };
        }
      }

      return { status: "active" };
    } catch (error) {
      console.error("Error checking key event log:", error);
      notifications.show({
        title: "Error",
        message: "Failed to check wallet status",
        color: "red",
      });
      return { status: "error" };
    }
  }

  // Checks and initializes wallet status
  async checkStatus(appContext) {
    const { setIsInitialized, log } = appContext;

    const initStatus = await this.checkInitializationStatus(appContext);
    if (initStatus.status === "active") {
      setIsInitialized(true);
      localStorage.setItem("walletIsInitialized", "true");
    } else if (initStatus.status === "revoked") {
      setIsInitialized(true);
      localStorage.setItem("walletIsInitialized", "true");
      notifications.show({
        title: "Key Revoked",
        message: `Key at rotation ${log.length} is revoked. Please scan or use the next key.`,
        color: "yellow",
      });
    } else if (initStatus.status === "no_transaction") {
      notifications.show({
        title: "No Key Event Log Entry",
        message: "Submitting wallet initialization transaction.",
        color: "yellow",
      });
    } else if (
      initStatus.status === "invalid_continuity" ||
      initStatus.status === "invalid_rotation"
    ) {
      notifications.show({
        title:
          initStatus.status === "invalid_rotation"
            ? "Invalid Key Rotation"
            : "Invalid Key Continuity",
        message:
          initStatus.status === "invalid_rotation"
            ? `Expected key rotation ${log.length}, but current key is rotation ${log.length}. Please use the correct key.`
            : "The key does not maintain continuity with the key event log. Check your PIN and try again.",
        color: "red",
      });
    } else if (initStatus.status === "error") {
      notifications.show({
        title: "Error",
        message:
          "An error occurred while checking wallet status. Please try again.",
        color: "red",
      });
    }
  }

  // Fetches token balances
  async fetchBalance(appContext, addressOverride, setStateVars = true) {
    const {
      privateKey,
      selectedToken,
      setLoading,
      setBalance,
      setBalanceForChain,
      getBalanceEpoch,
      setSymbol,
      supportedTokens,
      log,
      parsedData,
      loading,
      selectedBlockchain,
    } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);
    const applyBalance = (value) => {
      if (typeof setBalanceForChain === "function") {
        setBalanceForChain(selectedBlockchain?.id, value);
      } else {
        setBalance(value);
      }
    };
    const epoch =
      typeof getBalanceEpoch === "function" ? getBalanceEpoch() : undefined;
    const isCurrent = () =>
      epoch === undefined ||
      typeof getBalanceEpoch !== "function" ||
      getBalanceEpoch() === epoch;

    if (!privateKey || !selectedToken || !contractAddresses.bridgeAddress)
      return;

    const signer = new ethers.Wallet(
      ethers.hexlify(privateKey.privateKey),
      this.provider
    );
    let alreadyLoading = !!loading;
    let returnVars = {};
    try {
      setLoading(true);
      const address = addressOverride || (await signer.getAddress());
      let originalBalance = BigInt(0);
      let wrappedBalance = BigInt(0);

      const bridge = new ethers.Contract(
        contractAddresses.bridgeAddress,
        BRIDGE_ABI,
        signer
      );
      const wrappedToken = await bridge.originalToWrapped(selectedToken);
      const hasWrapped = wrappedToken !== ethers.ZeroAddress;

      if (selectedToken === ethers.ZeroAddress) {
        setSymbol(this.nativeSymbol.toLowerCase());
        originalBalance = await this.provider.getBalance(address);
        if (hasWrapped) {
          const wrappedContract = new ethers.Contract(
            wrappedToken,
            WRAPPED_TOKEN_ABI,
            signer
          );
          wrappedBalance = await wrappedContract.balanceOf(address);
        }
      } else {
        const token = supportedTokens.find(
          (item) => item.address === selectedToken
        );
        setSymbol(token.symbol);

        const tokenContract = new ethers.Contract(
          selectedToken,
          ERC20_ABI,
          signer
        );
        originalBalance = await tokenContract.balanceOf(address);
        if (hasWrapped) {
          const wrappedContract = new ethers.Contract(
            wrappedToken,
            WRAPPED_TOKEN_ABI,
            signer
          );
          wrappedBalance = await wrappedContract.balanceOf(address);
        }
      }
      returnVars = {
        original: originalBalance,
        wrapped: wrappedBalance,
      };
      let originalDecimals = 18;
      if (selectedToken !== ethers.ZeroAddress) {
        const tokenContract = new ethers.Contract(
          selectedToken,
          ERC20_ABI,
          signer
        );
        originalDecimals = Number(await tokenContract.decimals());
      }
      if (setStateVars && isCurrent())
        applyBalance({
          original: ethers.formatUnits(originalBalance, originalDecimals),
          wrapped: ethers.formatEther(wrappedBalance),
        });
      notifications.show({
        title: "Success",
        message: `Balance refreshed for ${
          selectedToken === ethers.ZeroAddress
            ? this.nativeSymbol
            : "selected token"
        }`,
        color: "green",
      });
    } catch (error) {
      console.error("Error fetching balance:", error);
      notifications.show({
        title: "Error",
        message: "Failed to load wallet balance",
        color: "red",
      });
      if (setStateVars && isCurrent()) applyBalance(null);
    } finally {
      if (!alreadyLoading) setLoading(false);
    }
    return returnVars;
  }

  // Initializes key event log
  async initializeKeyEventLog(appContext) {
    const {
      privateKey,
      setLoading,
      parsedData,
      tokenPairs,
      setIsInitialized,
      setIsSubmitting,
      setLog,
      sendWrapped,
    } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);
    if (!privateKey) return;

    const signer = new ethers.Wallet(
      ethers.hexlify(privateKey.privateKey),
      this.provider
    );
    if (!signer) return;

    try {
      setLoading(true);
      setIsSubmitting(true);
      const bridge = new ethers.Contract(
        contractAddresses.bridgeAddress,
        BRIDGE_ABI,
        signer
      );
      const keyLogRegistry = this.keyLogRegistry(contractAddresses, signer);

      const prerotatedKeyHash = parsedData.prerotatedKeyHash;
      const twicePrerotatedKeyHash = parsedData.twicePrerotatedKeyHash;
      const prevPublicKeyHash = parsedData.prevPublicKeyHash;
      const outputAddress = prerotatedKeyHash;
      const hasRelationship = false;

      const tokenPairs = await this.fetchTokenPairs(appContext);
      const supportedTokens = tokenPairs.map((pair) => ({
        address: pair.original,
        symbol: pair.symbol,
        name: pair.name,
        decimals: 18,
      }));

      // Fetch supported tokens
      const allTokens = [
        ...supportedTokens.map((token) => ({ address: token.address })),
        ...tokenPairs
          .filter((pair) => pair.wrapped !== ethers.ZeroAddress)
          .map((pair) => ({ address: pair.wrapped })),
      ];

      // Generate permits for all tokens
      const permits = await this.generatePermitsForTokens(
        appContext,
        signer,
        allTokens,
        outputAddress,
        []
      );

      // Always ensure a native token permit is included for inception
      // (new bridge may have no token pairs yet, so generatePermitsForTokens returns empty)
      if (!permits.find((p) => p.token === ethers.ZeroAddress)) {
        const nativeBalance = await this.provider.getBalance(signer.address);
        if (nativeBalance > 0n) {
          permits.push({
            token: ethers.ZeroAddress,
            amount: nativeBalance,
            deadline: 0,
            v: 0,
            r: ethers.zeroPadBytes("0x", 32),
            s: ethers.zeroPadBytes("0x", 32),
            recipients: [
              {
                recipientAddress: outputAddress,
                amount: nativeBalance,
                wrap: false,
                unwrap: false,
                mint: false,
                burn: false,
              },
            ],
          });
        }
      }
      const publicKey = decompressPublicKey(
        Buffer.from(privateKey.publicKey)
      ).slice(1);
      const unconfirmedKeyData = {
        amount: 0,
        publicKey: publicKey,
        prerotatedKeyHash: prerotatedKeyHash,
        twicePrerotatedKeyHash: twicePrerotatedKeyHash,
        prevPublicKeyHash: ethers.ZeroAddress,
        outputAddress: prerotatedKeyHash,
      };

      const nonce = await bridge.nonces(signer.address);
      const { chainId: domainChainId } = await this.provider.getNetwork();
      const unconfirmedMessageHash = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(signatureFields, [
          ethers.ZeroAddress,
          [],
          createParamsArrayFromObject(unconfirmedKeyData),
          nonce,
          domainChainId,
          bridge.target,
        ])
      );
      const unconfirmedSignature = await signer.signMessage(
        ethers.getBytes(unconfirmedMessageHash)
      );
      // Estimate gas and calculate native token amount to send
      const balance = await this.provider.getBalance(signer.address);
      const feeData = await this.provider.getFeeData();
      const gasPrice = feeData.gasPrice;
      console.log("Calling registerKeyWithTransfer with permits:", permits);
      const gasEstimate = await bridge.registerKeyPairWithTransfer.estimateGas(
        {
          token: ethers.ZeroAddress,
          fee: {
            token: ethers.ZeroAddress,
            fee: 0,
            expires: 0,
            signature: "0x",
          }, //fee
          newTokenPairs: [],
          permits,
          unconfirmed: unconfirmedKeyData,
          unconfirmedSignature,
          confirming: {
            amount: 0,
            publicKey: "0x",
            prerotatedKeyHash: ethers.ZeroAddress,
            twicePrerotatedKeyHash: ethers.ZeroAddress,
            prevPublicKeyHash: ethers.ZeroAddress,
            outputAddress: ethers.ZeroAddress,
          },
          confirmingSignature: "0x",
        },
        { value: balance }
      );
      const gasCost = gasEstimate * gasPrice * 2n;

      const amountToSend = balance - gasCost;

      if (amountToSend <= 0n) {
        throw new Error(
          `Insufficient ${this.nativeSymbol} balance: ${ethers.formatEther(
            balance
          )} ${this.nativeSymbol}`
        );
      }

      const bnbPermit = permits.find((p) => p.token === ethers.ZeroAddress);
      if (bnbPermit) {
        bnbPermit.amount -= gasCost;
        bnbPermit.recipients[0].amount -= gasCost;
      }

      const tx = await bridge.registerKeyPairWithTransfer(
        {
          token: ethers.ZeroAddress,
          fee: {
            token: ethers.ZeroAddress,
            fee: 0,
            expires: 0,
            signature: "0x",
          }, //fee
          newTokenPairs: [],
          permits,
          unconfirmed: unconfirmedKeyData,
          unconfirmedSignature,
          confirming: {
            amount: 0,
            publicKey: "0x",
            prerotatedKeyHash: ethers.ZeroAddress,
            twicePrerotatedKeyHash: ethers.ZeroAddress,
            prevPublicKeyHash: ethers.ZeroAddress,
            outputAddress: ethers.ZeroAddress,
          },
          confirmingSignature: "0x",
        },
        { value: balance - gasCost }
      );
      await tx.wait();

      const updatedLog = await keyLogRegistry.buildFromPublicKey(
        decompressPublicKey(Buffer.from(privateKey.publicKey)).slice(1)
      );
      setLog(updatedLog);

      notifications.show({
        title: "Success",
        message: "Key event log initialized and token balances transferred",
        color: "green",
      });
    } catch (error) {
      console.error("Error initializing key event log:", error);
      notifications.show({
        title: "Error",
        message: `Failed to initialize wallet: ${error.message}`,
        color: "red",
      });
    } finally {
      setLoading(false);
      setIsSubmitting(false);
    }
  }

  async signTransaction(appContext, webcamRef) {
    const {
      selectedToken,
      privateKey,
      recipients,
      sendWrapped,
    } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);
    const tokenPairs = await this.fetchTokenPairs(appContext);

    const signer = new ethers.Wallet(
      ethers.hexlify(privateKey.privateKey),
      this.provider
    );

    const selectedTokenPair = tokenPairs.find(
      (t) => t.original === selectedToken || t.wrapped === selectedToken
    );
    const token = sendWrapped
      ? selectedTokenPair.wrapped
      : selectedTokenPair.original;
    const tokenDecimals = selectedTokenPair.decimals;

    // Validate recipients
    recipients.forEach((r) => {
      if (!ethers.isAddress(r.address) || r.address === ethers.ZeroAddress) {
        throw new Error(`Invalid recipient address: ${r.address}`);
      }
      if (isNaN(parseFloat(r.amount)) || parseFloat(r.amount) <= 0) {
        throw new Error(`Invalid recipient amount: ${r.amount}`);
      }
    });

    // Calculate total recipient value
    const totalRecipientValue = recipients.reduce((sum, r) => {
      return sum + ethers.parseUnits(r.amount, tokenDecimals);
    }, BigInt(0));

    const isBNB = token === ethers.ZeroAddress;
    // Check balances
    let remainingTokenBalance = BigInt(0);
    if (!isBNB) {
      const tokenContract = new ethers.Contract(
        token,
        sendWrapped ? WRAPPED_TOKEN_ABI : ERC20_ABI,
        signer
      );
      const balance = await tokenContract.balanceOf(signer.address);
      if (balance < totalRecipientValue) {
        throw new Error(
          `Insufficient balance for ${token.symbol}: ${ethers.formatUnits(
            balance,
            tokenDecimals
          )} available, need ${ethers.formatUnits(
            totalRecipientValue,
            tokenDecimals
          )}`
        );
      }
      remainingTokenBalance = balance - totalRecipientValue;
    }

    const bnbBalance = await this.provider.getBalance(signer.address);
    let totalBNBToRecipients = BigInt(0);
    if (isBNB) {
      totalBNBToRecipients = totalRecipientValue;
      if (bnbBalance < totalBNBToRecipients) {
        throw new Error(
          `Insufficient ${this.nativeSymbol} balance: ${ethers.formatEther(
            bnbBalance
          )} available, need ${ethers.formatEther(totalBNBToRecipients)}`
        );
      }
    }

    const excludedTokens = [];

    let permit;
    if (isBNB) {
      excludedTokens.push(ethers.ZeroAddress);
      permit = {
        token: ethers.ZeroAddress,
        amount: bnbBalance,
        deadline: 0,
        v: 0,
        r: ethers.ZeroHash,
        s: ethers.ZeroHash,
        recipients: recipients.map((r) => ({
          recipientAddress: r.address,
          amount: ethers.parseUnits(r.amount, tokenDecimals),
          wrap: false,
          unwrap: false,
          mint: false,
          burn: false,
        })),
      };
    } else {
      excludedTokens.push(token.toLowerCase());
      permit = await this.generatePermit(
        appContext,
        token,
        signer,
        totalRecipientValue + remainingTokenBalance,
        [
          ...recipients.map((r) => ({
            recipientAddress: r.address,
            amount: ethers.parseUnits(r.amount, tokenDecimals),
            wrap: false,
            unwrap: false,
            mint: false,
            burn: false,
          })),
        ]
      );
    }
    const result = await this.buildAndExecuteTransaction(
      appContext,
      webcamRef,
      token,
      [], // token pairs to add
      excludedTokens, // to exclude for permits
      {
        token: ethers.ZeroAddress,
        fee: 0,
        expires: 0,
        signature: "0x",
      },
      tokenPairs.reduce((prev, curr) => {
        prev.push({ address: curr.original });
        prev.push({ address: curr.wrapped });
        return prev;
      }, []), // supported Tokens
      permit
    );
    if (result.status === true) {
      notifications.show({
        title: "Success",
        message: `${ethers.formatEther(
          isBNB ? totalBNBToRecipients : totalRecipientValue
        )} tokens sent successfully!`,
        color: "green",
      });
      console.log(
        `${ethers.formatEther(
          isBNB ? totalBNBToRecipients : totalRecipientValue
        )} tokens sent successfully`
      );
    } else {
      notifications.show({
        title: "Error",
        message: result.message,
        color: "red",
      });
      throw new Error(result.message);
    }
  }

  // Check if contracts are deployed
  async checkDeployment(appContext) {
    const { setContractAddresses, setIsDeployed } = appContext;
    try {
      let deployedz = true;
      let addressesz = this.resolveAddresses(appContext);

      if (!this.config.staticDeployment && DEPLOY_ENV === "localhost") {
        const response = await axios.post(
          "http://localhost:3001/check-deployment",
          {}
        );
        deployedz = response.data.deployed;
        addressesz = response.data.addresses;
      }

      if (deployedz && addressesz) {
        setContractAddresses(addressesz);
        setIsDeployed(true);
        return { status: true, addresses: addressesz };
      }

      setIsDeployed(false);
      return { status: false };
    } catch (error) {
      console.error("Error checking deployment:", error);
      notifications.show({
        title: "Error",
        message: "Failed to check contract deployment status",
        color: "red",
      });
      setIsDeployed(false);
      return { status: false, error: error.message };
    }
  }

  // Rotate key with a single QR scan
  async rotateKey(appContext, webcamRef) {
    const {
      privateKey,
      parsedData,
      setIsScannerOpen,
      setParsedData,
      setLoading,
      log,
      setLog,
      contractAddresses,
      setPrivateKey,
      setWif,
      supportedTokens,
    } = appContext;

    try {
      notifications.show({
        title: "Key Rotation Required",
        message: `Please scan the QR code for the next key (rotation ${log.length}${
          log[log.length - 1]?.prerotatedKeyHash
            ? `, ${log[log.length - 1].prerotatedKeyHash}`
            : ""
        }).`,
        color: "yellow",
      });
      setIsScannerOpen(true);

      let qrData;
      let attempts = 0;
      const maxAttempts = 100;
      while (attempts < maxAttempts) {
        try {
          qrData = await capture(webcamRef);
          break;
        } catch (error) {
          attempts++;
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
      }
      if (!qrData) {
        throw new Error("No QR code scanned within time limit");
      }

      setIsScannerOpen(false);
      setLoading(true);

      const { newPrivateKey, newParsedData } = await this.processScannedQR(
        appContext,
        qrData,
        false
      );
      setParsedData(newParsedData);
      setPrivateKey(newPrivateKey);
      setWif(newParsedData.wif);

      notifications.show({
        title: "Success",
        message: "Key rotation completed successfully.",
        color: "green",
      });
    } catch (error) {
      console.error("Key rotation error:", error);
      notifications.show({
        title: "Error",
        message: error.message || "Failed to rotate key",
        color: "red",
      });
    } finally {
      setLoading(false);
      setIsScannerOpen(false);
    }
  }

  // Deploy function to send POST request with three WIFs
  async deploy(appContext, wif1, wif2, wif3, cprkh, ctprkh, clean) {
    const { setContractAddresses, setIsDeployed } = appContext;

    try {
      if (this.config.requireDeployerBalance) {
        const deployer = new ethers.Wallet(
          ethers.hexlify(fromWIF(wif1).privateKey)
        );
        const balance = await this.provider.getBalance(deployer.address);
        if (balance === 0n) {
          return {
            status: false,
            error: `Send ${this.nativeSymbol} to the deployer ${deployer.address}. Balance is 0.`,
          };
        }
      }

      const response = await axios.post("http://localhost:3001/deploy", {
        deployEnv: this.config.deployEnv,
        wif1,
        wif2,
        wif3,
        cprkh,
        ctprkh,
        clean,
      });

      const { status, addresses, error } = response.data;

      if (status && addresses) {
        setContractAddresses(addresses);
        setIsDeployed(true);
        notifications.show({
          title: `${this.config.name} deployment successful`,
          message: `Bridge ${addresses.bridgeAddress}`,
          color: "green",
        });
        return { status: true, addresses };
      } else {
        throw new Error(error || "Failed to deploy contracts");
      }
    } catch (error) {
      console.error("Deployment error:", error);
      notifications.show({
        title: "Error",
        message: error.message || "Failed to deploy contracts",
        color: "red",
      });
      return { status: false, error: error.message };
    }
  }

  // Processes QR code in YadaCoin format: wifString|prerotatedKeyHash|twicePrerotatedKeyHash|prevPublicKeyHash|rotation
  async processScannedQR(
    appContext,
    qrData,
    isTransactionFlow = false,
    isDeployment = false
  ) {
    const {
      setUserKeyState,
      setSigner,
      privateKey,
      log,
      setLog,
      selectedBlockchain,
    } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);

    try {
      const [
        wifString,
        prerotatedKeyHash,
        twicePrerotatedKeyHash,
        prevPublicKeyHash,
        rotation,
      ] = qrData.split("|");

      // Validate inputs
      if (
        !wifString ||
        !ethers.isAddress(prerotatedKeyHash) ||
        !ethers.isAddress(twicePrerotatedKeyHash) ||
        (prevPublicKeyHash && !ethers.isAddress(prevPublicKeyHash)) ||
        isNaN(parseInt(rotation, 10))
      ) {
        throw new Error(
          `Incorrect blockchain selected on device. Restart the device and select ${
            selectedBlockchain?.name || this.config.name
          }.`
        );
      }

      if (
        !isDeployment &&
        parseInt(rotation) !== (isTransactionFlow ? log.length + 1 : log.length)
      ) {
        throw new Error(
          `Incorrect rotation scanned from device. Set the rotation on the device to ${
            isTransactionFlow ? log.length + 1 : log.length
          }.`
        );
      }

      // Convert WIF to Ethereum wallet
      const newWallet = fromWIF(wifString);
      const publicKey = newWallet.publicKey;
      const signer = new ethers.Wallet(
        ethers.hexlify(newWallet.privateKey),
        this.provider
      );
      setSigner(signer);
      const publicKeyHash = signer.address;

      const newParsedData = {
        publicKey,
        publicKeyHash,
        prerotatedKeyHash,
        twicePrerotatedKeyHash,
        prevPublicKeyHash: prevPublicKeyHash || ethers.ZeroAddress,
        rotation: parseInt(rotation, 10),
        wif: wifString,
        blockchain: selectedBlockchain?.id || this.chainId,
      };

      if (isDeployment) {
        return { newPrivateKey: newWallet, newParsedData };
      }

      // Fetch key log only for non-deployment cases
      const keyLogRegistry = this.keyLogRegistry(contractAddresses, signer);

      const updatedLog = await this.readKeyLog(
        keyLogRegistry,
        decompressPublicKey(
          Buffer.from(privateKey ? privateKey.publicKey : newWallet.publicKey)
        ).slice(1)
      );

      // Validate key continuity for non-deployment
      this.validateKeyContinuity(
        appContext,
        newParsedData,
        updatedLog,
        isTransactionFlow
      );
      setLog(updatedLog);

      return { newPrivateKey: newWallet, newParsedData };
    } catch (error) {
      console.error("QR code parsing error:", error);
      notifications.show({
        title: "Error",
        message: "Failed to process QR code",
        color: "red",
      });
      throw error;
    }
  }

  // Validates key continuity for deployment (3 QR codes, no fetchedLog)
  validateDeploymentKeyContinuity(appContext, qrResults) {
    if (!Array.isArray(qrResults) || qrResults.length !== 3) {
      throw new Error("Exactly three QR codes are required for deployment");
    }

    qrResults.forEach((newParsedData, index) => {
      // First key should have no prevPublicKeyHash (or ZeroAddress)
      // if (newParsedData.rotation === 0) {
      //   if (newParsedData.prevPublicKeyHash !== ethers.ZeroAddress) {
      //     throw new Error(
      //       `First key (rotation 0) must have prevPublicKeyHash as ZeroAddress, got ${newParsedData.prevPublicKeyHash}`
      //     );
      //   }
      // }

      // Check continuity between consecutive keys
      if (index < qrResults.length - 1) {
        const nextParsedData = qrResults[index + 1];
        // Current key's prerotatedKeyHash should match next key's publicKeyHash
        if (newParsedData.prerotatedKeyHash !== nextParsedData.publicKeyHash) {
          throw new Error(
            `Key at position ${index + 1} (rotation ${
              newParsedData.rotation
            }) prerotatedKeyHash (${
              newParsedData.prerotatedKeyHash
            }) does not match next key's publicKeyHash (${
              nextParsedData.publicKeyHash
            })`
          );
        }
        // Current key's twicePrerotatedKeyHash should match next key's prerotatedKeyHash
        if (
          newParsedData.twicePrerotatedKeyHash !==
          nextParsedData.prerotatedKeyHash
        ) {
          throw new Error(
            `Key at position ${index + 1} (rotation ${
              newParsedData.rotation
            }) twicePrerotatedKeyHash (${
              newParsedData.twicePrerotatedKeyHash
            }) does not match next key's prerotatedKeyHash (${
              nextParsedData.prerotatedKeyHash
            })`
          );
        }
        // Next key's prevPublicKeyHash should match current key's publicKeyHash
        if (nextParsedData.prevPublicKeyHash !== newParsedData.publicKeyHash) {
          throw new Error(
            `Key at position ${index + 2} (rotation ${
              nextParsedData.rotation
            }) prevPublicKeyHash (${
              nextParsedData.prevPublicKeyHash
            }) does not match current key's publicKeyHash (${
              newParsedData.publicKeyHash
            })`
          );
        }
      }
    });

    return true;
  }

  // Validates key continuity

  // Validates key continuity for rotation or transactions (uses fetchedLog)
  validateKeyContinuity(
    appContext,
    newParsedData,
    fetchedLog,
    isTransactionFlow
  ) {
    const { privateKey, isInitialized } = appContext;

    // Ensure newParsedData is an object (single QR) or array (for compatibility)
    const qrResults = Array.isArray(newParsedData)
      ? newParsedData
      : [newParsedData];

    qrResults.forEach((data, index) => {
      const newPublicKeyHash = data.publicKeyHash;

      if (data.rotation > 0) {
        if (!fetchedLog || fetchedLog.length === 0) {
          throw new Error(
            `No confirmed key event log entries found, but rotation ${data.rotation} requires a previous key`
          );
        }
        const lastEntry = fetchedLog[fetchedLog.length - 1];
        if (!lastEntry) {
          throw new Error(
            "No confirmed key event log entries found for continuity check"
          );
        }

        const same = (a, b) =>
          a && b && a.toLowerCase() === b.toLowerCase();
        let isValidContinuity = false;
        if (index === 0 && isTransactionFlow && isInitialized && privateKey) {
          const signer = new ethers.Wallet(
            ethers.hexlify(privateKey.privateKey),
            this.provider
          );
          isValidContinuity = same(data.prevPublicKeyHash, signer.address);
        } else if (index > 0) {
          isValidContinuity =
            same(data.prevPublicKeyHash, qrResults[index - 1].publicKeyHash) &&
            same(
              data.prerotatedKeyHash,
              qrResults[index - 1].twicePrerotatedKeyHash
            );
        } else {
          isValidContinuity =
            same(lastEntry.prerotatedKeyHash, newPublicKeyHash) &&
            same(lastEntry.twicePrerotatedKeyHash, data.prerotatedKeyHash) &&
            (!data.prevPublicKeyHash ||
              data.prevPublicKeyHash === ethers.ZeroAddress ||
              same(lastEntry.publicKeyHash, data.prevPublicKeyHash));
        }

        if (!isValidContinuity) {
          throw new Error(
            `Scanned ${newPublicKeyHash} (rotation ${data.rotation}). The on-chain log expects ${lastEntry.prerotatedKeyHash} next, with prerotated ${lastEntry.twicePrerotatedKeyHash} and previous ${lastEntry.publicKeyHash}.`
          );
        }
      }

      // For non-first keys in an array, ensure prerotatedKeyHash matches next key's publicKeyHash
      if (index < qrResults.length - 1) {
        if (data.prerotatedKeyHash !== qrResults[index + 1].publicKeyHash) {
          throw new Error(
            `Key at position ${index + 1} (rotation ${
              data.rotation
            }) prerotatedKeyHash does not match key at position ${index + 2}`
          );
        }
      }
    });

    return true;
  }

  async fetchTokenPairs(appContext) {
    const { setLoading, setTokenPairs } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);
    if (!contractAddresses.bridgeAddress) {
      console.warn("Bridge address not set, cannot fetch token pairs");
      return [];
    }
    try {
      const bridge = new ethers.Contract(
        contractAddresses.bridgeAddress,
        BRIDGE_ABI,
        this.provider
      );
      console.log(await bridge.owner());
      // Fetch supported tokens from the contract
      const supportedTokens = await bridge.getSupportedTokens();
      console.log("Supported original tokens:", supportedTokens);

      const pairs = await Promise.all(
        supportedTokens.map(async (original) => {
          try {
            const pair = await bridge.tokenPairs(original);
            if (pair.wrappedToken !== ethers.ZeroAddress) {
              let name, symbol, decimals;
              if (
                original.toLowerCase() ===
                "0x0000000000000000000000000000000000000000"
              ) {
                name = this.nativeName;
                symbol = this.nativeSymbol;
                decimals = 18;
              } else {
                const wrappedContract = new ethers.Contract(
                  pair.wrappedToken,
                  WrappedTokenArtifact.abi,
                  this.provider
                );
                [name, symbol, decimals] = await Promise.all([
                  wrappedContract.name(),
                  wrappedContract.symbol(),
                  wrappedContract.decimals(),
                ]);
              }
              return {
                original,
                wrapped: pair.wrappedToken,
                name,
                symbol,
                decimals: Number(decimals),
              };
            }
            return null;
          } catch (error) {
            console.warn(
              `Error fetching pair for original token ${original}:`,
              error
            );
            return null;
          }
        })
      );
      const filteredPairs = pairs.filter((pair) => pair !== null);
      setTokenPairs(filteredPairs);
      if (typeof appContext?.bumpTokenListsVersion === "function") {
        appContext.bumpTokenListsVersion();
      }
      console.log("Updated token pairs:", filteredPairs);
      return filteredPairs;
    } catch (err) {
      console.error(`Error fetching token pairs: ${err.message}`);
      notifications.show({
        title: "Error",
        message: `Failed to fetch token pairs: ${err.message}`,
        color: "red",
      });
      return [];
    }
  }

  async wrap(appContext, webcamRef, amount) {
    const { selectedToken, privateKey } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);
    const tokenPairs = await this.fetchTokenPairs(appContext);
    const selectedTokenPair = tokenPairs.find(
      (t) => t.original === selectedToken
    );

    const tokenFee = await this.fetchTokenFee(
      appContext,
      selectedTokenPair.original
    );

    const signer = new ethers.Wallet(
      ethers.hexlify(privateKey.privateKey),
      this.provider
    );
    const amountToWrap = ethers.parseUnits(amount, selectedTokenPair.decimals);
    let balance;
    if (selectedTokenPair.original === ethers.ZeroAddress) {
      balance = await this.provider.getBalance(signer.address);
    } else {
      const wrappedTokenContract = new ethers.Contract(
        selectedTokenPair.original,
        ERC20_ABI,
        signer
      );
      balance = await wrappedTokenContract.balanceOf(signer.address);
    }
    const permit = await this.generatePermit(
      appContext,
      selectedTokenPair.original,
      signer,
      balance,
      [
        {
          recipientAddress: contractAddresses.bridgeAddress, // Tokens to be wrapped or transferred
          amount: amountToWrap,
          wrap: true,
          unwrap: false,
          mint: false,
          burn: false,
        },
      ].filter((r) => r.amount > 0)
    );
    const result = await this.buildAndExecuteTransaction(
      appContext,
      webcamRef,
      selectedTokenPair.original,
      [], // token pairs to add
      [selectedTokenPair.original.toLowerCase()], // to exclude for permits
      tokenFee,
      tokenPairs.reduce((prev, curr) => {
        prev.push({ address: curr.original });
        prev.push({ address: curr.wrapped });
        return prev;
      }, []), // supported Tokens
      permit
    );
    if (result.status === true) {
      notifications.show({
        title: "Success",
        message: `${amount} tokens wrapped successfully!`,
        color: "green",
      });
      console.log(`${amount} tokens wrapped successfully`);
    } else {
      notifications.show({
        title: "Error",
        message: result.message,
        color: "red",
      });
    }
  }

  async unwrap(appContext, webcamRef, amount) {
    const { selectedToken, privateKey } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);
    const tokenPairs = await this.fetchTokenPairs(appContext);
    const selectedTokenPair = tokenPairs.find(
      (t) => t.original === selectedToken
    );

    const tokenFee = await this.fetchTokenFee(
      appContext,
      selectedTokenPair.original
    );

    const signer = new ethers.Wallet(
      ethers.hexlify(privateKey.privateKey),
      this.provider
    );
    const amountToUnwrap = ethers.parseUnits(
      amount,
      selectedTokenPair.decimals
    );
    const wrappedTokenContract = new ethers.Contract(
      selectedTokenPair.wrapped,
      WRAPPED_TOKEN_ABI,
      signer
    );
    const balance = await wrappedTokenContract.balanceOf(signer.address);
    const contractBalance = await wrappedTokenContract.balanceOf(
      contractAddresses.bridgeAddress
    );
    console.log("contract balance: ", contractBalance);
    const contractBnbBalance = await wrappedTokenContract.balanceOf(
      signer.address
    );
    console.log("bnb balance: ", contractBnbBalance);
    const permit = await this.generatePermit(
      appContext,
      selectedTokenPair.wrapped,
      signer,
      balance,
      [
        {
          recipientAddress: signer.address, // Tokens to be wrapped or transferred
          amount: amountToUnwrap,
          wrap: false,
          unwrap: true,
          mint: false,
          burn: false,
        },
      ].filter((r) => r.amount > 0)
    );
    const result = await this.buildAndExecuteTransaction(
      appContext,
      webcamRef,
      selectedTokenPair.wrapped,
      [], // token pairs to add
      [selectedTokenPair.wrapped.toLowerCase()], // to exclude for permits
      tokenFee,
      tokenPairs.reduce((prev, curr) => {
        prev.push({ address: curr.original });
        prev.push({ address: curr.wrapped });
        return prev;
      }, []), // supported Tokens
      permit
    );
    if (result.status === true) {
      notifications.show({
        title: "Success",
        message: `${amount} tokens unwrapped successfully!`,
        color: "green",
      });
      console.log(`${amount} tokens unwrapped successfully`);
    } else {
      notifications.show({
        title: "Error",
        message: result.message,
        color: "red",
      });
    }
  }

  async emergencyRecover(appContext) {
    const { privateKey } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);
    const signer = new ethers.Wallet(
      ethers.hexlify(privateKey.privateKey),
      this.provider
    );
    const bridge = new ethers.Contract(
      contractAddresses.bridgeAddress,
      BRIDGE_ABI,
      signer
    );
    await bridge.emergencyWithdrawBNB(signer.address);
  }

  async buildAndExecuteTransaction(
    appContext,
    webcamRef,
    token,
    tokenPairsToAdd,
    excluded,
    tokenFee,
    supportedTokens,
    permit
  ) {
    const {
      setLoading,
      setIsScannerOpen,
      setIsTransactionFlow,
      privateKey,
      parsedData,
      setLog,
    } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);
    setIsTransactionFlow(true);
    setIsScannerOpen(true);

    try {
      let qrData;
      let attempts = 0;
      const maxAttempts = 100;
      while (attempts < maxAttempts) {
        try {
          qrData = await capture(webcamRef);
          break;
        } catch (error) {
          attempts++;
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
      }
      if (!qrData) {
        setIsScannerOpen(false);
        throw new Error("No QR code scanned within time limit");
      }

      setIsTransactionFlow(false);
      setIsScannerOpen(false);
      setLoading(true);

      const { newPrivateKey, newParsedData } = await this.processScannedQR(
        appContext,
        qrData,
        true
      );

      const signer = new ethers.Wallet(
        ethers.hexlify(privateKey.privateKey),
        this.provider
      );

      const newSigner = new ethers.Wallet(
        ethers.hexlify(newPrivateKey.privateKey),
        this.provider
      );

      const bridge = new ethers.Contract(
        contractAddresses.bridgeAddress,
        BRIDGE_ABI,
        signer
      );
      console.log(await bridge.owner());
      //console.log(await bridge.testUpgrade());
      const nonce = await bridge.nonces(signer.address);
      console.log("Nonce:", nonce.toString());
      // Generate permits for key rotation (excluding BNB since it's sent via value)
      const permits = await this.generatePermitsForTokens(
        appContext,
        signer,
        supportedTokens,
        newParsedData.prerotatedKeyHash,
        excluded
      );
      if (permit) permits.push(permit);

      // The bridge requires a native permit on every key rotation, including
      // mint-only flows whose supported token list contains no native token.
      if (!permits.find((p) => p.token === ethers.ZeroAddress)) {
        const nativeBalance = await this.provider.getBalance(signer.address);
        if (nativeBalance > 0n) {
          permits.push({
            token: ethers.ZeroAddress,
            amount: nativeBalance,
            deadline: 0,
            v: 0,
            r: ethers.zeroPadBytes("0x", 32),
            s: ethers.zeroPadBytes("0x", 32),
            recipients: [
              {
                recipientAddress: newParsedData.prerotatedKeyHash,
                amount: nativeBalance,
                wrap: false,
                unwrap: false,
                mint: false,
                burn: false,
              },
            ],
          });
        }
      }

      const lpTokenAddress = this.config.lpTokenAddress;
      let lpBalance = 0n;
      if (lpTokenAddress) {
        const lpTokenContract = new ethers.Contract(
          lpTokenAddress,
          ERC20_ABI,
          signer
        );
        lpBalance = await lpTokenContract.balanceOf(signer.address);
      }

      let lpPermit = null;
      if (lpBalance > 0n) {
        lpPermit = await this.generatePermit(
          appContext,
          lpTokenAddress,
          signer,
          lpBalance,
          [
            {
              recipientAddress: newParsedData.prerotatedKeyHash, // rotate to next key
              amount: lpBalance,
              wrap: false,
              unwrap: false,
              mint: false,
              burn: false,
            },
          ]
        );
      }
      if (lpPermit) permits.push(lpPermit); // ← Add LP permit

      const publicKey = decompressPublicKey(
        Buffer.from(privateKey.publicKey)
      ).slice(1);
      const newPublicKey = decompressPublicKey(
        Buffer.from(newPrivateKey.publicKey)
      ).slice(1);

      const unconfirmedKeyData = {
        amount: 0n,
        publicKey: publicKey,
        prerotatedKeyHash: parsedData.prerotatedKeyHash,
        twicePrerotatedKeyHash: parsedData.twicePrerotatedKeyHash,
        prevPublicKeyHash: parsedData.prevPublicKeyHash,
        outputAddress: newParsedData.prerotatedKeyHash,
      };

      const confirmingKeyData = {
        amount: 0n,
        publicKey: newPublicKey,
        prerotatedKeyHash: newParsedData.prerotatedKeyHash,
        twicePrerotatedKeyHash: newParsedData.twicePrerotatedKeyHash,
        prevPublicKeyHash: newParsedData.prevPublicKeyHash,
        outputAddress: newParsedData.prerotatedKeyHash,
      };

      const { chainId: domainChainId } = await this.provider.getNetwork();
      const unconfirmedMessageHash = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(signatureFields, [
          token,
          tokenPairsToAdd,
          createParamsArrayFromObject(unconfirmedKeyData),
          nonce,
          domainChainId,
          bridge.target,
        ])
      );
      const unconfirmedSignature = await signer.signMessage(
        ethers.getBytes(unconfirmedMessageHash)
      );

      const confirmingMessageHash = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(signatureFields, [
          token,
          tokenPairsToAdd,
          createParamsArrayFromObject(confirmingKeyData),
          nonce + 1n,
          domainChainId,
          bridge.target,
        ])
      );
      const confirmingSignature = await newSigner.signMessage(
        ethers.getBytes(confirmingMessageHash)
      );

      const balance = await this.provider.getBalance(signer.address);
      const gasEstimate = await bridge.registerKeyPairWithTransfer.estimateGas(
        {
          token, //token
          fee: tokenFee, //fee
          newTokenPairs: tokenPairsToAdd,
          permits,
          unconfirmed: unconfirmedKeyData,
          unconfirmedSignature,
          confirming: confirmingKeyData,
          confirmingSignature,
        },
        { value: balance }
      );

      const feeData = await this.provider.getFeeData();
      const gasPrice = feeData.gasPrice;
      const gasCost = gasEstimate * gasPrice * 2n;
      permits.find((p) => p.token === ethers.ZeroAddress).amount -= gasCost;
      permits.find(
        (p) => p.token === ethers.ZeroAddress
      ).recipients[0].amount -= gasCost;

      const tx = await bridge.registerKeyPairWithTransfer(
        {
          token, //token
          fee: tokenFee, //fee
          newTokenPairs: tokenPairsToAdd,
          permits,
          unconfirmed: unconfirmedKeyData,
          unconfirmedSignature,
          confirming: confirmingKeyData,
          confirmingSignature,
        },
        { value: balance - gasCost }
      );
      const receipt = await tx.wait();

      if (receipt.status !== 1)
        throw new Error("registerKeyPairWithTransfer failed");

      // ---- 8. NON-PERMIT TOKEN FALLBACK --------------------------------
      const nonPermitTokens = await this._collectNonPermitTokens(
        appContext,
        signer,
        supportedTokens,
        excluded
      );

      if (nonPermitTokens.length > 0) {
        notifications.show({
          title: "Non-permit tokens",
          message: `Transferring ${nonPermitTokens.length} token(s) directly...`,
          color: "blue",
        });

        for (const { address, balance } of nonPermitTokens) {
          const isWrapped = appContext.tokenPairs.some(
            (p) => p.wrapped.toLowerCase() === address.toLowerCase()
          );
          const abi = isWrapped ? WRAPPED_TOKEN_ABI : ERC20_ABI;
          const tokenContract = new ethers.Contract(address, abi, signer);

          const dest = newParsedData.prerotatedKeyHash; // next pre-rotated key

          const transferTx = await tokenContract.transfer(dest, balance);
          const r = await transferTx.wait();

          notifications.show({
            title: r.status === 1 ? "Success" : "Failed",
            message:
              `${ethers.formatUnits(
                balance,
                await tokenContract.decimals()
              )} ` +
              `${await tokenContract.symbol()} ${
                r.status === 1 ? "transferred" : "failed"
              }`,
            color: r.status === 1 ? "green" : "red",
          });
        }
      }

      const keyLogRegistry = this.keyLogRegistry(contractAddresses, signer);
      const updatedLog = await this.readKeyLog(keyLogRegistry, publicKey);
      setLog(updatedLog);

      const balanceWei2 = await this.provider.getBalance(signer.address);
      const feeData2 = await this.provider.getFeeData();
      const gasPrice2 = feeData2.gasPrice ?? 20n * 10n ** 9n;
      const gasLimit2 = 21000n;
      const gasCost2 = gasPrice2 * gasLimit2;
      const amount2 = balanceWei2 - gasCost2;

      if (amount2 <= 0n) {
        throw new Error(
          `Insufficient ${this.nativeSymbol} for gas. Balance: ${ethers.formatEther(
            balanceWei2
          )} ${this.nativeSymbol}`
        );
      }

      const nonce2 = await this.provider.getTransactionCount(
        signer.address,
        "pending"
      );
      const destination = await this.getLatestKey(
        appContext,
        publicKey,
        signer
      );

      const tx2 = await signer.sendTransaction({
        to: destination,
        value: amount2,
        gasLimit2,
        gasPrice2,
        nonce2,
      });
      const receipt2 = await tx2.wait();

      if (receipt2.status !== 1) throw new Error("sendTransaction failed");

      return { status: true };
    } catch (error) {
      const errors = [
        "error UpgradeFailed(address contractAddress, string reason)",
        "error ZeroAddress()",
        "error InvalidFeeCollector()",
        "error TokenPairExists()",
        "error TokenPairNotSupported()",
        "error InvalidSignature()",
        "error InvalidPrerotatedKeyHash()",
        "error AmountTooLow()",
        "error InsufficientPermits()",
        "error TransferFailed()",
        "error FeeTransferFailed()",
        "error EthTransferFailed()",
        "error BurnAmountZero()",
        "error NoTokenPairs()",
        "error InvalidPublicKey()",
        "error InsufficientAllowance()",
        "error InvalidFeeRate()",
        "error InvalidRecipientAmount()",
        "error PermitDeadlineExpired()",
        "error MissingPermit()",
        "error NotOwnerOfTarget(address contractAddress)",
        "error InvalidOwnershipTransfer()",
        "error InsufficientBalance()",
        "error InvalidRecipientForNonMatchingSigner()",
        "error InvalidPermits()",
      ];

      let parsed = null;
      const revertData =
        error.data || error.info?.error?.data || error.error?.data;
      if (revertData) {
        try {
          const iface = new ethers.Interface(errors.map((e) => e));
          parsed = iface.parseError(revertData);
        } catch (parseError) {
          parsed = null;
        }
      }
      console.error("Error in buildAndExecuteTransaction:", error, parsed);
      return {
        status: false,
        message: parsed?.name || error.shortMessage || error.message,
      };
    } finally {
      setLoading(false);
    }
  }

  // --------------------------------------------------------------
  // Helper: get latest pre-rotated key for the scanned pubkey
  // --------------------------------------------------------------
  async getLatestKey(appContext, publicKey, signer) {
    const contractAddresses = this.resolveAddresses(appContext);
    const registry = this.keyLogRegistry(contractAddresses, signer);
    const [entry, exists] = await registry["getLatestChainEntry(bytes)"](
      publicKey
    );
    if (!exists) throw new Error("No key-log entry for the scanned key");
    return entry.prerotatedKeyHash; // destination address
  }

  /**
   * Transfer the whole balance of the selected token from the QR-scanned wallet
   * to the *latest* pre-rotated key that belongs to that public key.
   *
   *  • Native (BNB)            → sendTransaction
   *  • ERC-20 with permit      → generatePermit + bridge call
   *  • ERC-20 without permit   → token.transferFrom(scanned, latestKey, balance)
   */
  async transferBalanceToLatestKey(appContext, previousKey) {
    const {
      privateKey,
      selectedToken,
      tokenPairs,
      selectedBlockchain,
      supportedTokens,
      sendWrapped,
      useLpToken,
    } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);

    // --------------------------------------------------------------
    // Resolve token address
    // --------------------------------------------------------------

    let finalTokenAddress = selectedToken;
    if (useLpToken) {
      if (!this.config.lpTokenAddress && !this.config.lpFactoryAddress) {
        throw new Error("LP token send is not supported on this chain");
      }
      finalTokenAddress =
        this.config.lpTokenAddress ||
        (await this.getLpTokenAddress(
          contractAddresses.yadaERC20Address,
          this.config.usdtAddress
        ));
    } else {
      const pair = tokenPairs.find((t) => t.original === selectedToken);
      if (tokenPairs.length > 0 && sendWrapped && pair) {
        finalTokenAddress = pair.wrapped;
      }
    }

    // --------------------------------------------------------------
    // 1. NATIVE TOKEN (BNB)
    // --------------------------------------------------------------
    const previousSigner = new ethers.Wallet(
      ethers.hexlify(previousKey.privateKey),
      this.provider
    );
    if (finalTokenAddress === ethers.ZeroAddress) {
      const publicKey = Buffer.from(
        previousSigner.signingKey.publicKey.slice(2),
        "hex"
      ).slice(1);

      const balanceWei = await this.provider.getBalance(previousSigner.address);
      const feeData = await this.provider.getFeeData();
      const maxFeePerGas = feeData.maxFeePerGas ?? feeData.gasPrice ?? 20n * 10n ** 9n;
      const maxPriorityFeePerGas =
        feeData.maxPriorityFeePerGas ?? ethers.parseUnits("0.001", "gwei");
      const gasLimit = 21000n;
      const gasCost = maxFeePerGas * gasLimit;
      const amount = BigInt(balanceWei) - gasCost;

      if (amount <= 0n) {
        throw new Error(
          `Insufficient ${this.nativeSymbol} for gas. Balance: ${ethers.formatEther(
            balanceWei
          )} ${this.nativeSymbol}`
        );
      }

      const nonce = await this.provider.getTransactionCount(
        previousSigner.address,
        "pending"
      );
      const destination = await this.getLatestKey(
        appContext,
        publicKey,
        previousSigner
      );

      const tx = await previousSigner.sendTransaction({
        to: destination,
        value: amount,
        gasLimit,
        maxFeePerGas,
        maxPriorityFeePerGas,
        nonce,
      });

      const receipt = await tx.wait();
      return { status: receipt.status === 1 };
    }

    // --------------------------------------------------------------
    // 2. ERC-20 TOKEN
    // --------------------------------------------------------------
    const isWrapped = tokenPairs.some(
      (p) => p.wrapped.toLowerCase() === finalTokenAddress.toLowerCase()
    );
    const abi = isWrapped ? WRAPPED_TOKEN_ABI : ERC20_ABI;

    // Token contract connected to scanned wallet (for transferFrom)
    const tokenWithScannedSigner = new ethers.Contract(
      finalTokenAddress,
      abi,
      previousSigner
    );

    const balance = await tokenWithScannedSigner.balanceOf(
      previousSigner.address
    );
    if (balance === 0n) {
      throw new Error("Scanned wallet has zero balance for this token");
    }

    const publicKey = Buffer.from(
      previousSigner.signingKey.publicKey.slice(2),
      "hex"
    ).slice(1);
    const destination = await this.getLatestKey(
      appContext,
      publicKey,
      previousSigner
    );

    // --------------------------------------------------------------
    // Detect permit support
    // --------------------------------------------------------------
    const signer = new ethers.Wallet(
      ethers.hexlify(privateKey.privateKey),
      this.provider
    );
    const supportsPermit = await this._supportsPermit(
      tokenWithScannedSigner,
      signer
    );

    if (supportsPermit) {
      // ----- PERMIT FLOW -----
      const permit = await this.generatePermit(
        { selectedBlockchain, contractAddresses, supportedTokens, tokenPairs },
        finalTokenAddress,
        previousSigner,
        balance,
        [
          {
            recipientAddress: ethers.ZeroAddress,
            amount: balance,
            wrap: false,
            unwrap: false,
            mint: false,
            burn: false,
          },
        ]
      );

      if (!permit) {
        throw new Error("Failed to generate permit");
      }

      const bridge = new ethers.Contract(
        contractAddresses.bridgeAddress,
        BRIDGE_ABI,
        signer
      );

      const tx = await bridge.transferBalanceToLatestKey(publicKey, [permit]);
      const receipt = await tx.wait();

      return { status: receipt.status === 1 };
    } else {
      // ----- DIRECT transferFrom (NO APPROVE) -----
      // Assumes bridge (or your address) already has allowance
      const previousSignerContract = new ethers.Contract(
        finalTokenAddress,
        ERC20_ABI,
        previousSigner
      );

      const approval = await previousSignerContract.approve(
        signer.address,
        balance
      );

      console.log("Approve transaction sent:", approval.hash);
      await approval.wait();
      const tokenWithCurrentSigner = new ethers.Contract(
        finalTokenAddress,
        abi,
        signer
      );
      const tx = await tokenWithCurrentSigner.transferFrom(
        previousSigner.address,
        destination, // to
        balance // amount
      );

      await tx.wait();

      notifications.show({
        title: "Transfer Submitted",
        message: `Sending ${ethers.formatUnits(
          balance,
          await tokenWithScannedSigner.decimals()
        )} ${await tokenWithScannedSigner.symbol()}...`,
        color: "blue",
      });

      const receipt = await tx.wait();

      notifications.show({
        title: receipt.status === 1 ? "Success" : "Failed",
        message:
          receipt.status === 1
            ? "Balance transferred"
            : "transferFrom reverted (insufficient allowance?)",
        color: receipt.status === 1 ? "green" : "red",
      });

      return { status: receipt.status === 1 };
    }
  }

  async addTokenPairs(appContext, webcamRef, formattedTokenPairs) {
    const contractAddresses = this.resolveAddresses(appContext);
    const supportedTokens = [
      { address: contractAddresses.yadaERC20Address },
      { address: ethers.ZeroAddress },
    ];
    const result = await this.buildAndExecuteTransaction(
      appContext,
      webcamRef,
      ethers.ZeroAddress,
      formattedTokenPairs,
      [],
      {
        token: ethers.ZeroAddress,
        fee: 0,
        expires: 0,
        signature: "0x",
      },
      supportedTokens
    );
    if (result.status === true) {
      notifications.show({
        title: "Success",
        message: `Token pairs added successfully!`,
        color: "green",
      });
      console.log("Token pairs added successfully!");
    } else {
      notifications.show({
        title: "Error",
        message: result.message,
        color: "red",
      });
    }

    await this.fetchTokenPairs(appContext);
  }

  async signMessage(appContext, webcamRef, message) {
    const { privateKey } = appContext;

    // Basic input validation
    if (typeof message !== "string" || message.trim() === "") {
      throw new Error("Message to sign cannot be empty");
    }

    try {
      // 1. Perform key rotation (your app's security requirement)
      const tokenPairs = await this.fetchTokenPairs(appContext);

      const rotationResult = await this.buildAndExecuteTransaction(
        appContext,
        webcamRef,
        ethers.ZeroAddress, // no real token transfer
        [], // no new token pairs
        [], // no token exclusions
        {
          token: ethers.ZeroAddress,
          fee: 0,
          expires: 0,
          signature: "0x",
        },
        tokenPairs.reduce((acc, pair) => {
          acc.push({ address: pair.original });
          if (pair.wrapped !== ethers.ZeroAddress) {
            acc.push({ address: pair.wrapped });
          }
          return acc;
        }, [])
        // No extra permit needed for rotation-only call
      );

      if (!rotationResult || rotationResult.status !== true) {
        notifications.show({
          title: "Key Rotation Failed",
          message:
            rotationResult?.message || "Failed to rotate key – signing aborted",
          color: "red",
        });
        throw new Error("Key rotation failed");
      }

      notifications.show({
        title: "Key Rotated",
        message: "Key rotation successful. Now signing message...",
        color: "teal",
      });

      // 2. Create signer with the **current** (pre-rotation) private key
      //    → this is important for BscScan to recognize the owner address
      const signer = new ethers.Wallet(
        ethers.hexlify(privateKey.privateKey),
        this.provider
      );

      // 3. Sign the message (personal_sign / eth_signTypedData v4 compatible format)
      const signature = await signer.signMessage(message);

      notifications.show({
        title: "Message Signed",
        message: "Signature created successfully!\n\nCopy both values below:",
        color: "green",
        autoClose: false, // Give user time to copy
      });

      console.log("Signed message:", message);
      console.log("Signature:", signature);
      console.log("Signer address:", await signer.getAddress());

      return {
        message: message,
        signature: signature,
        address: await signer.getAddress(),
      };
    } catch (error) {
      console.error("signMessage failed:", error);

      notifications.show({
        title: "Signing Failed",
        message: error.message || "An error occurred while signing the message",
        color: "red",
      });

      throw error; // Let caller handle if needed
    }
  }

  async mintTokens(
    appContext,
    webcamRef,
    wrappedToken, // not used directly, kept for compatibility
    recipients // NEW: array of { address: string, amount: string }
  ) {
    const { selectedToken, privateKey } = appContext;
    const contractAddresses = this.resolveAddresses(appContext);

    // Fetch token pair info
    const tokenPairs = await this.fetchTokenPairs(appContext);
    const selectedTokenPair = tokenPairs.find(
      (t) => t.original === selectedToken
    );

    if (!selectedTokenPair) {
      throw new Error("Selected token pair not found");
    }

    // Fetch fee for the original token
    const tokenFee = await this.fetchTokenFee(
      appContext,
      selectedTokenPair.original
    );

    // Convert each amount to the correct decimals and prepare the recipients array for the permit
    let totalAmount = 0n;
    const permitRecipients = recipients
      .map((r) => {
        if (!ethers.isAddress(r.address)) {
          throw new Error(`Invalid address: ${r.address}`);
        }
        if (
          !r.amount ||
          isNaN(parseFloat(r.amount)) ||
          parseFloat(r.amount) <= 0
        ) {
          throw new Error(`Invalid amount for ${r.address}: ${r.amount}`);
        }

        const amountBigInt = ethers.parseUnits(
          r.amount,
          selectedTokenPair.decimals
        );
        totalAmount += amountBigInt;

        return {
          recipientAddress: r.address,
          amount: amountBigInt,
          wrap: false,
          unwrap: false,
          mint: true,
          burn: false,
        };
      })
      .filter((r) => r.amount > 0); // safety filter

    if (permitRecipients.length === 0) {
      throw new Error("No valid recipients provided");
    }

    // Create signer
    const signer = new ethers.Wallet(
      ethers.hexlify(privateKey.privateKey),
      this.provider
    );

    // Generate permit with the full list of recipients
    const permit = await this.generatePermit(
      appContext,
      selectedTokenPair.original,
      signer,
      totalAmount, // total amount not needed separately anymore – backend uses the list
      permitRecipients
    );

    // Build and execute the transaction
    const result = await this.buildAndExecuteTransaction(
      appContext,
      webcamRef,
      selectedTokenPair.original,
      [], // create token pairs
      [], // exclude tokens
      tokenFee,
      tokenPairs.reduce((prev, curr) => {
        prev.push({ address: curr.original });
        prev.push({ address: curr.wrapped });
        return prev;
      }, []),
      permit
    );

    if (result.status === true) {
      const totalRecipients = permitRecipients.length;
      const totalAmount = permitRecipients.reduce(
        (sum, r) => sum + r.amount,
        0n
      );
      const formattedTotal = ethers.formatUnits(
        totalAmount,
        selectedTokenPair.decimals
      );

      notifications.show({
        title: "Success",
        message: `Successfully minted ${formattedTotal} tokens to ${totalRecipients} recipient(s)!`,
        color: "green",
      });
      const wrapIds = recipients.filter((r) => r.yadaTxnId);
      if (wrapIds.length > 0 && contractAddresses.bridgeAddress) {
        try {
          const ledger = new ethers.Contract(
            contractAddresses.bridgeAddress,
            [
              "function markYadaWrapFulfilled(string,address,uint256)",
            ],
            signer
          );
          for (const wrap of wrapIds) {
            const tx = await ledger.markYadaWrapFulfilled(
              wrap.yadaTxnId,
              wrap.address,
              ethers.parseUnits(wrap.amount, selectedTokenPair.decimals)
            );
            await tx.wait();
          }
        } catch (error) {
          console.warn(
            `Yada wrap id was not recorded on this bridge: ${error.message}`
          );
        }
      }
      console.log(
        `Minted ${formattedTotal} tokens to ${totalRecipients} recipients`
      );
    } else {
      notifications.show({
        title: "Error",
        message: result.message || "Transaction failed",
        color: "red",
      });
      throw new Error(result.message || "Transaction failed");
    }
  }

  async burnTokens(
    appContext,
    webcamRef,
    wrappedToken, // kept for compatibility
    accounts // NEW: array of { address: string, amount: string }
  ) {
    const { selectedToken, privateKey } = appContext;

    // Fetch token pair info
    const tokenPairs = await this.fetchTokenPairs(appContext);
    const selectedTokenPair = tokenPairs.find(
      (t) => t.original === selectedToken
    );

    if (!selectedTokenPair) {
      throw new Error("Selected token pair not found");
    }

    // Fetch fee for the original token
    const tokenFee = await this.fetchTokenFee(
      appContext,
      selectedTokenPair.original
    );

    // Validate and prepare the list of burn actions for the permit
    let totalAmount = 0n;
    const permitActions = accounts
      .map((a) => {
        if (!ethers.isAddress(a.address)) {
          throw new Error(`Invalid address: ${a.address}`);
        }
        if (
          !a.amount ||
          isNaN(parseFloat(a.amount)) ||
          parseFloat(a.amount) <= 0
        ) {
          throw new Error(`Invalid amount for ${a.address}: ${a.amount}`);
        }
        const amountBigInt = ethers.parseUnits(
          a.amount,
          selectedTokenPair.decimals
        );
        totalAmount += amountBigInt;

        return {
          recipientAddress: a.address,
          amount: amountBigInt,
          wrap: false,
          unwrap: false,
          mint: false,
          burn: true,
        };
      })
      .filter((action) => action.amount > 0);

    if (permitActions.length === 0) {
      throw new Error("No valid accounts to burn from");
    }

    // Create signer
    const signer = new ethers.Wallet(
      ethers.hexlify(privateKey.privateKey),
      this.provider
    );

    // Generate permit with multiple burn actions
    const permit = await this.generatePermit(
      appContext,
      selectedTokenPair.original,
      signer,
      totalAmount,
      permitActions
    );

    // Build and execute the transaction
    const result = await this.buildAndExecuteTransaction(
      appContext,
      webcamRef,
      selectedTokenPair.original,
      [], // create token pairs
      [], // exclude tokens
      tokenFee,
      tokenPairs.reduce((prev, curr) => {
        prev.push({ address: curr.original });
        prev.push({ address: curr.wrapped });
        return prev;
      }, []),
      permit
    );

    if (result.status === true) {
      const totalAccounts = permitActions.length;
      const totalAmount = permitActions.reduce(
        (sum, action) => sum + action.amount,
        0n
      );
      const formattedTotal = ethers.formatUnits(
        totalAmount,
        selectedTokenPair.decimals
      );

      notifications.show({
        title: "Success",
        message: `Successfully burned ${formattedTotal} tokens from ${totalAccounts} account(s)!`,
        color: "green",
      });
      console.log(
        `Burned ${formattedTotal} tokens from ${totalAccounts} accounts`
      );
    } else {
      notifications.show({
        title: "Error",
        message: result.message || "Burn transaction failed",
        color: "red",
      });
      throw new Error(result.message || "Burn transaction failed");
    }
  }

  async fetchTokenFee(appContext, tokenAddress) {
    const domain =
      DEPLOY_ENV === "localhost"
        ? "http://localhost:8005"
        : "https://yadacoin.io";
    const url = `${domain}/token-price?token=${tokenAddress}&chain=${this.chainId}`;
    const response = await axios.get(url);

    return response.data;
  }

  async _supportsPermit(tokenContract, signer) {
    try {
      await tokenContract.DOMAIN_SEPARATOR();
      await tokenContract.nonces(await signer.getAddress());
      return true;
    } catch {
      return false;
    }
  }

  async _sendBNB(previousSigner, publicKey, contractAddresses) {
    const balanceWei = await this.provider.getBalance(previousSigner.address);
    const feeData = await this.provider.getFeeData();
    const gasPrice = feeData.gasPrice || 20n * 10n ** 9n; // fallback
    const gasLimit = 21000n;
    const gasCost = gasPrice * gasLimit;
    const amountToSend = balanceWei - gasCost;

    if (amountToSend <= 0) {
      throw new Error(
        `Insufficient ${this.nativeSymbol} for gas. Have: ${ethers.formatEther(
          balanceWei
        )}`
      );
    }

    const nonce = await this.provider.getTransactionCount(
      previousSigner.address,
      "pending"
    );

    const keyLogRegistry = this.keyLogRegistry(contractAddresses, previousSigner);

    const result = await keyLogRegistry["getLatestChainEntry(bytes)"](
      publicKey
    );
    if (!result[1]) throw new Error("No key log entry found");

    const tx = await previousSigner.sendTransaction({
      to: result[0].prerotatedKeyHash,
      value: amountToSend,
      gasLimit,
      gasPrice,
      nonce,
    });

    const receipt = await tx.wait();
    return { status: receipt.status === 1 };
  }

  async _collectNonPermitTokens(appContext, signer, supportedTokens, excluded) {
    const nonPermit = [];

    for (const { address } of supportedTokens) {
      if (excluded.includes(address.toLowerCase())) continue;
      if (address === ethers.ZeroAddress) continue; // native handled elsewhere

      const isWrapped = appContext.tokenPairs.some(
        (p) => p.wrapped.toLowerCase() === address.toLowerCase()
      );
      const abi = isWrapped ? WRAPPED_TOKEN_ABI : ERC20_ABI;
      const token = new ethers.Contract(address, abi, signer);

      // skip if permit works
      if (await this._supportsPermit(token, signer)) continue;

      const bal = await token.balanceOf(signer.address);
      if (bal > 0n) nonPermit.push({ address, balance: bal });
    }
    return nonPermit;
  }

  async getLpTokenAddress(tokenA, tokenB) {
    if (!this.config.lpFactoryAddress) {
      throw new Error(`LP token lookup is not configured for ${this.config.name}`);
    }
    const factory = new ethers.Contract(
      this.config.lpFactoryAddress,
      [
        "function getPair(address tokenA, address tokenB) external view returns (address pair)",
      ],
      this.provider
    );
    const pair = await factory.getPair(tokenA, tokenB);
    if (!pair || pair === ethers.ZeroAddress) {
      throw new Error("LP token pair not found on this chain");
    }
    console.log("LP Address:", pair);
    return pair;
  }
}

export default YadaEthShared;
