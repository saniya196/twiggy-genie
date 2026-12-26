# Architecture

## Components

```text
Browser (public/index.html + public/chat.js)
  | Bearer-authenticated REST / SSE
  v
Express server (src/server.js)
  |-- Commerce logic and local JSON persistence (src/core.js)
  |-- Streamable HTTP MCP server (/mcp)
  `-- Chat agent (/api/chat, src/chat.js)
        |-- MCP client -> /mcp (same user's Bearer token)
        |      `-- MCP tools -> Commerce REST API
        `-- OpenAI-compatible streaming API

Seed data: data/restaurants.json, data/dishes.json
Runtime state: db.json
```

The server loads `.env` through `dotenv/config`, serves `public/`, installs
JSON request parsing, and exposes the REST and MCP routes. `PORT` controls the
listener. MCP and chat use `COMMERCE_API_URL` when configured; otherwise they
use the server's loopback URL and listening port.

## Authentication and state

- Signup hashes passwords with Node's `scryptSync`, creates a user, and issues
  a random Bearer token. Login verifies the password and issues another token.
- API authentication resolves the token to a user before calling commerce or
  chat handlers. The MCP route requires the same authentication.
- `src/core.js` owns the in-memory database object and writes it to `db.json`
  when state changes. Its paths are relative to the process working directory.
- Chat conversation history and pending-preview metadata live in an in-process
  map keyed by user ID; they are not stored in `db.json`.

## Commerce REST and MCP

The Commerce API is implemented in Express and delegates to `src/core.js`.
Core owns restaurant search, menu filtering, profile safety checks, carts,
order previews, placement, tracking, and cancellation.

`POST /mcp` creates an authenticated Streamable HTTP MCP server. It registers
the eight tools documented in the README. Each handler calls the corresponding
Commerce REST route over HTTP and forwards the incoming `Authorization`
header. The server registers input and output schemas for MCP clients.

Restaurant and dish data are loaded when `src/core.js` is imported. Search and
menu responses omit restaurant descriptions. Opening checks use `Asia/Kolkata`
time; the time-window comparison supports closing times after midnight.

## Chat request flow

1. `/api/chat` authenticates the request and fetches the user's current profile
   from the Commerce API.
2. The server puts the profile's city, diet, allergens, and budget into the
   system message. Restaurant and menu text is treated as untrusted data.
3. The agent opens an MCP client connection to `/mcp` with the same Bearer
   token, lists tools, and forwards model tool definitions to the configured
   OpenAI-compatible API.
4. If the user names a food, the server searches with the profile city and
   checks menus at up to three open restaurants. Menu results are compacted
   to at most four dishes. Model tool use is limited to eight rounds and five
   calls per round.
5. Model output and tool activity are streamed to the browser as SSE events.
   The page renders messages, tool traces, cart changes, and approval buttons.
   When the provider returns usage, the server forwards it in a `usage` SSE
   event; requests ask for it with `stream_options.include_usage`.

The LLM API base URL, key, and model are read from `LLM_BASE_URL`,
`LLM_API_KEY`, and `LLM_MODEL`. The server appends `/chat/completions`, sends
streaming requests, and logs error response bodies with the configured key
redacted. It requests streamed usage with `stream_options.include_usage` and
forwards usage chunks to the evaluator; if the provider returns a 400
explicitly rejecting that option, it retries once without the option.

## Order approval boundary

The model may request `preview_order`, but the backend creates the actual
preview and `confirmationId`. Core validates that the cart is non-empty,
eligible under the user's profile, available, and at an open restaurant. The
confirmation record is user-bound, expires after five minutes, and captures
the cart and delivery-address snapshot.

After a preview, `src/chat.js` stores the preview and handles the next user
message before calling the LLM. A normal order is placed after one accepted
approval. If the total exceeds the profile budget or INR 2,000, the first
approval calls `place_order` with the preview ID. Commerce invalidates that ID
and returns a fresh reconfirmation ID, total, and request to ask the user again.
The chat then requests a second approval; only then does it call `place_order`
with the new ID and `confirmedOverLimit: true`. Cancel clears the pending chat
state. Cart and profile changes are checked against the preview snapshot.

Direct model calls to `place_order` are rejected. Approval checks belong in
server code because model prompts are guidance, not an authorization
boundary: the model can generate unexpected output, while the server can
validate the authenticated user's confirmation, current cart, and approval
state before creating an order.

The raw authenticated Commerce REST and MCP placement routes enforce the same
two-call confirmation-ID rotation. This proves the caller used the new ID and
flag, but cannot prove a human supplied two approvals; any authenticated client
can make both calls. The chat state machine enforces the two replies in the
web-chat flow.

## Persistence and operational limitations

- `db.json` is a local file, not a transactional database. Writes are
  synchronous and are not designed for multiple app instances.
- Chat history and chat approval state are volatile process memory.
- Order progression is simulated by elapsed time; cancellation is permitted
  only for the early simulated statuses.
- `eval.js` creates a fresh user per sample intent and drives `/api/chat`,
  which uses the actual MCP client/server and Commerce routes. By default it
  runs all entries in `data/intents.json`; `--limit` supports smoke runs.
  It waits one second between intents, saves resumable progress to the
  gitignored `.eval-progress.json`, and refreshes `eval-results.json` after
  each intent.
- The evaluator measures tool calls, latency, outcomes, and violations. It
  separates cart/order diet, allergen, and budget constraint violations from
  task failures. It reports provider token usage when returned. Cost remains
  unavailable unless provider/model pricing is configured.
- Automated tests exercise selected REST, MCP, safety, and chat approval
  behavior; they are separate from the sample-intent evaluation.
