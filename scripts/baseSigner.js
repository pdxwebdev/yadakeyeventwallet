import fs from "fs";
import { execFileSync, execSync } from "child_process";
import { createHash } from "crypto";
import bs58 from "bs58";
import { Wallet, hexlify } from "ethers";

export function parseWif(wif) {
  const decoded = bs58.decode(wif);
  if (decoded.length < 37 || decoded[0] !== 0x80) throw new Error("not a WIF private key");
  const payload = decoded.subarray(0, decoded.length - 4);
  const checksum = decoded.subarray(decoded.length - 4);
  const digest = createHash("sha256").update(createHash("sha256").update(payload).digest()).digest();
  if (!digest.subarray(0, 4).equals(checksum)) throw new Error("WIF checksum mismatch");
  return hexlify(payload.subarray(1, 33));
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").trim();
}

function scanWifFromCamera() {
  for (const tool of ["imagesnap", "zbarimg"]) {
    try {
      execSync(`command -v ${tool}`, { stdio: "ignore" });
    } catch {
      throw new Error(`${tool} is missing. Install with: brew install imagesnap zbar`);
    }
  }
  const frame = `/tmp/yada-qr-${process.pid}.png`;
  try {
    execFileSync("imagesnap", ["-q", "-w", "2", frame], { stdio: "ignore" });
    const payload = execFileSync("zbarimg", ["-q", "--raw", frame], { encoding: "utf8" }).trim();
    return payload.split("|")[0].trim();
  } finally {
    fs.rmSync(frame, { force: true });
  }
}

// Returns a Wallet from KEY_QR / KEY_STDIN / KEY_FILE / BASE_DEPLOYER_KEY, or null.
// Never logs the key.
export async function walletFromEnv(provider) {
  if (process.env.KEY_QR === "1") return new Wallet(parseWif(scanWifFromCamera()), provider);
  if (process.env.KEY_STDIN === "1") {
    const wif = (await readStdin()).split("|")[0].trim();
    return new Wallet(parseWif(wif), provider);
  }
  if (process.env.KEY_FILE) {
    const wif = fs.readFileSync(process.env.KEY_FILE, "utf8").trim().split("|")[0].trim();
    return new Wallet(parseWif(wif), provider);
  }
  if (process.env.BASE_DEPLOYER_KEY) return new Wallet(process.env.BASE_DEPLOYER_KEY, provider);
  return null;
}
