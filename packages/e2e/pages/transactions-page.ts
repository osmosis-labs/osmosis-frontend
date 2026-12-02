import {
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";

import {
  buildExplorerTxUrl,
  isSequenceMismatch,
  pollTxOnChain,
  SEQUENCE_RETRY_DELAY_MS,
} from "../utils/tx-confirm";
import { BasePage } from "./base-page";
import { getKeplrPopupPage } from "./keplr-helper";

/**
 * XPath predicate matching a displayed price such as "1.80 USDC" (or "$1.80")
 * to a limit price such as "1.8". Only the leading number counts, since the
 * orders table follows it with the quote symbol, and the table pads trailing
 * zeros that the price input trims, so an exact text match misses those orders.
 */
const priceEquals = (price: string | number) =>
  `number(translate(substring-before(concat(normalize-space(.), ' '), ' '), '$,', ''))=${Number(price)}`;

/**
 * Page object for the /transactions view and limit-order actions (cancel, claim).
 *
 * Keplr popup handling pattern (used by cancelLimitOrder, claimAndCloseAny, claimAll):
 *   Each method uses Promise.race between the Keplr popup and a "Transaction
 *   Successful" toast. This handles three scenarios:
 *     1. Keplr popup appears  -> approve manually, then wait for success toast
 *     2. Success toast first  -> 1-Click Trading handled it automatically
 *     3. Popup resolves null  -> promise hangs (never wins the race), so the
 *        test correctly waits for the success toast instead of falsely assuming 1CT
 *
 *   Two defensive guards are applied before each action click:
 *     - Stale toast dismissal: waits for any lingering success toast to hide so the
 *       Promise.race doesn't short-circuit on DOM state from a previous transaction.
 *     - Early listener registration: context.waitForEvent("page") is started BEFORE
 *       the click so fast-opening Keplr popups are never missed.
 *
 * `startTxConfirmation()` races the WebSocket toast against a REST poll of the
 * LCD, mirroring `TradePage.startTxConfirmation()`.
 */
export class TransactionsPage extends BasePage {
  /** Hash of the most recently confirmed limit-order tx, for callers whose
   *  follow-up checks read the success toast (see `getLastTxUrl`). */
  private lastTxHash?: string;
  readonly transactionRow: Locator;
  readonly viewExplorerLink: Locator;
  readonly closeTransactionBtn: Locator;
  readonly page: Page;
  readonly claimAndClose: Locator;
  readonly claimAllBtn: Locator;

  constructor(page: Page) {
    super(page);
    this.page = page;
    this.transactionRow = page.locator('//div/p[.="Swapped"]');
    this.viewExplorerLink = page.locator('//a/span["View on explorer"]/..');
    this.closeTransactionBtn = page.locator('//button[@data-testid="close"]');
    this.claimAndClose = page.getByRole("button", {
      name: "Claim and close",
      exact: true,
    });
    this.claimAllBtn = page.getByRole("button", {
      name: "Claim all",
      exact: true,
    });
  }

  async open() {
    await this.page.goto("/transactions");
    return this;
  }

  /**
   * Opens a transaction's details. A click on a freshly loaded list can land
   * before the row opens anything, so click again until the details (their
   * close button) show.
   */
  async viewTransactionByNumber(number: number) {
    const row = this.transactionRow.nth(number);
    await expect(async () => {
      // Once open, the details overlay covers the list and would intercept a
      // second click, so only click while they are closed.
      if (!(await this.closeTransactionBtn.isVisible())) {
        await row.click({ timeout: 5_000 });
      }
      await expect(this.closeTransactionBtn).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
  }

  /**
   * Locates and clicks a transaction row by its swap amount.
   * Waits up to ~60s with a mid-point reload because on-chain indexing can lag.
   */
  async viewBySwapAmount(amount: string | number) {
    await this.page.waitForTimeout(30000);
    await this.page.reload();
    const loc = `//div/div[@class="subtitle1 text-osmoverse-100" and contains(text(), "${amount}")]`;
    const isTransactionVisible = await this.page
      .locator(loc)
      .isVisible({ timeout: 3000 });
    if (!isTransactionVisible) {
      await this.page.waitForTimeout(30000);
      await this.page.reload();
    }
    await this.page.waitForTimeout(1000);
    await this.page.locator(loc).click({ timeout: 3000 });
  }

  /**
   * The app clears the selected transaction 300 ms after the details close
   * (use-transaction-details-state.tsx), so a row clicked sooner opens and is
   * then emptied. Wait that out before the next row.
   */
  async closeTransaction() {
    await this.closeTransactionBtn.click({ timeout: 5_000 });
    await this.closeTransactionBtn.waitFor({ state: "hidden" });
    await this.page.waitForTimeout(400);
  }

  async viewOnExplorerIsVisible() {
    await expect(this.viewExplorerLink).toBeVisible();
  }

  async getOnExplorerLink() {
    const trxUrl = await this.viewExplorerLink.getAttribute("href");
    console.log(`Trx url: ${trxUrl}`);
    return trxUrl;
  }

  async takeScreenshot(name: string) {
    await this.page.screenshot({
      path: `screenshot-transactions-${name}.png`,
      fullPage: true,
    });
  }

  /**
   * Cancels a limit order by locating and clicking the cancel button, then approving in Keplr.
   * Automatically waits for transaction confirmation on blockchain.
   *
   * @param amount - The order amount to locate (e.g., "Sell $1.01 of")
   * @param price - The limit price to locate (e.g., "5.234")
   * @param context - Browser context to handle Keplr popup window
   *
   * @remarks
   * - Locates cancel button using xpath with amount and price selectors
   * - Checks button visibility first to fail fast if not found
   * - Waits for Keplr approval popup with 10s event-driven timeout (gracefully handles 1-click scenarios)
   * - Validates that the transaction message contains 'cancel_limit'
   * - Waits for blockchain confirmation (40s timeout, starts after action click, parallel with approval)
   */
  async cancelLimitOrder(
    amount: string,
    price: string,
    context: BrowserContext
  ) {
    const cancelBtn = `//td//span[.='${amount}']/../../../../..//td//p[${priceEquals(
      price
    )}]/../../..//button`;
    console.log(`Use locator for a cancel btn: ${cancelBtn}`);

    const cancelBtnLocator = this.page.locator(cancelBtn).first();
    try {
      await expect(cancelBtnLocator, "Cancel button not found!").toBeVisible({
        timeout: 30000,
      });
    } catch (error) {
      // Capture the order list before afterEach logs out and hides the rows.
      await test.info().attach("cancel-order-before-logout", {
        body: await this.page.locator("body").innerText(),
        contentType: "text/plain",
      });
      await test.info().attach("cancel-order-before-logout-screenshot", {
        body: await this.page.screenshot(),
        contentType: "image/png",
      });
      throw error;
    }

    // Another run on the shared wallet can use up the account sequence between
    // signing and broadcast. The order is still open then, so sign it again
    // once the next block has updated the sequence.
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.submitCancel(cancelBtnLocator, context);
      } catch (error) {
        if (attempt >= 2 || !isSequenceMismatch(error)) throw error;
        console.warn("Cancel hit an account sequence mismatch; retrying.");
        await this.page.waitForTimeout(SEQUENCE_RETRY_DELAY_MS);
      }
    }
  }

  private async submitCancel(
    cancelBtnLocator: Locator,
    context: BrowserContext
  ) {
    // Armed before the click so the broadcast response can't be missed; this
    // also absorbs the stale-toast guard (see startTxConfirmation).
    const successPromise = this.startTxConfirmation();
    successPromise.catch(() => {});

    await cancelBtnLocator.click();

    const keplrPopup = getKeplrPopupPage(context, { timeout: 15_000 }).then(
      (p) =>
        p ? { type: "popup" as const, page: p } : new Promise<never>(() => {})
    );

    const result = await Promise.race([
      keplrPopup,
      successPromise.then(() => ({ type: "success" as const, page: null })),
    ]);

    if (result.type === "popup" && result.page) {
      await result.page.waitForLoadState();
      const approveBtn = result.page.getByRole("button", {
        name: "Approve",
      });
      await expect(approveBtn).toBeEnabled();
      // A partially filled order is cancelled with a claim_limit and a
      // cancel_limit in the same tx, so the popup can hold two messages.
      const executeMsgs = result.page.getByText("Execute contract");
      await expect(executeMsgs.first()).toBeVisible();
      const msgContents = await executeMsgs.allTextContents();
      console.log(
        `Wallet is approving ${msgContents.length} msg(s): \n${msgContents.join(
          "\n"
        )}`
      );
      const msgContentAmount =
        msgContents.find((msg) => msg.includes("cancel_limit")) ?? "";
      await approveBtn.click();
      expect(msgContentAmount).toContain("cancel_limit");
      await successPromise;
    } else {
      console.log(
        "1CT or pre-approved; success toast received (cancel limit order)."
      );
    }
  }

  /**
   * Capture the tx hash from the app's `/api/broadcast-transaction` response.
   * Mirrors `TradePage.captureBroadcastHash()`; arm before the action click so
   * a fast broadcast isn't missed.
   */
  private async captureBroadcastHash(timeout: number): Promise<string> {
    const resp = await this.page.waitForResponse(
      (r) =>
        r.url().includes("/api/broadcast-transaction") &&
        r.request().method() === "POST",
      { timeout }
    );
    const body = (await resp.json()) as {
      tx_response?: { txhash?: string; code?: number; raw_log?: string };
      code?: number;
      message?: string;
    };
    const hash = body?.tx_response?.txhash;
    console.log(
      `Broadcast response: httpStatus=${resp.status()} ` +
        `code=${body?.tx_response?.code ?? body?.code ?? "?"} ` +
        `txhash=${hash ?? "none"}` +
        (body?.tx_response?.raw_log
          ? ` raw_log=${body.tx_response.raw_log}`
          : "")
    );
    if (!hash) {
      throw new Error(
        `broadcast response contained no txhash (httpStatus=${resp.status()}, ` +
          `message=${body?.message ?? body?.tx_response?.raw_log ?? "none"})`
      );
    }
    // A non-zero code here is a CheckTx rejection (sequence mismatch, fee,
    // signature, ...). The node returns a hash, but the tx never enters a
    // block, so the LCD poll would spin until its budget expired and the test
    // would die on Playwright's timeout with no reason attached. Fail now,
    // carrying the ante-handler's own explanation.
    const broadcastCode = body?.tx_response?.code ?? body?.code;
    if (typeof broadcastCode === "number" && broadcastCode !== 0) {
      throw new Error(
        `tx ${hash} rejected at CheckTx (code ${broadcastCode}): ` +
          `${body?.tx_response?.raw_log ?? body?.message ?? "no log"}`
      );
    }
    return String(hash).toLowerCase();
  }

  /**
   * Confirm a just-submitted limit-order tx, resilient to WebSocket flakiness.
   *
   * Two signals race, mirroring `TradePage.startTxConfirmation()`:
   *   1. Primary (WebSocket): the in-app "Transaction Successful" toast. Fast,
   *      but driven by the app's WS `TxTracer`, which has been seen dropping
   *      on preview runs and failing a tx that was included on-chain.
   *   2. Fallback (REST): capture the broadcast hash and poll the LCD from
   *      Node.
   *
   * Whichever confirms first wins; the loser is aborted. Rejects early on a
   * deterministic failure (CheckTx rejection at broadcast, or the REST poll
   * seeing the tx included with a non-zero code), otherwise only if BOTH fail.
   *
   * Arm this BEFORE the action click so the broadcast response isn't missed.
   */
  private startTxConfirmation(timeout = 120_000): Promise<void> {
    // Clear any hash from a previous action so getLastTxUrl can't reuse it.
    this.lastTxHash = undefined;
    const controller = new AbortController();

    // Confirm on THIS tx's toast, not a lingering one from a previous action
    // (success toasts auto-close after ~7s). If a stale toast is up, wait for
    // it to hide first; if it never clears, defer to the REST poll.
    const toastPromise = (async () => {
      const toast = this.page.getByText("Transaction Successful");
      const stale = await toast.isVisible().catch(() => false);
      if (stale) {
        await toast.waitFor({ state: "hidden", timeout: 8_000 });
      }
      await toast.waitFor({ state: "visible", timeout });
      return "WebSocket toast" as const;
    })();

    const restPromise = this.captureBroadcastHash(timeout).then((hash) => {
      if (controller.signal.aborted) {
        throw new Error(
          "REST confirmation branch aborted before hash capture."
        );
      }
      this.lastTxHash = hash;
      console.log(`Captured broadcast tx hash: ${hash}`);
      return pollTxOnChain(hash, { timeout, signal: controller.signal }).then(
        () => "REST LCD poll" as const
      );
    });

    // A non-zero on-chain code is deterministic: the tx is included and failed,
    // so the toast will never arrive. Racing that rejection against the pair
    // below surfaces the chain error immediately instead of letting the toast
    // branch run out its budget (which exceeds Playwright's test timeout and
    // would report a generic timeout instead of the real reason).
    const chainFailure = restPromise.then(
      () => new Promise<never>(() => {}),
      (err: Error) => {
        if (
          err?.message?.includes("failed on-chain") ||
          err?.message?.includes("rejected at CheckTx")
        ) {
          throw err;
        }
        return new Promise<never>(() => {});
      }
    );

    // The losing branch keeps running and eventually rejects; swallow that so
    // it doesn't surface as an unhandled rejection in Playwright/Node.
    toastPromise.catch(() => {});
    restPromise.catch(() => {});
    chainFailure.catch(() => {});

    return Promise.race([
      Promise.any([toastPromise, restPromise]),
      chainFailure,
    ])
      .then((winner) => {
        controller.abort();
        console.log(`Transaction confirmed via ${winner}.`);
      })
      .catch((err: any) => {
        controller.abort();
        const detail = err?.errors
          ? err.errors.map((e: any) => e?.message ?? String(e)).join(" | ")
          : (err?.message ?? String(err));
        throw new Error(
          `Transaction not confirmed via WebSocket toast or on-chain REST poll: ${detail}`
        );
      });
  }

  /**
   * Explorer URL for the tx this page most recently confirmed, or undefined if
   * none was captured.
   *
   * `TradePage.getTransactionUrl()` reads the "View explorer" link out of the
   * success toast and falls back to its own captured hash. That hash is never
   * set for actions driven from this page, so when REST confirms and the toast
   * never renders, the follow-up check has nothing to fall back to. Tests that
   * cancel or claim from here should prefer this value.
   */
  getLastTxUrl(): string | undefined {
    return this.lastTxHash ? buildExplorerTxUrl(this.lastTxHash) : undefined;
  }

  async isFilledByLimitPrice(price: string | number) {
    const loc = `//td//span[.='Filled']/../../..//td//p[${priceEquals(price)}]`;
    console.log(`Use Limit Order locator: ${loc}`);
    await expect(this.page.locator(loc).first()).toBeVisible({
      timeout: 120_000,
      visible: true,
    });
  }

  async claimAndCloseAny(context: BrowserContext) {
    const isClaimable = await this.claimAndClose
      .first()
      .isVisible({ timeout: 3000 });
    if (!isClaimable) {
      console.log("No partially filled orders to claim.");
      return;
    }

    const successPromise = this.startTxConfirmation();
    successPromise.catch(() => {});

    await this.claimAndClose.first().click();

    const keplrPopup = getKeplrPopupPage(context, { timeout: 15_000 }).then(
      (p) =>
        p ? { type: "popup" as const, page: p } : new Promise<never>(() => {})
    );

    const result = await Promise.race([
      keplrPopup,
      successPromise.then(() => ({ type: "success" as const, page: null })),
    ]);

    if (result.type === "popup" && result.page) {
      await result.page.waitForLoadState();
      const approveBtn = result.page.getByRole("button", {
        name: "Approve",
      });
      await expect(approveBtn).toBeEnabled();
      const msgContentAmount1 = await result.page
        .getByText("Execute contract")
        .first()
        .textContent();
      const msgContentAmount2 = await result.page
        .getByText("Execute contract")
        .last()
        .textContent();
      console.log(
        `Wallet is approving this msg: \n${msgContentAmount1}---- \n${msgContentAmount2}`
      );
      await approveBtn.click();
      expect(msgContentAmount1).toContain("claim_limit");
      expect(msgContentAmount2).toContain("cancel_limit");
      await successPromise;
    } else {
      console.log(
        "1CT or pre-approved; success toast received (claim and close)."
      );
    }
  }

  async claimAll(context: BrowserContext) {
    const successPromise = this.startTxConfirmation();
    successPromise.catch(() => {});

    await this.claimAllBtn.click();

    const keplrPopup = getKeplrPopupPage(context, { timeout: 15_000 }).then(
      (p) =>
        p ? { type: "popup" as const, page: p } : new Promise<never>(() => {})
    );

    const result = await Promise.race([
      keplrPopup,
      successPromise.then(() => ({ type: "success" as const, page: null })),
    ]);

    if (result.type === "popup" && result.page) {
      await result.page.waitForLoadState();
      const approveBtn = result.page.getByRole("button", {
        name: "Approve",
      });
      await expect(approveBtn).toBeEnabled();
      await approveBtn.click();
      await successPromise;
    } else {
      console.log("1CT or pre-approved; success toast received (claim all).");
    }
  }

  async claimAllIfPresent(context: BrowserContext) {
    const isClaimable = await this.claimAllBtn.isVisible({ timeout: 4000 });
    if (isClaimable) {
      console.log("Claim All filled limit orders!");
      await this.claimAll(context);
    } else {
      console.log("No Claim All button.");
    }
  }
}
