# Acme support assistant

A FastAPI service that answers customer questions with Claude.

## Email replies

The assistant can email the customer via the `send_email_reply` tool (it decides when).
The recipient is looked up server-side from `customer_id` (see `lookup_customer_email` in
`email_tool.py`; set `CUSTOMER_EMAILS_FILE` to a JSON map or wire in your customer DB).

SMTP env vars: `SMTP_HOST`, `SMTP_FROM` (required); `SMTP_PORT` (587), `SMTP_USER`,
`SMTP_PASSWORD`, `SMTP_SECURITY` (`starttls`|`ssl`|`none`). Optional limits:
`EMAIL_RATE_MAX` (3) per `EMAIL_RATE_WINDOW_S` (3600) per customer.
