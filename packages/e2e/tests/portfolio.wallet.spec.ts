import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { PortfolioPage } from "../pages/portfolio-page";
import { SetupKeplr } from "../setup-keplr";
import { TOKEN_DENOMS } from "../utils/balance-checker";
import { ACCOUNT_REQUIREMENTS } from "../utils/balance-config";

// Only the tokens the account is kept funded with (balance-config.ts): with
// zero balances hidden, a token it doesn't hold has no row to check.
const FUNDED_TOKENS = ACCOUNT_REQUIREMENTS["E2E Test Account"].map(
  ({ token }) => ({ name: token, minimalDenom: TOKEN_DENOMS[token].denom })
);

// PR runs check balances with the fake wallet (wallet.fake.spec.ts).
test.describe("Test Portfolio feature @full", () => {
  let context: BrowserContext;
  const privateKey = process.env.PRIVATE_KEY ?? "pk";
  let portfolioPage: PortfolioPage;
  const dollarBalanceRegEx = /\d+/;
  let page: Page;

  test.beforeAll(async () => {
    context = await new SetupKeplr().setupWallet(privateKey);
    page = context.pages()[0];
    portfolioPage = new PortfolioPage(page);
    await portfolioPage.goto();
    await portfolioPage.connectWallet();
    await portfolioPage.hideZeroBalances();
    await portfolioPage.viewMoreBalances();
  });

  for (const { name, minimalDenom } of FUNDED_TOKENS) {
    test(`User should be able to see the balance for ${name}`, async () => {
      await portfolioPage.searchForToken(name);
      const balance = await portfolioPage.getBalanceFor({
        name,
        minimalDenom,
      });
      expect(balance).toMatch(dollarBalanceRegEx);
    });
  }
});
