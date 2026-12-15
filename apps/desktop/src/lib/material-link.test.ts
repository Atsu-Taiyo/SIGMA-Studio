import { describe, expect, it } from "vitest";
import {
  checkMaterialUrl,
  createMaterialOpenLink,
  materialFileName,
  materialLinkOrigins,
  parseMaterialOpenLink,
  TRUSTED_MATERIAL_ORIGINS,
} from "./material-link";

const MATERIAL = "https://sigma.chocoschools.com/math/todai-2022-rikei-5/todai-2022-rikei-5.sigma";

describe("material open link", () => {
  it("round-trips the material URL through the documented link form", () => {
    const link = createMaterialOpenLink(MATERIAL);
    expect(link).toBe("sigma-studio://open?url=https%3A%2F%2Fsigma.chocoschools.com%2Fmath%2Ftodai-2022-rikei-5%2Ftodai-2022-rikei-5.sigma");
    expect(parseMaterialOpenLink(link)).toEqual({ ok: true, url: MATERIAL });
  });

  it("accepts the forms browsers and OSes hand over: a trailing slash, an unencoded URL, unknown parameters", () => {
    expect(parseMaterialOpenLink(`sigma-studio://open/?url=${encodeURIComponent(MATERIAL)}`)).toEqual({ ok: true, url: MATERIAL });
    expect(parseMaterialOpenLink(`sigma-studio://open?url=${MATERIAL}`)).toEqual({ ok: true, url: MATERIAL });
    expect(parseMaterialOpenLink(`SIGMA-STUDIO://open?url=${encodeURIComponent(MATERIAL)}&from=site`)).toEqual({ ok: true, url: MATERIAL });
  });

  it("leaves other links to their own handlers", () => {
    for (const value of [
      "sigma-studio://share/document/12345678-1234-4234-8234-123456789012",
      MATERIAL,
      "sigma-studio://opener?url=x",
      "sigma-studio://open.example.com?url=x",
      `https://open?url=${encodeURIComponent(MATERIAL)}`,
      "not a url",
    ]) expect(parseMaterialOpenLink(value), value).toBeNull();
  });

  it("refuses an open link whose contents are wrong, instead of treating it as some other link", () => {
    // The kind of link is `sigma-studio://open`; what it carries is checked separately, so each of these gets a reason.
    for (const value of [
      `sigma-studio://open?url=${encodeURIComponent(MATERIAL)}&url=${encodeURIComponent(MATERIAL)}`,
      "sigma-studio://open?url=",
      "sigma-studio://open?url",
      "sigma-studio://open",
      "sigma-studio://open/",
      "sigma-studio://open?from=site",
      `sigma-studio://open/extra?url=${encodeURIComponent(MATERIAL)}`,
      `sigma-studio://user:pass@open?url=${encodeURIComponent(MATERIAL)}`,
      `sigma-studio://open:8080?url=${encodeURIComponent(MATERIAL)}`,
      "sigma-studio://open:port?url=x",
      `sigma-studio://open?url=${encodeURIComponent(MATERIAL)}#fragment`,
      `sigma-studio://open?url=${"a".repeat(5000)}`,
    ]) expect(parseMaterialOpenLink(value), value).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("material URL check", () => {
  it("passes only https .sigma files from the trusted origin, dropping the fragment", () => {
    const result = checkMaterialUrl(`${MATERIAL}?v=2#page`, TRUSTED_MATERIAL_ORIGINS);
    expect(result.ok && result.url.href).toBe(`${MATERIAL}?v=2`);
    expect(checkMaterialUrl("https://SIGMA.chocoschools.com:443/a/b.SIGMA", TRUSTED_MATERIAL_ORIGINS).ok).toBe(true);
  });

  it("refuses other schemes, including local files and plain http on the trusted host", () => {
    for (const value of [
      "file:///Users/me/secret.sigma", "http://sigma.chocoschools.com/a.sigma", "javascript:alert(1)//.sigma",
      "data:application/json,{}.sigma", "ftp://sigma.chocoschools.com/a.sigma", "http://127.0.0.1:8080/a.sigma",
    ]) expect(checkMaterialUrl(value, TRUSTED_MATERIAL_ORIGINS), value).toEqual({ ok: false, reason: "scheme" });
  });

  it("refuses other origins: the main site, sibling and look-alike hosts, other ports", () => {
    for (const value of [
      "https://chocoschools.com/math/a/a.sigma", "https://www.chocoschools.com/a.sigma", "https://evil.sigma.chocoschools.com/a.sigma",
      "https://sigma.chocoschools.com.evil.example/a.sigma", "https://sigma.chocoschools.com./a.sigma",
      "https://sigma.chocoschools.com:8443/a.sigma", "https://example.com/a.sigma",
    ]) expect(checkMaterialUrl(value, TRUSTED_MATERIAL_ORIGINS), value).toMatchObject({ ok: false, reason: "origin" });
  });

  it("refuses non-material paths, credentials and unreadable URLs", () => {
    expect(checkMaterialUrl("https://sigma.chocoschools.com/math/a/", TRUSTED_MATERIAL_ORIGINS)).toMatchObject({ ok: false, reason: "path" });
    expect(checkMaterialUrl("https://sigma.chocoschools.com/a.sigma.html", TRUSTED_MATERIAL_ORIGINS)).toMatchObject({ ok: false, reason: "path" });
    expect(checkMaterialUrl("https://sigma.chocoschools.com/a.json", TRUSTED_MATERIAL_ORIGINS)).toMatchObject({ ok: false, reason: "path" });
    expect(checkMaterialUrl("https://user:pw@sigma.chocoschools.com/a.sigma", TRUSTED_MATERIAL_ORIGINS)).toEqual({ ok: false, reason: "invalid" });
    expect(checkMaterialUrl("https://", TRUSTED_MATERIAL_ORIGINS)).toEqual({ ok: false, reason: "invalid" });
    expect(checkMaterialUrl(`${MATERIAL}?${"a".repeat(3000)}`, TRUSTED_MATERIAL_ORIGINS)).toEqual({ ok: false, reason: "invalid" });
  });

  it("accepts loopback http only when that exact origin was added for a test", () => {
    const origins = [...TRUSTED_MATERIAL_ORIGINS, "http://127.0.0.1:4810"];
    expect(checkMaterialUrl("http://127.0.0.1:4810/a.sigma", origins).ok).toBe(true);
    expect(checkMaterialUrl("http://127.0.0.1:4811/a.sigma", origins)).toEqual({ ok: false, reason: "scheme" });
    expect(checkMaterialUrl("http://192.168.0.2:4810/a.sigma", origins)).toEqual({ ok: false, reason: "scheme" });
  });
});

describe("material link origins", () => {
  it("never lets the installed app add origins", () => {
    expect(materialLinkOrigins({ packaged: true, extra: "http://127.0.0.1:4810,https://example.com" })).toEqual(["https://sigma.chocoschools.com"]);
  });

  it("lets development builds and tests add exact https or loopback origins", () => {
    expect(materialLinkOrigins({ packaged: false, extra: " http://127.0.0.1:4810 , https://preview.example/ ,http://10.0.0.2:80,https://example.com/path,file:///tmp,nonsense" }))
      .toEqual(["https://sigma.chocoschools.com", "http://127.0.0.1:4810", "https://preview.example"]);
    expect(materialLinkOrigins({ packaged: false })).toEqual(["https://sigma.chocoschools.com"]);
  });
});

describe("material file name", () => {
  it("uses the decoded last segment, or a neutral name", () => {
    expect(materialFileName(new URL(MATERIAL))).toBe("todai-2022-rikei-5.sigma");
    expect(materialFileName(new URL("https://sigma.chocoschools.com/%E6%95%B0%E5%AD%A6.sigma"))).toBe("数学.sigma");
    expect(materialFileName(new URL("https://sigma.chocoschools.com/a%2F..%2Fb.sigma"))).toBe("a..b.sigma");
    expect(materialFileName(new URL("https://sigma.chocoschools.com/.sigma"))).toBe("material.sigma");
    expect(materialFileName(new URL("https://sigma.chocoschools.com/%E0%A4%A.sigma"))).toBe("%E0%A4%A.sigma");
  });
});
