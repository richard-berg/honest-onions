// The part of the robots exclusion protocol (RFC 9309) a polite fetcher of single pages needs.

/** What a site's robots.txt says to one crawler. */
export interface Robots {
  /** Whether a path (with its query) may be fetched. */
  readonly allows: (path: string) => boolean;
  /** The pause the site asks for between requests, if it asks. */
  readonly crawlDelaySeconds: number | undefined;
}

interface Rule {
  readonly allow: boolean;
  readonly path: string;
}

interface Group {
  readonly agents: string[];
  readonly rules: Rule[];
  delay: number | undefined;
}

/** A rule path as a pattern: "*" is any run of characters, and a final "$" ends the match. */
function patternOf(path: string): RegExp {
  const anchored = path.endsWith("$");
  const body = (anchored ? path.slice(0, -1) : path)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

function groupsOf(text: string): Group[] {
  const groups: Group[] = [];
  let current: Group | undefined;
  let naming = false;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const match = /^\s*([A-Za-z-]+)\s*:\s*([^#]*)/.exec(line);
    const key = match?.[1]?.toLowerCase();
    const value = match?.[2]?.trim() ?? "";
    if (key === "user-agent") {
      if (current === undefined || !naming) groups.push((current = { agents: [], rules: [], delay: undefined }));
      current.agents.push(value.toLowerCase());
      naming = true;
      continue;
    }
    if (key !== "allow" && key !== "disallow" && key !== "crawl-delay") continue;
    naming = false;
    if (current === undefined) continue;
    if (key === "crawl-delay") {
      const seconds = Number(value);
      if (value !== "" && Number.isFinite(seconds) && seconds >= 0) current.delay = seconds;
    } else if (value !== "") current.rules.push({ allow: key === "allow", path: value });
  }
  return groups;
}

/**
 * The rules for a crawler named `agent`: the groups naming it, else the "*" groups. The longest matching
 * path wins, and Allow wins a tie.
 */
export function parseRobots(text: string, agent: string): Robots {
  const groups = groupsOf(text);
  const named = groups.filter((group) => group.agents.includes(agent.toLowerCase()));
  const own = named.length > 0 ? named : groups.filter((group) => group.agents.includes("*"));
  const rules = own.flatMap((group) => group.rules).map((rule) => ({ ...rule, pattern: patternOf(rule.path) }));
  return {
    allows: (path) => {
      let best: Rule | undefined;
      for (const rule of rules) {
        if (!rule.pattern.test(path)) continue;
        const longer = best === undefined || rule.path.length > best.path.length;
        if (longer || (rule.path.length === best?.path.length && rule.allow)) best = rule;
      }
      return best?.allow ?? true;
    },
    crawlDelaySeconds: own.map((group) => group.delay).find((delay) => delay !== undefined),
  };
}
