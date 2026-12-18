import { describe, it, expect } from "vitest";
import * as li from "../src/linkedin/adapter.js";
import {
  parsePageRef,
  lookupOrganization,
  toLittleTextWithMentions,
  commentMessage,
  placeMentions,
} from "../src/linkedin/mentions.js";

const ORG = "urn:li:organization:12345";
const CISCO = "urn:li:organization:1063";
const orgAc = (http) => ({
  app: { extra: { apiVersion: "202610" } },
  tokens: { accessToken: "AT" },
  http,
  account: {
    externalId: ORG,
    displayName: "Acme Co",
    capabilities: ["publish", "comments", "reply"],
    meta: { kind: "organization", urn: ORG, memberUrn: "urn:li:person:abc123", grantedScopes: [] },
    syncState: {},
  },
});

function fakeHttp(handler) {
  const calls = [];
  return {
    calls,
    async request(req) {
      calls.push(req);
      return {
        status: 201,
        data: handler(req),
        headers: new Headers({ "x-restli-id": "urn:li:share:9" }),
      };
    },
  };
}

const SAMPLES = [
  "",
  "Launch (beta) #AI_news & 50% *off* @team",
  "https://x.com/a#frag #one two#three a&#x a/#y",
  "Back\\slash | pipe {braces} [brackets] <angle> ~tilde_ _under",
  "Emoji 🚀 and @[not a mention](urn:li:organization:1)",
  "line one\n#tag\n  #indented",
];

describe("LinkedIn Page mentions: little text", () => {
  it("turns a stored mention into @[Exact Name](urn) and keeps the display @ only once", () => {
    const text = "Thanks @Cisco DevNet for #AI (launch)";
    const mentions = [
      { text: "@Cisco DevNet", start: 7, length: 13, urn: CISCO, name: "Cisco DevNet" },
    ];
    expect(toLittleTextWithMentions(text, mentions, li.toLittleText)).toBe(
      "Thanks @[Cisco DevNet](urn:li:organization:1063) for {hashtag|\\#|AI} \\(launch\\)",
    );
    // Display text without the "@" also becomes the mention element.
    const t2 = "Thanks Cisco DevNet!";
    expect(
      toLittleTextWithMentions(
        t2,
        [{ text: "Cisco DevNet", start: 7, length: 12, urn: CISCO, name: "Cisco DevNet" }],
        li.toLittleText,
      ),
    ).toBe("Thanks @[Cisco DevNet](urn:li:organization:1063)!");
  });

  it("escapes reserved characters inside the Page name", () => {
    const out = toLittleTextWithMentions(
      "Hi @Ben & Jerry's (UK)",
      [
        {
          text: "@Ben & Jerry's (UK)",
          start: 3,
          length: 19,
          urn: "urn:li:organization:7",
          name: "Ben & Jerry's (UK)",
        },
      ],
      li.toLittleText,
    );
    expect(out).toBe("Hi @[Ben & Jerry's \\(UK\\)](urn:li:organization:7)");
  });

  it("handles several mentions and hashtags right after a mention", () => {
    const text = "@Cisco#ai and @Acme Co end";
    const out = toLittleTextWithMentions(
      text,
      [
        { text: "@Cisco", start: 0, length: 6, urn: CISCO, name: "Cisco" },
        { text: "@Acme Co", start: 14, length: 8, urn: "urn:li:organization:111", name: "Acme Co" },
      ],
      li.toLittleText,
    );
    expect(out).toBe(
      "@[Cisco](urn:li:organization:1063)\\#ai and @[Acme Co](urn:li:organization:111) end",
    );
    const t2 = "@Cisco #ai @Acme";
    expect(
      toLittleTextWithMentions(
        t2,
        [{ text: "@Cisco", start: 0, length: 6, urn: CISCO, name: "Cisco" }],
        li.toLittleText,
      ),
    ).toBe("@[Cisco](urn:li:organization:1063) {hashtag|\\#|ai} \\@Acme");
  });

  it("is byte-identical to toLittleText when there are no mentions", () => {
    for (const s of SAMPLES) {
      expect(toLittleTextWithMentions(s, undefined, li.toLittleText)).toBe(li.toLittleText(s));
      expect(toLittleTextWithMentions(s, [], li.toLittleText)).toBe(li.toLittleText(s));
      expect(toLittleTextWithMentions(s, "[]", li.toLittleText)).toBe(li.toLittleText(s));
    }
  });

  it("ignores mentions that moved, overlap, or are not Page URNs (they stay escaped text)", () => {
    const text = "Hi @Cisco and @Bob";
    const moved = [{ text: "@Cisco", start: 0, length: 6, urn: CISCO, name: "Cisco" }];
    expect(toLittleTextWithMentions(text, moved, li.toLittleText)).toBe(li.toLittleText(text));
    const person = [{ text: "@Bob", start: 14, length: 4, urn: "urn:li:person:abc", name: "Bob" }];
    expect(toLittleTextWithMentions(text, person, li.toLittleText)).toBe(li.toLittleText(text));
    expect(
      placeMentions(text, [
        { text: "@Cisco", start: 3, length: 6, urn: CISCO, name: "Cisco" },
        { text: "Cisco", start: 4, length: 5, urn: CISCO, name: "Cisco" },
      ]),
    ).toHaveLength(1);
  });

  it("publishes mentions in the post commentary", async () => {
    const http = fakeHttp(() => ({}));
    await li.publish(orgAc(http), {
      text: "Hello @Cisco (team) #AI",
      mentions: [{ text: "@Cisco", start: 6, length: 6, urn: CISCO, name: "Cisco" }],
    });
    const body = http.calls.find((c) => c.url.includes("/posts"))?.json;
    expect(body.commentary).toBe(
      "Hello @[Cisco](urn:li:organization:1063) \\(team\\) {hashtag|\\#|AI}",
    );
    const http2 = fakeHttp(() => ({}));
    await li.publish(orgAc(http2), { text: "Hello @Cisco (team) #AI" });
    expect(http2.calls.find((c) => c.url.includes("/posts"))?.json.commentary).toBe(
      li.toLittleText("Hello @Cisco (team) #AI"),
    );
  });
});

