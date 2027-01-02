import { canonicalJson, type Version } from "@honestonions/recipe-schema";
import { useEffect, useRef, useState } from "react";
import { privateRequest, type Schemas } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import type { ApiResult } from "../api/useLoad.ts";

interface Report {
  readonly comparison?: Schemas["CheckedDraft"]["comparison"];
  readonly summary: string;
  readonly details?: readonly string[] | undefined;
  readonly failed?: boolean;
}

const failed: Report = { summary: "Couldn’t check the combined recipe. Try again.", failed: true };

function reportFor({ data, response, error }: ApiResult<Schemas["CheckedDraft"]>): Report {
  if (response.status === 422) {
    return {
      summary: "The combined recipe or its Lock has an invalid format.",
      details: error?.errors?.map(({ pointer, code }) => `${pointer} — ${code}`),
      failed: true,
    };
  }
  if (response.status !== 200 || !Array.isArray(data?.issues) || !Array.isArray(data.findings)) return failed;
  const { issues, findings } = data;
  if (issues.length === 0 && findings.length === 0)
    return {
      comparison: data.comparison,
      summary: "No issues or lint findings for this combined recipe and its Lock.",
    };
  const problems = issues.length > 0 || findings.some((finding) => finding.severity === "error");
  return {
    comparison: problems ? undefined : data.comparison,
    summary: problems ? "The check found problems with this combination." : "Review these lint warnings.",
    details: [
      ...issues,
      ...findings.map(({ severity, rule, at, message }) => `${severity} · ${rule} at ${at} — ${message}`),
    ],
  };
}

function DraftComparison({ comparison }: { comparison: NonNullable<Schemas["CheckedDraft"]["comparison"]> }) {
  const [accepted, setAccepted] = useState(false);
  if (comparison.compatibility.compatibility === "compatible")
    return <p>The combined recipe is compatible with the receiving recipe.</p>;
  return (
    <section aria-label="Breaking changes in this draft">
      <p>This draft changes the receiving recipe’s interface.</p>
      <ul>
        {comparison.compatibility.reasons.map(({ reason, at }, i) => (
          <li key={i}>
            {at} — {reason}
          </li>
        ))}
      </ul>
      {comparison.uses.length > 0 && (
        <>
          <p>Affected parent uses</p>
          <ul>
            {comparison.uses.map((use) => (
              <li key={use.parentId + use.path}>
                {use.path} ({use.product})
              </li>
            ))}
          </ul>
        </>
      )}
      <label>
        <input
          type="checkbox"
          checked={accepted}
          onChange={(e) => {
            setAccepted(e.target.checked);
          }}
        />
        I acknowledge these breaking changes for this draft
      </label>
      {!accepted && <p>Review is incomplete until you acknowledge these changes.</p>}
    </section>
  );
}

/** The preview remounts this check for each new choice or pair of saved heads. */
export function ForkCheck({
  origin,
  draft,
  onStale,
}: {
  origin: Schemas["ForkLineage"];
  draft: Version;
  onStale: () => void;
}) {
  const api = useApi();
  const [report, setReport] = useState<Report | "checking">();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function check() {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setReport("checking");
    try {
      const result = await api.POST("/api/v1/recipes/{ref}/check", {
        ...privateRequest,
        params: { path: { ref: origin.fork.name } },
        body: draft,
        signal: request.signal,
      });
      request.signal.throwIfAborted();
      const report = reportFor(result);
      if (report.failed) {
        setReport(report);
        return;
      }
      // Draft validation checks the submitted content. Either saved head may have moved during review.
      const { data, response } = await api.GET("/api/v1/forks/lineage", {
        ...privateRequest,
        params: { query: { fork: origin.fork.name } },
        signal: request.signal,
      });
      request.signal.throwIfAborted();
      if (response.status !== 200 || !data) setReport(failed);
      else if (canonicalJson(data) !== canonicalJson(origin)) onStale();
      else setReport(report);
    } catch {
      if (!request.signal.aborted) setReport(failed);
    } finally {
      pending.current = null;
    }
  }

  return (
    <section aria-label="Combined recipe check">
      <button type="button" disabled={report === "checking"} onClick={() => void check()}>
        Check combined recipe
      </button>
      {report === undefined ? (
        <p>The combined recipe and its Lock still need validation.</p>
      ) : report === "checking" ? (
        <p role="status">Checking the combined recipe and its Lock…</p>
      ) : (
        <div role={report.failed ? "alert" : "status"}>
          <p>{report.summary}</p>
          {report.comparison ? (
            <DraftComparison comparison={report.comparison} />
          ) : (
            !report.failed && <p>Compatibility with the receiving recipe is unresolved. Review is incomplete.</p>
          )}
          {report.details && report.details.length > 0 && (
            <ul>
              {report.details.map((detail, index) => (
                <li key={index}>{detail}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
