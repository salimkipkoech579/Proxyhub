# ProxyHub

ProxyHub is a responsive proxy marketplace built with HTML, CSS, vanilla JavaScript, and Node.js/Express. It provides verified email sign-in, a PostgreSQL-backed customer wallet and catalog, server-verified Paystack top-ups, proxy order fulfillment, a replacement-request workflow, and a protected operations dashboard. Existing M-Pesa, PayPal, and Coinbase Commerce checkout remains available for classic plans.

## Requirements
- Node.js 18+
- A Safaricom Daraja developer app
- A public HTTPS backend URL for callbacks (needed for real Daraja callbacks)

## Install
```bash
npm install
cp .env.example .env
```
On Windows CMD:
```cmd
copy .env.example .env
```

Edit `.env` and add your own Daraja credentials. Keep `.env` private and never upload it to GitHub.
Set `SESSION_SECRET` to a unique random value. Customer sign-in emails require working SMTP settings.

## PostgreSQL
- Set `DATABASE_URL` to a PostgreSQL connection string. In production, the server refuses to start without it.
- Set a stable `DATA_ENCRYPTION_KEY` before production. It encrypts assigned proxy credentials; back it up securely and do not rotate it without re-encrypting stored credentials.
- Production startup also requires `ADMIN_API_KEY`, `PAYSTACK_SECRET_KEY`, an HTTPS `APP_BASE_URL`, a positive `KES_PER_USD`, SMTP settings, and EmailJS service/template/public/private keys. The server reports any missing settings before it starts.
- On startup, ProxyHub applies the idempotent schema in `database/schema.sql`, seeds the initial proxy offers if missing, and stores customer sessions in PostgreSQL.
- The default development mode uses local JSON files when `DATABASE_URL` is blank. Do not use this mode for production or real customer payments.
- Existing records in `data/orders.json` are not copied automatically. Back up the database and set `MIGRATE_LEGACY_ORDERS=true` for a one-time import; imported orders are not deleted from the JSON file. Set it back to `false` after the import.

Create a PostgreSQL database locally, then set for example:
```env
DATABASE_URL=postgresql://proxyhub:your_password@localhost:5432/proxyhub
```

## Customer workspace and proxy catalog
- Customers create an account on first successful email-code verification. Sign-in remains passwordless by email code, with an optional 12-character-minimum password for future logins; passwords are stored as salted scrypt hashes and can be set or changed after email verification.
- Configure EmailJS with a service, template and keys. The template should address `{{to_email}}` and may use `{{customer_email}}`, `{{customer_name}}`, `{{app_name}}` and `{{email_type}}`. The EmailJS private key stays in the server `.env`.
- Catalog offers are stored in `proxy_products` when PostgreSQL is enabled. Initial seeded prices are example starting values in KES, displayed in USD using `KES_PER_USD`; review and edit prices before launch.
- Wallet top-ups use Paystack and are credited only after the backend verifies the amount, KES currency, transaction reference and customer email. Configure `PAYSTACK_SECRET_KEY` and an HTTPS `APP_BASE_URL`, then register `https://YOUR-DOMAIN/api/paystack/webhook` in Paystack. The return page also asks Paystack's verification API to confirm the transaction.
- Purchases debit the wallet in a database transaction and create a fulfillment queue entry. An administrator assigns actual proxy host, port and credentials from the admin dashboard. The customer can then copy their assigned details from their account.
- A replacement can be requested within 15 minutes after credentials are assigned. Admin approval requires assigning replacement credentials and can be granted only once per purchase.
- Admin pages are in the same workspace under **Admin dashboard**. Set a long random `ADMIN_API_KEY`; access is verified server-side and the browser holds it only in tab-scoped session storage. Do not share the key with customers.
- The replacement flow does not connect to a proxy supplier or verify that an endpoint is live. Admins must test inventory and credentials before assignment. Binance Pay is not currently enabled; keep it unavailable until a verified provider integration and webhook are configured.

### Main API routes
- `GET /api/config` — catalog, classic plans and enabled payment methods.
- `GET /api/wallet`, `POST /api/wallet/topups`, `GET /api/wallet/topups/:reference/verify` — customer wallet and Paystack checkout.
- `POST /api/paystack/webhook` — signed Paystack charge notifications.
- `GET /api/proxy-orders`, `POST /api/proxy-orders` — customer service history and wallet purchase.
- `POST /api/proxy-orders/:id/replacement` — replacement request within the 15-minute window.
- `POST /api/proxy-orders/:id/renew` — renew an active service within seven days of expiry or an expired service.
- `GET /api/admin/proxy-orders` — protected order, customer, support and reporting view (send `x-admin-key`).
- `POST /api/admin/products`, `PATCH /api/admin/products/:id` — create offers and update price, duration and availability.
- `POST /api/admin/proxy-orders/:id/fulfill`, `/refund`, `/decline-replacement` — admin fulfillment actions.
- `GET/POST /api/support/tickets` — customer support tickets.

## Run locally
```bash
npm start
```
Open http://localhost:3000

## M-Pesa setup
To test a real STK Push while the app runs locally, Safaricom needs a public HTTPS URL for its callback. Use ngrok to forward that callback to your local server:

Install ngrok and authenticate it once with your ngrok account:
```powershell
ngrok config add-authtoken YOUR_NGROK_AUTHTOKEN
```
Keep the token in ngrok's local configuration; do not put it in `.env` or commit it.