describe("LinkedIn Page mentions: comments and replies", () => {
  it("puts mentions in message.attributes with UTF-16 offsets", () => {
    const text = "🚀 Thanks @Cisco for the note";
    const msg = commentMessage(text, [
      { text: "@Cisco", start: 10, length: 6, urn: CISCO, name: "Cisco" },
    ]);
    expect(msg).toEqual({
      text,
      attributes: [{ start: 10, length: 6, value: { organization: { organization: CISCO } } }],
    });
    expect(text.slice(10, 16)).toBe("@Cisco");
    expect([...text.slice(0, 10)]).toHaveLength(9);
  });

  it("is the plain { text } message without mentions", () => {
    expect(commentMessage("Thank you!", undefined)).toEqual({ text: "Thank you!" });
    expect(commentMessage("Thank you!", [])).toEqual({ text: "Thank you!" });
  });

  it("sends attributes when the adapter replies with mentions", async () => {
    const http = {
      calls: [],
      async request(req) {
        this.calls.push(req);
        return { status: 201, data: { id: "99", object: req.json.object }, headers: new Headers() };
      },
    };
    const item = { type: "post", externalId: "urn:li:share:1", postExternalId: "urn:li:share:1" };
    await li.reply(orgAc(http), item, "Thanks @Cisco!", {
      mentions: [{ text: "@Cisco", start: 7, length: 6, urn: CISCO, name: "Cisco" }],
    });
    expect(http.calls[0].json.message).toEqual({
      text: "Thanks @Cisco!",
      attributes: [{ start: 7, length: 6, value: { organization: { organization: CISCO } } }],
    });
    await li.reply(orgAc(http), item, "Thanks!");
    expect(http.calls[1].json.message).toEqual({ text: "Thanks!" });
  });
});

describe("LinkedIn Page lookup parsing", () => {
  it("accepts Page URLs, vanity names, ids and organization URNs", () => {
    expect(parsePageRef("https://www.linkedin.com/company/cisco/")).toEqual({ vanity: "cisco" });
    expect(parsePageRef("linkedin.com/company/cisco?trk=x")).toEqual({ vanity: "cisco" });
    expect(parsePageRef("https://uk.linkedin.com/showcase/cisco-devnet/")).toEqual({
      vanity: "cisco-devnet",
    });
    expect(parsePageRef("https://www.linkedin.com/school/stanford-university/about/")).toEqual({
      vanity: "stanford-university",
    });
    expect(parsePageRef("https://www.linkedin.com/company/1234")).toEqual({ id: "1234" });
    expect(parsePageRef("@cisco")).toEqual({ vanity: "cisco" });
    expect(parsePageRef("cisco")).toEqual({ vanity: "cisco" });
    expect(parsePageRef("1063")).toEqual({ id: "1063" });
    expect(parsePageRef("urn:li:organization:1063")).toEqual({ id: "1063" });
    expect(parsePageRef("https://www.linkedin.com/company/caf%C3%A9")).toEqual({ vanity: "café" });
  });

  it("refuses people, other sites and name searches with a clear message", () => {
    expect(() => parsePageRef("https://www.linkedin.com/in/someone")).toThrow(/person/i);
    expect(() => parsePageRef("urn:li:person:abc")).toThrow(/person/i);
    expect(() => parsePageRef("https://example.com/company/cisco")).toThrow(/isn't a LinkedIn URL/);
    expect(() => parsePageRef("Cisco Systems")).toThrow(/search Pages by name/);
    expect(() => parsePageRef("https://www.linkedin.com/feed/")).toThrow(
      /isn't a LinkedIn Page URL/,
    );
    expect(() => parsePageRef("")).toThrow(/Paste a LinkedIn Page URL/);
  });

  it("looks up by vanity name and by id (mocked)", async () => {
    const http = fakeHttp((req) =>
      req.url.includes("organizationsLookup")
        ? { results: { 1063: { id: 1063, localizedName: "Cisco", vanityName: "cisco" } } }
        : { elements: [{ id: 1063, localizedName: "Cisco", vanityName: "cisco" }] },
    );
    const byVanity = await lookupOrganization(orgAc(http), { vanity: "cisco" });
    expect(byVanity).toMatchObject({
      type: "organization",
      urn: "urn:li:organization:1063",
      name: "Cisco",
      vanity: "cisco",
      url: "https://www.linkedin.com/company/cisco/",
    });
    expect(http.calls[0].url).toContain("/rest/organizations?");
    expect(http.calls[0].url).toContain("q=vanityName");
    expect(http.calls[0].url).toContain("vanityName=cisco");
    expect(http.calls[0].headers["linkedin-version"]).toBe("202610");
    const byId = await lookupOrganization(orgAc(http), { id: "1063" });
    expect(byId).toMatchObject({ urn: "urn:li:organization:1063", name: "Cisco" });
    expect(http.calls[1].url).toContain("/rest/organizationsLookup?ids=List(1063)");
  });

  it("reports a Page that does not exist", async () => {
    const http = fakeHttp(() => ({ elements: [] }));
    await expect(lookupOrganization(orgAc(http), { vanity: "nope" })).rejects.toThrow(
      /No LinkedIn Page found/,
    );
  });
});
