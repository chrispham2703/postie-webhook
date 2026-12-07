# Postie quickstart: your first signed webhook in 10 minutes

Postie takes an event from your app and delivers it, signed, to a URL you control. If that URL
is down, Postie retries for about 31 hours. This page takes you from nothing to one delivered
webhook, then shows how to check it really came from Postie.

You need: an email address, and a place to receive a webhook (step 1 gives you one).

## 1. Get a receiver

Open [webhook.site](https://webhook.site). It gives you a unique URL and shows every request sent
to it. Copy that URL, for example `https://webhook.site/0000-...`.

> **Use test data only.** Anyone who has that link can read what arrives. Any public URL you
> control works just as well (a server of your own, a serverless function). A URL on your own
> laptop (`localhost`, `192.168...`) does not: Postie refuses internal addresses on purpose.

## 2. Set up in the dashboard

1. Go to [postiehooks.dev](https://postiehooks.dev), choose **Start free**, and sign up.
2. On the **Setup** page:
   - **Application:** name it (one per product is a good habit). Its id (`app_...`) is shown
     next to it. You will need that id in step 3.
   - **Endpoint:** paste the receiver URL from step 1 and choose **Add endpoint**. Postie shows
     the **signing secret** (`whsec_...`) **once**. Copy it somewhere safe. It is what lets your
     receiver check that a webhook came from Postie. It is not your API key.
   - **API key:** create one and copy it (also shown once). Your own server uses it to send
     events to Postie.

You are on track when the checklist at the top reads **Setup complete**.

## 3. Send an event

Replace the key and the application id with yours:

```bash
curl -X POST https://api.postiehooks.dev/api/events \
  -H "Authorization: Bearer <your API key>" \
  -H "Content-Type: application/json" \
  -d '{"appId": "<your application id>", "eventType": "order.created", "payload": {"orderId": 42, "total": 19.5}}'
```

You get back `201` with the event, including its `id` (`evt_...`).

- `payload` must be a non-empty JSON object. `eventType` is any name you choose.
- Optional `messageId`: a unique id from your side. Sending the same one again returns the first
  event instead of creating a second (see step 8).
- Limit: 100 events a minute from each IP address.

No API key yet, or want to try first? On the Setup page, **Send test event** sends a canned
`test.webhook` event to your endpoint.

## 4. See it arrive

Within a few seconds the request shows up on your receiver (the webhook.site tab). In the
dashboard, the **Events** page shows the event, and opening it shows each delivery attempt.

**What "delivered" means:** your receiver answered with a `2xx` status within 5 seconds. Nothing
else counts. A redirect, a timeout or a `500` is a failed attempt and is retried (step 7).

## 5. What Postie sends

```
POST <your URL>
Content-Type:        application/json
X-Postie-Event-Id:   evt_...
X-Postie-Event-Type: order.created
X-Postie-Signature:  t=1732950000,v1=5257a869...

{"total":19.5,"orderId":42}
```

- **The body is your `payload`.** Nothing is wrapped around it, so a field called `message` is at
  the top level, not under `payload`. The fields and values are the ones you sent, but their
  **order can change** (as above: you sent `orderId` first). So always check the signature on the
  bytes you received, never on JSON you rebuilt.
- **The event type is only in the `X-Postie-Event-Type` header.** It is not in the body.
- A retry sends the same event id with a new `t`. Delivery is at-least-once, so a webhook can
  arrive twice (rarely). **Ignore an `X-Postie-Event-Id` you have already handled.**

## 6. Check the signature

Anyone who learns your URL can send it a fake request. The signature proves a request came from
Postie, was not changed, and is not an old one sent again. Checking it takes about 20 lines:
[Verifying Postie webhooks](./VERIFYING_WEBHOOKS.md) has the exact steps, working Node.js code
and the n8n notes. Use the signing secret from step 2, not the API key.

## 7. When something goes wrong

- **Your receiver is down or answers an error.** Postie retries 30 s, 2 min, 10 min, 1 h, 6 h,
  24 h later: 7 attempts over about 31 hours. After that the delivery is `failed_permanent`. It
  shows under that status filter on the Events page, and Postie emails the account owner.
- **It keeps failing.** After 5 failures within a minute, Postie pauses the endpoint for 5 minutes,
  then tries once to see whether it is back. You get one alert email per endpoint per hour.
- **You moved the receiver.** On the Setup page choose **Edit** on the endpoint and change the URL.
  The signing secret **stays the same**, and deliveries still waiting to retry go to the new URL.
- **You want it to stop.** **Disable** the endpoint. Deliveries waiting to retry are cancelled for
  good. Re-enabling does not send them.
- **Your receiver answers 200 and then fails inside its own workflow.** Postie already counted
  the delivery as done and will not retry it. If that matters, answer `200` only after the work
  that must not be lost has been accepted, and answer an error otherwise.

## 8. On your own sender

The retries above cover Postie to your receiver. If Postie itself cannot be reached when your
server posts the event, that post fails and nothing is queued. Retry it, with the same
`messageId` each time:

```json
{"appId": "app_...", "eventType": "order.created", "messageId": "order-42-created", "payload": {"orderId": 42}}
```

Postie returns the original event (status `200`) instead of creating a duplicate.

## 9. Going further

A receiver on your own laptop through a tunnel (for example a Cloudflare quick tunnel) is fine
for trying things out. It has no uptime promise, gets a new address each time it starts, and
exposes everything it points at to the internet. For real use, the receiver needs a fixed
address and has to stay on.

Questions or something unclear? Open an issue on
[GitHub](https://github.com/chrispham2703/postie-webhook/issues).
