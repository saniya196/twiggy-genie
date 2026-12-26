# Twiggy Genie

Twiggy Genie is a Node.js and Express food-ordering demo. It serves a chat UI,
authenticated Commerce REST API, and an authenticated Streamable HTTP MCP
endpoint. The chat agent calls an OpenAI-compatible chat-completions API and
uses the Commerce tools on behalf of the signed-in user.

**Live URL:** [https://twiggy-genie-u8yu.onrender.com](https://twiggy-genie-u8yu.onrender.com)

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

By default it runs all intents in `data/intents.json` (40 in the current
dataset). For a small smoke run, use `node eval.js --limit 3`. The evaluator
starts a local Express server by default, creates a fresh user for each
intent, and sends the request through `/api/chat` and the real local MCP/Commerce
path. To target a deployed instance instead, set `EVAL_BASE_URL` to its origin;
the instance must be configured with the LLM variables and expose
`/api/eval/token`.

Progress is saved after every intent in the gitignored
`.eval-progress.json`, and the current aggregate/per-intent report is written
to `eval-results.json` after every intent. Rerunning the command resumes
completed work for the same target; use `node eval.js --limit 3 --reset` to
start that smoke run over. The evaluator waits one second between intents and
retries HTTP/LLM 429 and 503 failures with backoff. It reports expectation
checks, tool traces, token usage when returned by the provider, tool-call
counts, end-to-end latency, constraint violations, and task failures.

The LLM request asks for streamed usage with `stream_options.include_usage`.
If the provider returns usage, token counts are reported. Cost remains
unavailable unless provider/model pricing is known; no rates are configured
in this repository. **Eval results: not yet run.** Running the script is
required to produce results; `npm test` is not an evaluation of the sample
intents.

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
