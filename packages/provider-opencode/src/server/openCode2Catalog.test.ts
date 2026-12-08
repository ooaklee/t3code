import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";
import { describe } from "vite-plus/test";

import { makeOpenCode2CatalogLoader } from "./openCode2Catalog.ts";
import { makeOpenCode2ModelLoader } from "./status.ts";
import * as OpenCode2Client from "./v2/OpenCode2Client.ts";

const MODELS_BODY = `{"location":{"directory":"/project"},"data":[{"id":"step-5-preview-free","modelID":"step-5-preview-free","providerID":"opencode-go","name":"Step 5 Preview Free","compatibility":{"reasoningField":"reasoning_content"},"package":"@opencode/ai/providers/openai-compatible","settings":{"apiKey":"sk-demo-not-real","baseURL":"http://127.0.0.1:48990/v1","provider":"opencode-go"},"capabilities":{"tools":true,"input":["text","image","video"],"output":["text"]},"variants":[{"id":"low","settings":{"reasoningEffort":"low"}},{"id":"medium","settings":{"reasoningEffort":"medium"}},{"id":"high","settings":{"reasoningEffort":"high"}}],"time":{"released":1789516800000},"cost":[{"input":0,"output":0,"cache":{"read":0,"write":0}}],"status":"active","enabled":true,"limit":{"context":1000000,"input":1000000,"output":65536}},{"id":"step-5-preview-free","modelID":"step-5-preview-free","providerID":"opencode","name":"Step 5 Preview Free","compatibility":{"reasoningField":"reasoning_content"},"package":"@opencode/ai/providers/openai-compatible","settings":{"apiKey":"public","baseURL":"https://opencode.ai/zen/v1","provider":"opencode"},"capabilities":{"tools":true,"input":["text","image","video"],"output":["text"]},"variants":[{"id":"low","settings":{"reasoningEffort":"low"}},{"id":"medium","settings":{"reasoningEffort":"medium"}},{"id":"high","settings":{"reasoningEffort":"high"}}],"time":{"released":1789516800000},"cost":[{"input":0,"output":0,"cache":{"read":0,"write":0}}],"status":"active","enabled":true,"limit":{"context":1000000,"input":1000000,"output":65536}}]}`;

const PROVIDERS_BODY = `{"location":{"directory":"/project"},"data":[{"id":"opencode-go","integrationID":"opencode-go","name":"OpenCode Go","activation":"enabled","package":"@opencode/ai/providers/openai-compatible","settings":{"apiKey":"sk-demo-not-real","baseURL":"http://127.0.0.1:48990/v1","provider":"opencode-go"}},{"id":"opencode","integrationID":"opencode","name":"OpenCode Zen","activation":"enabled","package":"@opencode/ai/providers/openai-compatible","settings":{"apiKey":"public","baseURL":"https://opencode.ai/zen/v1"}}]}`;

const PLUGINS_ACTIVATING_BODY =
  '{"_tag":"ServiceUnavailableError","message":"Location plugins did not finish activating","service":"plugin"}';

type Reply = string | { readonly status: number; readonly body: string };

const layerServerReplying = (
  bodies: Readonly<Record<string, Reply | Effect.Effect<Reply>>>,
  hanging: ReadonlyArray<string> = [],
) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.gen(function* () {
        const path = new URL(request.url).pathname;
        if (hanging.includes(path)) {
          return yield* Effect.never;
        }
        const recorded = bodies[path];
        const reply = Effect.isEffect(recorded) ? yield* recorded : recorded;
        const { status, body } =
          reply === undefined
            ? { status: 404, body: '{"_tag":"NotFoundError","message":"not recorded"}' }
            : typeof reply === "string"
              ? { status: 200, body: reply }
              : reply;
        return HttpClientResponse.fromWeb(
          request,
          new Response(body, { status, headers: { "content-type": "application/json" } }),
        );
      }),
    ),
  );

const readCatalog = (
  bodies: Readonly<Record<string, Reply | Effect.Effect<Reply>>>,
  hanging: ReadonlyArray<string> = [],
  loader = makeOpenCode2CatalogLoader(),
  location: { directory?: string; strict?: boolean } = { directory: "/project" },
) =>
  Effect.gen(function* () {
    const opencode = yield* OpenCode2Client.OpenCode2Client;
    const { client } = yield* opencode.connect({
      baseUrl: "http://127.0.0.1:4096",
      password: "secret",
    });
    return yield* (location.strict ? loader.loadDirectory : loader.load)(
      client,
      location.directory,
    );
  }).pipe(
    Effect.provide(OpenCode2Client.layer.pipe(Layer.provide(layerServerReplying(bodies, hanging)))),
  );

const agentList = (ids: ReadonlyArray<string>) =>
  JSON.stringify({
    location: { directory: "/project" },
    data: ids.map((id) => ({
      id,
      name: id,
      mode: "primary",
      hidden: false,
      request: { settings: {}, headers: {}, body: {} },
      permissions: [],
    })),
  });

