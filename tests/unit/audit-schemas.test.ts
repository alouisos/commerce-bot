import { describe, expect, it } from "vitest";
import { FIX_SCHEMA } from "@/lib/audit/fix";
import { REVIEW_JSON_SCHEMA } from "@/lib/audit/review";
import { SUGGEST_SCHEMA } from "@/lib/audit/suggest";

/** Every node of a JSON schema, with its path. */
function nodes(schema: unknown, path = "$"): { path: string; node: Record<string, unknown> }[] {
  if (Array.isArray(schema)) return schema.flatMap((s, i) => nodes(s, `${path}[${i}]`));
  if (typeof schema !== "object" || schema === null) return [];
  const node = schema as Record<string, unknown>;
  return [{ path, node }, ...Object.entries(node).flatMap(([k, v]) => nodes(v, `${path}.${k}`))];
}

describe("audit model schemas", () => {
  // Structured outputs reject `enum` beside a type array such as ["string", "null"]: a nullable enum
  // has to be an anyOf with { type: "null" }.
  it.each([
    ["review", REVIEW_JSON_SCHEMA],
    ["suggest", SUGGEST_SCHEMA],
    ["fix", FIX_SCHEMA],
  ])("the %s schema has no enum beside an array type", (_name, schema) => {
    const bad = nodes(schema)
      .filter(({ node }) => "enum" in node && Array.isArray(node.type))
      .map(({ path }) => path);
    expect(bad).toEqual([]);
  });

  it("the review schema still allows a null likely cause, and requires it", () => {
    const cause = REVIEW_JSON_SCHEMA.properties.likely_cause as unknown as { anyOf: { type: string; enum?: string[] }[] };
    expect(cause.anyOf).toContainEqual({ type: "null" });
    expect(cause.anyOf.find((b) => b.type === "string")?.enum).toContain("unclear");
    expect(REVIEW_JSON_SCHEMA.required).toContain("likely_cause");
  });
});
