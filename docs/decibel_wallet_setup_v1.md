# Wallet setup (connect Petra, whitelist, sign-in)

Added 2026-11-17. No private key and no account address in `.env`: the connected Petra wallet is the identity.

## Pieces

| Piece | Where | Purpose |
| --- | --- | --- |
| Whitelist | `config/allowed_wallets.json` (gitignored; example in `config/allowed_wallets.example.json`) | Owner wallets allowed to run the bot. Missing or invalid file: nobody runs. Edit it with `npm run wl` (list, add, remove; checks the wallet on Decibel, confirms, keeps a `.bak`); sign-in reads it again, no restart. |
| Wallet workspace | `data/wallets/<owner>/` | One data set per wallet, all its subaccounts merged: session store (newest 30 sessions, decision snapshots of the newest 10; older ones are deleted at startup and after each session; the Overview totals count only the subaccount in use), execution journal (order and fill history up to 500 MB; above it the tracking details of the oldest finished orders are deleted, never the orders or fills), settings, restart safety, logs, bot key, dashboard sessions. Switching subaccount waits until no order is open or unreconciled. |
| Bot key | `data/wallets/<owner>/agent_key_v1.json` | Key the bot creates for itself (never the owner's key); can trade but not withdraw; encrypted (scrypt + AES-256-GCM) with `data/keystore_secret_v1.key`, or `DECIBEL_KEYSTORE_SECRET` on a server. |
| Authorization | on-chain, `dex_accounts_entry::delegate_trading_to_for_subaccount` | The owner lets the bot key trade one subaccount for 30 days. Signed in Petra. |
| Selected subaccount | `data/selected_subaccount_v1.json` | Subaccount the bot runs on, chosen in the wallet menu. |

The launcher runs on the selected subaccount, else `DECIBEL_SUBACCOUNT_ADDRESS` if still set, else the primary
subaccount of the first whitelisted wallet. The owner is read from the subaccount's on-chain `0x1::object::ObjectCore`.

## First run after the change

1. Stop the bot while flat. Start it with `npm run decibel:production`.
2. The launcher prints `DECIBEL_WALLET_WORKSPACE=READY OWNER=0x… MIGRATION=…`.
   - `MIGRATED`: the old files moved to `data/wallets/<owner>/`; small files were copied to `data/backups/legacy_<time>/` first.
   - `SKIPPED_ACTIVE_SESSION`: a session was still active, so this run keeps the old paths. The move is retried on the next start.
   - `SKIPPED_FAILED`: something was locked (for example an old process still running). Nothing moved.
3. History, settings and PnL totals on the dashboard must look the same as before.

## Connect and run

1. Top bar: CONNECT WALLET (next to MAINNET), approve in Petra. After a reload the connection is restored
   without a popup.
2. The menu lists the wallet's Decibel subaccounts. Pick one and press CONFIRM: Petra asks to authorize the bot
   (30 days). Without `DECIBEL_GAS_STATION_API_KEY` the bot key pays its own gas, so Petra also asks for a
   0.5 APT transfer when it holds under 0.1 APT; with a gas station key the bot's gas is sponsored and no APT is
   asked. (Decibel sponsors gas only for transactions sent from its own web app.)
3. If it is not the subaccount in use, the bot switches to it by itself (it restarts while idle; the page
   reloads when it is back). A running session must be ended first.
4. Sessions sign with the bot key (`DECIBEL_EXECUTOR_SIGNER=BOT_KEY` in the log). There is no private-key
   fallback: without an active authorization the session does not start.
5. REVOKE in the menu (or on Decibel) removes the bot's access at any time.
   WITHDRAW GAS sends the APT amount you type (or everything with MAX, minus about 0.006 APT kept
   for the transfer fee) from the bot key back to the owner wallet. The transfer is simulated
   first to size its gas. It is refused while a session runs or orders are open.
   TOP UP GAS (`POST /api/wallet/topup-gas`) returns a Petra transfer of the typed amount (at most
   10 APT) from the owner to the bot key, using only the key's public address; it works at any time.
   Below 0.1 APT (`gas.entryReserveApt`) new entries pause, the bell shows `ENTRY_GAS_BALANCE_LOW`
   and the wallet menu marks the balance LOW. Recent use was about 0.05 APT a day.

## Collateral

A subaccount may hold collateral other than USDC (for example another stablecoin). Decibel haircuts it, so
the bot sizes capital, capacity and the liquidation buffer from the haircutted equity
(`perp_equity_haircutted`), and the dashboard shows that value as account equity. If the venue reports
secondary collateral without a haircutted equity, the account read fails closed. Session Max Loss counts
only BTC trading PnL, not price moves of the collateral itself.

## Dashboard sign-in

`DECIBEL_DASHBOARD_AUTH=wallet` requires a Petra signature for every API route. The session is an HttpOnly,
SameSite=Strict cookie for 7 days. Set `DECIBEL_DASHBOARD_COOKIE_SECURE=true` when served over HTTPS. If Petra
is unavailable, set it back to `off` and restart; Ctrl+C in the terminal still ends a session.

## Two bots, one dashboard

Since 2026-12-19 one dashboard shows every running bot of the wallet. A second bot (`DECIBEL_SEPARATE_SUBACCOUNT_INSTANCE=true`
with its own `DECIBEL_SUBACCOUNT_ADDRESS` and `DECIBEL_PRODUCTION_WEB_PORT`) still runs in its own terminal, but its page
does not have to be opened: the top bar of either dashboard lists MAIN and SUB, and a green dot marks a running session.
Overview, activity, settings, START, END and the wallet menu all act on the bot that is highlighted.

- Each bot writes `data/wallets/<owner>/running_bots/<subaccount>.json` (port, process id, a random token) while it runs.
  The dashboard forwards `/api/bots/<subaccount>/…` to that bot with its token; a stale token is refused.
- The sign-in of the dashboard that is open covers both bots. If the bot that serves the page stops, open the other port.
- The bots share the bot key and its gas. While both run, the wallet menu refuses to switch to, or revoke, the subaccount
  of the other bot, and refuses to withdraw gas.
- Both bots must run this version: restart them while flat.

## Several wallets

One bot process serves the wallet that is connected; switching the subaccount restarts it in that
wallet's workspace (`data/wallets/<owner>/`). The multi-wallet gateway (one runtime per wallet behind a
shared sign-in) was removed on 2026-12-06 and remains in git history.

## Not done yet

- Not run with a second real wallet or behind a real domain yet.
- Venue history is limited to 180 days. Since 2026-11-17 the read window rolls (orders 7 days further back than
  fills), so an old baseline no longer stops the bot; fills older than the window drop out of the live ledger.
- One shared `DECIBEL_NODE_API_KEY` serves every wallet; watch the venue rate limits as wallets are added.
