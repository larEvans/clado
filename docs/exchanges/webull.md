# Webull Setup Guide

The live bot (`bot-stream.js`, `npm start`) can send its **stock** orders to
Webull through Webull's official OpenAPI (`webull.js`). Market data still
streams from Alpaca, so the Alpaca keys stay in `.env`. Crypto and options
orders are Alpaca-only.

## 1. Get API keys (one time)

You need an opened Webull brokerage account.

1. Log in at webull.com → avatar → **Developer Console**.
2. **Access Credentials → API Keys → Apply for API Service.**
   - PaperTrade (sandbox) approval: usually a few minutes.
   - Live trading approval: 1–2 business days at the earliest.
3. After approval: **Register an API Application** (permissions: Market Data
   and Trading; 2FA on) → **Generate Key**.
4. Copy the **App Key** and **App Secret** right away. Webull shows them only once.

## 2. `.env`

```
BROKER=webull
WEBULL_APP_KEY=...
WEBULL_APP_SECRET=...
WEBULL_ENV=paper          # paper = PaperTrade sandbox (api.sandbox.webull.com); live = api.webull.com
# WEBULL_ACCOUNT_ID=      # optional — defaults to the first account on the key
MARKET=stocks             # Webull is stocks only
PAPER_TRADING=false       # false = actually send orders (to the sandbox while WEBULL_ENV=paper)
```

Real money requires **both** `WEBULL_ENV=live` and `LIVE_TRADING_CONFIRM=yes`.
Without the second one, the bot refuses to start.

## 3. Check the connection

```
node webull.js --check
```

It prints the environment, the account ID and any open positions. On a live
key with 2FA, the first run creates an API token. Approve it in the Webull app
within 5 minutes: **Menu → Messages → OpenAPI Notifications → Check Now** →
enter the SMS code. The token is saved to `webull-openapi-token.json` (in
DATA_DIR) and stays valid until 15 days pass with no API calls. Sandbox
tokens need no approval.

## 4. Run

`npm start`. The banner shows `Orders : Webull PAPER ACCOUNT (...)`.

## How orders are sent

- **Long entries:** a market DAY order (regular session) for fractional
  shares worth the per-position budget.
- **Shorts:** whole shares, at least 1.
- **Exits:** flatten the whole Webull position in that symbol.
- **Fills:** the fill price comes from the order detail, so trade history
  records actual slippage.

## Legacy

`bot.js --webull-login` (the old one-shot bot) uses Webull's unofficial
email/password login and `WEBULL_EMAIL/PASSWORD/TRADING_PIN`. It doesn't
get the router, strategies or safety guards, and isn't recommended.
