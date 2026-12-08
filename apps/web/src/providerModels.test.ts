import {
  ProviderDriverKind,
  type ModelCapabilities,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { getProviderModelCapabilities } from "./providerModels";

const PROVIDER = ProviderDriverKind.make("claudeAgent");

function capabilities(id: string): ModelCapabilities {
  return {
    optionDescriptors: [{ id, label: id, type: "boolean" }],
  };
}

function model(input: {
  slug: string;
  capabilities: ModelCapabilities;
  aliases?: ReadonlyArray<string>;
  isCustom?: boolean;
}): ServerProviderModel {
  return {
    slug: input.slug,
    name: input.slug,
    ...(input.aliases ? { aliases: [...input.aliases] } : {}),
    isCustom: input.isCustom ?? false,
    capabilities: input.capabilities,
  };
}

describe("getProviderModelCapabilities", () => {
  it("resolves model-declared aliases", () => {
    const aliasCapabilities = capabilities("aliased-option");
    const models = [
      model({
        slug: "synthetic-model",
        aliases: ["Legacy-Synthetic-Model"],
        capabilities: aliasCapabilities,
      }),
    ];

    expect(getProviderModelCapabilities(models, "legacy-synthetic-model", PROVIDER)).toEqual(
      aliasCapabilities,
    );
  });
  it("clears a filtered Plan selection without choosing the first remaining agent", () => {
    const models = [
      model({
        slug: "synthetic-model",
        capabilities: {
          optionDescriptors: [
            {
              id: "agent",
              label: "Agent",
              type: "select",
              currentValue: "plan",
              options: [
                { id: "plan", label: "Plan", isDefault: true },
                { id: "reviewer", label: "Reviewer" },
              ],
            },
          ],
        },
      }),
    ];
    expect(
      getProviderModelCapabilities(models, "synthetic-model", PROVIDER).optionDescriptors,
    ).toEqual([
      {
        id: "agent",
        label: "Agent",
        type: "select",
        options: [{ id: "reviewer", label: "Reviewer" }],
      },
    ]);
  });
});