1. Create a Daraja developer app and use its Sandbox credentials. Keep `MPESA_ENV=sandbox` in `.env`.
2. Set `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET`, `MPESA_SHORTCODE` and `MPESA_PASSKEY` in `.env` to the Sandbox values.
3. M-Pesa plan amounts are set directly in KES in `server.js`.
4. In one terminal, start the app from the project directory:
   ```powershell
   npm start
   ```
5. In another terminal, start ngrok:
   ```powershell
   ngrok http 3000
   ```
6. Copy the HTTPS forwarding URL printed by ngrok, then set `MPESA_CALLBACK_URL` in `.env` to that URL followed by `/api/mpesa/callback`. For example: `https://example.ngrok-free.app/api/mpesa/callback`.
7. Restart `npm start` so it loads the updated callback URL. Open the ngrok HTTPS URL with `/health` to confirm it forwards to the local app.
8. Open http://localhost:3000, create an order with a Sandbox-supported phone number, and approve or decline the prompt on that phone. Order status is polled in the checkout dialog.

Keep both the app and ngrok running while testing. If ngrok assigns a different URL later, update `MPESA_CALLBACK_URL` and restart the app. The callback URL must be a publicly reachable HTTPS endpoint; `localhost` will not work. Sandbox callbacks are forwarded through ngrok, so use only test transactions and do not use production credentials or real customer data.

Use production only after Safaricom has approved your shortcode and production app, and you have production credentials.

## Proxy plan pricing
Plans are configured in the `packages` object near the top of `server.js`:

| Duration | Devices | Price |
| --- | ---: | ---: |
| 5 hours | 1 | KES 80 |
| 8 hours | 1 | KES 100 |
| 24 hours | 1 | KES 150 |
| 3 days | 1 | KES 300 |
| 7 days | 1 | KES 500 |
| 14 days | 1 | KES 800 |
| 1 month | 2 | KES 1,500 |
| 3 months | 2 | KES 4,000 |
| 6 months | 2 | KES 7,500 |
| 9 months | 2 | KES 10,000 |
| 1 year | 2 | KES 12,000 |

## PayPal, crypto, and payment email
- PayPal uses PayPal Checkout REST APIs. Set `PAYPAL_ENV=sandbox` and add a Sandbox app's `PAYPAL_CLIENT_ID` and `PAYPAL_CLIENT_SECRET` before testing. Switch to production credentials only after Sandbox testing. PayPal and Coinbase amounts are converted from KES to USD using `KES_PER_USD`; choose and maintain a current conversion rate.
- Crypto checkout uses Coinbase Commerce hosted charges. Set `COINBASE_COMMERCE_API_KEY` and `COINBASE_COMMERCE_WEBHOOK_SECRET`, and register `https://YOUR-PUBLIC-URL/api/crypto/webhook` in Coinbase Commerce. Payment is confirmed only from a valid, amount-matched `charge:resolved` webhook.
- Existing classic-plan owner notifications are sent only after payment is confirmed. Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, and `NOTIFY_EMAIL`. SMTP credentials remain server-side. If SMTP is missing or mail delivery fails, the payment stays recorded but no email arrives; check the server log and order notification status.
- Payment methods without credentials are shown as unavailable. Never put provider secrets in frontend files.

## Customer sign-in
- Customers sign in with their email address. ProxyHub emails a one-time six-digit code, valid for 10 minutes; codes have a five-attempt limit and a resend cooldown.
- Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER` and `SMTP_PASS` to enable sign-in emails. The sender defaults to `SMTP_USER`; optionally set `SMTP_FROM`.
- Checkout requires a verified email session. New customers create their account the first time they verify a code. Order lookup is limited to the signed-in email that owns the order.
- Sessions use an HTTP-only, same-site cookie. With PostgreSQL configured, sessions persist in the database; local JSON development mode uses Express's in-memory session store and resets on restart.

## Important production work before accepting customer payments
This starter is not a complete production commerce system:
- Set up PostgreSQL backups, monitoring and least-privilege database credentials. The classic checkout uses the existing payment callbacks; reconcile high-value transactions before fulfillment.
- The admin panel is protected with a shared API key, not individual administrator accounts or granular role-based access control. Add named admin users, audit logs and key rotation before operating a larger team.
- Email-code verification and ownership-scoped customer routes are implemented. Configure HTTPS and reliable email delivery before deployment.
- The local JSON fallback exists for development only; never deploy it with production payments.
- Reconcile successful callbacks with Daraja transaction-status APIs and your business records before delivering service. Add monitoring, backups, and audit logs.
- Do not activate proxy access based only on the browser response or initial payment request. Fulfill only after the server verifies the payment and matches it to the expected order and amount.
- Configure a reliable SMTP provider and monitor notification failures; email is an alert, not proof of payment.
- Add privacy policy, terms, support contact, refund/cancellation process and applicable legal compliance.
- Proxy account provisioning/activation is not automated by this starter; connect a trusted provisioning system before accepting customers.

## Security
- Never expose Daraja Consumer Secret or Passkey in browser JavaScript.
- Never ask customers to enter their M-Pesa PIN on your website. They should enter it only in the official Safaricom prompt.
- Do not commit `.env` or customer data to source control.
# Proxyhub
# Proxyhub
