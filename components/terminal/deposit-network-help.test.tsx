import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ARB_USDC } from "../../lib/arbitrum";
import { I18nProvider, type Lang } from "../../lib/i18n";
import { DEFAULT_SERVER_PREFS, ServerPrefsProvider } from "../../lib/server-prefs";
import { DepositNetworkHelp, type DepositInfo } from "./deposit-network-help";

const wallet = "0x11223344556677889900aabbccddeeff11223344";
const info: DepositInfo = {
  wallet_address: wallet,
  eip681: `ethereum:pay-${ARB_USDC}@42161/transfer?address=${wallet}`,
  chain: "arbitrum",
  chain_id: 42161,
  token: { symbol: "USDC", address: ARB_USDC, decimals: 6 },
};

function render(changes: Partial<DepositInfo> = {}, lang: Lang = "en") {
  return renderToStaticMarkup(
    <ServerPrefsProvider value={{ ...DEFAULT_SERVER_PREFS, lang }}>
      <I18nProvider>
        <DepositNetworkHelp info={{ ...info, ...changes }} />
      </I18nProvider>
    </ServerPrefsProvider>,
  );
}

afterEach(() => vi.unstubAllEnvs());

describe("Arbitrum deposit guidance", () => {
  it("explains the linked-wallet step without an external link by default", () => {
    vi.stubEnv("NEXT_PUBLIC_HL_NETWORK", undefined);
    vi.stubEnv("NEXT_PUBLIC_DEPOSIT_BRIDGE", undefined);
    const html = render();
    expect(html).toContain("own linked wallet");
    expect(html).toContain("not USDC.e");
    expect(html).not.toContain("href=");
    expect(html).not.toContain("Bitpont");
    vi.stubEnv("NEXT_PUBLIC_DEPOSIT_BRIDGE", "other");
    expect(render()).not.toContain("href=");
  });

  it("offers a fixed, recipient-free quote in both languages when enabled", () => {
    vi.stubEnv("NEXT_PUBLIC_HL_NETWORK", "mainnet");
    vi.stubEnv("NEXT_PUBLIC_DEPOSIT_BRIDGE", "bitpont");
    for (const lang of ["en", "zh"] as const) {
      const html = render({}, lang);
      expect(html).toContain(lang === "en" ? "may charge a fee" : "可能收取費用");
      expect(html).toContain('href="https://www.bitpont.com/bridge/base/usdc/arbitrum/usdc/#bridgeTicket"');
      expect(html).toContain('rel="noopener noreferrer"');
      expect(html).not.toContain(wallet);
      expect(html).not.toMatch(/<details[^>]*\bopen\b/);
    }
  });

  it("hides stale, incomplete and non-mainnet instructions", () => {
    vi.stubEnv("NEXT_PUBLIC_HL_NETWORK", "mainnet");
    vi.stubEnv("NEXT_PUBLIC_DEPOSIT_BRIDGE", "bitpont");
    for (const change of [
      { chain: "base" },
      { chain_id: 8453 },
      { wallet_address: "0x" + "0".repeat(40) },
      { eip681: info.eip681.replace("42161", "8453") },
      { token: undefined },
      { token: { ...info.token, decimals: 18 } },
      { token: { ...info.token, symbol: "USDC.e" } },
      { token: { ...info.token, address: wallet } },
    ]) expect(render(change)).toBe("");
    vi.stubEnv("NEXT_PUBLIC_HL_NETWORK", "Testnet");
    expect(render()).toBe("");
  });
});
