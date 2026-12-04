import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PERMALINK_STYLES,
  dateFromName,
  dateOf,
  expandPermalink,
  slugify,
  templateOf,
  type UrlContext,
} from "../../src/import/jekyll/permalink.ts";

const DATE = dateOf("2026-01-15")!;
const POST: UrlContext = {
  collection: "posts",
  path: "launch",
  name: "launch",
  basename: "launch",
  slug: "launch",
  categories: ["release notes"],
  date: DATE,
};

test("a style name becomes its Jekyll template and any other value stays a template", () => {
  assert.equal(templateOf("pretty"), PERMALINK_STYLES.pretty);
  assert.equal(templateOf("date"), PERMALINK_STYLES.date);
  assert.equal(templateOf("none"), "/:categories/:title:output_ext");
  assert.equal(templateOf("/notes/:path/"), "/notes/:path/");
});

test("the date, pretty, ordinal, and none styles expand every placeholder", () => {
  assert.deepEqual(expandPermalink(templateOf("date"), POST), { url: "/release-notes/2026/01/15/launch.html" });
  assert.deepEqual(expandPermalink(templateOf("pretty"), POST), { url: "/release-notes/2026/01/15/launch/" });
  assert.deepEqual(expandPermalink(templateOf("ordinal"), POST), { url: "/release-notes/2026/015/launch.html" });
  assert.deepEqual(expandPermalink(templateOf("none"), POST), { url: "/release-notes/launch.html" });
  assert.deepEqual(
    expandPermalink("/:short_year/:i_month/:i_day/:hour/:minute/:second/:short_month/:long_month/", { ...POST, date: dateOf("2026-01-05T04:03:02Z")! }),
    { url: "/26/1/5/04/03/02/Jan/January/" },
  );
});

test("a collection and page template keep their own path and basename", () => {
  assert.deepEqual(
    expandPermalink("/:collection/:path/", { collection: "field-notes", path: "first-note", name: "first-note", basename: "first-note", slug: "first-note", categories: [] }),
    { url: "/field-notes/first-note/" },
  );
  assert.deepEqual(
    expandPermalink("/:path/:basename:output_ext", { path: "guide", name: "setup", basename: "setup", slug: "setup", categories: [] }),
    { url: "/guide/setup.html" },
  );
  assert.deepEqual(
    expandPermalink("/:path/", { path: "", name: "index", basename: "index", slug: "index", categories: [] }),
    { url: "/" },
  );
});

test("an unknown placeholder or a missing date is a problem, never a guessed URL", () => {
  assert.deepEqual(expandPermalink("/:unknown/", POST), { problem: "`:unknown` is not a Jekyll permalink placeholder" });
  assert.deepEqual(
    expandPermalink("/:year/:title/", { path: "", name: "about", basename: "about", slug: "about", categories: [] }),
    { problem: "`:year` needs a date, and the page has none" },
  );
});

test("a post name supplies its date and title, and a name without a date supplies neither", () => {
  const named = dateFromName("2026-01-15-launch");
  assert.equal(named?.date.year, 2026);
  assert.equal(named?.date.month, 1);
  assert.equal(named?.date.day, 15);
  assert.equal(named?.title, "launch");
  assert.equal(dateFromName("launch"), undefined);
  assert.equal(dateFromName("2026-99-99-launch"), undefined);
});

test("a date is read from front matter, a Date, or nothing", () => {
  assert.deepEqual(dateOf("2026-01-15 09:30:00 +0000"), {
    year: 2026,
    month: 1,
    day: 15,
    hour: 9,
    minute: 30,
    second: 0,
    yDay: 15,
  });
  assert.equal(dateOf(new Date("2026-01-15T09:30:00Z"))?.hour, 9);
  assert.equal(dateOf("not a date"), undefined);
  assert.equal(dateOf(42), undefined);
  assert.equal(dateOf(new Date("invalid")), undefined);
});

test("a slug keeps letters and numbers and joins every other run with one hyphen", () => {
  assert.equal(slugify("Release Notes!"), "release-notes");
  assert.equal(slugify("  --Hello, World--  "), "hello-world");
  assert.equal(slugify("مقدمه"), "مقدمه");
  assert.equal(slugify("!!!"), "");
});

test("repeated slashes collapse and a trailing slash stays", () => {
  assert.deepEqual(expandPermalink("//:collection//:path//", { collection: "notes", path: "a/b", name: "b", basename: "b", slug: "b", categories: [] }), {
    url: "/notes/a/b/",
  });
});
