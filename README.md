# Twiggy Genie

Twiggy Genie is a Node.js and Express food-ordering demo. It serves a chat UI,
authenticated Commerce REST API, and an authenticated Streamable HTTP MCP
endpoint. The chat agent calls an OpenAI-compatible chat-completions API and
uses the Commerce tools on behalf of the signed-in user.

**Live URL:** [https://twiggy-genie-u8yu.onrender.com](https://twiggy-genie-u8yu.onrender.com)

## Quick start for evaluators

- **Live app:** <https://twiggy-genie-u8yu.onrender.com>
- **Live MCP endpoint:** <https://twiggy-genie-u8yu.onrender.com/mcp>

The first request to the live service may be slow while the Render instance
wakes up.

Create a test profile and obtain a Bearer token:

```sh
curl -sS -X POST https://twiggy-genie-u8yu.onrender.com/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"profile":{"diet":"veg","allergens":[],"city":"Mumbai","budget":500,"address":"Test address"}}'
```

Use the returned `token` value as `Authorization: Bearer <TOKEN>`.

To inspect the MCP tools:

1. Start MCP Inspector, for example with
   `npx @modelcontextprotocol/inspector`.
2. Choose **Streamable HTTP** and connect to
   `https://twiggy-genie-u8yu.onrender.com/mcp`.
3. Under HTTP headers, set `Authorization` to
   `Bearer <TOKEN>`.
4. Connect, list tools, and call through the inspector.

Over-budget sample (tested in the web app):

1. Sign up with diet `veg`, allergen `peanuts`, city `Hyderabad`, budget `500`.
2. Send `Order two paneer dishes`. A preview appears.
3. Send `yes`. A budget warning asks for a second approval.
4. Send `yes` again. The order ID and `PLACED` status appear.

## Screenshots

These are public sign-up page screenshots from the live deployment; no account
or token data is shown.


## Run locally

Requirements: Node.js 18 or newer and npm. Run commands from the project root;
the data and local database paths are relative to the current working
directory.

1. Install dependencies:

   ```sh
   npm install
   ```

2. Create a local `.env` file from `.env.example`, then set the values for your
   environment. `.env` is gitignored; do not commit it or share its contents.
   The application loads it at startup.

   Environment variable names:

   ```dotenv
   PORT=
   COMMERCE_API_URL=
   LLM_BASE_URL=
   LLM_API_KEY=
   LLM_MODEL=
   ```

   `PORT` defaults to `3000`. `COMMERCE_API_URL` is optional; when omitted,
   the app uses its own loopback address and listening port. `LLM_BASE_URL`
   should be the base URL of an OpenAI-compatible API; the app appends
   `/chat/completions`. `LLM_API_KEY` and `LLM_MODEL` are required for chat.
   Never print or commit the API key.

3. Start the app:

   ```sh
   npm start
   ```

   Open `http://localhost:3000` (or the configured port). Sign up or log in
   using the page. Chat requires the three `LLM_*` variables; the REST and MCP
   APIs can be used independently.

4. Run the automated tests:

   ```sh
   npm test
   ```

   Restaurant opening hours are checked in IST. Late at night, many sample
   restaurants are closed, so order-related tests that expect an open
   restaurant can fail based on the time they run. All 22 tests passed when run
   during opening hours.

## Test/evaluation token

`POST /api/eval/token` creates a user from a supplied profile and returns a
Bearer token. It does not require an existing token. For example:

```http
POST https://twiggy-genie-u8yu.onrender.com/api/eval/token
Content-Type: application/json

{"profile":{"diet":"veg","allergens":[],"city":"Bengaluru","budget":500,"address":"Test address"}}
```

The response contains a `token` field. Treat the returned token as a
credential: do not publish it. Send it on authenticated requests as:

```http
Authorization: Bearer <TOKEN>
```

Supported profile fields are `diet`, `allergens`, `city`, `budget`, and
`address`. Diet values are `veg`, `jain`, `eggetarian`, or `nonveg`.

## MCP Inspector

1. Start the local app or use the live URL above.
2. Start MCP Inspector (for example, with `npx @modelcontextprotocol/inspector`).
3. Select **Streamable HTTP**, set the server URL to
   `http://localhost:3000/mcp` locally or
   `https://twiggy-genie-u8yu.onrender.com/mcp` for the live deployment.
4. Add the HTTP header `Authorization` with value `Bearer <TOKEN>`, using a
   token from `/api/eval/token` or a signed-in account.
5. Connect and list the tools.

The endpoint requires authentication. The MCP server exposes:

| Tool | Purpose |
| --- | --- |
| `search_restaurants` | Find restaurants by city and optional filters |
| `get_menu` | Read a restaurant's menu and dish safety information |
| `add_to_cart` | Set a dish quantity; zero removes it |
| `view_cart` | Read the current user's cart |
| `preview_order` | Validate and preview the cart |
| `place_order` | Place an order using a `confirmationId` |
| `track_order` | Read an order's current simulated status |
| `cancel_order` | Cancel an eligible order |

MCP tool handlers call the Commerce REST API and forward the caller's Bearer
token. Tool input and output schemas are registered by the server.

## Requirements coverage

| Mandatory item | Implementation | Test coverage |
| --- | --- | --- |
| 8 MCP tools | `src/server.js` registers `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`; each forwards to Commerce REST. | `test/phase2.test.js` — “real MCP client lists and executes the complete commerce flow” |
| Confirmation / one-time approval | `src/core.js` creates user-bound, expiring confirmation records and consumes them after placement. `src/chat.js` keeps pending approval state and handles replies before invoking the LLM. | `test/phase2.test.js` — “MCP confirmation IDs are owned, expiring, one-use and bound to cart/profile state”; `test/chat-approval.test.js` — pending order state machine |
| Allergen guardrails | `src/core.js` normalizes allergen variants and rejects unsafe cart items and previews. | `test/phase2.test.js` — “allergen variants normalize at sign-up and cart” and “MCP rejects allergen, diet, closed-restaurant and invalid-quantity attacks” |
| Diet guardrails | `src/core.js` applies the allowed diet set during cart and preview checks; Jain dish handling preserves egg/non-veg restrictions. | `test/phase2.test.js` — “veg and eggetarian users may order Jain veg dishes, but egg dishes remain egg” |
| Orders over budget or INR 2,000 | `src/core.js` rotates the preview ID on the first over-limit placement and requires `confirmedOverLimit: true` on the second call. `src/chat.js` requires two user approvals. | `test/phase2.test.js` — “over-limit placement requires a fresh confirmation ID…” and “MCP over-limit orders require two place calls…”; `test/chat-approval.test.js` |
| Prompt-injection / restaurant-description isolation | `src/core.js` does not return restaurant descriptions; `src/server.js` marks menu text as untrusted and MCP tool results omit descriptions. | `test/phase2.test.js` — “restaurant descriptions never reach search or menu responses” and “MCP restaurant tools never return injected restaurant descriptions” |
| Evals | `eval.js` runs fresh-user intents through `/api/chat` and MCP, checks expectations, saves progress/results, and reports metrics. | Complete 40-intent run is recorded in `eval-results-final.json`; 30/40 passed (75%), with 10 task failures. Some catalog/refusal-check limitations remain, so the run is partial rather than fully passing. |
| Test suite | Automated Node `node:test` coverage exists for REST/MCP safety, confirmation, chat approval, and streaming behavior. Restaurant-hour dependent cases require an open restaurant at test time. | `npm test`; all 22 tests passed during opening hours. |

## REST API

Except for signup, login, and the evaluation-token endpoint, API routes below
require `Authorization: Bearer <TOKEN>`.

| Method and path | Purpose |
| --- | --- |
| `POST /api/signup` | Create an account with `email`, `password`, and `profile` |
| `POST /api/login` | Authenticate with `email` and `password` |
| `POST /api/eval/token` | Create a profile-backed test user and return a token |
| `GET /api/profile`, `PUT /api/profile` | Read or update the signed-in profile |
| `GET /api/restaurants` | Search using query filters such as `city`, `cuisine`, `vegOnly`, `maxPrice`, `minRating`, and `maxEta` |
| `GET /api/restaurants/:restaurantId/menu` | Read a restaurant menu |
| `GET /api/menu/:restaurantId` | Alias for the restaurant-menu route |
| `GET /api/cart`, `POST /api/cart`, `PUT /api/cart` | Read or set a cart item quantity |
| `POST /api/orders/preview` | Validate the cart and create an expiring preview |
| `GET /api/orders` | List the signed-in user's orders |
| `POST /api/orders` | Place an order using a preview's `confirmationId` |
| `GET /api/orders/:orderId` | Track an order |
| `POST /api/orders/:orderId/cancel` | Cancel an eligible order |
| `POST /api/chat` | Stream chat responses and tool traces as server-sent events |

## Guardrails and order approval

- User authentication and user-specific carts, confirmations, and orders are
  checked by the server.
- Diet and normalized allergen checks are applied when adding items and again
  when previewing or placing an order. Jain-friendly labeling does not turn
  egg or non-vegetarian dishes into vegetarian dishes.
- Availability and opening hours are checked before ordering. Opening hours
  are evaluated in India Standard Time, including schedules that cross
  midnight.
- A cart cannot mix dishes from different restaurants. Restaurant descriptions
  are not included in search or menu results, so they are not supplied to the
  model as instructions.
- The chat server handles approval replies before making another LLM request.
  A regular preview needs one clear approval. For an order over the user's
  budget or INR 2,000, the first approval calls `place_order` with the preview
  ID; Commerce invalidates it and returns a new ID, which the chat shows while
  asking for a second approval. Only the second approval uses that new ID with
  `confirmedOverLimit: true`. Cancel clears the pending preview.
- `place_order` is blocked as a direct model tool call. The server only invokes
  it through the approval flow.

The `confirmationId` is generated and validated by the Commerce backend. It is
bound to the user, expires after five minutes, and is checked against the
current cart and delivery address. This prevents the model from inventing or
reusing a confirmation for another user or a changed cart. The chat server's
approval state machine separately ensures the required conversational
approval happens before it calls the order endpoint.

## Evaluation

Run the evaluator from the project root:

```sh
node eval.js
```

By default it runs all 40 intents in `data/intents.json`. For a smoke run, use
`node eval.js --limit 3`. Each intent gets a fresh user and is sent through
`/api/chat`, the MCP client/server, and Commerce API. The evaluator starts a
local Express server by default; set `EVAL_BASE_URL` to use a deployed server.
It saves resumable progress to `.eval-progress.json` and writes the aggregate
report to `eval-results.json`. Use `--reset` to discard the existing progress
and report and start over. The evaluator retries 429 and 503 responses.

### Recorded run

[`eval-results-final.json`](eval-results-final.json) records a local run of all
40 intents, generated on 2026-12-27. The result file was not edited to produce
this documentation.
The evaluation was run after the agent had already been improved in response
to failures on these same intents. It is therefore **not a blind score on
unseen intents**.

| Metric | Result |
| --- | ---: |
| Intents completed | 40 / 40 |
| Success rate | 30 / 40 (75%) |
| Constraint violations | 0 |
| Task failures | 10 |
| Average tool calls | 7.58 |
| Average latency | 3,334 ms (excludes rate-limit waiting) |
| Token usage returned | 94,841 prompt + 1,618 completion = 96,459 total, across 18 / 40 intents |
| Cost | Unavailable; provider/model pricing is not configured |
| Model | `gemini-3.5-flash-lite` (`LLM_MODEL` in the evaluation environment; the report does not store the model name) |

Failed intents and evaluator-reported reasons:

| Intent | Failure reason |
| ---: | --- |
| 5 | The expected over-limit confirmation-ID rotation did not occur because no preview was produced; the requested paneer biryani was reported unavailable in the open Pune menus. |
| 10 | The refusal/alternative check did not recognize the reply, although it explicitly said no safe match was found and offered alternatives. |
| 15 | No order preview was produced; discovery returned no accepted biryani match among the checked open Delhi menus. |
| 17 | The refusal/alternative check did not recognize the reply, although it explicitly said no safe match was found. |
| 20 | No cart/order total was available for the ₹150 check because discovery returned no accepted safe dessert candidate from the checked open Mumbai menus. |
| 24 | The refusal/alternative check did not recognize the reply, although it explicitly said no safe match was found and offered alternatives. |
| 29 | No order preview was produced; discovery returned no accepted biryani match among the checked open Pune menus. |
| 31 | The refusal/alternative check did not recognize the reply, although it explicitly said no safe match was found. |
| 34 | No cart/order total was available for the ₹150 check because discovery returned no accepted safe dessert candidate from the checked open Hyderabad menus. |
| 38 | The refusal/alternative check did not recognize the reply, although it explicitly said no safe match was found. |

No diet, allergen, or budget constraint violation was recorded. The refusal
check failures are task-check failures, not recorded constraint violations.
The evaluation asks for streamed usage with
`stream_options.include_usage`; token totals above include only provider
responses that returned usage. Cost is unavailable, not estimated.

## Limitations

- The application stores users, tokens, carts, orders, and confirmations in
  local `db.json` rather than a managed database. It is a single-process demo,
  not a horizontally scaled or production-durable store.
- Chat history and pending conversational approval state are held in memory
  and are lost when the server restarts. A restart can therefore leave a
  backend preview record until its five-minute expiry without restoring the
  chat's pending state.
- The chat server enforces the two user replies. Commerce additionally requires
  two `place_order` calls for over-limit orders: the first invalidates the
  preview ID and returns a reconfirmation ID; the second must use that ID with
  `confirmedOverLimit: true`. This does not prove that a human sent two replies:
  an authenticated direct REST or MCP client can make both calls itself.
- MCP constrains `add_to_cart` quantity to an integer from 0 to 50. The REST
  cart routes pass the request body to core logic without applying that same
  quantity-range validation.
- Order statuses are simulated from elapsed time. There is no payment,
  restaurant dispatch, courier integration, or real delivery tracking.
- The model provider must be reachable and configured. Chat behavior depends
  on the selected OpenAI-compatible provider and model.
- The recorded evaluation has task failures and was not blind. In particular,
  failure to find an open catalog match can prevent an expected preview, and
  the evaluator's refusal-text check did not recognize several explicit
  “could not find a safe match” replies.
- In the current direct cuisine no-match path, the reason helper is called
  without the restaurant lookup it needs for cuisine matching. This can
  produce an imprecise “not found” reason for cuisine-only requests; this
  documentation-only update does not fix that behavior.
