#!/usr/bin/env python3
"""Render the my-review report from structured data.

Usage: python3 render_report.py meta.json final.json out.md

meta.json (written by the orchestrator, about 15 lines):
  title, depth (Basic|Standard|Deep), depth_reason?, intent_confidence, mode? (Full|Static-only),
  risk (Low|Medium|High), risk_reason, high_risk_unverified? (bool),
  triage: {file_map: [[path, label], ...], inferred?: bool,
           safety: {must_not_change, impact_if_wrong, gated}},
  proof: {present, missing}
final.json: from `findings.py apply`.
The recommendation is computed here: Blocker -> Request changes; Improvement (or an unverified
high-risk area) -> Comment; otherwise Approve.
"""
import json
import re
import sys

SEV = ["Blocker", "Improvement", "Consider"]
LOG_ID = re.compile(r"\b[ABC]-V\d+\b")


def main(meta_p, final_p, out_p):
    m, fin = json.load(open(meta_p)), json.load(open(final_p))
    fs = sorted(fin["findings"], key=lambda f: SEV.index(f["severity"]))
    levels = {f["severity"] for f in fs}
    if "Blocker" in levels:
        rec = "Request changes"
    elif "Improvement" in levels or m.get("high_risk_unverified"):
        rec = "Comment"
    else:
        rec = "Approve"

    depth = [m["depth"]] + ([] if fin.get("validated") else ["unvalidated"])
    if m.get("depth_reason"):
        depth.append(m["depth_reason"])
    L = [f"# my-review: {m['title']}",
         f"Depth: {', '.join(depth)} · Intent confidence: {m['intent_confidence']} · Mode: {m.get('mode', 'Full')}",
         "", "## Verdict",
         f"Overall risk: {m['risk']}: {m['risk_reason']}",
         f"Recommendation: {rec}", "", "## Triage"]
    t = m.get("triage", {})
    if t.get("file_map"):
        note = " (inferred, no REVIEW_CONTEXT.md)" if t.get("inferred") else ""
        L.append(f"File map{note}: " + " · ".join(f"`{p}` {lab}" for p, lab in t["file_map"]))
    if fin["cleared_leaves"]:
        L.append("Cleared leaves:")
        L += [f"- `{c['path']}`: {c['reason']}" for c in fin["cleared_leaves"]]
    s = t.get("safety")
    if s:
        L.append(f"Safety: must not change: {s['must_not_change']} · impact if wrong: {s['impact_if_wrong']} · "
                 f"gated / rollback: {s['gated']}")
    p = m.get("proof")
    if p:
        L += ["", "## Proof", f"Present: {p['present']}", f"Missing: {p['missing']}"]

    if fs:
        L += ["", "## Findings"]
    for f in fs:
        title = f.get("title") or re.split(r"(?<=[.?!])\s", f["comment"].strip(), maxsplit=1)[0][:80]
        L += ["", f"### [{f['severity']}] {title}: {f['type']}", f"`{f['location']}`", f"Comment: {f['comment']}"]
        if f.get("fix"):
            L.append(f"Fix: {f['fix']}")
        ev, tail = f.get("evidence"), ""
        if len(f.get("agreement", [])) > 1:
            tail = "   Agreement: " + "+".join(f["agreement"])
        if ev and ev.get("tier"):
            L.append(f"Evidence: {ev['tier']}: " + "; ".join(ev.get("refs", [])) + tail)
        elif tail:
            L.append(tail.strip())
        if f.get("check_warning"):
            L.append(f"Check: {f['check_warning']}")

    if fin["unproven"]:
        L += ["", "## Couldn't verify"]
        L += [f"- {u['suspicion']} (`{u['location']}`): tried {u['tried']}; not confirmed because {u['why_unconfirmed']}"
              for u in fin["unproven"]]
    if fin["needs_eyes"]:
        L += ["", "## Needs your eyes"] + [f"- `{n['file']}`: {n['note']}" for n in fin["needs_eyes"]]

    cited = set(LOG_ID.findall(json.dumps([[f.get("evidence") for f in fs], fin["cleared_leaves"], fin["unproven"]])))
    log = sorted((e for e in fin["log"] if e["id"] in cited),
                 key=lambda e: (e["id"][0], int(e["id"].split("V")[1])))
    if log:
        L += ["", "## Verification log"] + [f"{e['id']}: {e['action']} → {e['result']}" for e in log]
    elif m.get("mode") == "Static-only":
        L += ["", "## Verification log", "No code run."]
    L += ["", "Delete this file after reading.", ""]
    with open(out_p, "w") as f:
        f.write("\n".join(L))
    print(f"wrote {out_p} ({len(L)} lines), recommendation: {rec}")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
