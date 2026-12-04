/**
 * Jekyll's permalink rules as exact URLs. A page, a post, and a collection item each provide the same context, and a
 * template's `:placeholders` decide the URL. A style name (`date`, `pretty`, `ordinal`, `none`) is a shorthand for a
 * template. An unknown placeholder, or a date placeholder on a page with no date, is a problem: the caller reports it
 * instead of guessing a URL.
 */

/** The parts of a date a permalink may use. */
export interface UrlDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly yDay: number;
}

/** The page facts a template reads. */
export interface UrlContext {
  /** The collection name, such as `posts`; absent for a page. */
  readonly collection?: string;
  /** The folder of a page, or the path inside a collection, without an extension. */
  readonly path: string;
  /** The file name without its extension; a post's name has its date prefix removed. */
  readonly name: string;
  /** The file name without its extension or date prefix. */
  readonly basename: string;
  /** The front matter slug, else the slugified title, else the name. */
  readonly slug: string;
  readonly categories: readonly string[];
  readonly date?: UrlDate;
}

/** The built-in styles, in Jekyll's spelling. */
export const PERMALINK_STYLES: Readonly<Record<string, string>> = {
  date: "/:categories/:year/:month/:day/:title:output_ext",
  pretty: "/:categories/:year/:month/:day/:title/",
  ordinal: "/:categories/:year/:y_day/:title:output_ext",
  none: "/:categories/:title:output_ext",
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** A style name as its template; any other value is already a template. */
export function templateOf(value: string): string {
  return PERMALINK_STYLES[value] ?? value;
}

/** Lowercase words joined by hyphens, as Jekyll's default slug mode does. */
export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

/** The date part of a post file name, `YYYY-MM-DD-title`, or `undefined` when it has none. */
export function dateFromName(name: string): { readonly date: UrlDate; readonly title: string } | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})-(.+)$/u.exec(name);
  if (match === null) return undefined;
  const date = dateOf(`${match[1]}-${match[2]}-${match[3]}`);
  return date === undefined ? undefined : { date, title: match[4]! };
}

/** A date from front matter or a file name, read as written; the day of year is derived in UTC. */
export function dateOf(value: unknown): UrlDate | undefined {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const year = value.getUTCFullYear();
    const month = value.getUTCMonth() + 1;
    const day = value.getUTCDate();
    return withDayOfYear(year, month, day, value.getUTCHours(), value.getUTCMinutes(), value.getUTCSeconds());
  }
  if (typeof value !== "string") return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/u.exec(value.trim());
  if (match === null) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || new Date(Date.UTC(year, month - 1, day)).getUTCDate() !== day) return undefined;
  return withDayOfYear(
    year,
    month,
    day,
    Number(match[4] ?? 0),
    Number(match[5] ?? 0),
    Number(match[6] ?? 0),
  );
}

function withDayOfYear(year: number, month: number, day: number, hour: number, minute: number, second: number): UrlDate {
  const start = Date.UTC(year, 0, 1);
  const current = Date.UTC(year, month - 1, day);
  const yDay = Math.floor((current - start) / 86_400_000) + 1;
  return { year, month, day, hour, minute, second, yDay };
}

/** A zero-padded number. */
function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** The value of one placeholder, or `undefined` when the context cannot supply it. */
function valueOf(key: string, context: UrlContext): string | undefined {
  const date = context.date;
  switch (key) {
    case "collection":
      return context.collection ?? "";
    case "path":
      return context.path;
    case "name":
      return context.name;
    case "basename":
      return context.basename;
    case "title":
    case "slug":
      return context.slug;
    case "categories":
      return context.categories.map(slugify).filter((category) => category !== "").join("/");
    case "output_ext":
      return ".html";
    case "year":
      return date === undefined ? undefined : String(date.year);
    case "short_year":
      return date === undefined ? undefined : pad(date.year % 100);
    case "month":
      return date === undefined ? undefined : pad(date.month);
    case "i_month":
      return date === undefined ? undefined : String(date.month);
    case "short_month":
      return date === undefined ? undefined : MONTHS[date.month - 1]?.slice(0, 3);
    case "long_month":
      return date === undefined ? undefined : MONTHS[date.month - 1];
    case "day":
      return date === undefined ? undefined : pad(date.day);
    case "i_day":
      return date === undefined ? undefined : String(date.day);
    case "y_day":
      return date === undefined ? undefined : pad(date.yDay, 3);
    case "hour":
      return date === undefined ? undefined : pad(date.hour);
    case "minute":
      return date === undefined ? undefined : pad(date.minute);
    case "second":
      return date === undefined ? undefined : pad(date.second);
    default:
      return undefined;
  }
}

/** A path with one leading slash and no repeated slashes, keeping a trailing slash. */
function normalized(path: string): string {
  const trailing = path.endsWith("/");
  const body = path.replace(/^\/+/u, "").replace(/\/{2,}/gu, "/");
  if (body === "") return "/";
  return `/${trailing ? `${body.replace(/\/+$/u, "")}/` : body}`;
}

/** The URL a template names, or the first placeholder that stops it. */
export function expandPermalink(template: string, context: UrlContext): { readonly url: string } | { readonly problem: string } {
  let problem: string | undefined;
  const url = template.replace(/:([a-z_]+)/gu, (placeholder, key: string) => {
    if (!PLACEHOLDER_KEYS.has(key)) {
      problem ??= `\`${placeholder}\` is not a Jekyll permalink placeholder`;
      return placeholder;
    }
    const value = valueOf(key, context);
    if (value === undefined) {
      problem ??= `\`${placeholder}\` needs a date, and the page has none`;
      return placeholder;
    }
    return value;
  });
  return problem === undefined ? { url: normalized(url) } : { problem };
}

/** Every placeholder the import understands, so an unknown one is refused rather than dropped. */
const PLACEHOLDER_KEYS: ReadonlySet<string> = new Set([
  "collection",
  "path",
  "name",
  "basename",
  "title",
  "slug",
  "categories",
  "output_ext",
  "year",
  "short_year",
  "month",
  "i_month",
  "short_month",
  "long_month",
  "day",
  "i_day",
  "y_day",
  "hour",
  "minute",
  "second",
]);
