# ANNA device pairing and voice history

Apply migration 006 with `npm run migrate` before deploying the API. Use HTTPS and WSS. Keep QR codes, tokens and embeddings out of logs, URLs and analytics.

## Phone

`POST /api/auth/signup`, `POST /api/auth/login` and `POST /api/auth/google` return the existing profile and tokens with two additional fields.

```json
{
  "user": { "id": "...", "householdId": "...", "role": "admin", "email": "user@example.com", "fullName": "Riya", "language": "hi-IN" },
  "accessToken": "...",
  "refreshToken": "...",
  "qrcode": "<43-character random string>",
  "qrcodeExpiresAt": "2026-12-16T12:02:00.000Z"
}
```

Render the exact `qrcode` string as the QR payload. Do not encode the whole response. Show the QR only when pairing with a trusted device. Anyone who scans it first can obtain a signed-in session and available consented templates.

Codes expire after two minutes. To replace a code, call `POST /api/auth/qrcode` with the phone's `Authorization: Bearer <accessToken>` header and JSON body `{"refreshToken":"<current phone refresh token>"}`. The response contains `qrcode` and `qrcodeExpiresAt`. Replacement, logout or rotation of that phone refresh token invalidates its outstanding code.

## Device

Send `POST /api/auth/device/pair` with `Content-Type: application/json` and no bearer header.

```json
{ "qrcode": "<scanned string>" }
```

A successful exchange returns HTTP 200.

```json
{
  "deviceId": "<server-assigned UUID>",
  "accessToken": "<device access token>",
  "refreshToken": "<device refresh token>",
  "user": { "id": "...", "householdId": "...", "role": "admin", "email": "user@example.com", "fullName": "Riya", "language": "hi-IN" },
  "embeddings": {
    "face": { "modelName": "...", "modelVersion": "1", "dim": 512, "templateBase64": "..." },
    "voice": null
  }
}
```

A malformed request returns 400. An expired, revoked, invalid or used code returns 401. Request a new QR after a failed or interrupted exchange. The code is consumed before template decryption.

Each modality is independently nullable. Decode `templateBase64` into the original embedding provider's bytes, four bytes per dimension. Check model name, version and dimension before matching. No source media is returned.

For later enrollment or consent changes, call `GET /api/auth/device/embeddings` with the device bearer token. The response is `{"embeddings":{"face":null,"voice":null}}` when neither is available. Replace the local snapshot on success, clearing any modality that returns null. The server cannot erase previously downloaded data from an offline device.

Store device credentials and templates in protected storage. Use `POST /api/auth/refresh` with `{"refreshToken":"<device refresh token>"}` and replace both tokens after each rotation. The device ID stays the same. Phone logout leaves a paired device signed in. On device logout, call `POST /api/auth/logout` with the device refresh token, close the socket and clear stored credentials and templates.

## Audio and mobile transcripts

Connect to the existing WebSocket root with `Authorization: Bearer <device access token>`. The server derives the device ID and channel from the token. Send an audio frame as JSON.

```json
{ "type": "audio", "id": "turn-1", "mimeType": "audio/webm", "data": "<base64 audio>", "stream": true }
```

The first successful turn makes the session visible. Subsequent turns use the same chat within the configured idle window (default 30 minutes). Send `{"type":"session.new"}` before the next utterance for a fresh chat. To resume a specific owned chat, include `sessionId` in the audio frame.

Connected clients on the same server receive `{"type":"session.activity","channel":"device","sessionId":"..."}` after each device turn. Refresh the list on that event and on reconnect. Title changes arrive as `session.updated`.

Use the phone bearer token with `GET /api/sessions` and open `GET /api/sessions/<sessionId>/messages`. Render each item's `role` and `content` in the returned order. The user content is the speech transcript and the assistant content is Anna's reply. Use `?before=<oldest context.turnIndex>` for older messages. No audio download or separate transcript endpoint is needed.
