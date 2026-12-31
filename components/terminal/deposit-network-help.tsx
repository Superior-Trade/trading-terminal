import { ARB_USDC } from "../../lib/arbitrum";
import { useLang } from "../../lib/i18n";

export interface DepositInfo {
  wallet_address: string;
  eip681: string;
  chain: string;
  chain_id: number;
  token: { symbol: string; address: string; decimals: number };
}

export function DepositNetworkHelp({ info }: { info: DepositInfo }) {
  const { t } = useLang();
  // The trading wallet is not the bridge recipient. The final transfer
  // must still come from the user's linked wallet for deposit verification.
  const network = process.env.NEXT_PUBLIC_HL_NETWORK ?? "mainnet";
  if (
    network.toLowerCase() !== "mainnet" ||
    info.chain !== "arbitrum" ||
    info.chain_id !== 42161 ||
    info.token?.symbol !== "USDC" ||
    info.token.decimals !== 6 ||
    typeof info.token.address !== "string" ||
    info.token.address.toLowerCase() !== ARB_USDC.toLowerCase() ||
    !/^0x[0-9a-f]{40}$/i.test(info.wallet_address) ||
    /^0x0{40}$/i.test(info.wallet_address) ||
    info.eip681 !== `ethereum:pay-${info.token.address}@42161/transfer?address=${info.wallet_address}`
  ) return null;

  return (
    <details className="w-full text-left text-xs leading-relaxed text-white/75">
      <summary className="cursor-pointer text-center text-white/85">
        {t("depositOtherNetwork")}
      </summary>
      <p className="mt-2">{t("depositOtherNetworkSteps")}</p>
      {process.env.NEXT_PUBLIC_DEPOSIT_BRIDGE === "bitpont" && (
        <div className="mt-2">
          <p>{t("depositBridgeFees")}</p>
          <div className="flex flex-wrap gap-x-4 text-lime-300">
            <a
              href="https://www.bitpont.com/bridge/base/usdc/arbitrum/usdc/#bridgeTicket"
              target="_blank"
              rel="noopener noreferrer"
              className="py-2 underline underline-offset-2"
            >
              {t("depositBaseBridge")}
            </a>
            <a
              href="https://www.bitpont.com/bridge/solana/usdc/arbitrum/usdc/#bridgeTicket"
              target="_blank"
              rel="noopener noreferrer"
              className="py-2 underline underline-offset-2"
            >
              {t("depositSolanaBridge")}
            </a>
            <a
              href="https://www.bitpont.com/bridge/evm-56/usdc/arbitrum/usdc/#bridgeTicket"
              target="_blank"
              rel="noopener noreferrer"
              className="py-2 underline underline-offset-2"
            >
              {t("depositBnbBridge")}
            </a>
          </div>
        </div>
      )}
    </details>
  );
}