describe("loadOpenCode2Catalog", () => {
  it.effect("names the provider each listed model came from", () =>
    Effect.gen(function* () {
      const models = yield* readCatalog({
        "/api/model": MODELS_BODY,
        "/api/provider": PROVIDERS_BODY,
      });

      assert.deepStrictEqual(
        models.map((model) => [`${model.providerID}/${model.id}`, model.providerName]),
        [
          ["opencode-go/step-5-preview-free", "OpenCode Go"],
          ["opencode/step-5-preview-free", "OpenCode Zen"],
        ],
      );
    }),
  );

  it.effect("offers each model the visible primary agents OpenCode lists", () =>
    Effect.gen(function* () {
      const agent = (id: string, mode: string, hidden = false) =>
        `{"id":"${id}","name":"${id}","request":{"settings":{},"headers":{},"body":{}},"mode":"${mode}","hidden":${hidden},"permissions":[]}`;
      const models = yield* readCatalog({
        "/api/model": MODELS_BODY,
        "/api/provider": PROVIDERS_BODY,
        "/api/agent": `{"location":{"directory":"/project"},"data":[${[
          agent("build", "primary"),
          agent("plan", "primary"),
          agent("general", "subagent"),
          agent("title", "primary", true),
          agent("reviewer", "all"),
        ].join(",")}]}`,
      });

      assert.deepStrictEqual(
        models.map((model) => model.agents),
        [
          ["build", "plan", "reviewer"],
          ["build", "plan", "reviewer"],
        ],
      );
    }),
  );

  it.effect(
    "retains agents across failed refreshes and reconnects, but accepts an empty list",
    () =>
      Effect.gen(function* () {
        const loader = makeOpenCode2CatalogLoader();
        let agents: Reply = {
          status: 404,
          body: '{"_tag":"NotFoundError","message":"unavailable"}',
        };
        const unavailable = agents;
        const bodies = {
          "/api/model": MODELS_BODY,
          "/api/provider": PROVIDERS_BODY,
          "/api/agent": Effect.sync(() => agents),
        };
        const load = (strict = false) =>
          readCatalog(bodies, [], loader, { directory: "/project", strict });
        assert.isUndefined((yield* load())[0]?.agents);
        agents = agentList(["build", "reviewer"]);
        assert.deepStrictEqual((yield* load())[0]?.agents, ["build", "reviewer"]);
        agents = unavailable;
        assert.deepStrictEqual((yield* load(true))[0]?.agents, ["build", "reviewer"]);
        assert.deepStrictEqual((yield* load())[0]?.agents, ["build", "reviewer"]);
        agents = agentList([]);
        assert.deepStrictEqual((yield* load(true))[0]?.agents, []);
        agents = unavailable;
        assert.deepStrictEqual((yield* load())[0]?.agents, []);
        agents = agentList(["replacement"]);
        assert.deepStrictEqual((yield* load())[0]?.agents, ["replacement"]);
      }),
  );

  it.effect("never borrows retained agents from another directory or provider instance", () =>
    Effect.gen(function* () {
      const first = makeOpenCode2CatalogLoader();
      const second = makeOpenCode2CatalogLoader();
      const bodies: Record<string, Reply> = {
        "/api/model": MODELS_BODY,
        "/api/provider": PROVIDERS_BODY,
        "/api/agent": agentList(["machine"]),
      };
      yield* readCatalog(bodies, [], first, {});
      bodies["/api/agent"] = agentList(["workspace"]);
      yield* readCatalog(bodies, [], first, { directory: "/workspace", strict: true });
      delete bodies["/api/agent"];
      assert.deepStrictEqual((yield* readCatalog(bodies, [], first, {}))[0]?.agents, ["machine"]);
      assert.deepStrictEqual(
        (yield* readCatalog(bodies, [], first, { directory: "/workspace" }))[0]?.agents,
        ["workspace"],
      );
      assert.isUndefined(
        (yield* readCatalog(bodies, [], first, { directory: "/other" }))[0]?.agents,
      );
      assert.isUndefined(
        (yield* readCatalog(bodies, [], second, { directory: "/workspace" }))[0]?.agents,
      );
    }),
  );

  // regression: #30251 a busy cold OpenCode 2 holds each model read past 5 seconds, then 503s
  it.effect("lists models once OpenCode 2 finishes activating its plugins", () =>
    Effect.gen(function* () {
      const activatedAt = (yield* Clock.currentTimeMillis) + 60_000;
      // Timings measured from OpenCode 2.2.7 on a CPU-throttled cold start.
      const listModels = Effect.gen(function* () {
        if ((yield* Clock.currentTimeMillis) >= activatedAt) {
          return yield* Effect.as(Effect.sleep("9 seconds"), MODELS_BODY);
        }
        yield* Effect.sleep("14 seconds");
        return { status: 503, body: PLUGINS_ACTIVATING_BODY };
      });
      const load = yield* makeOpenCode2ModelLoader(
        readCatalog({ "/api/model": listModels, "/api/provider": PROVIDERS_BODY }),
      );
      const fiber = yield* Effect.forkChild(load);
      yield* TestClock.adjust("2 minutes");

      assert.strictEqual((yield* Fiber.join(fiber)).length, 2);
    }),
  );
});
