import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { createChatGptAppTools } from "@/features/chatgpt-app";
import { packPlugin, publishedToolNames, readPluginSource, validatePlugin } from "./build-chatgpt-plugin.mjs";

const toolNames = createChatGptAppTools({ collaboration: async () => new Response(), openUrl: (id) => id, locale: "en" })
  .map((tool) => tool.name);

describe("the ChatGPT plugin package", () => {
  it("names the tools the server publishes", async () => {
    expect(await publishedToolNames()).toEqual(toolNames);
  });

  it("meets OpenAI's submission rules with the production values", async () => {
    const source = await readPluginSource();
    expect(validatePlugin(source, { toolNames })).toEqual([]);
    expect(validatePlugin(source, { toolNames, release: true })).toEqual([]);
    // The demo video URL is entered in Review details, so the ZIP does not manage it.
    expect(source.manifest.extensions["com.openai"].review).not.toHaveProperty("demo_recording_url");
  });

  it("refuses placeholders and example hosts only for release", async () => {
    const source = await readPluginSource();
    const draft = structuredClone(source);
    const openai = draft.manifest.extensions["com.openai"];
    draft.manifest.author.name = "__OWNER_VERIFIED_DEVELOPER_NAME__";
    openai.interface.supportURL = "__OWNER_SUPPORT_URL__";
    openai.review.demo_recording_url = "__OWNER_DEMO_RECORDING_URL__";
    draft.mcp.mcpServers["sigma-studio"].url = "https://sigma-studio-mcp.example.com/mcp";
    expect(validatePlugin(draft, { toolNames })).toEqual([]);
    expect(validatePlugin(draft, { toolNames, release: true })).toEqual([
      "author.name is still a placeholder",
      "supportURL is still a placeholder",
      "demo_recording_url is still a placeholder",
      "sigma-studio.url still points at an example host",
      "plugin.json still has placeholders",
    ]);
  });

  it("refuses a listing that breaks the limits", async () => {
    const source = await readPluginSource();
    const listing = source.manifest.extensions["com.openai"].interface;
    const broken = structuredClone(source);
    Object.assign(broken.manifest.extensions["com.openai"].interface, {
      displayName: "Sigma Studio MCP",
      shortDescription: "Printable math worksheets for every class",
      defaultPrompt: [...listing.defaultPrompt, "One more"],
      longDescription: "Free trial, then upgrade to Pro.",
    });
    broken.manifest.extensions["com.openai"].interface.composerIcon = "./assets/icon.png";
    broken.manifest.extensions["com.openai"].review.test_cases.negative.pop();
    broken.manifest.extensions["com.openai"].review.test_cases.positive[0].tools_triggered = "delete_material";
    broken.skills = {};
    expect(validatePlugin(broken, { toolNames })).toEqual(expect.arrayContaining([
      "displayName may not contain MCP, Plugin, OpenAI or ChatGPT",
      "composerIcon must be ./assets/logo.png (the only icon in the ZIP)",
      "shortDescription is 41 characters (at most 30)",
      "defaultPrompt: at most 3",
      "listing text may not mention prices or plans: \"Free trial, then upgrade to Pro.\"",
      "exactly 3 negative test cases",
      "positive[0] names a tool the server does not publish: delete_material",
      "no positive test case triggers get_profile",
      "at least one skill is required",
    ]));
  });

  it("packs only what OpenAI reads, the same bytes every time", async () => {
    const source = await readPluginSource();
    const first = await packPlugin(source);
    expect(Buffer.from(await packPlugin(source)).equals(Buffer.from(first))).toBe(true);
    const zip = await JSZip.loadAsync(first);
    expect(Object.keys(zip.files).sort()).toEqual(["assets/logo.png", "mcp.json", "plugin.json", "skills/sigma-materials/SKILL.md"]);
    expect(JSON.parse(await zip.file("plugin.json")!.async("string"))).toEqual(source.manifest);
  });
});
